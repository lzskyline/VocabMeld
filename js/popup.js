/**
 * VocabMeld Popup 脚本
 */

document.addEventListener('DOMContentLoaded', async () => {
  // DOM 元素
  const enableToggle = document.getElementById('enableToggle');
  const totalWords = document.getElementById('totalWords');
  const todayWords = document.getElementById('todayWords');
  const learnedCount = document.getElementById('learnedCount');
  const memorizeCount = document.getElementById('memorizeCount');
  const cacheSize = document.getElementById('cacheSize');
  const hitRate = document.getElementById('hitRate');
  const processBtn = document.getElementById('processBtn');
  const processStatus = document.getElementById('processStatus');
  const settingsBtn = document.getElementById('settingsBtn');
  const themeToggleBtn = document.getElementById('themeToggleBtn');
  const excludeSiteBtn = document.getElementById('excludeSiteBtn');
  const excludeSiteText = document.getElementById('excludeSiteText');
  const siteModeText = document.getElementById('siteModeText');
  const shortcutKey = document.getElementById('shortcutKey');

  // 当前快捷键
  let currentShortcut = 'Alt+T';

  // 与 content.js 保持一致：规范化站点规则，并按域名或子域名精确匹配
  function normalizeSiteRule(rule) {
    return String(rule || '')
      .trim()
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '')
      .replace(/^\*?\./, '');
  }

  function hostnameMatchesSite(hostname, rule) {
    const domain = normalizeSiteRule(rule);
    if (!domain) return false;
    const host = String(hostname || '').toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }

  // 向标签页发送消息，在回调内读取 Chrome 返回的错误
  function sendMessageToTab(tabId, message, callback) {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const error = chrome.runtime.lastError;
      callback?.(response, error);
    });
  }

  // 加载快捷键配置
  async function loadShortcut() {
    try {
      const commands = await chrome.commands.getAll();
      const toggleCmd = commands.find(c => c.name === 'toggle-translation');
      if (toggleCmd?.shortcut) {
        currentShortcut = toggleCmd.shortcut;
        shortcutKey.textContent = currentShortcut;
      }
    } catch (e) {
      console.error('Failed to load shortcut:', e);
    }
  }

  // 内置主题配置
  const BUILT_IN_THEMES = {
    default: { primary: '#6366f1', tooltipWord: '#818cf8' },
    ocean: { primary: '#0ea5e9', tooltipWord: '#38bdf8' },
    forest: { primary: '#10b981', tooltipWord: '#34d399' },
    sunset: { primary: '#f59e0b', tooltipWord: '#fbbf24' }
  };

  // 由主色推导渐变终点色；主色不是 #rrggbb（导入的 CSS 可能是 rgb() 或颜色名）时保持原值
  function getGradientEndColor(primary) {
    const match = /^#([0-9a-f]{6})$/i.exec(String(primary ?? '').trim());
    if (!match) return String(primary ?? '');
    const hex = match[1];
    const shift = (start, delta) => Math.min(255, Math.max(0, parseInt(hex.slice(start, start + 2), 16) + delta));
    const toHex = value => value.toString(16).padStart(2, '0');
    return `#${toHex(shift(0, -20))}${toHex(shift(2, -30))}${toHex(shift(4, 20))}`;
  }

  // 应用配色主题
  function applyColorTheme(themeId, customTheme, customizedThemes) {
    const theme = themeId === 'custom' && customTheme ? customTheme : customizedThemes?.[themeId] || BUILT_IN_THEMES[themeId] || BUILT_IN_THEMES.default;
    const root = document.documentElement;
    const primary = typeof theme?.primary === 'string' && theme.primary ? theme.primary : BUILT_IN_THEMES.default.primary;
    const tooltipWord = typeof theme?.tooltipWord === 'string' && theme.tooltipWord ? theme.tooltipWord : primary;
    
    root.style.setProperty('--primary', primary);
    root.style.setProperty('--primary-light', tooltipWord);
    root.style.setProperty('--primary-dark', getGradientEndColor(primary));
  }

  // 加载主题和配色
  chrome.storage.sync.get(['theme', 'colorTheme', 'customTheme', 'customizedThemes'], (result) => {
    const theme = result.theme || 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    updateThemeIcon(theme);
    
    // 应用配色主题
    applyColorTheme(result.colorTheme || 'default', result.customTheme, result.customizedThemes);
  });
  
  // 更新主题图标
  function updateThemeIcon(theme) {
    const iconDark = themeToggleBtn.querySelector('.icon-theme-dark');
    const iconLight = themeToggleBtn.querySelector('.icon-theme-light');
    if (theme === 'light') {
      iconDark.style.display = 'none';
      iconLight.style.display = '';
    } else {
      iconDark.style.display = '';
      iconLight.style.display = 'none';
    }
  }

  // 加载配置和统计
  async function loadData() {
    // 加载启用状态
    chrome.storage.sync.get('enabled', (result) => {
      const enabled = result.enabled !== false;
      enableToggle.checked = enabled;
    });

    // 加载统计数据
    chrome.runtime.sendMessage({ action: 'getStats' }, (response) => {
      if (response && response.success !== false) {
        totalWords.textContent = formatNumber(response.totalWords);
        todayWords.textContent = formatNumber(response.todayWords);
        learnedCount.textContent = formatNumber(response.learnedCount);
        memorizeCount.textContent = formatNumber(response.memorizeCount);

        const total = response.cacheHits + response.cacheMisses;
        const rate = total > 0 ? Math.round((response.cacheHits / total) * 100) : 0;
        hitRate.textContent = rate + '%';
      }
    });

    // 加载缓存统计
    chrome.runtime.sendMessage({ action: 'getCacheStats' }, (response) => {
      if (response) {
        cacheSize.textContent = `${response.size}/${response.maxSize}`;
      }
    });
  }

  // 格式化数字（后端返回失败时不应让整个统计区抛错）
  function formatNumber(num) {
    const value = Number(num);
    if (!Number.isFinite(value)) return '0';
    if (value >= 10000) {
      return (value / 10000).toFixed(1) + '万';
    }
    if (value >= 1000) {
      return (value / 1000).toFixed(1) + 'k';
    }
    return value.toString();
  }

  // 切换启用状态
  enableToggle.addEventListener('change', () => {
    const enabled = enableToggle.checked;
    chrome.storage.sync.set({ enabled }, () => {
      // 通知内容脚本
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]) {
          sendMessageToTab(tabs[0].id, {
            action: enabled ? 'processPage' : 'restorePage'
          });
        }
      });
    });
  });

  function setProcessStatus(message = '', tone = '') {
    if (!processStatus) return;
    processStatus.textContent = message;
    processStatus.className = `process-status${tone ? ` ${tone}` : ''}`;
  }

  function getProcessResult(response, error) {
    if (error) {
      return { message: '当前页面无法处理', tone: 'error' };
    }
    if (response?.disabled) {
      return { message: '页面处理已关闭', tone: 'warning' };
    }
    if (response?.excluded) {
      return { message: '当前站点已按规则排除', tone: 'warning' };
    }
    if (response?.lazy) {
      return { message: '已开始处理页面内容', tone: 'success' };
    }
    if (Number.isFinite(response?.processed)) {
      return response.processed > 0
        ? { message: `已处理 ${response.processed} 个内容区块`, tone: 'success' }
        : { message: '页面已检查，未发现可处理内容', tone: 'success' };
    }
    return { message: '处理页面失败，请重试', tone: 'error' };
  }

  // 恢复处理按钮
  function resetProcessBtn() {
    processBtn.disabled = false;
    processBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="18" height="18">
        <path fill="currentColor" d="M12.87 15.07l-2.54-2.51.03-.03c1.74-1.94 2.98-4.17 3.71-6.53H17V4h-7V2H8v2H1v2h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z"/>
      </svg>
      <span>处理页面</span>
      <kbd id="shortcutKey">${currentShortcut}</kbd>
    `;
  }

  // 处理页面按钮
  processBtn.addEventListener('click', async () => {
    setProcessStatus();
    processBtn.disabled = true;
    processBtn.innerHTML = `
      <svg class="spinning" viewBox="0 0 24 24" width="18" height="18">
        <path fill="currentColor" d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z"/>
      </svg>
      处理中...
    `;

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && Number.isInteger(tab.id)) {
        sendMessageToTab(tab.id, { action: 'processPage' }, (response, error) => {
          const result = getProcessResult(response, error);
          resetProcessBtn();
          setProcessStatus(result.message, result.tone);
          loadData();
        });
      } else {
        resetProcessBtn();
        setProcessStatus('未找到可处理的活动页面', 'error');
      }
    } catch (e) {
      console.error('Error processing page:', e);
      resetProcessBtn();
      setProcessStatus('处理页面失败，请重试', 'error');
    }
  });

  // 设置按钮
  settingsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  // 主题切换
  themeToggleBtn.addEventListener('click', () => {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', newTheme);
    updateThemeIcon(newTheme);
    chrome.storage.sync.set({ theme: newTheme });
  });

  // 当前站点模式
  let currentSiteMode = 'all';
  const iconExclude = excludeSiteBtn.querySelector('.icon-exclude');
  const iconInclude = excludeSiteBtn.querySelector('.icon-include');

  // 更新站点按钮状态
  function updateSiteBtn(isInList, mode) {
    excludeSiteBtn.classList.remove('active', 'active-success');
    
    if (mode === 'all') {
      // 所有网站模式：显示排除状态（红色叉）
      iconExclude.style.display = '';
      iconInclude.style.display = 'none';
      excludeSiteText.textContent = '排除';
      if (isInList) {
        excludeSiteBtn.classList.add('active');
      }
    } else {
      // 仅指定网站模式：显示添加状态（绿色勾）
      iconExclude.style.display = 'none';
      iconInclude.style.display = '';
      excludeSiteText.textContent = '添加';
      if (isInList) {
        excludeSiteBtn.classList.add('active-success');
      }
    }
  }

  // 站点按钮点击事件
  excludeSiteBtn.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    
    try {
      const url = new URL(tab.url);
      const hostname = url.hostname;
      const listKey = currentSiteMode === 'all' ? 'excludedSites' : 'allowedSites';
      
      chrome.storage.sync.get(listKey, (result) => {
        const sites = result[listKey] || [];
        const inherited = sites.some(s => hostnameMatchesSite(hostname, s) && normalizeSiteRule(s) !== hostname.toLowerCase());
        if (inherited) {
          processStatus.textContent = '当前站点受上级域名规则影响，请在设置中管理';
          processStatus.className = 'process-status warning';
          return;
        }
        if (sites.some(s => hostnameMatchesSite(hostname, s))) {
          const newSites = sites.filter(s => normalizeSiteRule(s) !== hostname.toLowerCase());
          chrome.storage.sync.set({ [listKey]: newSites }, () => {
            if (chrome.runtime.lastError) {
              processStatus.textContent = '站点规则保存失败，请重试';
              processStatus.className = 'process-status error';
              return;
            }
            updateSiteBtn(false, currentSiteMode);
          });
        } else {
          // 添加到列表
          sites.push(hostname);
          chrome.storage.sync.set({ [listKey]: sites }, () => {
            if (chrome.runtime.lastError) {
              processStatus.textContent = '站点规则保存失败，请重试';
              processStatus.className = 'process-status error';
              return;
            }
            updateSiteBtn(true, currentSiteMode);
          });
        }
      });
    } catch (e) {
      console.error('Invalid URL:', e);
    }
  });

  // 检查当前站点状态
  async function checkSiteStatus() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    
    try {
      const url = new URL(tab.url);
      const hostname = url.hostname;
      
      chrome.storage.sync.get(['siteMode', 'excludedSites', 'allowedSites'], (result) => {
        currentSiteMode = result.siteMode || 'all';
        // 更新模式提示
        siteModeText.textContent = '运行模式：' + (currentSiteMode === 'all' ? '所有网站' : '仅指定');
        
        const listKey = currentSiteMode === 'all' ? 'excludedSites' : 'allowedSites';
        const sites = result[listKey] || [];
        const isInList = sites.some(s => hostnameMatchesSite(hostname, s));
        updateSiteBtn(isInList, currentSiteMode);
      });
    } catch (e) {}
  }

  // 初始加载
  loadData();
  loadShortcut();
  checkSiteStatus();

  // 定期刷新
  setInterval(loadData, 5000);

  // 监听主题和配色变化
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') {
      if (changes.theme) {
        document.documentElement.setAttribute('data-theme', changes.theme.newValue);
        updateThemeIcon(changes.theme.newValue);
      }
      if (changes.colorTheme || changes.customTheme || changes.customizedThemes) {
        chrome.storage.sync.get(['colorTheme', 'customTheme', 'customizedThemes'], (result) => {
          applyColorTheme(result.colorTheme || 'default', result.customTheme, result.customizedThemes);
        });
      }
      if (changes.siteMode || changes.excludedSites || changes.allowedSites) checkSiteStatus();
    }
  });
});
