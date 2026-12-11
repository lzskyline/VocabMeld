/**
 * VocabMeld 打包前检查
 *
 * 扩展不经过打包器：manifest 与页面直接引用源码文件，所以 build 的职责是确认
 * 这些引用都存在、脚本语法正确，避免上传到商店后才发现缺文件。
 *
 *   node scripts/build.js           检查扩展包
 *   node scripts/build.js --icons   生成图标生成器页面（开发用，生成后可删除）
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const problems = [];
const checkedScripts = new Set();

function fromRoot(relativePath) {
  return path.join(root, relativePath);
}

function requireFile(relativePath, reason) {
  if (typeof relativePath !== 'string' || !relativePath) return;
  if (!fs.existsSync(fromRoot(relativePath))) {
    problems.push(`缺少文件 ${relativePath}（${reason}）`);
  }
}

function requireScript(relativePath, reason) {
  requireFile(relativePath, reason);
  if (typeof relativePath === 'string' && relativePath.endsWith('.js')) {
    checkedScripts.add(relativePath);
  }
}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(fromRoot('manifest.json'), 'utf8'));
  } catch (error) {
    problems.push(`manifest.json 无法解析：${error.message}`);
    return null;
  }
}

function checkManifest(manifest) {
  if (!manifest) return;

  for (const [size, icon] of Object.entries(manifest.icons || {})) {
    requireFile(icon, `manifest.icons.${size}`);
  }
  for (const [size, icon] of Object.entries(manifest.action?.default_icon || {})) {
    requireFile(icon, `manifest.action.default_icon.${size}`);
  }

  requireFile(manifest.action?.default_popup, 'manifest.action.default_popup');
  requireFile(manifest.options_ui?.page, 'manifest.options_ui.page');
  requireScript(manifest.background?.service_worker, 'manifest.background.service_worker');

  if (manifest.default_locale) {
    requireFile(`_locales/${manifest.default_locale}/messages.json`, 'manifest.default_locale');
  }

  for (const script of manifest.content_scripts || []) {
    for (const file of script.js || []) requireScript(file, 'content_scripts.js');
    for (const file of script.css || []) requireFile(file, 'content_scripts.css');
  }
}

// 页面里的本地引用（脚本、样式、图片）必须存在；外链与片段链接跳过
function checkPageReferences(page) {
  if (!fs.existsSync(fromRoot(page))) return;

  const html = fs.readFileSync(fromRoot(page), 'utf8');
  const patterns = [
    /<script[^>]+src="([^"]+)"/g,
    /<link[^>]+href="([^"]+)"/g,
    /<img[^>]+src="([^"]+)"/g
  ];

  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const reference = match[1];
      if (/^(https?:)?\/\//.test(reference) || reference.startsWith('data:') || reference.startsWith('#')) continue;
      if (reference.endsWith('.js')) {
        requireScript(reference, `${page} 引用`);
      } else {
        requireFile(reference, `${page} 引用`);
      }
    }
  }
}

function checkSyntax() {
  for (const file of checkedScripts) {
    if (!fs.existsSync(fromRoot(file))) continue;
    try {
      execFileSync(process.execPath, ['--check', fromRoot(file)], { stdio: 'pipe' });
    } catch (error) {
      const detail = String(error.stderr || error.message).trim().split('\n').slice(0, 3).join(' ');
      problems.push(`${file} 语法错误：${detail}`);
    }
  }
}

function generateIconPage() {
  const iconsDir = fromRoot('icons');
  if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir, { recursive: true });

  const generateIconsHtml = `<!DOCTYPE html>
<html>
<head>
  <title>Generate VocabMeld Icons</title>
  <style>
    body { font-family: sans-serif; padding: 20px; background: #1e293b; color: white; }
    .icon-grid { display: flex; gap: 20px; flex-wrap: wrap; margin-top: 20px; }
    .icon-item { text-align: center; }
    canvas { background: transparent; border: 1px solid #334155; border-radius: 8px; }
    button { margin-top: 10px; padding: 10px 20px; cursor: pointer; }
    .download-links { margin-top: 20px; }
    .download-links a { color: #818cf8; margin-right: 15px; }
  </style>
</head>
<body>
  <h1>VocabMeld Icon Generator</h1>
  <p>点击按钮生成并下载图标文件</p>

  <div class="icon-grid" id="iconGrid"></div>

  <button onclick="downloadAll()">下载所有图标</button>
  <div class="download-links" id="downloadLinks"></div>

  <script>
    const sizes = [16, 32, 48, 128];
    const iconGrid = document.getElementById('iconGrid');

    function drawIcon(ctx, size) {
      const scale = size / 128;

      // 渐变背景
      const gradient = ctx.createLinearGradient(0, 0, size, size);
      gradient.addColorStop(0, '#6366f1');
      gradient.addColorStop(0.5, '#8b5cf6');
      gradient.addColorStop(1, '#a855f7');

      // 绘制圆形背景
      ctx.beginPath();
      ctx.arc(size/2, size/2, size/2 - 2*scale, 0, Math.PI * 2);
      ctx.fillStyle = gradient;
      ctx.fill();

      // 内部光晕
      ctx.beginPath();
      ctx.arc(size/2, size/2, size/2 - 10*scale, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 2 * scale;
      ctx.stroke();

      // 绘制 V 字母
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 6 * scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      ctx.beginPath();
      ctx.moveTo(28 * scale, 30 * scale);
      ctx.lineTo(48 * scale, 80 * scale);
      ctx.lineTo(64 * scale, 55 * scale);
      ctx.lineTo(80 * scale, 80 * scale);
      ctx.lineTo(100 * scale, 30 * scale);
      ctx.stroke();

      // 绘制 M 字母
      ctx.lineWidth = 4 * scale;
      ctx.beginPath();
      ctx.moveTo(44 * scale, 95 * scale);
      ctx.lineTo(44 * scale, 78 * scale);
      ctx.lineTo(58 * scale, 88 * scale);
      ctx.lineTo(72 * scale, 78 * scale);
      ctx.lineTo(72 * scale, 95 * scale);
      ctx.stroke();

      // 星点装饰
      ctx.fillStyle = '#fef3c7';
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.arc(98 * scale, 25 * scale, 3 * scale, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.arc(25 * scale, 45 * scale, 2 * scale, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.arc(100 * scale, 65 * scale, 2.5 * scale, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 1;
    }

    // 生成所有尺寸的图标
    sizes.forEach(size => {
      const item = document.createElement('div');
      item.className = 'icon-item';

      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      canvas.id = 'icon' + size;

      const ctx = canvas.getContext('2d');
      drawIcon(ctx, size);

      const label = document.createElement('p');
      label.textContent = size + 'x' + size;

      item.appendChild(canvas);
      item.appendChild(label);
      iconGrid.appendChild(item);
    });

    function downloadAll() {
      sizes.forEach(size => {
        const canvas = document.getElementById('icon' + size);
        const link = document.createElement('a');
        link.download = 'icon' + size + '.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
      });
    }
  </script>
</body>
</html>`;

  const target = path.join(iconsDir, 'generate_icons.html');
  fs.writeFileSync(target, generateIconsHtml);
  console.log('图标生成器已创建: icons/generate_icons.html');
  console.log('请在浏览器中打开该文件并下载生成的图标；下载完成后请删除它，避免随扩展一起打包。');
}

if (process.argv.includes('--icons')) {
  generateIconPage();
} else {
  const manifest = readManifest();
  checkManifest(manifest);
  checkPageReferences('options.html');
  checkPageReferences('popup.html');
  checkSyntax();

  if (problems.length > 0) {
    console.error(`扩展包检查未通过（${problems.length} 项）：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  console.log(`扩展包检查通过：manifest v${manifest?.version}，已校验 ${checkedScripts.size} 个脚本与页面引用。`);
}
