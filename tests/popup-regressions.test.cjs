const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('processing feedback reflects the tab response and clears on retry', async () => {
  const elements = new Map();
  let initialize;
  let activeTabs = [{ id: 42 }];
  let replyToTab;
  const document = {
    documentElement: { setAttribute() {}, style: { setProperty() {} } },
    addEventListener(event, handler) {
      assert.equal(event, 'DOMContentLoaded');
      initialize = handler;
    },
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          addEventListener(event, handler) { this[event] = handler; },
          querySelector: () => ({ style: {} })
        });
      }
      return elements.get(id);
    }
  };
  const chrome = {
    storage: {
      sync: { get: (key, callback) => callback({}) },
      onChanged: { addListener() {} }
    },
    commands: { getAll: async () => [] },
    runtime: { sendMessage() {} },
    tabs: {
      query: async () => activeTabs,
      sendMessage(tabId, message, callback) {
        assert.equal(tabId, 42);
        assert.equal(message.action, 'processPage');
        replyToTab = callback;
      }
    }
  };
  vm.runInNewContext(fs.readFileSync('js/popup.js', 'utf8'), { document, chrome, setInterval() {} });
  await initialize();

  const button = elements.get('processBtn');
  const status = elements.get('processStatus');
  for (const [response, error, message, tone] of [
    [{ processed: 0, lazy: true }, undefined, '已开始处理页面内容', 'success'],
    [{ processed: 0, disabled: true }, undefined, '页面处理已关闭', 'warning'],
    [{ processed: 0, excluded: true }, undefined, '当前站点已按规则排除', 'warning'],
    [undefined, { message: 'No receiver' }, '当前页面无法处理', 'error'],
    [undefined, undefined, '处理页面失败，请重试', 'error']
  ]) {
    replyToTab = undefined;
    await button.click();
    assert.equal(button.disabled, true);
    assert.equal(status.textContent, '');
    chrome.runtime.lastError = error;
    replyToTab(response);
    delete chrome.runtime.lastError;
    assert.equal(button.disabled, false);
    assert.equal(status.textContent, message);
    assert.equal(status.className, `process-status ${tone}`);
  }

  activeTabs = [];
  await button.click();
  assert.equal(button.disabled, false);
  assert.equal(status.textContent, '未找到可处理的活动页面');
});

test('a parent domain rule is not removed when clicking a child site', async () => {
  const elements = new Map();
  let initialize;
  let writes = 0;
  const document = {
    documentElement: { setAttribute() {}, style: { setProperty() {} } },
    addEventListener(event, handler) { initialize = handler; },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, {
        addEventListener(event, handler) { this[event] = handler; },
        querySelector: () => ({ style: {} }),
        classList: { add() {}, remove() {} }
      });
      return elements.get(id);
    }
  };
  const chrome = {
    storage: {
      sync: {
        get(key, callback) { callback({ siteMode: 'all', excludedSites: ['example.com'] }); },
        set() { writes++; }
      },
      onChanged: { addListener() {} }
    },
    commands: { getAll: async () => [] },
    runtime: { sendMessage() {} },
    tabs: { query: async () => [{ id: 1, url: 'https://a.example.com' }] }
  };
  vm.runInNewContext(fs.readFileSync('js/popup.js', 'utf8'), { document, chrome, URL, setInterval() {} });
  await initialize();
  await elements.get('excludeSiteBtn').click();
  assert.equal(writes, 0);
  assert.match(elements.get('processStatus').textContent, /上级域名规则/);
});
