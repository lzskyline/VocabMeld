const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('API connection test preserves 403 status and server details', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('async function testApiConnection(');
  const end = source.indexOf('// 测试 Gemini API 连接', start);
  assert.ok(start >= 0 && end > start);
  const context = {
    isGeminiApi: () => false,
    fetchWithTimeout: async () => ({
      ok: false, status: 403,
      json: async () => ({ error: { message: 'forbidden' } })
    })
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.testConnection = testApiConnection;', context);
  const result = await context.testConnection('https://api.example', 'key', 'model');
  assert.equal(result.success, false);
  assert.equal(result.status, 403);
  assert.equal(result.message, 'HTTP 403: forbidden');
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

test('concurrent endpoint acquisition respects the per-minute limit', async () => {
  const source = fs.readFileSync('js/background.js', 'utf8');
  const start = source.indexOf('// 选择下一个节点（轮询策略）');
  const end = source.indexOf('// 带重试和节点切换的 API 调用', start);
  assert.ok(start >= 0 && end > start);
  let stored = {};
  const delay = () => new Promise(resolve => setTimeout(resolve, 1));
  const context = {
    Date, Promise,
    chrome: { storage: { local: {
      get: (key, callback) => delay().then(() => callback({ endpointUsage: structuredClone(stored) })),
      set: (value, callback) => delay().then(() => { stored = structuredClone(value.endpointUsage); callback(); })
    } } },
    getAvailableEndpoints: () => new Promise(resolve => context.chrome.storage.local.get('endpointUsage', result => {
      const used = result.endpointUsage.a?.requests.length || 0;
      resolve({ available: used < 2 ? [{ id: 'a', qpm: 2 }] : [] });
    }))
  };
  vm.runInNewContext('let endpointRoundRobin = 0;\n' + source.slice(start, end) + '\nthis.acquire = acquireEndpoint;', context);
  const results = await Promise.all([1, 2, 3, 4].map(() => context.acquire(new Set())));
  assert.equal(results.filter(Boolean).length, 2);
  assert.equal(stored.a.requests.length, 2);
});
