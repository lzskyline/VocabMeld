const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('js/options.js', 'utf8');

function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return source.slice(first, last);
}

test('settings navigation falls back to API for missing or unknown fragments', () => {
  const panel = id => {
    const classes = new Map();
    return { id, classes, classList: { toggle: (name, active) => classes.set(name, active) } };
  };
  const navItems = ['api', 'style'].map(id => Object.assign(panel(id), {
    dataset: { section: id },
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { this.attributes.delete(name); }
  }));
  const sections = ['api', 'style'].map(panel);
  const optionsContainer = panel('container');
  const themeEditorSidebar = { style: {} };
  const location = { hash: '' };
  const context = { elements: { navItems, sections, optionsContainer, themeEditorSidebar }, window: { location } };
  const navigation = section('  function switchToSection(', '  // 事件绑定');
  vm.runInNewContext(navigation + '\nthis.load = loadSectionFromHash;', context);

  for (const [hash, active] of [['#style', 'style'], ['', 'api'], ['#style', 'style'], ['#endpointModal', 'api']]) {
    location.hash = hash;
    context.load();
    assert.deepEqual(sections.filter(node => node.classes.get('active')).map(node => node.id), [active]);
    assert.deepEqual(navItems.filter(node => node.classes.get('active')).map(node => node.id), [active]);
    assert.deepEqual(navItems.filter(node => node.attributes.get('aria-current') === 'page').map(node => node.id), [active]);
    assert.equal(themeEditorSidebar.style.display, active === 'style' ? '' : 'none');
    assert.equal(optionsContainer.classes.get('theme-editor-open'), active === 'style');
  }
});

test('saving unrelated settings does not overwrite site lists changed elsewhere', async () => {
  let saved;
  const elements = {
    nativeLanguage: { value: 'zh-CN' }, targetLanguage: { value: 'en' },
    autoProcess: { checked: true }, showPhonetic: { checked: true }, showAddMemorize: { checked: true },
    ttsVoice: { value: '' }, ttsRate: { value: '1' },
    excludedSitesInput: { value: '' }, allowedSitesInput: { value: '' }
  };
  const context = {
    elements, customTheme: null, BUILT_IN_THEMES: { ocean: {}, forest: {}, sunset: {} },
    getCurrentDifficultyRange: () => ({ minLevel: 'B1', maxLevel: 'C2' }),
    document: { querySelector: selector => ({ value: selector.includes('cacheMaxSize') ? '2000' : 'default' }) },
    chrome: { storage: { sync: { set: async value => { saved = value; } } } },
    console
  };
  vm.runInNewContext(section('  async function saveSettings()', '  // 添加自动保存事件监听器') + '\nthis.save = saveSettings;', context);
  await context.save();
  assert.equal(Object.hasOwn(saved, 'excludedSites'), false);
  assert.equal(Object.hasOwn(saved, 'allowedSites'), false);
});

