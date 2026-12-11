/**
 * VocabMeld 后台脚本
 * 处理扩展级别的事件和消息
 */

// 多节点轮询状态
let endpointRoundRobin = 0;

const API_TIMEOUT_MS = 60000;
const DICTIONARY_TIMEOUT_MS = 15000;
// fetchProxy 只允许访问词典接口，避免被用作任意请求代理
const FETCH_PROXY_ALLOWED_HOSTS = new Set(['dict.youdao.com', 'en.wiktionary.org']);

function getLocalDateString(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Serialize shared read-modify-write operations across content scripts.
let storageMutationQueue = Promise.resolve();

function queueStorageMutation(operation) {
  const result = storageMutationQueue.then(operation);
  storageMutationQueue = result.catch(() => {});
  return result;
}

function readStorage(area, keys) {
  return new Promise((resolve, reject) => {
    chrome.storage[area].get(keys, result => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result || {});
    });
  });
}

function writeStorage(area, items) {
  return new Promise((resolve, reject) => {
    chrome.storage[area].set(items, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

async function mutateWordList({ list, operation, item, word }) {
  if (!['learnedWords', 'memorizeList'].includes(list) ||
      !['add', 'remove', 'clear'].includes(operation)) {
    throw new Error('Invalid word list operation');
  }
  const result = await readStorage('local', list);
  const existing = Array.isArray(result[list]) ? result[list] : [];
  let updated = existing;
  const normalize = value => typeof value === 'string' ? value.toLowerCase() : '';
  if (operation === 'add') {
    const identity = list === 'learnedWords' ? item?.original : item?.word;
    if (!item || typeof item !== 'object' || typeof identity !== 'string' || !identity.trim()) {
      throw new Error('Invalid word list item');
    }
    const duplicate = existing.some(entry => list === 'learnedWords'
      ? normalize(entry?.original) === normalize(item.original) ||
        (item.word && normalize(entry?.word) === normalize(item.word))
      : normalize(entry?.word) === normalize(item.word));
    if (!duplicate) updated = [...existing, item];
  } else if (operation === 'remove') {
    if (typeof word !== 'string' || !word) throw new Error('Invalid word');
    const target = normalize(word);
    updated = existing.filter(entry => normalize(entry?.original) !== target && normalize(entry?.word) !== target);
  } else {
    updated = [];
  }
  if (updated !== existing) await writeStorage('local', { [list]: updated });
  return updated;
}

async function mergeWordCache({ entries, maxSize }) {
  if (!Array.isArray(entries)) throw new Error('Invalid cache entries');
  const result = await readStorage('local', 'vocabmeld_word_cache');
  const merged = new Map();
  for (const item of Array.isArray(result.vocabmeld_word_cache) ? result.vocabmeld_word_cache : []) {
    if (item?.key) merged.set(item.key, item);
  }
  for (const item of entries) {
    if (!item || typeof item.key !== 'string' || !item.key) continue;
    merged.delete(item.key);
    merged.set(item.key, item);
  }
  const limit = Number.isInteger(maxSize) && maxSize > 0 ? maxSize : 2000;
  while (merged.size > limit) merged.delete(merged.keys().next().value);
  const cache = Array.from(merged.values());
  await writeStorage('local', { vocabmeld_word_cache: cache });
  return cache;
}

async function addStats({ delta }) {
  if (!delta || typeof delta !== 'object') throw new Error('Invalid statistics');
  const keys = ['totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses'];
  const current = await readStorage('sync', keys);
  const today = getLocalDateString();
  const increment = key => Number.isFinite(delta[key]) && delta[key] >= 0 ? delta[key] : 0;
  const updated = {
    totalWords: (current.totalWords || 0) + increment('newWords'),
    todayWords: (current.lastResetDate === today ? current.todayWords || 0 : 0) + increment('newWords'),
    lastResetDate: today,
    cacheHits: (current.cacheHits || 0) + increment('cacheHits'),
    cacheMisses: (current.cacheMisses || 0) + increment('cacheMisses')
  };
  await writeStorage('sync', updated);
  return updated;
}

// 带超时的 fetch，避免请求无限挂起
async function fetchWithTimeout(url, options = {}, timeoutMs = API_TIMEOUT_MS) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  }
}

function isAllowedProxyUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && FETCH_PROXY_ALLOWED_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function sendMessageToTab(tabId, message) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {
    console.log('[VocabMeld] Content script not available in this tab');
  });
}

