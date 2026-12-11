const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('API connection test preserves 403 status and server details', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('async function testApiConnection(');
  const end = source.indexOf('// 测试 Gemini API 连接', start);
  assert.ok(start >= 0 && end > start);
  const resolvers = source.slice(
    source.indexOf('function resolveApiEndpoint('),
    source.indexOf('// 检测是否是 Gemini API', source.indexOf('function resolveApiEndpoint('))
  );
  let requested;
  const context = {
    URL,
    isGeminiApi: () => false,
    fetchWithTimeout: async url => {
      requested = url;
      return { ok: false, status: 403, json: async () => ({ error: { message: 'forbidden' } }) };
    }
  };
  vm.runInNewContext(resolvers + source.slice(start, end) + '\nthis.testConnection = testApiConnection;', context);
  const result = await context.testConnection('https://api.example', 'key', 'model');
  assert.equal(result.success, false);
  assert.equal(result.status, 403);
  assert.equal(result.message, 'HTTP 403: forbidden');
  assert.equal(requested, 'https://api.example/chat/completions');
});

test('base URLs are completed to the OpenAI-compatible path while legacy full URLs stay untouched', () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('function resolveApiEndpoint(');
  const end = source.indexOf('// 检测是否是 Gemini API', start);
  assert.ok(start >= 0 && end > start);
  const context = { URL, isGeminiApi: endpoint => endpoint.includes('generativelanguage.googleapis.com') };
  vm.runInNewContext(source.slice(start, end) + '\nthis.api = resolveApiEndpoint; this.gemini = resolveGeminiEndpoint;', context);

  // 用户只填到版本段的基础地址
  assert.equal(context.api('https://dashscope.aliyuncs.com/compatible-mode/v1'), 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(context.api('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(context.api('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.equal(context.api('http://localhost:11434/v1'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(context.api('https://proxy.example/v1?token=abc'), 'https://proxy.example/v1/chat/completions?token=abc');

  // 旧版存储里的完整地址原样使用
  assert.equal(context.api('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions');
  assert.equal(context.api('https://api.openai.com/v1/chat/completions/'), 'https://api.openai.com/v1/chat/completions');

  // 自定义路径与非法输入不改写
  assert.equal(context.api('https://my-proxy.example/api/llm'), 'https://my-proxy.example/api/llm');
  assert.equal(context.api('not a url'), 'not a url');
  assert.equal(context.api(''), '');

  // Gemini 走自己的解析：基础地址补全，模型名以节点配置为准
  assert.equal(context.api('https://generativelanguage.googleapis.com/v1beta'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(
    context.gemini('https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
  );
  assert.equal(
    context.gemini('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', 'gemini-2.5-flash'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
  );
  assert.equal(
    context.gemini('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', 'gemini-2.5-pro'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent'
  );
  assert.equal(
    context.gemini('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent', 'gemini-2.5-pro'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent'
  );
});

test('fetch proxy only allows HTTPS dictionary hosts', () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('const FETCH_PROXY_ALLOWED_HOSTS');
  const end = source.indexOf('function sendMessageToTab(', start);
  assert.ok(start >= 0 && end > start);
  const context = { URL, AbortSignal, fetch: async () => ({}) };
  vm.runInNewContext('const API_TIMEOUT_MS = 1;\n' + source.slice(start, end) + '\nthis.allowed = isAllowedProxyUrl;', context);
  assert.equal(context.allowed('https://dict.youdao.com/jsonapi?q=test'), true);
  assert.equal(context.allowed('https://en.wiktionary.org/w/api.php'), true);
  assert.equal(context.allowed('http://dict.youdao.com/jsonapi'), false);
  assert.equal(context.allowed('https://dict.youdao.com.evil.example/'), false);
  assert.equal(context.allowed('http://192.168.0.1/admin'), false);
  assert.equal(context.allowed('not a url'), false);
});

test('concurrent endpoint acquisition respects the per-minute limit and drops stale usage', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('// 选择下一个节点（轮询策略）');
  const end = source.indexOf('// 带重试和节点切换的 API 调用', start);
  assert.ok(start >= 0 && end > start);
  let stored = { ghost: { requests: [Date.now()] } };
  const delay = () => new Promise(resolve => setTimeout(resolve, 1));
  const context = {
    Date, Promise,
    chrome: { storage: { local: {
      get: (key, callback) => delay().then(() => callback({ endpointUsage: structuredClone(stored) })),
      set: (value, callback) => delay().then(() => { stored = structuredClone(value.endpointUsage); callback(); })
    } } },
    getAvailableEndpoints: () => new Promise(resolve => context.chrome.storage.local.get('endpointUsage', result => {
      const used = result.endpointUsage.a?.requests.length || 0;
      resolve({
        endpoints: [{ id: 'a', qpm: 2 }],
        available: used < 2 ? [{ id: 'a', qpm: 2 }] : []
      });
    }))
  };
  vm.runInNewContext('let endpointRoundRobin = 0;\n' + source.slice(start, end) + '\nthis.acquire = acquireEndpoint;', context);
  const results = await Promise.all([1, 2, 3, 4].map(() => context.acquire(new Set())));
  assert.equal(results.filter(Boolean).length, 2);
  assert.equal(stored.a.requests.length, 2);
  assert.equal(stored.ghost, undefined, 'usage of a deleted endpoint is not kept forever');
});

test('a fresh install does not seed the legacy single-endpoint keys', () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const installStart = source.indexOf('chrome.runtime.onInstalled.addListener(');
  const installEnd = source.indexOf('// 创建右键菜单\nfunction createContextMenus', installStart);
  assert.ok(installStart >= 0 && installEnd > installStart);
  let onInstalled;
  let installed;
  const context = {
    Date, Promise, console: { log() {}, error() {} },
    createContextMenus() {},
    getLocalDateString: () => '2026-01-01',
    chrome: {
      runtime: { onInstalled: { addListener(listener) { onInstalled = listener; } } },
      storage: { sync: { set(values) { installed = values; } }, local: { set() {} } }
    }
  };
  vm.runInNewContext(source.slice(installStart, installEnd), context);
  onInstalled({ reason: 'install' });
  assert.equal(Object.hasOwn(installed, 'apiEndpoint'), false, 'the legacy key would hide the preset endpoint list');
  assert.equal(Object.hasOwn(installed, 'apiKey'), false);
  assert.equal(Object.hasOwn(installed, 'modelName'), false);
  assert.equal(installed.nativeLanguage, 'zh-CN');
  assert.equal(installed.targetLanguage, 'en');
});

test('shared storage updates serialize across concurrent tabs and recover after failure', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('function getLocalDateString(');
  const end = source.indexOf('// 带超时的 fetch', start);
  const data = { local: {}, sync: {} };
  let failNextWrite = false;
  const runtime = {};
  const area = name => ({
    get(keys, callback) {
      setTimeout(() => {
        const selected = Array.isArray(keys) ? keys : [keys];
        callback(Object.fromEntries(selected.filter(key => key in data[name]).map(key => [key, structuredClone(data[name][key])])));
      }, 1);
    },
    set(items, callback) {
      setTimeout(() => {
        if (failNextWrite) {
          failNextWrite = false;
          runtime.lastError = { message: 'storage unavailable' };
        } else {
          Object.assign(data[name], structuredClone(items));
        }
        callback();
        runtime.lastError = undefined;
      }, 1);
    }
  });
  const context = { chrome: { runtime, storage: { local: area('local'), sync: area('sync') } }, Date, Promise };
  vm.runInNewContext(source.slice(start, end) + '\nthis.mutate = (fn, args) => queueStorageMutation(() => ({words: mutateWordList, cache: mergeWordCache, stats: addStats})[fn](args));', context);

  await Promise.all([
    context.mutate('words', { list: 'memorizeList', operation: 'add', item: { word: 'garden' } }),
    context.mutate('words', { list: 'memorizeList', operation: 'add', item: { word: 'forest' } }),
    context.mutate('cache', { entries: [{ key: 'garden:en:zh-CN', translation: '花园' }], maxSize: 20 }),
    context.mutate('cache', { entries: [{ key: 'forest:en:zh-CN', translation: '森林' }], maxSize: 20 }),
    context.mutate('stats', { delta: { newWords: 2 } }),
    context.mutate('stats', { delta: { newWords: 3 } })
  ]);
  assert.deepEqual(data.local.memorizeList.map(item => item.word), ['garden', 'forest']);
  assert.equal(data.local.vocabmeld_word_cache.length, 2);
  assert.equal(data.sync.totalWords, 5);

  failNextWrite = true;
  await assert.rejects(context.mutate('words', { list: 'memorizeList', operation: 'add', item: { word: 'river' } }), /storage unavailable/);
  await context.mutate('words', { list: 'memorizeList', operation: 'add', item: { word: 'river' } });
  assert.equal(data.local.memorizeList.length, 3);
});

test('legacy migration retains synced words when the local write fails', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const helpers = source.slice(source.indexOf('function getLocalDateString('), source.indexOf('// 带超时的 fetch'));
  const installStart = source.indexOf('chrome.runtime.onInstalled.addListener(');
  const installEnd = source.indexOf('// 创建右键菜单\nfunction createContextMenus', installStart);
  let onInstalled;
  let removed = false;
  const runtime = { onInstalled: { addListener(listener) { onInstalled = listener; } } };
  const context = {
    Date, Promise, console: { log() {}, error() {} },
    createContextMenus() {},
    chrome: { runtime, storage: {
      sync: {
        get(keys, callback) { callback({ memorizeList: [{ word: 'garden' }] }); },
        remove(keys, callback) { removed = true; callback(); }
      },
      local: {
        get(keys, callback) { callback({}); },
        set(items, callback) {
          runtime.lastError = { message: 'quota exceeded' };
          callback();
          runtime.lastError = undefined;
        }
      }
    } }
  };
  vm.runInNewContext(helpers + source.slice(installStart, installEnd) + '\nthis.waitForQueue = () => storageMutationQueue;', context);
  onInstalled({ reason: 'update' });
  await context.waitForQueue();
  assert.equal(removed, false);
});

test('day reset and new statistics do not overwrite each other', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  let listener;
  const state = { sync: { totalWords: 10, todayWords: 6, lastResetDate: '2000-01-01' }, local: {} };
  const area = name => ({
    get(keys, callback) {
      setTimeout(() => callback(Object.fromEntries((Array.isArray(keys) ? keys : [keys])
        .filter(key => key in state[name]).map(key => [key, structuredClone(state[name][key])]))), 1);
    },
    set(items, callback) {
      setTimeout(() => { Object.assign(state[name], structuredClone(items)); callback?.(); }, 1);
    }
  });
  const event = { addListener() {} };
  const context = {
    console, URL, AbortSignal, Date, Promise,
    chrome: {
      runtime: { onInstalled: event, onMessage: { addListener(fn) { listener = fn; } }, getURL: path => 'chrome-extension://test/' + path },
      storage: { sync: area('sync'), local: area('local') },
      contextMenus: { onClicked: event }, commands: { onCommand: event }
    }
  };
  vm.runInNewContext(source, context);
  function send(message, url = 'chrome-extension://test/options.html') {
    return new Promise(resolve => listener(message, { url }, resolve));
  }

  const [stats, added] = await Promise.all([
    send({ action: 'getStats' }),
    send({ action: 'addStats', delta: { newWords: 3 } })
  ]);
  assert.equal(stats.todayWords, 0);
  assert.equal(added.stats.todayWords, 3);
  assert.equal(state.sync.totalWords, 13);
  assert.equal(state.sync.todayWords, 3);

  const unauthorized = await send({ action: 'restoreData', syncUpdates: { enabled: false }, localUpdates: {} }, 'https://example.com/');
  assert.equal(unauthorized.success, false);
  assert.equal(state.sync.enabled, undefined);
});

test('word list mutations ignore letter case and reject invalid input', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('function getLocalDateString(');
  const end = source.indexOf('// 带超时的 fetch', start);
  assert.ok(start >= 0 && end > start);
  const data = {
    local: {
      memorizeList: [{ word: 'Apple' }],
      learnedWords: [{ original: 'Orchard', word: '果园' }]
    },
    sync: {}
  };
  const area = name => ({
    get(keys, callback) {
      const selected = Array.isArray(keys) ? keys : [keys];
      callback(Object.fromEntries(selected.filter(key => key in data[name]).map(key => [key, structuredClone(data[name][key])])));
    },
    set(items, callback) {
      Object.assign(data[name], structuredClone(items));
      callback();
    }
  });
  const context = { chrome: { runtime: {}, storage: { local: area('local'), sync: area('sync') } }, Date, Promise };
  vm.runInNewContext(source.slice(start, end) + '\nthis.mutate = args => queueStorageMutation(() => mutateWordList(args));', context);

  const duplicate = await context.mutate({ list: 'memorizeList', operation: 'add', item: { word: 'apple', addedAt: 1 } });
  assert.equal(duplicate.length, 1, 'the same word in another case is not stored twice');

  const removed = await context.mutate({ list: 'memorizeList', operation: 'remove', word: 'APPLE' });
  assert.equal(removed.length, 0);
  assert.equal(data.local.memorizeList.length, 0);

  const learned = await context.mutate({ list: 'learnedWords', operation: 'add', item: { original: 'orchard', word: '果园', addedAt: 2 } });
  assert.equal(learned.length, 1, 'a learned word already stored in another case is not duplicated');

  await assert.rejects(context.mutate({ list: 'vocabmeld_word_cache', operation: 'add', item: { word: 'x' } }), /Invalid word list operation/);
  await assert.rejects(context.mutate({ list: 'memorizeList', operation: 'add', item: { word: '  ' } }), /Invalid word list item/);
  await assert.rejects(context.mutate({ list: 'memorizeList', operation: 'remove', word: '' }), /Invalid word/);
});
