/**
 * VocabMeld 内容脚本
 * 注入到网页中，处理词汇替换和用户交互
 */

// 由于 content script 不支持 ES modules，我们需要将所有代码整合

(async function() {
  'use strict';

  // ============ 配置常量 ============
  const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
  const INTENSITY_CONFIG = {
    low: { maxPerParagraph: 4 },
    medium: { maxPerParagraph: 8 },
    high: { maxPerParagraph: 14 }
  };
  const SKIP_TAGS = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'CODE', 'PRE', 'KBD', 'TEXTAREA', 'INPUT', 'SELECT', 'BUTTON'];
  const SKIP_CLASSES = ['vocabmeld-translated', 'vocabmeld-tooltip', 'hljs', 'code', 'syntax'];
  const DEFAULT_CACHE_MAX_SIZE = 2000;

  // 内置主题配置（可被用户自定义覆盖）
  let BUILT_IN_THEMES = {
    default: {
      primary: '#6366f1',
      underline: 'rgba(99,102,241,0.6)',
      hoverBg: 'rgba(99,102,241,0.15)',
      tooltipWord: '#818cf8',
      underlineWidth: '1.5px',
      underlineStyle: 'solid',
      wordColor: '',  // 保持原样式
      originalColor: ''
    },
    ocean: {
      primary: '#0ea5e9',
      underline: 'rgba(14,165,233,0.7)',
      hoverBg: 'rgba(14,165,233,0.12)',
      tooltipWord: '#38bdf8',
      underlineWidth: '2px',
      underlineStyle: 'dashed',
      wordColor: '#0ea5e9',
      originalColor: '#64748b'
    },
    forest: {
      primary: '#10b981',
      underline: 'rgba(16,185,129,0.6)',
      hoverBg: 'rgba(16,185,129,0.1)',
      tooltipWord: '#34d399',
      underlineWidth: '1.5px',
      underlineStyle: 'dotted',
      wordColor: '#059669',
      originalColor: '#6b7280'
    },
    sunset: {
      primary: '#f59e0b',
      underline: 'rgba(245,158,11,0.7)',
      hoverBg: 'rgba(245,158,11,0.12)',
      tooltipWord: '#fbbf24',
      underlineWidth: '2px',
      underlineStyle: 'wavy',
      wordColor: '#d97706',
      originalColor: '#78716c'
    }
  };

  // ============ 状态管理 ============
  let config = null;
  let isProcessing = false;
  let processedFingerprints = new Set();
  let wordCache = new Map();
  let tooltip = null;
  let selectionPopup = null;
  let intersectionObserver = null;
  let pendingContainers = new Set(); // 待处理的可见容器
  let tooltipHideTimeout = null; // tooltip 延迟隐藏计时器
  let currentTooltipElement = null; // 当前显示 tooltip 的元素
  let processingGeneration = 0;
  let pageActivated = false;

  // ============ 工具函数 ============
  function isDifficultyCompatible(wordDifficulty, difficultySetting) {
    const levelToIndex = (level, fallbackIndex) => {
      const idx = CEFR_LEVELS.indexOf(level);
      return idx >= 0 ? idx : fallbackIndex;
    };
    const wordIdx = levelToIndex(wordDifficulty, CEFR_LEVELS.length - 1);
    if (!difficultySetting) {
      return true;
    }
    if (typeof difficultySetting === 'string') {
      const userIdx = levelToIndex(difficultySetting, 0);
      return wordIdx >= userIdx;
    }
    const minIdx = levelToIndex(difficultySetting.min || 'A1', 0);
    const maxIdx = levelToIndex(difficultySetting.max || 'C2', CEFR_LEVELS.length - 1);
    const start = Math.min(minIdx, maxIdx);
    const end = Math.max(minIdx, maxIdx);
    return wordIdx >= start && wordIdx <= end;
  }

  function normalizeDifficultyRange(storedRange, fallbackMin = 'B1') {
    const ensureLevel = (level, defaultLevel) => CEFR_LEVELS.includes(level) ? level : defaultLevel;
    const range = typeof storedRange === 'object' && storedRange !== null ? storedRange : {};
    const minLevel = ensureLevel(range.min, ensureLevel(fallbackMin, 'B1'));
    const maxLevel = ensureLevel(range.max, 'C2');
    const minIdx = CEFR_LEVELS.indexOf(minLevel);
    const maxIdx = CEFR_LEVELS.indexOf(maxLevel);
    if (maxIdx >= minIdx) {
      return { min: minLevel, max: maxLevel };
    }
    return { min: minLevel, max: minLevel };
  }

  function generateFingerprint(text, path = '') {
    const content = text.slice(0, 100).trim();
    let hash = 0;
    const str = content + path;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return hash.toString(36);
  }

  // maxWait：持续触发时最多等待多久必须执行一次，避免在频繁变化的页面上永远不执行
  function debounce(func, wait, maxWait = 0) {
    let timeout;
    let firstCallAt = 0;
    return (...args) => {
      const now = Date.now();
      if (!firstCallAt) firstCallAt = now;
      clearTimeout(timeout);
      const delay = maxWait ? Math.max(0, Math.min(wait, firstCallAt + maxWait - now)) : wait;
      timeout = setTimeout(() => {
        firstCallAt = 0;
        func.apply(this, args);
      }, delay);
    };
  }

  function detectLanguage(text) {
    if (!text) return 'en';
    const chineseRegex = /[\u4e00-\u9fff]/g;
    const japaneseRegex = /[\u3040-\u309f\u30a0-\u30ff]/g;
    const koreanRegex = /[\uac00-\ud7af]/g;
    const latinRegex = /\p{Script=Latin}/gu;

    const chineseCount = (text.match(chineseRegex) || []).length;
    const japaneseCount = (text.match(japaneseRegex) || []).length;
    const koreanCount = (text.match(koreanRegex) || []).length;
    const latinCount = (text.match(latinRegex) || []).length;
    const total = chineseCount + japaneseCount + koreanCount + latinCount || 1;

    if (japaneseCount / total > 0.1) return 'ja';
    if (koreanCount / total > 0.1) return 'ko';
    if (chineseCount / total > 0.3) return 'zh'; // 返回通用中文标识
    return detectLatinLanguage(text);
  }

  // 拉丁字母语言无法靠字符集区分，用高频虚词判断；证据不足时保持英语，避免把单个词误判
  const LATIN_STOP_WORDS = {
    en: new Set(['the', 'and', 'that', 'have', 'with', 'this', 'from', 'they', 'will', 'would', 'there', 'their', 'what', 'about', 'which', 'when', 'your', 'been', 'were', 'into', 'more', 'other', 'than', 'then', 'them', 'some', 'these', 'those', 'could', 'should', 'because', 'while', 'through', 'before', 'after', 'between', 'under', 'again', 'further', 'once', 'here', 'where', 'only', 'very', 'just', 'also', 'still', 'always', 'never']),
    fr: new Set(['les', 'des', 'une', 'que', 'qui', 'dans', 'pour', 'pas', 'sur', 'avec', 'est', 'sont', 'cette', 'mais', 'plus', 'tout', 'tous', 'comme', 'nous', 'vous', 'leur', 'leurs', 'être', 'avoir', 'fait', 'faire', 'aussi', 'bien', 'même', 'encore', 'depuis', 'toujours', 'jamais', 'rien', 'très', 'aux', 'ces', 'cet', 'elle', 'elles', 'ils', 'son', 'ses', 'notre', 'votre', 'quand', 'comment', 'pourquoi']),
    de: new Set(['der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einer', 'einen', 'einem', 'und', 'oder', 'aber', 'nicht', 'auch', 'mit', 'von', 'für', 'auf', 'aus', 'dass', 'sich', 'sind', 'war', 'waren', 'wird', 'werden', 'wurde', 'haben', 'hatte', 'hatten', 'sein', 'keine', 'keinen', 'wenn', 'weil', 'dann', 'noch', 'nur', 'schon', 'immer', 'wieder', 'durch', 'über', 'unter', 'zwischen', 'gegen', 'ohne', 'diese', 'dieser', 'dieses', 'welche', 'welcher']),
    es: new Set(['los', 'las', 'una', 'uno', 'que', 'con', 'por', 'para', 'como', 'pero', 'más', 'muy', 'esta', 'este', 'esto', 'son', 'fue', 'fueron', 'ser', 'está', 'están', 'tiene', 'tienen', 'hacer', 'hecho', 'desde', 'hasta', 'entre', 'sobre', 'todo', 'todos', 'todas', 'cuando', 'donde', 'porque', 'también', 'solo', 'sin', 'sus', 'nuestro', 'nuestra', 'ellas', 'ellos', 'nosotros', 'vosotros', 'siempre', 'nunca', 'algo', 'nada'])
  };

  function detectLatinLanguage(text) {
    const words = text.toLowerCase().match(/[\p{Script=Latin}][\p{Script=Latin}\p{M}'’-]*/gu) || [];
    const unique = new Set(words);
    if (unique.size < 5) return 'en';

    const score = lang => {
      const stopWords = LATIN_STOP_WORDS[lang];
      let hits = 0;
      for (const word of unique) if (stopWords.has(word)) hits++;
      return hits;
    };

    const englishScore = score('en');
    let best = 'en';
    let bestScore = 0;
    for (const lang of ['fr', 'de', 'es']) {
      const value = score(lang);
      if (value > bestScore) {
        bestScore = value;
        best = lang;
      }
    }
    // 短段落要求命中比例够高，长段落要求绝对数量够多，避免英文里的偶然同形词造成误判
    const confident = bestScore >= 4 || (bestScore >= 2 && bestScore / unique.size >= 0.1);
    return confident && bestScore > englishScore ? best : 'en';
  }

  // 判断检测到的语言是否与用户设置的母语匹配
  function isNativeLanguage(detectedLang, nativeLang) {
    return matchesLanguage(detectedLang, nativeLang);
  }

  // zh-CN / zh-TW 都属于中文，其余按主语言代码比较
  function matchesLanguage(detectedLang, configuredLang) {
    if (!detectedLang || !configuredLang) return false;
    return detectedLang === configuredLang.split('-')[0].toLowerCase();
  }

  function getMemorizeWord(original, translation) {
    return isNativeLanguage(detectLanguage(original), config.nativeLanguage)
      ? (translation || original)
      : original;
  }

  function isValidTranslationItem(item) {
    return typeof item?.original === 'string' && item.original.trim() !== '' &&
      typeof item.translation === 'string' && item.translation.trim() !== '';
  }

  function isCodeText(text) {
    const codePatterns = [
      /^(const|let|var|function|class|import|export|return|if|else|for|while)\s/,
      /[{}();]\s*$/,
      /^\s*(\/\/|\/\*|\*|#)/,
      /\w+\.\w+\(/,
      /console\./,
      /https?:\/\//
    ];
    return codePatterns.some(pattern => pattern.test(text.trim()));
  }

  // 重建文本，只保留指定的词汇（用于发送给 AI）
  function reconstructTextWithWords(text, targetWords) {
    const pattern = wordsPattern(targetWords);
    if (!pattern) return '';
    // 中日韩文使用全角句号，换行同样视为句子边界
    const sentences = text.split(/[.!?。！？\n]+/).filter(s => s.trim().length > 0);
    const relevantSentences = sentences.filter(sentence => pattern.test(sentence));
    return relevantSentences.join('. ').trim() + (relevantSentences.length > 0 ? '.' : '');
  }

  // ============ 发音能力 ============
  const SPEECH_LOCALES = {
    en: 'en-US',
    'zh-CN': 'zh-CN',
    'zh-TW': 'zh-TW',
    ja: 'ja-JP',
    ko: 'ko-KR',
    fr: 'fr-FR',
    de: 'de-DE',
    es: 'es-ES'
  };

  function getSpeechSynthesisVoice(preferredVoice, lang) {
    if (!window.speechSynthesis?.getVoices) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return null;

    if (preferredVoice) {
      const exactMatch = voices.find(voice => voice.name === preferredVoice);
      if (exactMatch) return exactMatch;
    }

    const langPrefix = (lang || '').split('-')[0].toLowerCase();
    if (langPrefix) {
      const langMatch = voices.find(voice => (voice.lang || '').toLowerCase().startsWith(langPrefix));
      if (langMatch) return langMatch;
    }

    return voices[0] || null;
  }

  function speakWithWebSpeech(text, lang) {
    if (!text || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      return false;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang || 'en-US';

    const configuredRate = Number(config?.ttsRate);
    utterance.rate = Number.isFinite(configuredRate) ? configuredRate : 1.0;

    const voice = getSpeechSynthesisVoice(config?.ttsVoice || '', utterance.lang);
    if (voice) {
      utterance.voice = voice;
    }

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  }

  async function speakWithFallback(text, lang) {
    const usedExtensionTts = await new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(false);
        return;
      }

      try {
        chrome.runtime.sendMessage({ action: 'speak', text, lang }, (response) => {
          if (chrome.runtime.lastError || !response?.success) {
            resolve(false);
            return;
          }
          resolve(true);
        });
      } catch (error) {
        resolve(false);
      }
    });

    if (usedExtensionTts) return true;
    return speakWithWebSpeech(text, lang);
  }

  // ============ 存储操作 ============
  async function loadConfig() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(null, (syncResult) => {
        // 从 local 获取词汇列表（避免 sync 的 8KB 限制）
        chrome.storage.local.get(['learnedWords', 'memorizeList'], (localResult) => {
          const parsedTtsRate = parseFloat(syncResult.ttsRate);
          const normalizedDifficultyRange = normalizeDifficultyRange(
            syncResult.difficultyRange,
            syncResult.difficultyLevel || 'B1'
          );

          config = {
            apiEndpoint: syncResult.apiEndpoint || 'https://api.deepseek.com/chat/completions',
            apiKey: syncResult.apiKey || '',
            modelName: syncResult.modelName || 'deepseek-chat',
            nativeLanguage: syncResult.nativeLanguage || 'zh-CN',
            targetLanguage: syncResult.targetLanguage || 'en',
            difficultyLevel: normalizedDifficultyRange.min,
            difficultyRange: normalizedDifficultyRange,
            intensity: syncResult.intensity || 'medium',
            processMode: syncResult.processMode || 'both',
            autoProcess: syncResult.autoProcess ?? false,
            showPhonetic: syncResult.showPhonetic ?? true,
            dictionaryType: syncResult.dictionaryType || 'zh-en',
            showAddMemorize: syncResult.showAddMemorize ?? true,
            cacheMaxSize: syncResult.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE,
            translationStyle: syncResult.translationStyle || 'translation-original',
            ttsVoice: syncResult.ttsVoice || '',
            ttsRate: Number.isFinite(parsedTtsRate) ? parsedTtsRate : 1.0,
            theme: syncResult.theme || 'dark',
            enabled: syncResult.enabled ?? true,
            siteMode: syncResult.siteMode || 'all',
            excludedSites: syncResult.excludedSites || syncResult.blacklist || [],
            allowedSites: syncResult.allowedSites || [],
            learnedWords: localResult.learnedWords || [],
            memorizeList: localResult.memorizeList || [],
            colorTheme: syncResult.colorTheme || 'default',
            customTheme: syncResult.customTheme || null,
            customizedThemes: syncResult.customizedThemes || null
          };
          
          // 加载保存的自定义主题配置
          if (config.customizedThemes) {
            ['ocean', 'forest', 'sunset'].forEach(themeId => {
              if (config.customizedThemes[themeId]) {
                BUILT_IN_THEMES[themeId] = config.customizedThemes[themeId];
              }
            });
          }
          
          // 应用主题
          applyColorTheme(config.colorTheme, config.customTheme);
          
          resolve(config);
        });
      });
    });
  }

  // 由主色推导渐变终点色；主色不是 #rrggbb（导入的 CSS 可能是 rgb() 或颜色名）时保持原值
  function getGradientEndColor(primary) {
    const match = /^#([0-9a-f]{6})$/i.exec(String(primary ?? '').trim());
    if (!match) return String(primary ?? '');
    const hex = match[1];
    const shift = (start, delta) => Math.min(255, Math.max(0, parseInt(hex.slice(start, start + 2), 16) + delta));
    const toHex = value => value.toString(16).padStart(2, '0');
    return `#${toHex(shift(0, -20))}${toHex(shift(2, -30))}${toHex(shift(4, 20))}`;
  }

  // 应用颜色主题
  function applyColorTheme(themeId, customTheme) {
    const theme = themeId === 'custom' && customTheme ? customTheme : BUILT_IN_THEMES[themeId] || BUILT_IN_THEMES.default;
    
    // 创建或更新样式元素
    let styleEl = document.getElementById('vocabmeld-theme-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'vocabmeld-theme-style';
      document.head.appendChild(styleEl);
    }
    
    // 计算渐变的第二个颜色（稍微偏紫/深一点）
    const secondColor = getGradientEndColor(theme.primary);
    
    // 卡片背景色（自定义主题可以设置）
    const cardBgDark = theme.cardBg || '#1e293b';
    const cardBgLight = theme.cardBgLight || '#ffffff';
    const cardBorderDark = theme.cardBorder || '#334155';
    const cardBorderLight = theme.cardBorderLight || '#e2e8f0';
    
    // 下划线样式：border-style 不支持 wavy，波浪线改用 text-decoration 实现
    const underlineWidth = theme.underlineWidth || '2px';
    const underlineStyle = theme.underlineStyle || 'solid';
    const underlineCss = underlineStyle === 'wavy'
      ? `border-bottom: none !important;
        text-decoration-line: underline !important;
        text-decoration-style: wavy !important;
        text-decoration-thickness: ${underlineWidth} !important;
        text-decoration-color: ${theme.underline} !important;
        text-underline-offset: 3px;`
      : `border-bottom: ${underlineWidth} ${underlineStyle} ${theme.underline} !important;
        text-decoration: none !important;`;
    
    // 暗色主题使用 tooltipWord（浅色版本），亮色主题使用 primary
    // 文本颜色（空值表示保持原样式）
    const wordColorStyle = theme.wordColor ? `color: ${theme.wordColor} !important;` : '';
    const originalColorStyle = theme.originalColor ? `color: ${theme.originalColor} !important;` : '';
    
    styleEl.textContent = `
      .vocabmeld-translated.vocabmeld-translated {
        ${underlineCss}
      }
      .vocabmeld-translated:hover {
        background: ${theme.hoverBg} !important;
      }
      ${wordColorStyle ? `.vocabmeld-translated .vocabmeld-word { ${wordColorStyle} }` : ''}
      ${originalColorStyle ? `.vocabmeld-translated .vocabmeld-original { ${originalColorStyle} }` : ''}
      .vocabmeld-tooltip .vocabmeld-tooltip-word {
        color: ${theme.tooltipWord} !important;
      }
      .vocabmeld-tooltip[data-theme="light"] .vocabmeld-tooltip-word {
        color: ${theme.primary} !important;
      }
      .vocabmeld-tooltip {
        background: ${cardBgDark} !important;
        border-color: ${cardBorderDark} !important;
      }
      .vocabmeld-tooltip[data-theme="light"] {
        background: ${cardBgLight} !important;
        border-color: ${cardBorderLight} !important;
      }
    `;
  }

  // 更新 UI 元素的主题
  function updateUITheme() {
    const theme = config?.theme || 'dark';
    if (tooltip) {
      tooltip.setAttribute('data-theme', theme);
    }
    if (selectionPopup) {
      selectionPopup.setAttribute('data-theme', theme);
    }
  }

  let wordCacheLoaded = false;
  let wordCacheLoadPromise = null;
  const dirtyWordCacheKeys = new Set(); // 本标签页新增/更新、尚未持久化的缓存键
  let wordCacheSaveChain = Promise.resolve();

  function toWordCacheEntry(item) {
    return {
      translation: item.translation,
      phonetic: item.phonetic || '',
      difficulty: item.difficulty || 'B1'
    };
  }

  async function loadWordCache() {
    return new Promise((resolve) => {
      chrome.storage.local.get('vocabmeld_word_cache', (result) => {
        const cached = result.vocabmeld_word_cache;
        if (cached && Array.isArray(cached)) {
          cached.forEach(item => {
            if (item?.key) wordCache.set(item.key, toWordCacheEntry(item));
          });
        }
        wordCacheLoaded = true;
        resolve(wordCache);
      });
    });
  }

  function ensureWordCacheLoaded() {
    if (wordCacheLoaded) return Promise.resolve(wordCache);
    if (!wordCacheLoadPromise) {
      wordCacheLoadPromise = loadWordCache().finally(() => {
        wordCacheLoadPromise = null;
      });
    }
    return wordCacheLoadPromise;
  }

  function sendStorageMutation(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, response => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (!response?.success) {
          reject(new Error(response?.error || '存储操作失败'));
        } else {
          resolve(response);
        }
      });
    });
  }

  // 写入内存缓存（LRU），并标记为待持久化
  function setWordCacheEntry(key, value) {
    wordCache.delete(key);
    const maxSize = config?.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE;
    while (wordCache.size >= maxSize) {
      const oldestKey = wordCache.keys().next().value;
      wordCache.delete(oldestKey);
      dirtyWordCacheKeys.delete(oldestKey);
    }
    wordCache.set(key, toWordCacheEntry(value));
    dirtyWordCacheKeys.add(key);
  }

  // 后台串行合并缓存，避免多个标签页同时写入时覆盖。
  async function persistWordCache() {
    if (dirtyWordCacheKeys.size === 0) return;
    const dirtyEntries = [];
    for (const key of dirtyWordCacheKeys) {
      if (wordCache.has(key)) dirtyEntries.push([key, wordCache.get(key)]);
    }
    const response = await sendStorageMutation({
      action: 'mergeWordCache',
      entries: dirtyEntries.map(([key, value]) => ({ key, ...value })),
      maxSize: config?.cacheMaxSize || DEFAULT_CACHE_MAX_SIZE
    });
    for (const [key, value] of dirtyEntries) {
      if (wordCache.get(key) === value) dirtyWordCacheKeys.delete(key);
    }
    syncWordCacheFromStorage(response.cache);
  }

  function saveWordCache() {
    const run = wordCacheSaveChain.then(persistWordCache);
    wordCacheSaveChain = run.catch(() => {});
    return run;
  }

  // 同步其他页面（其他标签页、设置页、清空缓存）对缓存的修改
  function syncWordCacheFromStorage(newValue) {
    if (!Array.isArray(newValue)) {
      wordCache.clear();
      dirtyWordCacheKeys.clear();
      return;
    }
    const storedKeys = new Set();
    for (const item of newValue) {
      if (!item?.key) continue;
      storedKeys.add(item.key);
      if (!dirtyWordCacheKeys.has(item.key)) wordCache.set(item.key, toWordCacheEntry(item));
    }
    for (const key of Array.from(wordCache.keys())) {
      if (!storedKeys.has(key) && !dirtyWordCacheKeys.has(key)) wordCache.delete(key);
    }
  }

  function getLocalDateString(date = new Date()) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // 统计数据先在内存中累加，再合并写入 sync，降低写入频率（sync 有写入配额）
  const STATS_FLUSH_DELAY_MS = 2000;
  const pendingStats = { newWords: 0, cacheHits: 0, cacheMisses: 0 };
  let statsFlushTimer = null;
  let statsFlushPromise = null;

  function flushStats() {
    if (statsFlushTimer) clearTimeout(statsFlushTimer);
    statsFlushTimer = null;
    if (statsFlushPromise) return statsFlushPromise;
    const delta = { ...pendingStats };
    if (!delta.newWords && !delta.cacheHits && !delta.cacheMisses) return Promise.resolve();
    statsFlushPromise = sendStorageMutation({ action: 'addStats', delta }).then(response => {
      pendingStats.newWords -= delta.newWords;
      pendingStats.cacheHits -= delta.cacheHits;
      pendingStats.cacheMisses -= delta.cacheMisses;
      return response.stats;
    }).catch(error => {
      console.error('[VocabMeld] Failed to save statistics:', error);
    }).finally(() => {
      statsFlushPromise = null;
      if ((pendingStats.newWords || pendingStats.cacheHits || pendingStats.cacheMisses) && !statsFlushTimer) {
        statsFlushTimer = setTimeout(flushStats, 10000);
      }
    });
    return statsFlushPromise;
  }

  function updateStats(stats) {
    pendingStats.newWords += stats.newWords || 0;
    pendingStats.cacheHits += stats.cacheHits || 0;
    pendingStats.cacheMisses += stats.cacheMisses || 0;
    if (!statsFlushTimer) {
      statsFlushTimer = setTimeout(flushStats, STATS_FLUSH_DELAY_MS);
    }
  }

  async function addToWhitelist(original, translation, difficulty) {
    const response = await sendStorageMutation({ action: 'mutateWordList', list: 'learnedWords', operation: 'add',
      item: { original, word: translation, addedAt: Date.now(), difficulty: difficulty || 'B1' } });
    config.learnedWords = response.list;
  }

  const pendingMemorizeWords = new Set();
  async function addToMemorizeList(word) {
    if (!word || !word.trim()) {
      console.warn('[VocabMeld] Invalid word for memorize list:', word);
      return;
    }

    const trimmedWord = word.trim();
    const item = { word: trimmedWord, addedAt: Date.now() };
    const key = trimmedWord.toLowerCase();
    pendingMemorizeWords.add(key);
    let response;
    try {
      response = await sendStorageMutation({ action: 'mutateWordList', list: 'memorizeList', operation: 'add', item });
    } finally {
      pendingMemorizeWords.delete(key);
    }
    config.memorizeList = response.list;
    const added = response.list.some(entry => entry.word === item.word && entry.addedAt === item.addedAt);

    if (added) {

      // 立即显示反馈，不等待翻译完成
      showToast(`"${trimmedWord}" 已添加到记忆列表`);

      // 后台异步处理翻译，不阻塞UI
      if (config.enabled) {
        processSpecificWords([trimmedWord]).catch(error => {
          console.error('[VocabMeld] Error processing word:', trimmedWord, error);
        });
      }
      return true;
    } else {
      showToast(`"${trimmedWord}" 已在记忆列表中`);
      return false;
    }
  }

  // 翻译后添加到记忆列表（用于划选添加场景）
  async function translateAndAddToMemorize(word) {
    if (!word || !word.trim()) return;

    const trimmedWord = word.trim();
    showToast(`正在翻译 "${trimmedWord}"...`);

    let results = [];
    try {
      results = await translateSpecificWords([trimmedWord]);
    } catch (error) {
      console.error('[VocabMeld] Error translating word:', error);
    }
    const memorizeWord = results?.length ? getMemorizeWord(trimmedWord, results[0].translation) : trimmedWord;
    try {
      const added = await addToMemorizeList(memorizeWord);
      if (results?.length && (!added || memorizeWord.toLowerCase() !== trimmedWord.toLowerCase())) {
        processSpecificWords([trimmedWord]).catch(console.error);
      }
    } catch (error) {
      console.error('[VocabMeld] Failed to save word:', error);
      showToast('保存记忆词失败，请重试');
    }
  }

  async function removeFromMemorizeList(word) {
    if (!word || !word.trim()) return;
    
    const trimmedWord = word.trim();
    const response = await sendStorageMutation({ action: 'mutateWordList', list: 'memorizeList', operation: 'remove', word: trimmedWord });
    config.memorizeList = response.list;
    showToast(`"${trimmedWord}" 已从记忆列表移除`);
  }

  // ============ DOM 处理 ============
  function shouldSkipNode(node, skipStyleCheck = false) {
    if (!node) return true;
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) return true;
    if (node.nodeType === Node.TEXT_NODE) return shouldSkipNode(node.parentElement, skipStyleCheck);

    const element = node;
    if (SKIP_TAGS.includes(element.tagName)) return true;
    const classList = element.className?.toString() || '';
    if (SKIP_CLASSES.some(cls => classList.includes(cls))) return true;

    // 使用更轻量的可见性检测，避免频繁触发 getComputedStyle
    if (!skipStyleCheck) {
      // 使用 offsetParent 快速检测是否隐藏（display: none 的元素 offsetParent 为 null）
      // 注意：position: fixed 元素的 offsetParent 也是 null，但这些通常不需要处理
      if (element.offsetParent === null && element.tagName !== 'BODY' && element.tagName !== 'HTML') {
        // 排除 position: fixed 的情况
        const position = element.style.position;
        if (position !== 'fixed' && position !== 'sticky') {
          return true;
        }
      }
    }

    if (element.isContentEditable) return true;
    if (element.hasAttribute('data-vocabmeld-processed')) return true;

    return false;
  }

  function getElementPath(element) {
    const parts = [];
    let current = element;
    while (current && current !== document.body) {
      let selector = current.tagName?.toLowerCase() || '';
      if (current.id) selector += `#${current.id}`;
      parts.unshift(selector);
      current = current.parentElement;
    }
    return parts.join('>');
  }

  function findTextContainers(root) {
    const containers = [];
    const blockTags = ['P', 'DIV', 'ARTICLE', 'SECTION', 'LI', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SPAN', 'BLOCKQUOTE'];
    const semanticTextTags = new Set(['P', 'LI', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
    
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (node) => {
        if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
        if (blockTags.includes(node.tagName)) return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      }
    });

    let node;
    while (node = walker.nextNode()) {
      const directTextLength = Array.from(node.childNodes)
        .filter(child => child.nodeType === Node.TEXT_NODE)
        .reduce((length, child) => length + child.textContent.trim().length, 0);
      const hasSemanticText = semanticTextTags.has(node.tagName) && node.textContent.trim().length > 20;
      if (directTextLength > 10 || hasSemanticText) containers.push(node);
    }
    return containers;
  }

  function getTextContent(element) {
    const texts = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (shouldSkipNode(node.parentElement)) return NodeFilter.FILTER_REJECT;
        const text = node.textContent.trim();
        if (text.length > 0 && !isCodeText(text)) return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_REJECT;
      }
    });

    let node;
    while (node = walker.nextNode()) texts.push(node.textContent);
    return texts.join(' ').replace(/\s+/g, ' ').trim();
  }

  const MAX_SEGMENTS_PER_BATCH = 20; // 每批最多处理的段落数

  // ============ 文本替换 ============
  function createReplacementElement(original, translation, phonetic, difficulty) {
    const wrapper = document.createElement('span');
    wrapper.className = 'vocabmeld-translated';
    wrapper.setAttribute('data-original', original);
    wrapper.setAttribute('data-translation', translation);
    wrapper.setAttribute('data-phonetic', phonetic || '');
    wrapper.setAttribute('data-difficulty', difficulty || 'B1');
    // 词卡只能靠悬停打开，键盘用户同样需要能聚焦并看到释义
    wrapper.setAttribute('tabindex', '0');
    
    // 根据配置的样式生成不同的HTML
    const style = config.translationStyle || 'translation-original';
    wrapper.classList.toggle('vocabmeld-translated-stacked', style === 'translation-stacked');
    renderReplacementContent(wrapper, original, translation, style);
    return wrapper;
  }

  function renderReplacementContent(wrapper, original, translation, style) {
    wrapper.replaceChildren();
    const appendText = (className, text) => {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = text;
      wrapper.appendChild(span);
    };

    switch (style) {
      case 'translation-only':
        appendText('vocabmeld-word', translation);
        break;
      case 'original-translation':
        appendText('vocabmeld-original', original);
        appendText('vocabmeld-word', `(${translation})`);
        break;
      case 'translation-stacked':
        appendText('vocabmeld-word', translation);
        appendText('vocabmeld-original', original);
        break;
      default:
        appendText('vocabmeld-word', translation);
        appendText('vocabmeld-original', `(${original})`);
    }
  }

  function applyReplacements(element, replacements, allOccurrences = false) {
    if (!element || !replacements?.length) return 0;

    let count = 0;
    
    // 获取文本节点的辅助函数（每次调用都重新获取，确保节点引用有效）
    function getTextNodes() {
      const nodes = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          
          // 跳过已翻译的元素
          if (parent.closest('.vocabmeld-translated')) {
            return NodeFilter.FILTER_REJECT;
          }
          
          // 跳过不应该处理的节点类型
          if (SKIP_TAGS.includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
          
          // 跳过代码相关的类
          const classList = parent.className?.toString() || '';
          if (SKIP_CLASSES.some(cls => classList.includes(cls) && cls !== 'vocabmeld-translated')) {
            return NodeFilter.FILTER_REJECT;
          }
          
          // 跳过隐藏元素（使用 offsetParent 快速检测）
          if (parent.offsetParent === null && parent.tagName !== 'BODY' && parent.tagName !== 'HTML') {
            const position = parent.style.position;
            if (position !== 'fixed' && position !== 'sticky') {
              return NodeFilter.FILTER_REJECT;
            }
          }
          
          // 跳过可编辑元素
          if (parent.isContentEditable) return NodeFilter.FILTER_REJECT;
          
          const text = node.textContent.trim();
          if (text.length === 0) return NodeFilter.FILTER_REJECT;
          
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      
      let node;
      while (node = walker.nextNode()) {
        nodes.push(node);
      }
      return nodes;
    }

    // 按位置从后往前排序，避免位置偏移问题
    const sortedReplacements = [...replacements].sort((a, b) => (b.position || 0) - (a.position || 0));
    // 只遍历一次（读取 offsetParent 会触发布局），替换后增量维护节点列表，避免反复强制重排
    const textNodes = getTextNodes();

    for (const replacement of sortedReplacements) {
      const { original, translation, phonetic, difficulty } = replacement;
      if (!original) continue;
      const lowerOriginal = original.toLowerCase();
      const pattern = targetWordPattern(original);

      let replaced;
      do {
        replaced = false;

        for (let i = 0; i < textNodes.length; i++) {
          const textNode = textNodes[i];
          if (!textNode.parentElement || !element.contains(textNode)) {
            continue;
          }

          const text = textNode.textContent;
          if (!text.toLowerCase().includes(lowerOriginal)) continue;

          const match = pattern.exec(text);
          if (!match) continue;
          const startIndex = match.index + (match[1]?.length || 0);

          try {
            const range = document.createRange();
            range.setStart(textNode, startIndex);
            range.setEnd(textNode, startIndex + original.length);

            const rangeContent = range.toString();
            if (rangeContent.toLowerCase() !== lowerOriginal) continue;

            const wrapper = createReplacementElement(original, translation, phonetic, difficulty);
            range.deleteContents();
            range.insertNode(wrapper);
            // insertNode 会拆分文本节点：原节点保留前半段，后半段成为 wrapper 的下一个兄弟节点
            const remainder = wrapper.nextSibling;
            if (remainder?.nodeType === Node.TEXT_NODE && !textNodes.includes(remainder)) {
              textNodes.splice(i + 1, 0, remainder);
            }
            count++;
            replaced = true;
            break;
          } catch (e) {
            console.error('[VocabMeld] Replacement error:', e, original);
          }
        }
      } while (allOccurrences && replaced);
    }

    if (count > 0) element.setAttribute('data-vocabmeld-processed', 'true');
    return count;
  }

  function restoreOriginal(element) {
    if (!element.classList?.contains('vocabmeld-translated')) return;
    const original = element.getAttribute('data-original');
    const textNode = document.createTextNode(original);
    element.parentNode.replaceChild(textNode, element);
  }

  // 恢复页面上所有相同单词的原文
  function restoreAllSameWord(originalWord) {
    document.querySelectorAll('.vocabmeld-translated').forEach(el => {
      if (el.getAttribute('data-original')?.toLowerCase() === originalWord.toLowerCase()) {
        restoreOriginal(el);
      }
    });
  }

  function restoreAll() {
    processingGeneration++;
    pageActivated = false;
    document.querySelectorAll('.vocabmeld-translated').forEach(restoreOriginal);
    document.querySelectorAll('[data-vocabmeld-processed]').forEach(el => el.removeAttribute('data-vocabmeld-processed'));
    document.querySelectorAll('[data-vocabmeld-loading]').forEach(el => el.removeAttribute('data-vocabmeld-loading'));
    document.querySelectorAll('[data-vocabmeld-processing]').forEach(el => el.removeAttribute('data-vocabmeld-processing'));
    document.querySelectorAll('[data-vocabmeld-observing]').forEach(el => el.removeAttribute('data-vocabmeld-observing'));
    processedFingerprints.clear();
    pendingContainers.clear();
  }

  // ============ API 调用 ============
  async function translateText(text) {
    if (!config.apiEndpoint) {
      throw new Error('API 未配置');
    }

    // 确保缓存已加载
    await ensureWordCacheLoaded();

    const detectedLang = detectLanguage(text);
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    
    // 根据处理模式检查是否需要处理该文本
    // native-only: 只处理母语网页（将母语翻译为目标语言）
    // target-only: 只处理目标语言网页（将目标语言翻译为母语）
    // both: 两者均处理
    if (config.processMode === 'native-only' && !isNative) {
      return { immediate: [], async: null };
    }
    if (config.processMode === 'target-only' && isNative) {
      return { immediate: [], async: null };
    }
    
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;
    const maxReplacements = INTENSITY_CONFIG[config.intensity]?.maxPerParagraph || 8;

    // 检查缓存 - 只检查有意义的词汇（排除常见停用词）
    const stopWords = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall', 'can', 'need', 'dare', 'ought', 'used', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below', 'between', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'just', 'and', 'but', 'if', 'or', 'because', 'until', 'while', 'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'its', 'our', 'their']);
    
    // 按检测到的语言补充停用词，避免法语、德语、西班牙语的常见虚词占用候选名额
    for (const word of LATIN_STOP_WORDS[detectedLang] || []) stopWords.add(word);

    // 拉丁字母词必须带上重音字母，否则 "Möglichkeiten" 会被截成 "glichkeiten"
    const words = (text.match(/[\p{Script=Latin}][\p{Script=Latin}\p{M}'’-]*/gu) || [])
      .filter(word => word.replace(/[^\p{L}]/gu, '').length >= 5 && !stopWords.has(word.toLowerCase()));

    // 日语、韩语没有空格分词，按连续文字片段提取候选词，避免纯假名或纯韩文被直接跳过
    const scriptChunks = detectedLang === 'ja'
      ? (text.match(/[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]{2,}/g) || [])
      : detectedLang === 'ko'
        ? (text.match(/[\uac00-\ud7af]{2,}/g) || [])
        : [];
    
    // 对于中文，提取有意义的短语（2-4个字符）
    // 注意：这里只提取用于缓存检查，实际翻译由AI决定返回哪些词汇
    // 提取2-4个字符的短语（避免提取过多无意义的片段）
    const chinesePhrases = [];
    const chineseText = text.match(/[\u4e00-\u9fff]+/g) || [];
    
    // 从中文文本中提取2-4个字符的短语（滑动窗口，步长为1）
    for (const phrase of chineseText) {
      if (phrase.length >= 2) {
        // 提取2-4个字符的短语
        for (let len = 2; len <= Math.min(4, phrase.length); len++) {
          for (let i = 0; i <= phrase.length - len; i++) {
            const subPhrase = phrase.substring(i, i + len);
            chinesePhrases.push(subPhrase);
          }
        }
      }
    }
    
    const allWords = [...new Set([...words, ...chinesePhrases, ...scriptChunks])];

    const cached = [];
    const uncached = [];
    const cachedWordsSet = new Set(); // 用于去重

    for (const word of allWords) {
      const key = `${word.toLowerCase()}:${sourceLang}:${targetLang}`;
      if (wordCache.has(key)) {
        const lowerWord = word.toLowerCase();
        if (!cachedWordsSet.has(lowerWord)) {
          cached.push({ word, ...wordCache.get(key) });
          cachedWordsSet.add(lowerWord);
        }
      } else {
        uncached.push(word);
      }
    }
    
    // 额外检查：检查文本中是否包含已缓存的词汇（用于处理AI返回的词汇与提取不一致的情况）
    // 只检查中文词汇，因为英文词汇已经通过上面的逻辑检查了
    const lowerText = text.toLowerCase();
    for (const [key, value] of wordCache) {
      const [cachedWord, cachedSourceLang, cachedTargetLang] = key.split(':');
      // 只检查相同语言对的缓存，且只检查中日韩词汇（2个字符以上）
      if (cachedSourceLang === sourceLang && 
          cachedTargetLang === targetLang && 
          /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(cachedWord) &&
          cachedWord.length >= 2) {
        const lowerCachedWord = cachedWord.toLowerCase();
        // 检查是否已经在cached列表中
        if (!cachedWordsSet.has(lowerCachedWord)) {
          // 检查文本中是否包含这个词汇（不区分大小写）
          if (lowerText.includes(lowerCachedWord)) {
            // 找到词汇在文本中的位置
            const idx = text.toLowerCase().indexOf(lowerCachedWord);
            if (idx >= 0) {
              cached.push({ 
                word: text.substring(idx, idx + cachedWord.length), 
                ...value 
              });
              cachedWordsSet.add(lowerCachedWord);
            }
          }
        }
      }
    }

    // 获取已学会单词列表
    const learnedWordsSet = new Set((config.learnedWords || []).map(w => w.original.toLowerCase()));
    
    // 过滤缓存结果（按难度，排除已学会单词）
    const filteredCached = cached
      .filter(c => 
        isDifficultyCompatible(c.difficulty || 'B1', config.difficultyRange) &&
        !learnedWordsSet.has(c.word.toLowerCase())
      )
      .map(c => {
        const idx = text.toLowerCase().indexOf(c.word.toLowerCase());
        return { 
          original: c.word, 
          translation: c.translation, 
          phonetic: c.phonetic, 
          difficulty: c.difficulty, 
          position: idx >= 0 ? idx : 0, 
          fromCache: true 
        };
      });

    // 立即返回缓存结果（立即显示）
    const immediateResults = filteredCached.slice(0, maxReplacements);
    
    // 更新统计
    if (immediateResults.length > 0) {
      updateStats({ cacheHits: immediateResults.length, cacheMisses: 0 });
    }

    // 纯假名、纯韩文可能一个候选词都提取不到，这时不能直接放弃，交给模型判断
    const needsWholeText = allWords.length === 0 && (detectedLang === 'ja' || detectedLang === 'ko');

    // 如果没有未缓存的词汇，直接返回缓存结果
    if (uncached.length === 0 && !needsWholeText) {
      return { immediate: immediateResults, async: null };
    }

    // 构建只包含未缓存词汇的文本用于发送给 AI
    const filteredText = needsWholeText ? text : reconstructTextWithWords(text, uncached);

    // 判断是否需要限制异步替换数量
    const cacheSatisfied = immediateResults.length >= maxReplacements;
    const textTooShort = filteredText.trim().length < 50;
    
    // 如果文本太短，不需要调用API
    if (textTooShort) {
      return { immediate: immediateResults, async: null };
    }

    // 计算还需要翻译的词汇数量
    const remainingSlots = maxReplacements - immediateResults.length;
    
    // 如果缓存已满足配置，异步替换最多1个词；否则按剩余槽位计算
    const maxAsyncReplacements = cacheSatisfied ? 1 : remainingSlots;
    
    // 如果不需要异步替换，直接返回
    if (maxAsyncReplacements <= 0) {
      return { immediate: immediateResults, async: null };
    }
    
    // 动态计算AI应该返回的词汇数量（通常是配置值的1.5-2倍，让AI有选择空间）
    // 但如果缓存已满足或文本极少，限制AI返回数量
    const aiTargetCount = cacheSatisfied 
      ? 1 
      : Math.max(maxAsyncReplacements, Math.ceil(maxReplacements * 1.5));

    // 异步调用 API，处理未缓存的词汇（不阻塞立即返回）
    const asyncPromise = (async () => {
      try {
        const difficultyRangeLabel = config?.difficultyRange
          ? (config.difficultyRange.min === config.difficultyRange.max
            ? config.difficultyRange.min
            : `${config.difficultyRange.min}-${config.difficultyRange.max}`)
          : (config?.difficultyLevel || 'B1');
        const prompt = `你是一个语言学习助手。请分析以下文本，选择适合学习的词汇进行翻译。

## 规则：
1. 选择约 ${aiTargetCount} 个词汇（实际返回数量可以根据文本内容灵活调整，但不要超过 ${maxReplacements * 2} 个）
2. 仅选择 ${difficultyRangeLabel} 难度范围（CEFR）的词汇，跳过更简单或更困难的内容
3. 优先选择：有学习价值且贴合上下文的词汇
4. 翻译方向：从 ${sourceLang} 翻译到 ${targetLang}
5. 翻译倾向：结合上下文只翻译成最合适的词汇，而不是多个含义
6. 不要翻译专有名词、缩写、数字、代码等内容，也不要重复翻译已经是${targetLang}的内容。

## CEFR等级从简单到复杂依次为：A1-C2

## 输出格式：
返回 JSON 数组，每个元素包含：
- original: 原词
- translation: 翻译结果
- phonetic: 学习语言(${config.targetLanguage})的音标/发音
- difficulty: CEFR 难度等级 (A1/A2/B1/B2/C1/C2)，请谨慎评估

## 文本：
${filteredText}

## 输出：
只返回 JSON 数组，不要其他内容。`;

        const apiResponse = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({
            action: 'apiRequest',
            _debugText: filteredText.slice(0, 80),  // 用于日志的原始文本
            body: {
              messages: [
                { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
                { role: 'user', content: prompt }
              ],
              temperature: 0.3,
              max_tokens: 8192
            }
          }, response => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else if (!response?.success) {
              reject(new Error(response?.error || 'API request failed'));
            } else {
              resolve(response.data);
            }
          });
        });

        const data = apiResponse;
        const content = data.choices?.[0]?.message?.content || '[]';
        
        let allResults = [];
        try {
          allResults = JSON.parse(content);
          if (!Array.isArray(allResults)) {
            const jsonMatch = content.match(/\[[\s\S]*\]/);
            if (jsonMatch) allResults = JSON.parse(jsonMatch[0]);
          }
        } catch (e) {
          const jsonMatch = content.match(/\[[\s\S]*\]/);
          if (jsonMatch) allResults = JSON.parse(jsonMatch[0]);
        }
        allResults = Array.isArray(allResults) ? allResults.filter(isValidTranslationItem) : [];

        // 先缓存所有词汇（包括所有难度级别），供不同难度设置的用户使用
        // 过滤掉2字以下的中文词汇和小于5个字符的英文单词（避免简单词影响语境）
        for (const item of allResults) {
          // 对于中文，不存储1个字的内容（即只存储2个字及以上的词汇）
          const isChinese = /[\u4e00-\u9fff]/.test(item.original);
          if (isChinese && item.original.length < 2) {
            continue; // 跳过1个字的中文词汇（只存储2个字及以上的）
          }
          // 对于英文，不存储小于5个字符的单词
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (isEnglish && item.original.length < 5) {
            continue; // 跳过小于5个字符的英文单词
          }
          
          setWordCacheEntry(`${item.original.toLowerCase()}:${sourceLang}:${targetLang}`, item);
        }
        // 确保缓存保存完成
        await saveWordCache().catch(error => console.error('[VocabMeld] Failed to save cache:', error));

        // 本地过滤：只保留符合用户难度设置的词汇，并过滤掉小于5个字符的英文单词
        // 记忆列表中的词汇绕过难度过滤
        const memorizeWords = (config.memorizeList || []).map(w => w.word.toLowerCase());
        const filteredResults = allResults.filter(item => {
          const isInMemorizeList = memorizeWords.includes(item.original.toLowerCase()) ||
                                   memorizeWords.includes((item.translation || '').toLowerCase());
          // 过滤难度级别（记忆列表中的词汇除外）
          if (!isInMemorizeList && !isDifficultyCompatible(item.difficulty || 'B1', config.difficultyRange)) {
            return false;
          }
          // 过滤小于5个字符的英文单词（记忆列表中的词汇除外）
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (!isInMemorizeList && isEnglish && item.original.length < 5) {
            return false;
          }
          return true;
        });

        // 更新统计
        updateStats({ newWords: filteredResults.length, cacheMisses: 1 });

        // 修正 AI 返回结果的位置（从过滤文本映射回原始文本）
        const correctedResults = filteredResults.map(result => {
          const originalIndex = text.toLowerCase().indexOf(result.original.toLowerCase());
          return {
            ...result,
            position: originalIndex >= 0 ? originalIndex : result.position
          };
        });

        // 合并缓存结果（去重，避免与已显示的缓存结果重复，排除已学会单词）
        const immediateWords = new Set(immediateResults.map(r => r.original.toLowerCase()));
        const currentLearnedWords = new Set((config.learnedWords || []).map(w => w.original.toLowerCase()));
        const cachedResults = cached
          .filter(c => 
            !immediateWords.has(c.word.toLowerCase()) && 
            !correctedResults.some(r => r.original.toLowerCase() === c.word.toLowerCase()) &&
            !currentLearnedWords.has(c.word.toLowerCase()) &&
            isDifficultyCompatible(c.difficulty || 'B1', config.difficultyRange)
          )
          .map(c => {
            const idx = text.toLowerCase().indexOf(c.word.toLowerCase());
            return { original: c.word, translation: c.translation, phonetic: c.phonetic, difficulty: c.difficulty, position: idx, fromCache: true };
          });
        
        // API 结果也要过滤已学会单词
        const filteredCorrectedResults = correctedResults.filter(r => !currentLearnedWords.has(r.original.toLowerCase()));

        // 合并结果：补充的缓存结果 + API结果
        // 限制异步替换数量（如果缓存已满足配置或文本极少，最多只替换1个词）
        const mergedResults = [...cachedResults, ...filteredCorrectedResults];
        return mergedResults.slice(0, maxAsyncReplacements);

      } catch (error) {
        console.error('[VocabMeld] Async API Error:', error);
        throw error;
      }
    })();

    return { immediate: immediateResults, async: asyncPromise };
  }

  // ============ 特定单词处理 ============
  async function translateSpecificWords(targetWords) {
    if (!config.apiEndpoint || !targetWords?.length) {
      return [];
    }

    const detectedLang = detectLanguage(targetWords.join(' '));
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;

    const uncached = [];
    const cached = [];

    // 检查缓存（复用统一流程）
    for (const word of targetWords) {
      const key = `${word.toLowerCase()}:${sourceLang}:${targetLang}`;
      if (wordCache.has(key)) {
        // LRU: 访问时移到末尾（通过删除再添加实现）
        const cachedItem = wordCache.get(key);
        wordCache.delete(key);
        wordCache.set(key, cachedItem);
        cached.push({ word, ...cachedItem });
      } else {
        uncached.push(word);
      }
    }

    let allResults = cached.map(c => ({
      original: c.word,
      translation: c.translation,
      phonetic: c.phonetic,
      difficulty: c.difficulty
    }));

    // 如果有未缓存的单词，调用API
    if (uncached.length > 0) {
      try {
        const prompt = `你是一个语言学习助手。请翻译以下特定词汇。

## 规则：
1. 必须翻译所有提供的词汇，不要跳过任何词
2. 如果单词是${sourceLang}，则翻译到${targetLang}，反之亦然

## CEFR等级从简单到复杂依次为：A1-C2

## 输出格式：
返回 JSON 数组，每个元素包含：
- original: 原词
- translation: 翻译结果
- phonetic: 学习语言(${config.targetLanguage})的音标/发音
- difficulty: CEFR 难度等级 (A1/A2/B1/B2/C1/C2)

## 要翻译的词汇：
${uncached.join(', ')}

## 输出：
只返回 JSON 数组，不要其他内容。`;

        const apiResponse = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({
            action: 'apiRequest',
            body: {
              messages: [
                { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
                { role: 'user', content: prompt }
              ],
              temperature: 0.3,
              max_tokens: 4096
            }
          }, response => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else if (!response?.success) {
              reject(new Error(response?.error || 'API request failed'));
            } else {
              resolve(response.data);
            }
          });
        });

        const data = apiResponse;
        const content = data.choices?.[0]?.message?.content || '[]';

        let apiResults = [];
        try {
          apiResults = JSON.parse(content);
          if (!Array.isArray(apiResults)) {
            const jsonMatch = content.match(/\[[\s\S]*\]/);
            if (jsonMatch) apiResults = JSON.parse(jsonMatch[0]);
          }
        } catch (e) {
          const jsonMatch = content.match(/\[[\s\S]*\]/);
          if (jsonMatch) apiResults = JSON.parse(jsonMatch[0]);
        }
        apiResults = Array.isArray(apiResults) ? apiResults.filter(isValidTranslationItem) : [];

        // 缓存结果（复用统一流程，实现LRU淘汰）
        // 过滤掉2字以下的中文词汇和小于5个字符的英文单词（避免简单词影响语境）
        for (const item of apiResults) {
          // 对于中文，不存储1个字的内容（即只存储2个字及以上的词汇）
          const isChinese = /[\u4e00-\u9fff]/.test(item.original);
          if (isChinese && item.original.length < 2) {
            continue; // 跳过1个字的中文词汇（只存储2个字及以上的）
          }
          // 对于英文，不存储小于5个字符的单词
          const isEnglish = /^[a-zA-Z]+$/.test(item.original);
          if (isEnglish && item.original.length < 5) {
            continue; // 跳过小于5个字符的英文单词
          }
          
          setWordCacheEntry(`${item.original.toLowerCase()}:${sourceLang}:${targetLang}`, item);
        }
        // 确保缓存保存完成
        await saveWordCache().catch(error => console.error('[VocabMeld] Failed to save cache:', error));

        allResults = [...allResults, ...apiResults];

        // 更新统计
        updateStats({ newWords: apiResults.length, cacheHits: cached.length, cacheMisses: 1 });

      } catch (error) {
        console.error('[VocabMeld] API Error for specific words:', error);
        // 如果API失败，至少返回缓存的结果
      }
    }

    return allResults.filter(item => targetWords.some(w => w.toLowerCase() === item.original.toLowerCase()));
  }

  // 根据上下文重新翻译单词
  async function retranslateWithContext(originalWord, targetElement = currentTooltipElement) {
    if (!config.apiEndpoint) {
      showToast('请先配置 API');
      return;
    }
    
    // 找到包含该单词的元素，获取上下文
    let contextSentence = '';
    const generation = processingGeneration;
    if (targetElement?.getAttribute('data-original')?.toLowerCase() === originalWord.toLowerCase()) {
      // 逐级向上找真正带上下文的容器，避免只取到词卡本身的文字
      let parent = targetElement.parentElement;
      while (parent && parent !== document.body) {
        const context = parent.cloneNode(true);
        context.querySelectorAll('.vocabmeld-translated').forEach(element => {
          element.replaceWith(document.createTextNode(element.getAttribute('data-original') || ''));
        });
        const text = context.textContent.replace(/\s+/g, ' ').trim();
        if (text.length > originalWord.length + 20) {
          contextSentence = text.slice(0, 300);
          break;
        }
        parent = parent.parentElement;
      }
    }
    
    if (!contextSentence) {
      showToast('无法获取上下文');
      return;
    }
    
    showToast('正在重新翻译...');
    
    const detectedLang = detectLanguage(originalWord);
    const isNative = isNativeLanguage(detectedLang, config.nativeLanguage);
    const sourceLang = isNative ? config.nativeLanguage : detectedLang;
    const targetLang = isNative ? config.targetLanguage : config.nativeLanguage;
    
    try {
      const prompt = `你是一个语言学习助手。请根据上下文语境翻译单词。

## 上下文句子：
"${contextSentence}"

## 需要翻译的单词：
${originalWord}

## 规则：
1. 根据上下文确定单词的正确含义和词性
2. 翻译方向：${sourceLang} → ${targetLang}
3. 翻译结果应符合上下文语境

## 输出格式：
返回单个 JSON 对象：
{
  "original": "原词",
  "translation": "根据上下文的正确翻译",
  "phonetic": "学习语言(${config.targetLanguage})的音标",
  "difficulty": "CEFR等级"
}

只返回 JSON，不要其他内容。`;

      const apiResponse = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: 'apiRequest',
          body: {
            messages: [
              { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
              { role: 'user', content: prompt }
            ],
            temperature: 0.3,
            max_tokens: 500
          }
        }, response => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!response?.success) {
            reject(new Error(response?.error || 'API request failed'));
          } else {
            resolve(response.data);
          }
        });
      });

      if (generation !== processingGeneration || !config.enabled || !shouldProcessSite() || !targetElement?.isConnected) return;

      const content = apiResponse.choices?.[0]?.message?.content || '';
      let result = null;
      
      try {
        result = JSON.parse(content);
      } catch {
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) result = JSON.parse(jsonMatch[0]);
      }
      
      if (!result?.translation) {
        showToast('翻译失败');
        return;
      }
      
      if (generation !== processingGeneration || !config.enabled || !shouldProcessSite() || !targetElement.isConnected) return;
      targetElement.setAttribute('data-translation', result.translation);
      targetElement.setAttribute('data-phonetic', result.phonetic || '');
      targetElement.setAttribute('data-difficulty', result.difficulty || 'B1');
      const style = config.translationStyle || 'translation-original';
      targetElement.classList.toggle('vocabmeld-translated-stacked', style === 'translation-stacked');
      renderReplacementContent(targetElement, originalWord, result.translation, style);
      
      if (currentTooltipElement === targetElement) hideTooltip();
      showToast(`已更新翻译: ${result.translation}`);
      
    } catch (error) {
      console.error('[VocabMeld] Retranslate error:', error);
      showToast('重新翻译失败');
    }
  }

  function targetWordPattern(word, flags = 'iu') {
    const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(word)) {
      return new RegExp(escapedWord, flags);
    }
    return new RegExp(
      `(^|[^\\p{L}\\p{M}\\p{N}_])${escapedWord}(?=$|[^\\p{L}\\p{M}\\p{N}_])`,
      flags
    );
  }

  // 将多个词合并为一个正则（长词优先），避免逐词编译和匹配；第 1 个捕获组为非 CJK 词前的边界字符
  function wordsPattern(words, flags = 'iu') {
    const isCjk = word => /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(word);
    const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const unique = [...new Set(words.filter(Boolean))].sort((a, b) => b.length - a.length);
    const cjkWords = unique.filter(isCjk).map(escape);
    const otherWords = unique.filter(word => !isCjk(word)).map(escape);
    const parts = [];
    if (otherWords.length) {
      parts.push(`(^|[^\\p{L}\\p{M}\\p{N}_])(?:${otherWords.join('|')})(?=$|[^\\p{L}\\p{M}\\p{N}_])`);
    }
    if (cjkWords.length) {
      parts.push(`(?:${cjkWords.join('|')})`);
    }
    return parts.length ? new RegExp(parts.join('|'), flags) : null;
  }

  async function processSpecificWords(targetWords) {
    if (!config?.enabled || !shouldProcessSite() || !targetWords?.length) {
      return 0;
    }
    const generation = processingGeneration;

    const combinedPattern = wordsPattern(targetWords);
    if (!combinedPattern) return 0;
    let processed = 0;

    // 查找页面中包含目标单词的文本节点（包括已处理过的容器）
    const textNodes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        // 跳过不应该处理的节点类型
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.vocabmeld-translated')) return NodeFilter.FILTER_REJECT;
        
        // 跳过脚本、样式等标签
        if (SKIP_TAGS.includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
        
        // 跳过代码相关的类
        const classList = parent.className?.toString() || '';
        if (SKIP_CLASSES.some(cls => classList.includes(cls) && cls !== 'vocabmeld-translated')) {
          return NodeFilter.FILTER_REJECT;
        }
        
        // 跳过隐藏元素（使用 offsetParent 快速检测）
        if (parent.offsetParent === null && parent.tagName !== 'BODY' && parent.tagName !== 'HTML') {
          const position = parent.style.position;
          if (position !== 'fixed' && position !== 'sticky') {
            return NodeFilter.FILTER_REJECT;
          }
        }
        
        // 跳过可编辑元素
        if (parent.isContentEditable) return NodeFilter.FILTER_REJECT;
        
        const text = node.textContent.trim();
        if (text.length === 0) return NodeFilter.FILTER_REJECT;
        
        // 跳过代码文本
        if (isCodeText(text)) return NodeFilter.FILTER_REJECT;
        
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let node;
    while (node = walker.nextNode()) {
      const text = node.textContent;
      if (combinedPattern.test(text)) {
        textNodes.push(node);
      }
    }

    // 如果没有找到未翻译的文本节点，说明单词可能已经被翻译了
    if (textNodes.length === 0) {
      return 0;
    }

    // 构造包含目标单词的文本段落用于处理
    const segments = [];
    const seenContainers = new Set();
    for (const textNode of textNodes) {
      // 获取更大的上下文（父元素的文本内容）
      const container = textNode.parentElement;
      if (!container || seenContainers.has(container)) continue;
      seenContainers.add(container);
      
      // 获取容器的完整文本内容（包括已翻译的部分）
      const containerText = getTextContent(container);
      
      // 如果容器文本太短，尝试获取更大的上下文
      let contextText = containerText;
      if (contextText.length < 30) {
        const grandParent = container.parentElement;
        if (grandParent) {
          contextText = getTextContent(grandParent);
        }
      }

      segments.push({ element: container, text: contextText });
    }

    // 只翻译页面中实际出现的单词，避免把整个记忆列表发送给 API
    const foundWords = [...new Set(targetWords.filter(Boolean))].filter(word => {
      const pattern = targetWordPattern(word);
      return textNodes.some(textNode => pattern.test(textNode.textContent));
    });

    // 获取目标单词的翻译
    const translations = await translateSpecificWords(foundWords);

    if (generation !== processingGeneration || !config.enabled || !shouldProcessSite() || translations.length === 0) {
      return 0;
    }

    // 应用到每个段落
    for (const segment of segments) {
      // 为每个翻译添加位置信息（基于当前段落的文本）
      const replacements = translations.map(translation => {
        const position = segment.text.toLowerCase().indexOf(translation.original.toLowerCase());
        return {
          original: translation.original,
          translation: translation.translation,
          phonetic: translation.phonetic,
          difficulty: translation.difficulty,
          position: position >= 0 ? position : 0
        };
      }).filter(r => r.position >= 0 || segment.text.toLowerCase().includes(r.original.toLowerCase()));

      if (replacements.length === 0) continue;

      const count = applyReplacements(segment.element, replacements, true);
      processed += count;
      
      // 后台预加载词典数据
      prefetchDictionaryData(replacements);
    }

    return processed;
  }

  // ============ 页面处理 ============
  const MAX_SEGMENTS_PER_REQUEST = 5; // 每个API请求处理的最大段落数
  const REQUEST_INTERVAL_MS = 1000; // API请求间隔（毫秒），避免触发速率限制

  // 使用 IntersectionObserver 实现懒加载
  function setupIntersectionObserver() {
    if (intersectionObserver) {
      intersectionObserver.disconnect();
    }

    intersectionObserver = new IntersectionObserver((entries) => {
      // 检查站点规则
      if (!config?.enabled || !shouldProcessSite()) return;
      
      let hasNewVisible = false;
      
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const container = entry.target;
          // 跳过已处理的容器
          if (container.hasAttribute('data-vocabmeld-processed')) {
            continue;
          }
          
          // 添加到待处理队列（即使已有 observing 标记，因为可能之前处理时被跳过了）
          if (!pendingContainers.has(container)) {
            pendingContainers.add(container);
            container.setAttribute('data-vocabmeld-observing', 'true');
            hasNewVisible = true;
          }
        }
      }

      // 有新可见容器时，触发处理
      if (hasNewVisible && !isProcessing) {
        processPendingContainers();
      }
    }, {
      rootMargin: '500px 0px', // 提前 500px 开始加载
      threshold: 0
    });
  }

  // 处理待处理的可见容器
  const processPendingContainers = debounce(async () => {
    if (isProcessing || pendingContainers.size === 0 || !config?.enabled || !shouldProcessSite()) return;

    isProcessing = true;
    const generation = processingGeneration;
    const processingMarked = [];

    try {
      const containers = Array.from(pendingContainers).slice(0, MAX_SEGMENTS_PER_BATCH);
      // 只移除本次要处理的容器，保留后续添加的
      for (const container of containers) {
        pendingContainers.delete(container);
      }

      // 收集需要处理的段落
      const segments = [];
      const whitelistWords = new Set((config.learnedWords || []).map(w => w.original?.toLowerCase()).filter(Boolean));
      const whitelistPattern = wordsPattern([...whitelistWords], 'giu');

      for (const container of containers) {
        // 移除观察标记
        container.removeAttribute('data-vocabmeld-observing');

        // 跳过已处理或正在处理的容器
        if (container.hasAttribute('data-vocabmeld-processed') ||
            container.hasAttribute('data-vocabmeld-processing')) continue;

        const text = getTextContent(container);
        if (!text || text.length < 20) continue;
        if (isCodeText(text)) continue;
        
        const path = getElementPath(container);
        const fingerprint = generateFingerprint(text, path);
        if (processedFingerprints.has(fingerprint)) continue;
        
        // 过滤白名单词汇
        const filteredText = whitelistPattern
          ? text.replace(whitelistPattern, (match, boundary) => boundary || '')
          : text;
        
        if (filteredText.trim().length >= 20) {
          container.setAttribute('data-vocabmeld-processing', 'true');
          processingMarked.push(container);
          segments.push({ element: container, text: text.slice(0, 2000), filteredText, fingerprint, path });
        }
      }

      // 合并多个段落为一个请求，减少API调用次数
      for (let i = 0; i < segments.length; i += MAX_SEGMENTS_PER_REQUEST) {
        if (generation !== processingGeneration || !config.enabled || !shouldProcessSite()) break;
        const batch = segments.slice(i, i + MAX_SEGMENTS_PER_REQUEST);
        batch.forEach(segment => segment.element?.setAttribute('data-vocabmeld-loading', 'true'));
        await processBatchSegments(batch, whitelistWords);
        
        // 添加请求间隔，避免触发API速率限制
        if (i + MAX_SEGMENTS_PER_REQUEST < segments.length) {
          await new Promise(resolve => setTimeout(resolve, REQUEST_INTERVAL_MS));
        }
      }
    } finally {
      processingMarked.forEach(container => container.removeAttribute('data-vocabmeld-processing'));
      isProcessing = false;
      
      // 如果还有待处理的容器，继续处理
      if (pendingContainers.size > 0) {
        processPendingContainers();
      } else if (generation !== processingGeneration && pageActivated && config.enabled && shouldProcessSite()) {
        observeTextContainers();
      }
    }
  }, 100);

  // 批量处理多个段落（同一语言的段落合并为一个 API 请求）
  async function processBatchSegments(segments, whitelistWords) {
    if (segments.length === 0) return;

    // 不同语言不能合并成一次请求，否则语言判断和候选词提取会被数量占优的那种带偏
    const groups = new Map();
    for (const segment of segments) {
      const lang = detectLanguage(segment.text);
      if (!groups.has(lang)) groups.set(lang, []);
      groups.get(lang).push(segment);
    }

    const queue = [...groups.values()];
    for (let i = 0; i < queue.length; i++) {
      if (i > 0) await new Promise(resolve => setTimeout(resolve, REQUEST_INTERVAL_MS));
      await translateSegmentGroup(queue[i], whitelistWords);
    }
  }

  async function translateSegmentGroup(segments, whitelistWords) {
    const generation = processingGeneration;
    const clearLoadingState = () => {
      segments.forEach(segment => segment.element?.removeAttribute('data-vocabmeld-loading'));
    };

    // 合并所有段落的文本，用分隔符隔开
    const combinedText = segments.map(s => s.filteredText).join('\n\n---\n\n');

    try {
      const result = await translateText(combinedText);
      if (generation !== processingGeneration || !config.enabled || !shouldProcessSite()) {
        result.async?.catch(() => {});
        return;
      }

      // 将翻译结果分配给各个段落
      const allReplacements = [...(result.immediate || [])];

      // 为每个段落应用匹配的翻译结果
      for (const segment of segments) {
        const segmentText = segment.text.toLowerCase();
        const matchingReplacements = allReplacements.filter(r =>
          segmentText.includes(r.original.toLowerCase()) &&
          !whitelistWords.has(r.original.toLowerCase())
        );

        if (matchingReplacements.length > 0) {
          applyReplacements(segment.element, matchingReplacements);
          // 后台预加载词典数据
          prefetchDictionaryData(matchingReplacements);
        }
      }

      // 处理异步结果
      if (result.async) {
        try {
          const asyncReplacements = await result.async;
          if (generation !== processingGeneration || !config.enabled || !shouldProcessSite()) return;
          if (asyncReplacements?.length) {
            for (const segment of segments) {
              const segmentText = segment.text.toLowerCase();
              const alreadyReplaced = new Set();
              segment.element.querySelectorAll('.vocabmeld-translated').forEach(el => {
                const original = el.getAttribute('data-original');
                if (original) alreadyReplaced.add(original.toLowerCase());
              });

              const matchingReplacements = asyncReplacements.filter(r =>
                segmentText.includes(r.original.toLowerCase()) &&
                !whitelistWords.has(r.original.toLowerCase()) &&
                !alreadyReplaced.has(r.original.toLowerCase())
              );

              if (matchingReplacements.length > 0) {
                applyReplacements(segment.element, matchingReplacements);
                // 后台预加载词典数据
                prefetchDictionaryData(matchingReplacements);
              }
            }
          }
        } catch (error) {
          console.error('[VocabMeld] Async translation error:', error);
          segments.forEach(segment => segment.element?.removeAttribute('data-vocabmeld-processed'));
          return;
        }
      }
      segments.forEach(segment => processedFingerprints.add(segment.fingerprint));
    } catch (e) {
      console.error('[VocabMeld] Batch processing error:', e);
    } finally {
      clearLoadingState();
    }
  }

  // 检查元素是否在视口内
  function isInViewport(element, margin = 500) {
    const rect = element.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    return rect.bottom >= -margin && rect.top <= viewportHeight + margin;
  }

  // 将用户输入的站点规则规范化为域名（支持 https://、路径、*.前缀）
  function normalizeSiteRule(rule) {
    return String(rule || '')
      .trim()
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '')
      .replace(/^\*?\./, '');
  }

  // 精确匹配域名或其子域名，避免 x.com 误匹配 netflix.com
  function hostnameMatchesSite(hostname, rule) {
    const domain = normalizeSiteRule(rule);
    if (!domain) return false;
    const host = String(hostname || '').toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }

  // 检查站点是否应该被处理
  function shouldProcessSite() {
    const hostname = window.location.hostname;
    if (config.siteMode === 'all') {
      return !config.excludedSites?.some(rule => hostnameMatchesSite(hostname, rule));
    }
    return !!config.allowedSites?.some(rule => hostnameMatchesSite(hostname, rule));
  }

  // 观察页面中的文本容器
  function observeTextContainers() {
    if (!intersectionObserver) return;
    if (!config?.enabled) return;
    
    // 检查站点规则
    if (!shouldProcessSite()) return;
    
    const containers = findTextContainers(document.body);
    let hasVisibleUnprocessed = false;
    
    for (const container of containers) {
      // 跳过已处理的容器
      if (container.hasAttribute('data-vocabmeld-processed')) {
        continue;
      }
      
      // 检查是否在视口内且未被处理
      if (isInViewport(container)) {
        // 已经在视口内的容器，直接添加到待处理队列
        if (!container.hasAttribute('data-vocabmeld-observing')) {
          pendingContainers.add(container);
          container.setAttribute('data-vocabmeld-observing', 'true');
          hasVisibleUnprocessed = true;
        }
      }
      
      // 观察所有未处理的容器（用于后续滚动）
      intersectionObserver.observe(container);
    }
    
    // 如果有可见但未处理的容器，立即触发处理
    if (hasVisibleUnprocessed && !isProcessing) {
      processPendingContainers();
    }
  }

  async function processPage(viewportOnly = true) {
    if (!config?.enabled) return { processed: 0, disabled: true };

    // 检查站点规则
    if (!shouldProcessSite()) {
      return { processed: 0, excluded: true };
    }
    // 确保缓存已加载
    const generation = processingGeneration;
    await ensureWordCacheLoaded();
    if (generation !== processingGeneration || !config.enabled || !shouldProcessSite()) {
      return { processed: 0, disabled: !config.enabled, excluded: !shouldProcessSite() };
    }
    pageActivated = true;

    // 处理记忆列表中的单词
    const memorizeWords = (config.memorizeList || []).map(w => w.word).filter(w => w && w.trim());
    if (memorizeWords.length > 0) {
      processSpecificWords(memorizeWords).catch(console.error);
    }

    // 使用 IntersectionObserver 懒加载
    observeTextContainers();

    return { processed: 0, lazy: true };
  }

  // ============ UI 组件 ============
  function createTooltip() {
    if (tooltip) return;
    
    tooltip = document.createElement('div');
    tooltip.className = 'vocabmeld-tooltip';
    tooltip.setAttribute('data-theme', config?.theme || 'dark');
    tooltip.style.display = 'none';
    document.body.appendChild(tooltip);
  }

  // 词典缓存
  const dictCache = new Map();
  const DICT_CACHE_STORAGE_KEY = 'vocabmeld_dict_cache';
  const DICT_CACHE_MAX_SIZE = 500;
  let persistentDictCache = null;
  let dictCacheInitPromise = null;
  let dictPersistTimer = null;

  // 初始化持久化词典缓存
  async function ensureDictCacheLoaded() {
    if (persistentDictCache) return;
    if (dictCacheInitPromise) return dictCacheInitPromise;
    
    dictCacheInitPromise = new Promise((resolve) => {
      chrome.storage.local.get(DICT_CACHE_STORAGE_KEY, (result) => {
        const raw = result?.[DICT_CACHE_STORAGE_KEY];
        persistentDictCache = new Map();
        
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (item?.key) {
              persistentDictCache.set(item.key, item.value ?? null);
            }
          }
        }
        
        // 限制大小
        while (persistentDictCache.size > DICT_CACHE_MAX_SIZE) {
          const firstKey = persistentDictCache.keys().next().value;
          persistentDictCache.delete(firstKey);
        }
        
        resolve();
      });
    });
    
    return dictCacheInitPromise;
  }

  // 延迟保存持久化缓存
  function scheduleDictCachePersist() {
    if (dictPersistTimer) clearTimeout(dictPersistTimer);
    dictPersistTimer = setTimeout(() => {
      dictPersistTimer = null;
      if (!persistentDictCache) return;
      
      const data = [];
      for (const [key, value] of persistentDictCache) {
        data.push({ key, value });
      }
      chrome.storage.local.set({ [DICT_CACHE_STORAGE_KEY]: data });
    }, 500);
  }

  // 获取持久化缓存
  async function getDictCacheValue(cacheKey) {
    await ensureDictCacheLoaded();
    if (!persistentDictCache?.has(cacheKey)) return undefined;
    
    const value = persistentDictCache.get(cacheKey);
    // LRU: 移动到末尾
    persistentDictCache.delete(cacheKey);
    persistentDictCache.set(cacheKey, value);
    return value;
  }

  // 设置持久化缓存
  async function setDictCacheValue(cacheKey, value) {
    await ensureDictCacheLoaded();
    if (!persistentDictCache) persistentDictCache = new Map();
    
    if (persistentDictCache.has(cacheKey)) persistentDictCache.delete(cacheKey);
    while (persistentDictCache.size >= DICT_CACHE_MAX_SIZE) {
      const firstKey = persistentDictCache.keys().next().value;
      persistentDictCache.delete(firstKey);
    }
    persistentDictCache.set(cacheKey, value ?? null);
    scheduleDictCachePersist();
  }

  // 从有道词典获取中英释义
  async function fetchYoudaoData(word) {
    try {
      const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(word)}&doctype=json`;
      
      // 通过 background script 代理请求（避免 CORS）
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchProxy', url }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!res?.success) {
            reject(new Error(res?.error || 'Fetch failed'));
          } else {
            resolve(res.data);
          }
        });
      });
      
      const ecData = response.ec?.word?.[0];
      if (!ecData) return null;
      
      // 提取音标
      const phonetic = ecData.usphone ? `/${ecData.usphone}/` : (ecData.ukphone ? `/${ecData.ukphone}/` : '');
      
      // 提取释义
      const meanings = [];
      const trs = ecData.trs || [];
      
      for (const tr of trs.slice(0, 4)) {
        const defText = tr.tr?.[0]?.l?.i?.[0] || '';
        if (defText) {
          // 解析词性和释义（格式如 "n. 度，度数"）
          const match = defText.match(/^([a-z]+\.)\s*(.+)$/i);
          if (match) {
            const pos = match[1];
            const def = match[2];
            // 合并相同词性
            const existing = meanings.find(m => m.partOfSpeech === pos);
            if (existing) {
              if (existing.definitions.length < 4) {
                existing.definitions.push(def);
              }
            } else {
              meanings.push({ partOfSpeech: pos, definitions: [def] });
            }
          } else {
            meanings.push({ partOfSpeech: '', definitions: [defText] });
          }
        }
      }
      
      if (meanings.length === 0) return null;
      
      return { word, phonetic, meanings };
    } catch (e) {
      console.error('[VocabMeld] Youdao fetch error:', e);
      return null;
    }
  }

  // 从 Wiktionary 获取英英释义
  async function fetchWiktionaryData(word) {
    try {
      const url = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(word)}&format=json&prop=text&origin=*`;
      
      // 通过 background script 代理请求（与中英词典保持一致）
      const data = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchProxy', url }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!res?.success) {
            reject(new Error(res?.error || 'Fetch failed'));
          } else {
            resolve(res.data);
          }
        });
      });
      
      if (data.error || !data.parse?.text?.['*']) return null;
      
      const htmlString = data.parse.text['*'];
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlString, 'text/html');
      const contentRoot = doc.querySelector('.mw-parser-output') || doc.body;
      
      // 找到 English 语言部分的范围（h2 id="English" 到下一个 h2）
      const allH2 = contentRoot.querySelectorAll('h2');
      let englishStart = null;
      let englishEnd = null;
      
      for (let i = 0; i < allH2.length; i++) {
        const h2 = allH2[i];
        if (h2.id === 'English' || h2.textContent.includes('English')) {
          englishStart = h2.parentNode?.classList?.contains('mw-heading') ? h2.parentNode : h2;
          // 下一个 h2 就是 English 部分的结束
          if (i + 1 < allH2.length) {
            const nextH2 = allH2[i + 1];
            englishEnd = nextH2.parentNode?.classList?.contains('mw-heading') ? nextH2.parentNode : nextH2;
          }
          break;
        }
      }
      
      if (!englishStart) return null;
      
      const phoneticEl = contentRoot.querySelector('.IPA');
      const phonetic = phoneticEl?.textContent?.trim() || '';
      
      const validPOS = ['Noun', 'Verb', 'Adjective', 'Adverb', 'Interjection', 'Pronoun', 'Preposition', 'Conjunction'];
      const meaningsMap = new Map();
      const headers = contentRoot.querySelectorAll('h3, h4');
      
      for (const header of headers) {
        // 检查 header 是否在 English 部分内
        const headerNode = header.parentNode?.classList?.contains('mw-heading') ? header.parentNode : header;
        
        // 比较 DOM 位置：header 必须在 englishStart 之后
        if (englishStart.compareDocumentPosition(headerNode) & Node.DOCUMENT_POSITION_PRECEDING) {
          continue; // header 在 englishStart 之前，跳过
        }
        // 如果有 englishEnd，header 必须在 englishEnd 之前
        if (englishEnd && (englishEnd.compareDocumentPosition(headerNode) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          continue; // header 在 englishEnd 之后，跳过
        }
        
        const headerText = header.textContent.replace(/\[.*?\]/g, '').trim();
        const matchedPOS = validPOS.find(pos => headerText.includes(pos));
        if (!matchedPOS) continue;
        
        let currentNode = header.parentNode?.classList?.contains('mw-heading') 
          ? header.parentNode : header;
        let definitionList = null;
        
        while (currentNode?.nextElementSibling) {
          currentNode = currentNode.nextElementSibling;
          if (currentNode.tagName === 'OL') {
            definitionList = currentNode;
            break;
          }
          if (['H2', 'H3', 'H4'].includes(currentNode.tagName)) break;
        }
        
        if (definitionList) {
          const listItems = definitionList.querySelectorAll(':scope > li');
          for (const li of Array.from(listItems).slice(0, 3)) {
            const cloneLi = li.cloneNode(true);
            cloneLi.querySelectorAll('.h-usage-example, .e-example, ul, dl, .reference, .citation').forEach(el => el.remove());
            const defText = cloneLi.textContent.replace(/<[^>]*>/g, '').trim().slice(0, 200);
            if (defText) {
              if (!meaningsMap.has(matchedPOS)) {
                meaningsMap.set(matchedPOS, []);
              }
              const defs = meaningsMap.get(matchedPOS);
              if (defs.length < 4) defs.push(defText);
            }
          }
        }
      }
      
      const meanings = [];
      for (const [pos, defs] of meaningsMap) {
        if (meanings.length >= 4) break;
        if (defs.length > 0) meanings.push({ partOfSpeech: pos, definitions: defs });
      }
      
      if (meanings.length === 0) return null;
      return { word, phonetic, meanings };
    } catch (e) {
      console.error('[VocabMeld] Wiktionary fetch error:', e);
      return null;
    }
  }

  // 获取词典数据（根据配置选择 API）
  async function fetchDictionaryData(word, lang = null) {
    const dictionaryType = config.dictionaryType || 'en-en';
    const cacheKey = `${word.toLowerCase()}_${dictionaryType}`;
    
    // 1. 检查内存缓存
    if (dictCache.has(cacheKey)) {
      return dictCache.get(cacheKey);
    }
    
    // 2. 检查持久化缓存
    const persistedValue = await getDictCacheValue(cacheKey);
    if (persistedValue !== undefined) {
      dictCache.set(cacheKey, persistedValue);
      return persistedValue;
    }

    try {
      let result = null;
      
      if (dictionaryType === 'zh-en') {
        // 中英释义：使用有道词典
        result = await fetchYoudaoData(word);
      } else {
        // 英英释义：使用 Wiktionary
        result = await fetchWiktionaryData(word);
      }
      
      dictCache.set(cacheKey, result);
      await setDictCacheValue(cacheKey, result);
      return result;
    } catch (e) {
      // 临时失败（网络抖动、接口限流）不能写进持久缓存，否则之后永远查不到这个词
      console.error('[VocabMeld] Dictionary fetch error:', e);
      return null;
    }
  }

  // 词卡实际要查询的词典词：优先目标语言，词典以英文为主时回退到英文原文
  function getDictionaryWord(original, translation) {
    const targetLang = config.targetLanguage || 'en';
    if (matchesLanguage(detectLanguage(original), targetLang)) return original;
    if (matchesLanguage(detectLanguage(translation), targetLang)) return translation;
    return detectLanguage(original) === 'en' ? original : null;
  }

  // 预加载词典数据（替换完成后后台调用），与词卡的查询词保持一致
  function prefetchDictionaryData(replacements) {
    const dictionaryType = config.dictionaryType || 'en-en';
    const queued = new Set();

    for (const item of replacements) {
      const word = getDictionaryWord(item.original, item.translation);
      if (!word) continue;

      const cacheKey = `${word.toLowerCase()}_${dictionaryType}`;
      if (queued.has(cacheKey) || dictCache.has(cacheKey)) continue;
      queued.add(cacheKey);

      // 后台静默加载，不阻塞
      fetchDictionaryData(word).catch(() => {});
    }
  }

  // 更新tooltip的词典内容
  function updateTooltipDictionary(dictData) {
    if (!tooltip || !dictData) return;
    
    const dictContainer = tooltip.querySelector('.vocabmeld-tooltip-dict');
    if (!dictContainer) return;

    // 词典内容来自第三方接口，必须以纯文本渲染，避免注入宿主页面
    const fragment = document.createDocumentFragment();
    for (const meaning of dictData.meanings || []) {
      const entry = document.createElement('div');
      entry.className = 'vocabmeld-dict-entry';
      if (meaning.partOfSpeech) {
        const pos = document.createElement('span');
        pos.className = 'vocabmeld-dict-pos';
        pos.textContent = meaning.partOfSpeech;
        entry.appendChild(pos);
      }
      const list = document.createElement('ul');
      list.className = 'vocabmeld-dict-defs';
      for (const def of meaning.definitions || []) {
        const item = document.createElement('li');
        item.textContent = def;
        list.appendChild(item);
      }
      entry.appendChild(list);
      fragment.appendChild(entry);
    }

    if (fragment.childNodes.length > 0) {
      dictContainer.replaceChildren(fragment);
    } else {
      dictContainer.innerHTML = '<div class="vocabmeld-dict-empty">暂无词典数据</div>';
    }
  }

  function getTooltipPosition(elementRect, tooltipRect, viewportWidth, viewportHeight) {
    const margin = 8;
    const left = Math.min(
      Math.max(elementRect.left, margin),
      Math.max(margin, viewportWidth - tooltipRect.width - margin)
    );
    let top = elementRect.bottom + margin;
    if (top + tooltipRect.height > viewportHeight - margin) {
      top = elementRect.top - tooltipRect.height - margin;
    }
    top = Math.max(margin, Math.min(top, viewportHeight - tooltipRect.height - margin));
    return { left, top };
  }

  function showTooltip(element) {
    if (!tooltip || !element.classList?.contains('vocabmeld-translated')) return;
    
    // 如果是同一个元素且 tooltip 已显示，不重新计算位置
    if (currentTooltipElement === element && tooltip.style.display === 'block') {
      return;
    }
    currentTooltipElement = element;

    const original = element.getAttribute('data-original');
    const translation = element.getAttribute('data-translation');
    const phonetic = element.getAttribute('data-phonetic');
    const difficulty = element.getAttribute('data-difficulty');
    
    // 检查是否已在记忆列表中
    const memorizeWord = getMemorizeWord(original, translation);
    const isInMemorizeList = (config.memorizeList || []).some(w =>
      w.word.toLowerCase() === memorizeWord.toLowerCase()
    );
    
    // 判断需要查询词典的单词（目标语言）
    const dictWord = getDictionaryWord(original, translation);

    tooltip.innerHTML = `
      <div class="vocabmeld-tooltip-header">
        <span class="vocabmeld-tooltip-word"></span>
        <span class="vocabmeld-tooltip-badge"></span>
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-memorize">
          <svg viewBox="0 0 24 24" width="16" height="16">
            ${isInMemorizeList 
              ? '<path fill="currentColor" d="M12,21.35L10.55,20.03C5.4,15.36 2,12.27 2,8.5C2,5.41 4.42,3 7.5,3C9.24,3 10.91,3.81 12,5.08C13.09,3.81 14.76,3 16.5,3C19.58,3 22,5.41 22,8.5C22,12.27 18.6,15.36 13.45,20.03L12,21.35Z"/>'
              : '<path fill="currentColor" d="M12.1,18.55L12,18.65L11.89,18.55C7.14,14.24 4,11.39 4,8.5C4,6.5 5.5,5 7.5,5C9.04,5 10.54,6 11.07,7.36H12.93C13.46,6 14.96,5 16.5,5C18.5,5 20,6.5 20,8.5C20,11.39 16.86,14.24 12.1,18.55M16.5,3C14.76,3 13.09,3.81 12,5.08C10.91,3.81 9.24,3 7.5,3C4.42,3 2,5.41 2,8.5C2,12.27 5.4,15.36 10.55,20.03L12,21.35L13.45,20.03C18.6,15.36 22,12.27 22,8.5C22,5.41 19.58,3 16.5,3Z"/>'
            }
          </svg>
        </button>
      </div>
      <button type="button" class="vocabmeld-tooltip-phonetic vocabmeld-btn-speak" title="点击发音">
        <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
          <path fill="currentColor" d="M14,3.23V5.29C16.89,6.15 19,8.83 19,12C19,15.17 16.89,17.84 14,18.7V20.77C18,19.86 21,16.28 21,12C21,7.72 18,4.14 14,3.23M16.5,12C16.5,10.23 15.5,8.71 14,7.97V16C15.5,15.29 16.5,13.76 16.5,12M3,9V15H7L12,20V4L7,9H3Z"/>
        </svg>
        <span></span>
      </button>
      <div class="vocabmeld-tooltip-original"></div>
      <div class="vocabmeld-tooltip-dict"></div>
      <div class="vocabmeld-tooltip-actions">
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-learned" title="标记已学会">
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path fill="currentColor" d="M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z"/>
          </svg>
        </button>
        <button class="vocabmeld-tooltip-btn vocabmeld-btn-retranslate" title="根据上下文重新翻译">
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path fill="currentColor" d="M17.65,6.35C16.2,4.9 14.21,4 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20C15.73,20 18.84,17.45 19.73,14H17.65C16.83,16.33 14.61,18 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6C13.66,6 15.14,6.69 16.22,7.78L13,11H20V4L17.65,6.35Z"/>
          </svg>
        </button>
      </div>
    `;

    tooltip.style.display = 'block';
    const tooltipWord = tooltip.querySelector('.vocabmeld-tooltip-word');
    const tooltipBadge = tooltip.querySelector('.vocabmeld-tooltip-badge');
    const memorizeButton = tooltip.querySelector('.vocabmeld-btn-memorize');
    const phoneticElement = tooltip.querySelector('.vocabmeld-tooltip-phonetic');
    const phoneticText = phoneticElement.querySelector('span');
    const learnedButton = tooltip.querySelector('.vocabmeld-btn-learned');
    const retranslateButton = tooltip.querySelector('.vocabmeld-btn-retranslate');

    tooltipWord.textContent = translation;
    tooltipBadge.textContent = difficulty;
    tooltipBadge.setAttribute('data-difficulty', difficulty);
    memorizeButton.classList.toggle('active', isInMemorizeList);
    memorizeButton.title = isInMemorizeList ? '已在记忆列表' : '添加到记忆列表';
    memorizeButton.setAttribute('data-original', original);
    memorizeButton.setAttribute('data-translation', translation);
    phoneticText.textContent = phonetic;
    phoneticElement.hidden = !phonetic || !config.showPhonetic;
    phoneticElement.setAttribute('data-original', original);
    phoneticElement.setAttribute('data-translation', translation);
    tooltip.querySelector('.vocabmeld-tooltip-original').textContent = `原文: ${original}`;
    learnedButton.setAttribute('data-original', original);
    learnedButton.setAttribute('data-translation', translation);
    learnedButton.setAttribute('data-difficulty', difficulty);
    retranslateButton.setAttribute('data-original', original);

    const positionTooltip = () => {
      const position = getTooltipPosition(element.getBoundingClientRect(), tooltip.getBoundingClientRect(), window.innerWidth, window.innerHeight);
      tooltip.style.left = `${position.left}px`;
      tooltip.style.top = `${position.top}px`;
    };
    
    // 显示词典数据（优先从缓存获取）
    const dictionaryType = config.dictionaryType || 'en-en';
    const dictContainer = tooltip.querySelector('.vocabmeld-tooltip-dict');
    if (dictContainer) {
      if (dictWord) {
        const cacheKey = `${dictWord.toLowerCase()}_${dictionaryType}`;
        const cachedData = dictCache.get(cacheKey);
        if (cachedData) {
          // 缓存命中，直接显示
          updateTooltipDictionary(cachedData);
        } else {
          // 缓存未命中，显示加载中并异步获取
          dictContainer.innerHTML = '<div class="vocabmeld-dict-loading">加载词典...</div>';
          fetchDictionaryData(dictWord).then(dictData => {
            if (tooltip.style.display !== 'none' && currentTooltipElement === element) {
              if (dictData) {
                updateTooltipDictionary(dictData);
              } else {
                dictContainer.innerHTML = '<div class="vocabmeld-dict-empty">暂无词典数据</div>';
              }
              positionTooltip();
            }
          });
        }
      } else {
        // 非英文单词
        dictContainer.innerHTML = '<div class="vocabmeld-dict-empty">暂无词典数据</div>';
      }
    }
    positionTooltip();
  }

  function hideTooltip(immediate = false) {
    if (immediate) {
      clearTimeout(tooltipHideTimeout);
      if (tooltip) tooltip.style.display = 'none';
      currentTooltipElement = null;
    } else {
      // 延迟隐藏，给用户时间移动到 tooltip 上
      tooltipHideTimeout = setTimeout(() => {
        if (tooltip) tooltip.style.display = 'none';
        currentTooltipElement = null;
      }, 200);
    }
  }
  
  function cancelHideTooltip() {
    clearTimeout(tooltipHideTimeout);
  }

  // 复用同一个 toast，避免连续提示时多个 toast 叠在同一位置
  let toastElement = null;
  let toastHideTimer = null;
  let toastRemoveTimer = null;

  function showToast(message) {
    clearTimeout(toastHideTimer);
    clearTimeout(toastRemoveTimer);
    if (!toastElement || !toastElement.isConnected) {
      toastElement = document.createElement('div');
      toastElement.className = 'vocabmeld-toast';
      toastElement.setAttribute('role', 'status');
      document.body.appendChild(toastElement);
    }
    const toast = toastElement;
    toast.textContent = message;
    requestAnimationFrame(() => toast.classList.add('vocabmeld-toast-show'));
    toastHideTimer = setTimeout(() => {
      toast.classList.remove('vocabmeld-toast-show');
      toastRemoveTimer = setTimeout(() => {
        toast.remove();
        if (toastElement === toast) toastElement = null;
      }, 300);
    }, 2000);
  }

  function createSelectionPopup() {
    if (selectionPopup) return;
    
    selectionPopup = document.createElement('div');
    selectionPopup.className = 'vocabmeld-selection-popup';
    selectionPopup.setAttribute('data-theme', config?.theme || 'dark');
    selectionPopup.style.display = 'none';
    selectionPopup.innerHTML = '<button class="vocabmeld-add-memorize">添加到需记忆</button>';
    document.body.appendChild(selectionPopup);

    selectionPopup.querySelector('button').addEventListener('click', async () => {
      const selection = window.getSelection();
      const text = selection.toString().trim();
      if (text && text.length < 50) {
        translateAndAddToMemorize(text);
      }
      selectionPopup.style.display = 'none';
    });
  }

  // ============ 事件处理 ============
  function setupEventListeners() {
    // 悬停显示提示 - 使用捕获模式确保能捕获到事件
    document.addEventListener('mouseover', (e) => {
      const target = e.target.closest('.vocabmeld-translated');
      const tooltipTarget = e.target.closest('.vocabmeld-tooltip');

      if (target) {
        cancelHideTooltip();
        showTooltip(target);
      } else if (tooltipTarget) {
        // 鼠标移入 tooltip 时取消隐藏
        cancelHideTooltip();
      }
    }, true); // 使用捕获模式

    document.addEventListener('mouseout', (e) => {
      const target = e.target.closest('.vocabmeld-translated');
      const tooltipTarget = e.target.closest('.vocabmeld-tooltip');
      const relatedTarget = e.relatedTarget;

      // 从翻译元素移出时，延迟隐藏
      if (target &&
          !relatedTarget?.closest('.vocabmeld-translated') &&
          !relatedTarget?.closest('.vocabmeld-tooltip')) {
        hideTooltip();
      }

      // 从 tooltip 移出时，延迟隐藏
      if (tooltipTarget &&
          !relatedTarget?.closest('.vocabmeld-tooltip') &&
          !relatedTarget?.closest('.vocabmeld-translated')) {
        hideTooltip();
      }
    }, true); // 使用捕获模式

    // 键盘聚焦时同样打开词卡，移开焦点后收起
    document.addEventListener('focusin', (e) => {
      const target = e.target?.closest?.('.vocabmeld-translated');
      if (target) {
        cancelHideTooltip();
        showTooltip(target);
      }
    }, true);

    document.addEventListener('focusout', (e) => {
      const target = e.target?.closest?.('.vocabmeld-translated') || e.target?.closest?.('.vocabmeld-tooltip');
      const relatedTarget = e.relatedTarget;
      if (!target) return;
      if (relatedTarget?.closest?.('.vocabmeld-translated') || relatedTarget?.closest?.('.vocabmeld-tooltip')) return;
      hideTooltip();
    }, true);

    // 词卡挂在 body 末尾，Tab 顺序上永远排在页面内容之后；回车/空格把焦点送进词卡
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target?.closest?.('.vocabmeld-translated');
      if (!target || !tooltip) return;
      // 词卡嵌在链接或按钮里时，保留宿主页面自己的激活行为
      if (target.closest('a[href], button, input, select, textarea, [contenteditable="true"]')) return;

      const firstButton = tooltip.querySelector('.vocabmeld-tooltip-btn:not([hidden]), .vocabmeld-btn-speak:not([hidden])');
      if (!firstButton) return;
      e.preventDefault();
      cancelHideTooltip();
      showTooltip(target);
      firstButton.focus();
    }, true);

    // tooltip 按钮点击事件
    document.addEventListener('click', async (e) => {
      // 发音按钮
      const speakBtn = e.target.closest('.vocabmeld-btn-speak');
      if (speakBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = speakBtn.getAttribute('data-original');
        const translation = speakBtn.getAttribute('data-translation');
        
        // 检测 original 是否是目标语言
        const isOriginalTargetLang = matchesLanguage(detectLanguage(original), config.targetLanguage);
        const word = isOriginalTargetLang ? original : translation;
        const lang = SPEECH_LOCALES[config.targetLanguage] || 'en-US';
        
        speakWithFallback(word, lang);
        return;
      }
      
      // 收藏/记忆按钮
      const memorizeBtn = e.target.closest('.vocabmeld-btn-memorize');
      if (memorizeBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = memorizeBtn.getAttribute('data-original');
        const translation = memorizeBtn.getAttribute('data-translation');
        const isActive = memorizeBtn.classList.contains('active');
        const wordToAdd = getMemorizeWord(original, translation);

        if (memorizeBtn.disabled) return;
        memorizeBtn.disabled = true;
        try {
          if (isActive) await removeFromMemorizeList(wordToAdd);
          else await addToMemorizeList(wordToAdd);
        } catch (error) {
          console.error('[VocabMeld] Failed to update memorize list:', error);
          showToast('保存记忆词失败，请重试');
          return;
        } finally {
          memorizeBtn.disabled = false;
        }

        if (!isActive) {
          memorizeBtn.classList.add('active');
          memorizeBtn.title = '已在记忆列表';
          // 更新图标为实心
          memorizeBtn.innerHTML = `
            <svg viewBox="0 0 24 24" width="16" height="16">
              <path fill="currentColor" d="M12,21.35L10.55,20.03C5.4,15.36 2,12.27 2,8.5C2,5.41 4.42,3 7.5,3C9.24,3 10.91,3.81 12,5.08C13.09,3.81 14.76,3 16.5,3C19.58,3 22,5.41 22,8.5C22,12.27 18.6,15.36 13.45,20.03L12,21.35Z"/>
            </svg>
          `;
        } else {
          memorizeBtn.classList.remove('active');
          memorizeBtn.title = '添加到记忆';
          // 更新图标为镂空
          memorizeBtn.innerHTML = `
            <svg viewBox="0 0 24 24" width="16" height="16">
              <path fill="currentColor" d="M12.1,18.55L12,18.65L11.89,18.55C7.14,14.24 4,11.39 4,8.5C4,6.5 5.5,5 7.5,5C9.04,5 10.54,6 11.07,7.36H12.93C13.46,6 14.96,5 16.5,5C18.5,5 20,6.5 20,8.5C20,11.39 16.86,14.24 12.1,18.55M16.5,3C14.76,3 13.09,3.81 12,5.08C10.91,3.81 9.24,3 7.5,3C4.42,3 2,5.41 2,8.5C2,12.27 5.4,15.36 10.55,20.03L12,21.35L13.45,20.03C18.6,15.36 22,12.27 22,8.5C22,5.41 19.58,3 16.5,3Z"/>
            </svg>
          `;
        }
        return;
      }
      
      // 已学会按钮
      const learnedBtn = e.target.closest('.vocabmeld-btn-learned');
      if (learnedBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = learnedBtn.getAttribute('data-original');
        const translation = learnedBtn.getAttribute('data-translation');
        const difficulty = learnedBtn.getAttribute('data-difficulty') || 'B1';
        if (learnedBtn.disabled) return;
        learnedBtn.disabled = true;
        try {
          await addToWhitelist(original, translation, difficulty);
        } catch (error) {
          console.error('[VocabMeld] Failed to save learned word:', error);
          showToast('保存已学会词汇失败，请重试');
          return;
        } finally {
          learnedBtn.disabled = false;
        }
        restoreAllSameWord(original);
        hideTooltip();
        showToast(`"${original}" 已标记为已学会`);
        return;
      }
      
      // 重新翻译按钮
      const retranslateBtn = e.target.closest('.vocabmeld-btn-retranslate');
      if (retranslateBtn) {
        e.preventDefault();
        e.stopPropagation();
        const original = retranslateBtn.getAttribute('data-original');
        retranslateWithContext(original);
        return;
      }
    });

    // 选择文本显示添加按钮
    document.addEventListener('mouseup', (e) => {
      if (e.target.closest('.vocabmeld-selection-popup')) return;
      
      // 如果关闭了选中添加功能，直接隐藏弹窗
      if (!config?.showAddMemorize) {
        if (selectionPopup) selectionPopup.style.display = 'none';
        return;
      }
      
      setTimeout(() => {
        const selection = window.getSelection();
        const text = selection.toString().trim();
        
        if (text && text.length > 1 && text.length < 50 && !e.target.closest('.vocabmeld-translated')) {
          const range = selection.getRangeAt(0);
          const rect = range.getBoundingClientRect();
          
          selectionPopup.style.left = rect.left + window.scrollX + 'px';
          selectionPopup.style.top = rect.bottom + window.scrollY + 5 + 'px';
          selectionPopup.style.display = 'block';
        } else {
          selectionPopup.style.display = 'none';
        }
      }, 10);
    });

    // 滚动处理（懒加载）- 使用 IntersectionObserver 时，滚动时重新观察新容器
    const handleScroll = debounce(() => {
      if (config?.autoProcess && config?.enabled) {
        observeTextContainers();
      }
    }, 300);
    window.addEventListener('scroll', handleScroll, { passive: true });

    // 监听 DOM 变化，观察新增的文本容器（忽略插件自身产生的变化，避免替换后反复全页扫描）
    const OWN_UI_SELECTOR = '.vocabmeld-tooltip, .vocabmeld-selection-popup, .vocabmeld-toast';
    const isOwnElement = node => Array.from(node.classList || []).some(cls => cls.startsWith('vocabmeld-'));
    const isOwnAddedNode = (node) => {
      if (node.nodeType === Node.ELEMENT_NODE) return isOwnElement(node);
      if (node.nodeType === Node.TEXT_NODE) {
        // 替换单词时 Range.insertNode 拆分出的文本节点紧邻替换元素
        return !!(node.previousSibling?.classList?.contains('vocabmeld-translated') ||
          node.nextSibling?.classList?.contains('vocabmeld-translated'));
      }
      return true;
    };
    const handleDomMutation = debounce(() => {
      if (config?.autoProcess && config?.enabled) {
        observeTextContainers();
      }
    }, 500, 2000);
    const mutationObserver = new MutationObserver((mutations) => {
      const hasPageChange = mutations.some(mutation =>
        mutation.addedNodes.length > 0 &&
        !mutation.target.closest?.(OWN_UI_SELECTOR) &&
        Array.from(mutation.addedNodes).some(node => !isOwnAddedNode(node))
      );
      if (hasPageChange) handleDomMutation();
    });
    
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true
    });

    // 页面隐藏时立即写入尚未保存的统计数据
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && statsFlushTimer) {
        clearTimeout(statsFlushTimer);
        flushStats();
      }
    });

    // 监听配置变化
    const STATS_KEYS = new Set(['totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses']);
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        handleLocalStorageChange(changes);
        return;
      }
      if (areaName !== 'sync') return;
      // 统计数据频繁写入，不需要重新加载配置
      if (Object.keys(changes).every(key => STATS_KEYS.has(key))) return;

      const wasSiteAllowed = config ? shouldProcessSite() : true;
      if (changes.enabled?.newValue === false || changes.siteMode || changes.excludedSites || changes.allowedSites) {
        processingGeneration++;
      }
      loadConfig().then(() => {
        if (changes.enabled?.newValue === false) {
          restoreAll();
          return;
        }
        // 主题变化时更新 UI
        if (changes.theme) {
          updateUITheme();
        }
        const isSiteAllowed = shouldProcessSite();
        if (changes.siteMode || changes.excludedSites || changes.allowedSites) {
          if (wasSiteAllowed && !isSiteAllowed) {
            restoreAll();
            return;
          }
        }
        // 难度、强度、样式或处理模式变化时，需要重新处理页面
        if (changes.difficultyRange || changes.difficultyLevel || changes.intensity || changes.translationStyle || changes.processMode) {
          const wasActivated = pageActivated;
          restoreAll(); // 先恢复页面（会清除 processedFingerprints）
          if (config.enabled && (config.autoProcess || wasActivated)) {
            processPage(); // 重新处理
          }
          return;
        }
        const becameEnabled = changes.enabled?.newValue === true && changes.enabled?.oldValue === false;
        const becameAllowed = !wasSiteAllowed && isSiteAllowed;
        if ((becameEnabled || becameAllowed) && config.enabled && config.autoProcess) {
          processPage();
        }
      });
    });

    // 词汇列表和缓存存储在 local 中，需要单独同步（其他标签页、设置页的修改）
    function handleLocalStorageChange(changes) {
      if (!config) return;
      if (changes.vocabmeld_word_cache) {
        syncWordCacheFromStorage(changes.vocabmeld_word_cache.newValue);
      }
      if (changes.learnedWords) {
        const previous = new Set((config.learnedWords || []).map(w => w.original?.toLowerCase()));
        config.learnedWords = changes.learnedWords.newValue || [];
        config.learnedWords
          .filter(w => w.original && !previous.has(w.original.toLowerCase()))
          .forEach(w => restoreAllSameWord(w.original));
      }
      if (changes.memorizeList) {
        // 与当前内存状态比较：本标签页添加的单词已处理过，只处理其他页面新增的单词
        const known = new Set((config.memorizeList || []).map(w => w.word?.toLowerCase()));
        config.memorizeList = changes.memorizeList.newValue || [];
        const newWords = config.memorizeList
          .map(w => w.word)
          .filter(word => word && !known.has(word.toLowerCase()) && !pendingMemorizeWords.has(word.toLowerCase()));
        if (newWords.length > 0 && config.enabled && shouldProcessSite()) {
          processSpecificWords(newWords).catch(console.error);
        }
      }
    }

    // 监听来自 popup 或 background 的消息
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.action === 'processPage') {
        processPage().then(sendResponse);
        return true;
      }
      if (message.action === 'restorePage') {
        restoreAll();
        sendResponse({ success: true });
      }
      if (message.action === 'processSpecificWords') {
        const words = message.words || [];
        if (words.length > 0) {
          processSpecificWords(words).then(count => {
            sendResponse({ success: true, count });
          }).catch(error => {
            console.error('[VocabMeld] Error processing specific words:', error);
            sendResponse({ success: false, error: error.message });
          });
          return true; // 保持消息通道开放以支持异步响应
        } else {
          sendResponse({ success: false, error: 'No words provided' });
        }
      }
      if (message.action === 'translateAndAddToMemorize') {
        const word = message.word;
        if (word) {
          translateAndAddToMemorize(word);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'No word provided' });
        }
      }
      if (message.action === 'getStatus') {
        sendResponse({
          processed: processedFingerprints.size,
          isProcessing,
          enabled: config?.enabled
        });
      }
    });
  }

  // ============ 初始化 ============
  async function init() {
    await loadConfig();
    await ensureWordCacheLoaded();

    
    createTooltip();
    createSelectionPopup();
    
    // 初始化 IntersectionObserver
    setupIntersectionObserver();
    
    setupEventListeners();
    
    // 自动处理 - 使用 IntersectionObserver 懒加载
    if (config.autoProcess && config.enabled && config.apiEndpoint) {
      // 延迟启动，等待页面渲染完成
      setTimeout(() => {
        if (!config.autoProcess || !config.enabled || !shouldProcessSite()) return;
        pageActivated = true;
        // 先处理记忆列表中的单词
        const memorizeWords = (config.memorizeList || []).map(w => w.word).filter(w => w && w.trim());
        if (memorizeWords.length > 0) {
          processSpecificWords(memorizeWords).catch(console.error);
        }
        // 开始观察文本容器
        observeTextContainers();
      }, 500);
    }
    
  }

  // 启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