// 把基础地址补成完整的 OpenAI 兼容接口地址。
// 旧版存储里保存的完整地址保持原样，基础地址（空路径或以版本段结尾）自动补上 /chat/completions，
// 其他自定义路径不动，避免把代理服务的特殊路径改坏。
function resolveApiEndpoint(endpoint) {
  const raw = String(endpoint || '').trim();
  if (!raw || isGeminiApi(raw)) return raw;

  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(path)) {
    url.pathname = path;
    return url.href;
  }

  if (!path || /\/v\d[\w.]*$/i.test(path)) {
    url.pathname = `${path}/chat/completions`;
    return url.href;
  }

  return raw;
}

// Gemini 的模型名在 URL 里：基础地址补上 models/<模型>:generateContent，
// 完整地址则保留动作后缀（如 :streamGenerateContent）并以节点配置的模型为准。
function resolveGeminiEndpoint(endpoint, model) {
  const raw = String(endpoint || '').trim();
  if (!raw) return raw;

  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }

  const path = url.pathname.replace(/\/+$/, '');
  const modelName = String(model || '').trim();
  const match = path.match(/^(.*?)\/models\/([^/:]+)(:.*)?$/i);

  if (match) {
    if (!modelName || match[2] === modelName) return raw;
    url.pathname = `${match[1]}/models/${modelName}${match[3] || ':generateContent'}`;
    return url.href;
  }

  url.pathname = `${path}/models/${modelName || 'gemini-2.5-flash'}:generateContent`;
  return url.href;
}

// 检测是否是 Gemini API
function isGeminiApi(endpoint) {
  return endpoint.includes('generativelanguage.googleapis.com');
}

// 将 OpenAI 格式请求转换为 Gemini 格式
function convertToGeminiFormat(body) {
  const messages = body.messages || [];
  const contents = [];
  let systemInstruction = null;

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemInstruction = { parts: [{ text: msg.content }] };
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }]
      });
    }
  }

  const geminiBody = {
    contents,
    generationConfig: {
      temperature: body.temperature ?? 0.3,
      maxOutputTokens: body.max_tokens ?? 8192
    }
  };

  if (systemInstruction) {
    geminiBody.systemInstruction = systemInstruction;
  }

  return geminiBody;
}

// 将 Gemini 响应转换为 OpenAI 格式
function convertFromGeminiFormat(geminiResponse) {
  let text = geminiResponse.candidates?.[0]?.content?.parts?.[0]?.text || '';

  // 清理 Markdown 代码块包装（Gemini 2.5 会返回 ```json ... ```）
  text = text.replace(/^```json\s*\n?/i, '').replace(/\n?```\s*$/i, '');

  return {
    choices: [{
      message: {
        role: 'assistant',
        content: text
      },
      finish_reason: 'stop'
    }]
  };
}

// 获取可用的 API 节点（已启用且未超过速率限制）
async function getAvailableEndpoints() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(['apiEndpoints', 'apiConfigs', 'currentApiConfig', 'apiEndpoint', 'apiKey', 'modelName'], (syncResult) => {
      chrome.storage.local.get('endpointUsage', (localResult) => {
        let endpoints = syncResult.apiEndpoints || [];

        // 兼容旧版多配置 (apiConfigs)
        if (endpoints.length === 0 && syncResult.apiConfigs && Object.keys(syncResult.apiConfigs).length > 0) {
          const currentConfig = syncResult.currentApiConfig;
          endpoints = Object.entries(syncResult.apiConfigs).map(([name, config]) => ({
            id: name.toLowerCase().replace(/\s+/g, '-'),
            name: name,
            endpoint: config.endpoint || '',
            apiKey: config.apiKey || '',
            model: config.model || '',
            qpm: 0,
            enabled: name === currentConfig
          }));
          // 确保至少有一个启用
          if (!endpoints.some(ep => ep.enabled) && endpoints.length > 0) {
            endpoints[0].enabled = true;
          }
        }
        // 兼容旧版单配置
        else if (endpoints.length === 0 && syncResult.apiEndpoint) {
          endpoints = [{
            id: 'legacy',
            name: '默认配置',
            endpoint: syncResult.apiEndpoint,
            apiKey: syncResult.apiKey || '',
            model: syncResult.modelName || '',
            qpm: 0,
            enabled: true
          }];
        }

        const usage = localResult.endpointUsage || {};
        const now = Date.now();
        const windowStart = now - 60000; // 1分钟窗口

        // 筛选可用节点
        const available = endpoints.filter(ep => {
          if (!ep.enabled) return false;

          const epUsage = usage[ep.id] || { requests: [] };
          const recentRequests = (Array.isArray(epUsage.requests) ? epUsage.requests : []).filter(t => t > windowStart).length;

          // 如果 qpm 为 0 表示不限速
          if (ep.qpm === 0) return true;

          return recentRequests < ep.qpm;
        });

        resolve({ endpoints, available, usage });
      });
    });
  });
}