test('the endpoint form completes base URLs and stores the resolved address', async () => {
  const resolver = section('  function resolveApiEndpoint(', '  // 防抖保存函数');
  const context = { URL };
  vm.runInNewContext(resolver + '\nthis.resolve = resolveApiEndpoint;', context);
  assert.equal(context.resolve('https://dashscope.aliyuncs.com/compatible-mode/v1'), 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(context.resolve('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions');
  assert.equal(context.resolve('https://my-proxy.example/api/llm'), 'https://my-proxy.example/api/llm');
  assert.equal(context.resolve('https://generativelanguage.googleapis.com/v1beta'), 'https://generativelanguage.googleapis.com/v1beta');

  const elements = {
    endpointName: { value: 'Qwen' },
    endpointUrl: { value: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    endpointApiKey: { value: 'sk-test' },
    endpointModel: { value: 'qwen-plus' },
    endpointQpm: { value: '360' }
  };
  const saveContext = {
    elements, URL,
    apiEndpoints: [],
    editingEndpointId: null,
    generateId: () => 'ep_1',
    saveEndpoints: async () => {},
    closeEndpointModal() {},
    renderEndpointsList() {},
    showEndpointToast() {}
  };
  vm.runInNewContext(resolver + section('  async function saveEndpoint()', '  // 删除节点') + '\nthis.save = saveEndpoint;', saveContext);
  await saveContext.save();
  assert.equal(saveContext.apiEndpoints.length, 1);
  assert.equal(saveContext.apiEndpoints[0].endpoint, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
});

test('switching provider clears an existing key while first preset selection keeps it', () => {
  let changePreset;
  const elements = {
    endpointPreset: { value: 'one', addEventListener: (event, handler) => { changePreset = handler; } },
    endpointName: { value: '' }, endpointUrl: { value: '' }, endpointApiKey: { value: 'new-key' },
    endpointModel: { value: '' }, endpointQpm: { value: '' }
  };
  const API_PRESETS = {
    one: { name: 'One', endpoint: 'https://one.example/v1', model: 'm1', qpm: 10 },
    two: { name: 'Two', endpoint: 'https://two.example/v1', model: 'm2', qpm: 20 }
  };
  const context = { elements, API_PRESETS, URL, updateEndpointUrlHint() {} };
  vm.runInNewContext(section('    // 预设选择变化时自动填充表单', '    // 切换 API 密钥可见性'), context);
  changePreset();
  assert.equal(elements.endpointApiKey.value, 'new-key');
  elements.endpointPreset.value = 'two';
  changePreset();
  assert.equal(elements.endpointApiKey.value, '');
  assert.equal(elements.endpointUrl.value, 'https://two.example/v1');
});

test('endpoint card escapes imported IDs and names', () => {
  const list = { innerHTML: '', querySelector: () => null };
  const context = {
    apiEndpoints: [{ id: 'x" onmouseover="alert(1)', name: '<img src=x>', qpm: 10, enabled: true }],
    elements: { endpointsList: list },
    chrome: { storage: { local: { get: (key, callback) => callback({}) } } },
    bindEndpointCardEvents() {}
  };
  const escaper = section('  function escapeHtml(', '  // 当前节点配置状态');
  const render = section('  function renderEndpointsList(', '  // 绑定节点卡片事件');
  vm.runInNewContext(escaper + render + '\nrenderEndpointsList();', context);
  assert.equal((list.innerHTML.match(/data-id="x&quot; onmouseover=&quot;alert\(1\)"/g) || []).length, 3);
  assert.match(list.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(list.innerHTML, /<img src=x>/);
});

test('settings export preserves endpoints and requires opt-in for all API keys', async () => {
  const handlerSource = section('    async function collectBackupData()', '    // 导出数据');
  async function exportSettings(syncData, includeKeys) {
    const context = {
      elements: {
        exportSettings: { checked: true }, exportApiKeys: { checked: includeKeys },
        exportWords: { checked: false }, exportStats: { checked: false }, exportCache: { checked: false }
      },
      chrome: { storage: { sync: { get: async () => syncData } } },
      Date
    };
    vm.runInNewContext(handlerSource + '\nthis.collect = collectBackupData;', context);
    return JSON.parse(JSON.stringify((await context.collect()).settings));
  }
  const syncData = {
    apiKey: 'single-secret',
    apiEndpoints: [
      { id: 'one', endpoint: 'https://one.example', apiKey: 'first-secret', enabled: true },
      { id: 'two', endpoint: 'https://two.example', apiKey: 'second-secret', enabled: false }
    ],
    apiConfigs: { old: { apiKey: 'legacy-secret', model: 'old-model' } }
  };
  const redacted = await exportSettings(syncData, false);
  assert.deepEqual(redacted.apiEndpoints.map(ep => [ep.id, ep.apiKey]), [['one', ''], ['two', '']]);
  assert.equal(redacted.apiKey, '');
  assert.equal(redacted.apiConfigs.old.apiKey, '');
  assert.equal(redacted.apiConfigs.old.model, 'old-model');
  assert.doesNotMatch(JSON.stringify(redacted), /secret/);
  const full = await exportSettings(syncData, true);
  assert.deepEqual(full.apiEndpoints, syncData.apiEndpoints);
  assert.deepEqual(full.apiConfigs, syncData.apiConfigs);
  assert.equal(full.apiKey, syncData.apiKey);
  assert.equal('apiEndpoints' in await exportSettings({}, false), false);
});

test('WebDAV uses HTTPS, explicit credentials and refuses unsafe URLs and HTTP failures', async () => {
  const calls = [];
  const context = {
    elements: {
      webdavUrl: { value: 'https://dav.example/backups/data.json' },
      webdavUsername: { value: '用户' },
      webdavPassword: { value: 'secret' }
    },
    URL, TextEncoder, btoa,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 201 };
    }
  };
  const request = section('    async function webdavRequest(', '    elements.webdavUpload.addEventListener');
  vm.runInNewContext(request + '\nthis.request = webdavRequest;', context);
  await context.request('PUT', '{"version":"1.0"}');
  assert.equal(calls[0].url, 'https://dav.example/backups/data.json');
  assert.equal(calls[0].options.method, 'PUT');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(Buffer.from(calls[0].options.headers.Authorization.slice(6), 'base64').toString(), '用户:secret');
  await context.request('GET');
  assert.equal(calls[1].options.method, 'GET');
  for (const url of [
    'http://dav.example/data.json', 'https://user:pass@dav.example/data.json',
    'https://dav.example/data.json?token=secret', 'https://dav.example/data.json#fragment',
    'https://dav.example/directory/'
  ]) {
    context.elements.webdavUrl.value = url;
    await assert.rejects(context.request('GET'), /HTTPS/);
  }
  context.elements.webdavUrl.value = 'https://dav.example/data.json';
  context.fetch = async () => ({ ok: false, status: 401 });
  await assert.rejects(context.request('GET'), /HTTP 401/);
});

test('backup restore validates input, removes duplicate cache entries, and surfaces storage errors', async () => {
  const writes = [];
  const context = {
    chrome: { runtime: { sendMessage: async ({ syncUpdates, localUpdates }) => {
      writes.push(['sync', syncUpdates], ['local', localUpdates]);
      return { success: true };
    } } }
  };
  const restore = section('    async function restoreBackupData(', '    async function webdavRequest(');
  vm.runInNewContext(restore + '\nthis.restore = restoreBackupData;', context);
  await assert.rejects(context.restore({ version: '1.0', cache: {} }), /格式/);
  assert.equal(writes.length, 0);
  await context.restore({
    version: '0.9', settings: JSON.parse('{"theme":"dark","__proto__":{"polluted":true},"unrelated":"ignore"}'),
    cache: [{ key: 'one', value: 1 }, { key: 'one', value: 2 }]
  });
  assert.equal(writes[0][1].theme, 'dark');
  assert.equal(Object.hasOwn(writes[0][1], '__proto__'), false);
  assert.equal(Object.hasOwn(writes[0][1], 'unrelated'), false);
  assert.equal(writes[1][1].vocabmeld_word_cache.length, 1);
  context.chrome.runtime.sendMessage = async () => ({ success: false, error: 'quota exceeded' });
  await assert.rejects(context.restore({ version: '1.0', settings: { theme: 'light' } }), /quota exceeded/);
});

test('connection test explains 403 without implying every 403 has the same cause', async () => {
  const context = {
    elements: {
      endpointUrl: { value: 'https://api.example/v1/chat/completions' },
      endpointApiKey: { value: 'test-key' },
      endpointModel: { value: 'model' },
      testEndpointBtn: {},
      testEndpointResult: {}
    },
    chrome: { runtime: {
      getURL: () => 'chrome-extension://example/',
      sendMessage: (request, callback) => callback({ success: false, status: 403, message: 'HTTP 403' })
    } },
    showGlobalToast() {},
    showEndpointToast() {}
  };
  const handler = section('  async function testEndpointConnection(', '  // 显示全局提示');
  vm.runInNewContext(handler + '\nthis.testConnection = testEndpointConnection;', context);
  await context.testConnection();
  assert.match(context.elements.testEndpointResult.textContent, /chrome-extension:\/\/example/);
  assert.match(context.elements.testEndpointResult.textContent, /密钥权限/);
  assert.equal(context.elements.testEndpointBtn.disabled, false);
});

test('word lists tolerate damaged entries and cache keys that contain colons', () => {
  const context = {};
  vm.runInNewContext(
    section('  // 规范化存储里的词条', '  // 加载词汇列表') +
    '\nthis.api = { normalizeLearnedWords, normalizeMemorizeWords, matchesWordSearch, getCacheWordFromKey };',
    context
  );
  const { normalizeLearnedWords, normalizeMemorizeWords, matchesWordSearch, getCacheWordFromKey } = context.api;

  assert.deepEqual(
    JSON.parse(JSON.stringify(normalizeLearnedWords([
      { original: 'ephemeral', word: '转瞬即逝', addedAt: 1 },
      { word: '缺少原文' },
      { original: '   ' },
      null,
      'not-an-object'
    ]))),
    [{ original: 'ephemeral', word: '转瞬即逝', addedAt: 1, difficulty: 'B1' }]
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(normalizeMemorizeWords([{ word: 'serendipity' }, {}, { word: 42 }]))),
    [{ word: 'serendipity', difficulty: 'B1' }]
  );
  assert.equal(normalizeLearnedWords('broken').length, 0);

  assert.equal(matchesWordSearch({ original: 'Ephemeral', word: '转瞬即逝' }, 'phem'), true);
  assert.equal(matchesWordSearch({ original: 'ephemeral', word: '转瞬即逝' }, '转瞬'), true);
  assert.equal(matchesWordSearch({ original: undefined, word: undefined }, 'x'), false);
  assert.equal(matchesWordSearch({}, ''), true);

  assert.equal(getCacheWordFromKey('ephemeral:en:zh-CN'), 'ephemeral');
  assert.equal(getCacheWordFromKey('read:write:en:zh-CN'), 'read:write');
  assert.equal(getCacheWordFromKey('legacy-key'), 'legacy-key');
});

test('importing a backup resets the file input even when the confirmation is dismissed', async () => {
  let handler;
  const alerts = [];
  let restored = 0;
  let reloaded = 0;
  let confirmed = false;
  const context = {
    elements: { importFileInput: { addEventListener: (event, fn) => { handler = fn; } } },
    MAX_BACKUP_BYTES: 10 * 1024 * 1024,
    confirm: () => confirmed,
    alert: message => alerts.push(message),
    restoreBackupData: async () => { restored++; },
    location: { reload: () => { reloaded++; } }
  };
  vm.runInNewContext(
    section("    elements.importFileInput.addEventListener('change'", '    // ============ 主题样式事件 ============'),
    context
  );

  const input = { files: [{ size: 1024, text: async () => '{"version":"1.0"}' }], value: 'C:\\fakepath\\backup.json' };
  await handler({ target: input });
  assert.equal(restored, 0);
  assert.equal(input.value, '', 'cancelling must still clear the input so the same file can be picked again');

  input.files = [{ size: 11 * 1024 * 1024, text: async () => '{"version":"1.0"}' }];
  input.value = 'C:\\fakepath\\huge.json';
  await handler({ target: input });
  assert.equal(restored, 0);
  assert.match(alerts.at(-1), /超过 10 MB/);
  assert.equal(input.value, '');

  confirmed = true;
  input.files = [{ size: 2048, text: async () => '{"version":"1.0"}' }];
  input.value = 'C:\\fakepath\\backup.json';
  await handler({ target: input });
  assert.equal(restored, 1);
  assert.equal(reloaded, 1);
  assert.equal(input.value, '');
});

test('gradient end colour falls back to the primary colour when it is not a hex value', () => {
  const context = {};
  vm.runInNewContext(
    section('  function getGradientEndColor(', '  // 旧版本保存过的自定义配色') + '\nthis.gradientEnd = getGradientEndColor;',
    context
  );
  assert.equal(context.gradientEnd('#6366f1'), '#4f48ff');
  assert.equal(context.gradientEnd('rgb(1, 2, 3)'), 'rgb(1, 2, 3)');
  assert.equal(context.gradientEnd('#abc'), '#abc');
  assert.equal(context.gradientEnd(undefined), '');
});

test('a legacy custom colour theme survives an unrelated settings save', async () => {
  let saved;
  const customTheme = { name: '我的配色', primary: '#123456', underline: 'rgba(18,52,86,0.6)', tooltipWord: '#123456' };
  const elements = {
    nativeLanguage: { value: 'zh-CN' }, targetLanguage: { value: 'en' },
    autoProcess: { checked: true }, showPhonetic: { checked: true }, showAddMemorize: { checked: true },
    ttsVoice: { value: '' }, ttsRate: { value: '1' },
    excludedSitesInput: { value: '' }, allowedSitesInput: { value: '' }
  };
  const context = {
    elements, customTheme, BUILT_IN_THEMES: { ocean: {}, forest: {}, sunset: {} },
    getCurrentDifficultyRange: () => ({ minLevel: 'B1', maxLevel: 'C2' }),
    document: { querySelector: selector => ({ value: selector.includes('colorTheme') ? 'custom' : selector.includes('cacheMaxSize') ? '2000' : 'default' }) },
    chrome: { storage: { sync: { set: async value => { saved = value; } } } },
    console
  };
  vm.runInNewContext(section('  async function saveSettings()', '  // 添加自动保存事件监听器') + '\nthis.save = saveSettings;', context);
  await context.save();
  assert.equal(saved.colorTheme, 'custom');
  assert.deepEqual(JSON.parse(JSON.stringify(saved.customTheme)), customTheme);
});

test('editing the legacy custom theme writes back to customTheme and is persisted', () => {
  let click;
  let saves = 0;
  const context = {
    elements: {
      saveThemeBtn: { addEventListener: (event, handler) => { click = handler; } },
      themeNameInput: { value: '我的配色' },
      themeEditorTitle: { textContent: '' },
      primaryColor: { value: '#123456' }, underlineColor: { value: '#123456' },
      underlineWidth: { value: '2px' }, underlineStyle: { value: 'solid' },
      hoverBgColor: { value: '#123456' }, tooltipWordColor: { value: '#123456' },
      wordColorEnabled: { checked: true }, wordColor: { value: '#111111' },
      originalColorEnabled: { checked: false }, originalColor: { value: '#222222' },
      cardBgColor: { value: '#1e293b' }, cardBgLightColor: { value: '#ffffff' }
    },
    document: { querySelector: selector => selector.includes(':checked')
      ? { value: 'custom' }
      : { closest: () => ({ querySelector: () => null }) } },
    hexToRgba: (hex, alpha) => `rgba(0,0,0,${alpha})`,
    BUILT_IN_THEMES: { default: { name: '默认紫' }, ocean: {}, forest: {}, sunset: {} },
    customTheme: { name: '旧配色', primary: '#000000' },
    getColorTheme: themeId => (themeId === 'custom' ? context.customTheme : { name: '默认紫' }),
    updatePreviewColors() {},
    saveSettings() { saves++; }
  };
  vm.runInNewContext(section('    // 保存主题（实时保存）', '    // 添加自动保存事件监听器'), context);

  click();
  assert.equal(saves, 1);
  assert.equal(context.customTheme.name, '我的配色');
  assert.equal(context.customTheme.primary, '#123456');
  assert.equal(context.customTheme.wordColor, '#111111');
  assert.equal(context.customTheme.originalColor, '');
  assert.equal(context.elements.themeEditorTitle.textContent, '我的配色');
});