// 选择下一个节点（轮询策略）
function selectNextEndpoint(available) {
  if (available.length === 0) return null;

  endpointRoundRobin = (endpointRoundRobin + 1) % available.length;
  return available[endpointRoundRobin];
}

// 记录节点使用
async function recordEndpointUsage(endpointId, validIds) {
  return new Promise((resolve) => {
    chrome.storage.local.get('endpointUsage', (result) => {
      const usage = result.endpointUsage && typeof result.endpointUsage === 'object' ? result.endpointUsage : {};
      const now = Date.now();
      const windowStart = now - 60000;

      // 删除已不存在节点的用量记录，避免 storage 里长期堆积
      if (Array.isArray(validIds)) {
        for (const id of Object.keys(usage)) {
          if (!validIds.includes(id)) delete usage[id];
        }
      }

      if (!usage[endpointId] || typeof usage[endpointId] !== 'object') {
        usage[endpointId] = { requests: [] };
      }

      // 清理过期记录并添加新记录
      const requests = Array.isArray(usage[endpointId].requests) ? usage[endpointId].requests : [];
      usage[endpointId].requests = requests.filter(t => t > windowStart).concat([now]);

      chrome.storage.local.set({ endpointUsage: usage }, resolve);
    });
  });
}

// 串行化“选择节点 + 记录用量”，避免并发请求同时读写用量导致超出 QPM 限制
let endpointLock = Promise.resolve();

function acquireEndpoint(triedEndpoints) {
  const run = endpointLock.then(async () => {
    const { endpoints, available } = await getAvailableEndpoints();
    const remaining = available.filter(ep => !triedEndpoints.has(ep.id));
    const endpoint = selectNextEndpoint(remaining);
    if (endpoint) {
      await recordEndpointUsage(endpoint.id, Array.isArray(endpoints) ? endpoints.map(ep => ep.id) : undefined);
    }
    return endpoint;
  });
  endpointLock = run.catch(() => {});
  return run;
}

// 带重试和节点切换的 API 调用
async function callApiWithRetry(body, maxRetries = 3, debugText = '') {
  let lastError = null;
  let triedEndpoints = new Set();

  // 使用传入的 debugText，如果没有则尝试从 body 中提取
  const textPreview = debugText || body.messages?.[body.messages.length - 1]?.content?.slice(0, 80) || '';
  console.log(`[VocabMeld] translateText start ${new Date().toISOString()} ${textPreview}...`);

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    // 选择未尝试失败且未超过速率限制的节点，并记录使用
    const endpoint = await acquireEndpoint(triedEndpoints);
    if (!endpoint) {
      console.log(`[VocabMeld] translateText end ${new Date().toISOString()} [FAILED] 没有可用节点`);
      throw lastError || new Error('没有可用的 API 节点');
    }

    try {
      console.log(`[VocabMeld] 使用节点: ${endpoint.name} (${endpoint.id}), 尝试 ${attempt + 1}/${maxRetries}`);

      const result = await callApi(
        endpoint.endpoint,
        endpoint.apiKey,
        { ...body, model: endpoint.model }
      );

      console.log(`[VocabMeld] translateText end ${new Date().toISOString()}`, result);
      return result;
    } catch (error) {
      console.log(`[VocabMeld] Endpoint ${endpoint.name} failed:`, error.message);
      lastError = error;
      triedEndpoints.add(endpoint.id);

      // 继续尝试下一个节点
      continue;
    }
  }

  console.log(`[VocabMeld] translateText end ${new Date().toISOString()} [FAILED]`, lastError?.message);
  throw lastError || new Error('API 调用失败');
}

// 安装/更新时初始化
chrome.runtime.onInstalled.addListener((details) => {
  console.log('[VocabMeld] Extension installed/updated:', details.reason);
  
  // 设置默认配置
  if (details.reason === 'install') {
    // 不写旧版 apiEndpoint/apiKey/modelName：设置页首次打开时会据此创建完整的预设节点列表
    chrome.storage.sync.set({
      nativeLanguage: 'zh-CN',
      targetLanguage: 'en',
      difficultyLevel: 'B1',
      difficultyRange: { min: 'B1', max: 'C2' },
      intensity: 'medium',
      autoProcess: true,
      showPhonetic: true,
      translationStyle: 'translation-original',
      enabled: true,
      siteMode: 'all',
      excludedSites: [],
      allowedSites: [],
      totalWords: 0,
      todayWords: 0,
      lastResetDate: getLocalDateString(),
      cacheHits: 0,
      cacheMisses: 0
    });
    // 词汇列表存储在 local 中，避免 sync 的 8KB 限制
    chrome.storage.local.set({ learnedWords: [], memorizeList: [] });
  }
  
  // 迁移与词表操作使用同一队列，只有写入成功后才删除旧数据。
  if (details.reason === 'update') {
    queueStorageMutation(async () => {
      const keys = ['learnedWords', 'memorizeList'];
      const syncResult = await readStorage('sync', keys);
      const localResult = await readStorage('local', keys);
      const updates = {};
      const toRemove = [];

      for (const key of keys) {
        const oldList = Array.isArray(syncResult[key]) ? syncResult[key] : [];
        if (!oldList.length) continue;
        const current = Array.isArray(localResult[key]) ? localResult[key] : [];
        const merged = new Map();
        for (const item of [...current, ...oldList]) {
          const identity = key === 'learnedWords' ? item?.original || item?.word : item?.word;
          const mergeKey = identity || Symbol();
          if (!merged.has(mergeKey)) merged.set(mergeKey, item);
        }
        updates[key] = Array.from(merged.values());
        toRemove.push(key);
      }
      if (!toRemove.length) return;

      await writeStorage('local', updates);
      await new Promise((resolve, reject) => {
        chrome.storage.sync.remove(toRemove, () => {
          const error = chrome.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      });
      console.log('[VocabMeld] Migrated word lists from sync to local');
    }).catch(error => console.error('[VocabMeld] Word list migration failed:', error.message));
  }

  // 创建右键菜单
  createContextMenus();
});

// 创建右键菜单
function createContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'vocabmeld-add-memorize',
      title: '添加到需记忆列表',
      contexts: ['selection']
    });
    
    chrome.contextMenus.create({
      id: 'vocabmeld-process-page',
      title: '处理当前页面',
      contexts: ['page']
    });
  });
}

// 右键菜单点击处理
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'vocabmeld-add-memorize' && info.selectionText) {
    const word = info.selectionText.trim();
    if (word && word.length < 50) {
      // 发送到 content script 进行翻译后再添加到记忆列表
      chrome.tabs.sendMessage(tab.id, {
        action: 'translateAndAddToMemorize',
        word: word
      }).catch(err => {
        console.log('[VocabMeld] Content script not ready');
      });
    }
  }
  
  if (info.menuItemId === 'vocabmeld-process-page') {
    sendMessageToTab(tab?.id, { action: 'processPage' });
  }
});

// 快捷键处理
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-translation') {
    sendMessageToTab(tab?.id, { action: 'processPage' });
  }
});

// 消息处理
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'restoreData') {
    const extensionOrigin = chrome.runtime.getURL('');
    if (!sender.url || !sender.url.startsWith(extensionOrigin)) {
      sendResponse({ success: false, error: 'Restore is only available from extension pages' });
      return false;
    }
    queueStorageMutation(async () => {
      const syncKeys = new Set([
        'apiEndpoints', 'apiEndpoint', 'apiKey', 'modelName', 'apiConfigs', 'currentApiConfig',
        'nativeLanguage', 'targetLanguage', 'difficultyLevel', 'difficultyRange', 'intensity',
        'processMode', 'autoProcess', 'showPhonetic', 'dictionaryType', 'showAddMemorize',
        'cacheMaxSize', 'translationStyle', 'theme', 'colorTheme', 'customTheme', 'customizedThemes',
        'ttsVoice', 'ttsRate', 'siteMode', 'excludedSites', 'allowedSites',
        'totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses'
      ]);
      const localKeys = new Set(['learnedWords', 'memorizeList', 'vocabmeld_word_cache']);
      const syncUpdates = message.syncUpdates;
      const localUpdates = message.localUpdates;
      if (!syncUpdates || typeof syncUpdates !== 'object' || Array.isArray(syncUpdates) ||
          !localUpdates || typeof localUpdates !== 'object' || Array.isArray(localUpdates) ||
          Object.keys(syncUpdates).some(key => !syncKeys.has(key)) ||
          Object.keys(localUpdates).some(key => !localKeys.has(key) || !Array.isArray(localUpdates[key]))) {
        throw new Error('Invalid restore data');
      }
      if (Object.keys(syncUpdates).length) await writeStorage('sync', syncUpdates);
      if (Object.keys(localUpdates).length) {
        try {
          await writeStorage('local', localUpdates);
        } catch (error) {
          const prefix = Object.keys(syncUpdates).length ? '同步配置已恢复，本地数据恢复失败' : '本地数据恢复失败';
          throw new Error(`${prefix}: ${error.message}`);
        }
      }
    }).then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (message.action === 'mutateWordList' || message.action === 'mergeWordCache' ||
      message.action === 'addStats' || message.action === 'removeWordCache' || message.action === 'resetStats') {
    queueStorageMutation(async () => {
      if (message.action === 'mutateWordList') return { list: await mutateWordList(message) };
      if (message.action === 'mergeWordCache') return { cache: await mergeWordCache(message) };
      if (message.action === 'addStats') return { stats: await addStats(message) };
      if (message.action === 'resetStats') {
        const stats = message.todayOnly
          ? { todayWords: 0, lastResetDate: getLocalDateString() }
          : { totalWords: 0, todayWords: 0, lastResetDate: getLocalDateString(), cacheHits: 0, cacheMisses: 0 };
        await writeStorage('sync', stats);
        return { stats };
      }
      if (typeof message.key !== 'string' || !message.key) throw new Error('Invalid cache key');
      const result = await readStorage('local', 'vocabmeld_word_cache');
      const cache = (Array.isArray(result.vocabmeld_word_cache) ? result.vocabmeld_word_cache : [])
        .filter(item => item?.key !== message.key);
      await writeStorage('local', { vocabmeld_word_cache: cache });
      return { cache };
    }).then(result => sendResponse({ success: true, ...result }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  // 语音合成
  if (message.action === 'speak') {
    const text = message.text;
    const lang = message.lang || 'en-US';

    if (!text) {
      sendResponse({ success: false, error: 'No text provided' });
      return false;
    }

    const canUseTts = !!(chrome.tts &&
      typeof chrome.tts.stop === 'function' &&
      typeof chrome.tts.speak === 'function');
    if (!canUseTts) {
      sendResponse({ success: false, error: 'chrome.tts unavailable' });
      return false;
    }
    
    // 获取用户配置的语音设置
    chrome.storage.sync.get(['ttsRate', 'ttsVoice'], (settings) => {
      const rate = settings.ttsRate || 1.0;
      const preferredVoice = settings.ttsVoice || '';
      
      // 先停止之前的朗读
      chrome.tts.stop();
      
      const options = {
        lang: lang,
        rate: rate,
        pitch: 1.0
      };
      
      // 如果用户指定了声音，使用用户的选择
      if (preferredVoice) {
        options.voiceName = preferredVoice;
      }
      
      chrome.tts.speak(text, options, () => {
        if (chrome.runtime.lastError) {
          console.error('[VocabMeld] TTS Error:', chrome.runtime.lastError.message);
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ success: true });
        }
      });
    });
    
    return true;
  }
  
  // 获取可用的 TTS 声音列表
  if (message.action === 'getVoices') {
    const canListVoices = !!(chrome.tts && typeof chrome.tts.getVoices === 'function');
    if (!canListVoices) {
      sendResponse({ voices: [], error: 'chrome.tts unavailable' });
      return false;
    }

    chrome.tts.getVoices((voices) => {
      sendResponse({ voices: voices || [] });
    });
    return true;
  }
  
  // 测试 API 连接
  if (message.action === 'testApi') {
    testApiConnection(message.endpoint, message.apiKey, message.model)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ success: false, message: error.message }));
    return true;
  }
  
  // 发送 API 请求（避免 CORS 问题）- 使用多节点轮询
  if (message.action === 'apiRequest') {
    callApiWithRetry(message.body, 3, message._debugText)
      .then(data => sendResponse({ success: true, data }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // 通用 fetch 代理（用于第三方 API，避免 CORS）
  if (message.action === 'fetchProxy') {
    if (!isAllowedProxyUrl(message.url)) {
      sendResponse({ success: false, error: 'URL not allowed' });
      return false;
    }
    fetchWithTimeout(message.url, {}, DICTIONARY_TIMEOUT_MS)
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(data => sendResponse({ success: true, data }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  
  // 统计读取和跨日重置与增量写入共用队列。
  if (message.action === 'getStats') {
    queueStorageMutation(async () => {
      const keys = ['totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses'];
      const syncResult = await readStorage('sync', keys);
      const localResult = await readStorage('local', ['learnedWords', 'memorizeList']);
      const today = getLocalDateString();
      if (syncResult.lastResetDate !== today) {
        syncResult.todayWords = 0;
        syncResult.lastResetDate = today;
        await writeStorage('sync', { todayWords: 0, lastResetDate: today });
      }
      return {
        totalWords: syncResult.totalWords || 0,
        todayWords: syncResult.todayWords || 0,
        learnedCount: Array.isArray(localResult.learnedWords) ? localResult.learnedWords.length : 0,
        memorizeCount: Array.isArray(localResult.memorizeList) ? localResult.memorizeList.length : 0,
        cacheHits: syncResult.cacheHits || 0,
        cacheMisses: syncResult.cacheMisses || 0
      };
    }).then(sendResponse)
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // 获取缓存统计
  if (message.action === 'getCacheStats') {
    chrome.storage.sync.get('cacheMaxSize', (syncResult) => {
      const maxSize = syncResult.cacheMaxSize || 2000;
      chrome.storage.local.get('vocabmeld_word_cache', (result) => {
        const cache = result.vocabmeld_word_cache;
        sendResponse({
          size: Array.isArray(cache) ? cache.length : 0,
          maxSize: maxSize
        });
      });
    });
    return true;
  }
  
  // 清空缓存
  if (message.action === 'clearCache') {
    queueStorageMutation(async () => {
      await writeStorage('local', { vocabmeld_word_cache: [] });
      await writeStorage('sync', { cacheHits: 0, cacheMisses: 0 });
    }).then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  
  // 清空已学会词汇
  if (message.action === 'clearLearnedWords') {
    queueStorageMutation(() => mutateWordList({ list: 'learnedWords', operation: 'clear' }))
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  
  // 清空需记忆列表
  if (message.action === 'clearMemorizeList') {
    queueStorageMutation(() => mutateWordList({ list: 'memorizeList', operation: 'clear' }))
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
});

// 通用 API 调用（从 background 发起，避免 CORS）
async function callApi(endpoint, apiKey, body) {
  // 检测是否是 Gemini API
  if (isGeminiApi(endpoint)) {
    return callGeminiApi(endpoint, apiKey, body);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const response = await fetchWithTimeout(resolveApiEndpoint(endpoint), {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error?.message || `API Error: ${response.status}`);
  }

  return await response.json();
}

// Gemini API 调用
async function callGeminiApi(endpoint, apiKey, body) {
  const geminiBody = convertToGeminiFormat(body);

  // 通过请求头传递 API Key，避免密钥出现在 URL 和日志中
  const response = await fetchWithTimeout(resolveGeminiEndpoint(endpoint, body?.model), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(geminiBody)
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error?.message || `Gemini API Error: ${response.status}`);
  }

  const geminiResponse = await response.json();
  return convertFromGeminiFormat(geminiResponse);
}

// 测试 API 连接
async function testApiConnection(endpoint, apiKey, model) {
  try {
    // Gemini API 使用不同的测试方式
    if (isGeminiApi(endpoint)) {
      return testGeminiApiConnection(endpoint, apiKey, model);
    }

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const response = await fetchWithTimeout(resolveApiEndpoint(endpoint), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model,
        messages: [{ role: 'user', content: 'Say OK' }],
        max_tokens: 10
      })
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const detail = error.error?.message;
      return { success: false, status: response.status, message: `HTTP ${response.status}${detail ? `: ${detail}` : ''}` };
    }

    const data = await response.json();
    if (data.choices && data.choices[0]) {
      return { success: true, message: '连接成功！' };
    }

    throw new Error('Invalid response');
  } catch (error) {
    return { success: false, message: error.message };
  }
}

// 测试 Gemini API 连接
async function testGeminiApiConnection(endpoint, apiKey, model) {
  try {
    const response = await fetchWithTimeout(resolveGeminiEndpoint(endpoint, model), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Say OK' }] }],
        generationConfig: { maxOutputTokens: 10 }
      })
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error?.message || `HTTP ${response.status}`);
    }

    const data = await response.json();
    if (data.candidates && data.candidates[0]) {
      return { success: true, message: '连接成功！' };
    }

    throw new Error('Invalid response');
  } catch (error) {
    return { success: false, message: error.message };
  }
}

console.log('[VocabMeld] Background script loaded');
