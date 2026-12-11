/**
 * VocabMeld Options 脚本 - 自动保存版本
 */

document.addEventListener('DOMContentLoaded', async () => {
  // API 预设配置
  const API_PRESETS = {
    deepseek: { name: 'DeepSeek', endpoint: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat', qpm: 360 },
    openai: { name: 'OpenAI', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini', qpm: 360 },
    gemini: { name: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', model: 'gemini-2.5-flash', qpm: 360 },
    qwen: { name: 'Qwen (通义千问)', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus', qpm: 360 },
    groq: { name: 'Groq', endpoint: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-3.1-8b-instant', qpm: 360 },
    ollama: { name: 'Ollama (本地)', endpoint: 'http://localhost:11434/v1/chat/completions', model: 'qwen2.5:7b', qpm: 0 }
  };

  // 从预设生成默认 API 节点配置
  const DEFAULT_API_ENDPOINTS = Object.entries(API_PRESETS).map(([id, preset], index) => ({
    id,
    name: preset.name,
    endpoint: preset.endpoint,
    apiKey: '',
    model: preset.model,
    qpm: preset.qpm,
    enabled: index === 0 // 第一个默认启用
  }));

  // 生成唯一 ID
  function generateId() {
    return 'ep_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[character]));
  }

  // 当前节点配置状态
  let apiEndpoints = [];
  let editingEndpointId = null;
  let draggedItem = null;
  let endpointModalPointerDownOnOverlay = false;
  let endpointModalPreviousFocus = null;

  const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

  // 备份文件大小上限（本地导入与 WebDAV 恢复共用）
  const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

  function normalizeDifficultyRange(range, fallbackMin = 'B1') {
    const ensureLevel = (level, defaultLevel) => CEFR_LEVELS.includes(level) ? level : defaultLevel;
    const normalizedRange = (range && typeof range === 'object') ? range : {};
    const minLevel = ensureLevel(normalizedRange.min, ensureLevel(fallbackMin, 'B1'));
    const maxLevel = ensureLevel(normalizedRange.max, 'C2');
    let minIndex = CEFR_LEVELS.indexOf(minLevel);
    let maxIndex = CEFR_LEVELS.indexOf(maxLevel);
    if (minIndex < 0) minIndex = 0;
    if (maxIndex < 0) maxIndex = CEFR_LEVELS.length - 1;
    if (maxIndex < minIndex) {
      maxIndex = minIndex;
    }
    return {
      minLevel: CEFR_LEVELS[minIndex],
      maxLevel: CEFR_LEVELS[maxIndex],
      minIndex,
      maxIndex
    };
  }

  // 把基础地址补成完整的 OpenAI 兼容接口地址。
  // 旧版存储里的完整地址保持原样；基础地址（空路径或以版本段结尾）补上 /chat/completions；
  // Gemini 与其他自定义路径不动，避免把代理服务的特殊路径改坏。
  function resolveApiEndpoint(endpoint) {
    const raw = String(endpoint || '').trim();
    if (!raw || /generativelanguage\.googleapis\.com/i.test(raw)) return raw;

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

  // 防抖保存函数
  let saveTimeout;
  function debouncedSave(delay = 500) {
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(saveSettings, delay);
  }

  // DOM 元素
  const elements = {
    // 导航
    navItems: document.querySelectorAll('.nav-item'),
    sections: document.querySelectorAll('.settings-section'),
    optionsContainer: document.querySelector('.options-container'),

    // API 节点列表
    endpointsList: document.getElementById('endpointsList'),
    addEndpointBtn: document.getElementById('addEndpointBtn'),

    // 节点编辑弹窗
    endpointModal: document.getElementById('endpointModal'),
    endpointModalTitle: document.getElementById('endpointModalTitle'),
    endpointForm: document.getElementById('endpointForm'),
    endpointPreset: document.getElementById('endpointPreset'),
    endpointName: document.getElementById('endpointName'),
    endpointUrl: document.getElementById('endpointUrl'),
    endpointUrlHint: document.getElementById('endpointUrlHint'),
    endpointApiKey: document.getElementById('endpointApiKey'),
    toggleEndpointApiKey: document.getElementById('toggleEndpointApiKey'),
    endpointModel: document.getElementById('endpointModel'),
    endpointQpm: document.getElementById('endpointQpm'),
    testEndpointBtn: document.getElementById('testEndpointBtn'),
    testEndpointResult: document.getElementById('testEndpointResult'),
    saveEndpointBtn: document.getElementById('saveEndpointBtn'),
    cancelEndpointBtn: document.getElementById('cancelEndpointBtn'),
    cancelEndpointBtn2: document.getElementById('cancelEndpointBtn2'),
    deleteEndpointBtn: document.getElementById('deleteEndpointBtn'),

    // 学习偏好
    nativeLanguage: document.getElementById('nativeLanguage'),
    targetLanguage: document.getElementById('targetLanguage'),
    difficultyRangeMin: document.getElementById('difficultyMin'),
    difficultyRangeMax: document.getElementById('difficultyMax'),
    difficultyRangeProgress: document.getElementById('difficultyRangeProgress'),
    selectedDifficulty: document.getElementById('selectedDifficulty'),
    difficultyPresetButtons: document.querySelectorAll('.difficulty-preset'),
    intensityRadios: document.querySelectorAll('input[name="intensity"]'),
    processModeRadios: document.querySelectorAll('input[name="processMode"]'),

    // 行为设置
    autoProcess: document.getElementById('autoProcess'),
    showPhonetic: document.getElementById('showPhonetic'),
    dictionaryTypeRadios: document.querySelectorAll('input[name="dictionaryType"]'),
    showAddMemorize: document.getElementById('showAddMemorize'),
    cacheMaxSizeRadios: document.querySelectorAll('input[name="cacheMaxSize"]'),
    translationStyleRadios: document.querySelectorAll('input[name="translationStyle"]'),
    themeRadios: document.querySelectorAll('input[name="theme"]'),
    
    // 主题样式
    colorThemeRadios: document.querySelectorAll('input[name="colorTheme"]'),
    customThemeOption: document.getElementById('customThemeOption'),
    customThemePreview: document.getElementById('customThemePreview'),
    customThemeName: document.getElementById('customThemeName'),
    previewWord: document.getElementById('previewWord'),
    previewTooltip: document.getElementById('previewTooltip'),
    importThemeBtn: document.getElementById('importThemeBtn'),
    exportThemeBtn: document.getElementById('exportThemeBtn'),
    themeEditorSidebar: document.getElementById('themeEditorSidebar'),
    themeEditorPanel: document.getElementById('themeEditorPanel'),
    themeEditorTitle: document.getElementById('themeEditorTitle'),
    themeEditorForm: document.getElementById('themeEditorForm'),
    themeNameInput: document.getElementById('themeNameInput'),
    primaryColor: document.getElementById('primaryColor'),
    underlineColor: document.getElementById('underlineColor'),
    underlineWidth: document.getElementById('underlineWidth'),
    underlineStyle: document.getElementById('underlineStyle'),
    hoverBgColor: document.getElementById('hoverBgColor'),
    wordColorEnabled: document.getElementById('wordColorEnabled'),
    wordColor: document.getElementById('wordColor'),
    originalColorEnabled: document.getElementById('originalColorEnabled'),
    originalColor: document.getElementById('originalColor'),
    tooltipWordColor: document.getElementById('tooltipWordColor'),
    cardBgColor: document.getElementById('cardBgColor'),
    cardBgLightColor: document.getElementById('cardBgLightColor'),
    saveThemeBtn: document.getElementById('saveThemeBtn'),
    ttsVoice: document.getElementById('ttsVoice'),
    ttsRate: document.getElementById('ttsRate'),
    ttsRateValue: document.getElementById('ttsRateValue'),
    testVoiceBtn: document.getElementById('testVoiceBtn'),

    // 站点规则
    siteModeRadios: document.querySelectorAll('input[name="siteMode"]'),
    excludedSitesGroup: document.getElementById('excludedSitesGroup'),
    excludedSitesInput: document.getElementById('excludedSitesInput'),
    allowedSitesGroup: document.getElementById('allowedSitesGroup'),
    allowedSitesInput: document.getElementById('allowedSitesInput'),

    // 词汇管理
    wordTabs: document.querySelectorAll('.word-tab'),
    learnedList: document.getElementById('learnedList'),
    memorizeList: document.getElementById('memorizeList'),
    cachedList: document.getElementById('cachedList'),
    clearLearnedBtn: document.getElementById('clearLearnedBtn'),
    clearMemorizeBtn: document.getElementById('clearMemorizeBtn'),
    clearCacheBtn: document.getElementById('clearCacheBtn'),
    learnedFilters: document.getElementById('learnedFilters'),
    memorizeFilters: document.getElementById('memorizeFilters'),
    cachedFilters: document.getElementById('cachedFilters'),
    learnedSearchInput: document.getElementById('learnedSearchInput'),
    memorizeSearchInput: document.getElementById('memorizeSearchInput'),
    cachedSearchInput: document.getElementById('cachedSearchInput'),
    difficultyFilterBtns: document.querySelectorAll('.difficulty-filter-btn'),

    // 统计
    statTotalWords: document.getElementById('statTotalWords'),
    statTodayWords: document.getElementById('statTodayWords'),
    statLearnedWords: document.getElementById('statLearnedWords'),
    statMemorizeWords: document.getElementById('statMemorizeWords'),
    statCacheSize: document.getElementById('statCacheSize'),
    statHitRate: document.getElementById('statHitRate'),
    cacheProgress: document.getElementById('cacheProgress'),
    resetTodayBtn: document.getElementById('resetTodayBtn'),
    resetAllBtn: document.getElementById('resetAllBtn'),
    
    // 导入导出
    exportDataBtn: document.getElementById('exportDataBtn'),
    importDataBtn: document.getElementById('importDataBtn'),
    importFileInput: document.getElementById('importFileInput'),
    exportSettings: document.getElementById('exportSettings'),
    exportApiKeys: document.getElementById('exportApiKeys'),
    exportWords: document.getElementById('exportWords'),
    exportStats: document.getElementById('exportStats'),
    exportCache: document.getElementById('exportCache'),
    webdavUrl: document.getElementById('webdavUrl'),
    webdavUsername: document.getElementById('webdavUsername'),
    webdavPassword: document.getElementById('webdavPassword'),
    webdavUpload: document.getElementById('webdavUpload'),
    webdavRestore: document.getElementById('webdavRestore')
  };

  // ============ 内置主题配置 ============
  // 内置主题配置 - 与 content.js 保持一致
  const BUILT_IN_THEMES = {
    default: {
      name: '默认紫',
      primary: '#6366f1',
      underline: 'rgba(99,102,241,0.6)',
      hoverBg: 'rgba(99,102,241,0.15)',
      tooltipWord: '#818cf8',
      underlineWidth: '1.5px',
      underlineStyle: 'solid',
      wordColor: '',
      originalColor: ''
    },
    ocean: {
      name: '海洋蓝',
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
      name: '森林绿',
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
      name: '日落橙',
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

  let customTheme = null;

  // 取当前配色：旧版本遗留的 custom 配色仍然有效，其余回落到内置主题
  function getColorTheme(themeId) {
    if (themeId === 'custom' && customTheme) return customTheme;
    return BUILT_IN_THEMES[themeId] || BUILT_IN_THEMES.default;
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

  // 旧版本保存过的自定义配色：只有存储里确实存在时才显示对应卡片
  function syncCustomThemeOption() {
    if (!elements.customThemeOption) return;
    if (!customTheme) {
      elements.customThemeOption.style.display = 'none';
      return;
    }

    elements.customThemeOption.style.display = '';
    if (elements.customThemeName) {
      elements.customThemeName.textContent = customTheme.name || '自定义';
    }
    const preview = elements.customThemePreview;
    if (preview) {
      preview.style.setProperty('--preview-underline', customTheme.underline || customTheme.primary || '');
      preview.style.setProperty('--preview-bg', customTheme.hoverBg || 'rgba(148,163,184,0.15)');
      preview.style.setProperty('--underline-width', customTheme.underlineWidth || '2px');
      preview.style.setProperty('--underline-style', customTheme.underlineStyle || 'solid');
      preview.style.setProperty('--word-color', customTheme.wordColor || '');
      preview.style.setProperty('--original-color', customTheme.originalColor || '');
    }
  }

  // 颜色选择器变化更新显示
  function updateColorValues() {
    if (elements.primaryColor) {
      document.getElementById('primaryColorValue').textContent = elements.primaryColor.value;
    }
    if (elements.underlineColor) {
      document.getElementById('underlineColorValue').textContent = elements.underlineColor.value;
    }
    if (elements.hoverBgColor) {
      document.getElementById('hoverBgColorValue').textContent = elements.hoverBgColor.value;
    }
    if (elements.tooltipWordColor) {
      document.getElementById('tooltipWordColorValue').textContent = elements.tooltipWordColor.value;
    }
    if (elements.cardBgColor) {
      document.getElementById('cardBgColorValue').textContent = elements.cardBgColor.value;
    }
    if (elements.cardBgLightColor) {
      document.getElementById('cardBgLightColorValue').textContent = elements.cardBgLightColor.value;
    }
    if (elements.wordColor) {
      document.getElementById('wordColorValue').textContent = 
        elements.wordColorEnabled?.checked ? elements.wordColor.value : '保持原样';
    }
    if (elements.originalColor) {
      document.getElementById('originalColorValue').textContent = 
        elements.originalColorEnabled?.checked ? elements.originalColor.value : '保持原样';
    }
  }

  // 更新编辑器状态的函数
  function updateThemeEditorState(themeId) {
    const isDefault = themeId === 'default';
    const theme = getColorTheme(themeId);
    
    // 更新标题
    elements.themeEditorTitle.textContent = theme.name || '主题编辑器';
    
    // 填充表单值
    elements.themeNameInput.value = theme.name || '';
    elements.primaryColor.value = theme.primary || '#6366f1';
    elements.underlineColor.value = theme.underline ? rgbaToHex(theme.underline) : '#6366f1';
    elements.underlineWidth.value = theme.underlineWidth || '2px';
    elements.underlineStyle.value = theme.underlineStyle || 'solid';
    elements.hoverBgColor.value = theme.hoverBg ? rgbaToHex(theme.hoverBg) : '#6366f1';
    elements.tooltipWordColor.value = theme.tooltipWord || '#818cf8';
    elements.cardBgColor.value = theme.cardBg || '#1e293b';
    elements.cardBgLightColor.value = theme.cardBgLight || '#ffffff';
    
    // 译文/原文颜色
    const hasWordColor = theme.wordColor && theme.wordColor !== 'inherit';
    const hasOriginalColor = theme.originalColor && theme.originalColor !== 'inherit';
    elements.wordColorEnabled.checked = hasWordColor;
    elements.wordColor.value = hasWordColor ? theme.wordColor : '#000000';
    elements.originalColorEnabled.checked = hasOriginalColor;
    elements.originalColor.value = hasOriginalColor ? theme.originalColor : '#000000';
    
    // 默认紫不可编辑，其他主题可以编辑
    const formInputs = elements.themeEditorForm.querySelectorAll('input, select, button');
    formInputs.forEach(input => {
      if (input.id === 'wordColor') {
        input.disabled = isDefault || !elements.wordColorEnabled.checked;
      } else if (input.id === 'originalColor') {
        input.disabled = isDefault || !elements.originalColorEnabled.checked;
      } else {
        input.disabled = isDefault;
      }
    });
    
    // 添加/移除禁用样式
    elements.themeEditorForm.classList.toggle('disabled', isDefault);
    
    updateColorValues();
  }
  
  // rgba 转 hex 的辅助函数
  function rgbaToHex(rgba) {
    if (!rgba || rgba.startsWith('#')) return rgba;
    const match = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (match) {
      const r = parseInt(match[1]).toString(16).padStart(2, '0');
      const g = parseInt(match[2]).toString(16).padStart(2, '0');
      const b = parseInt(match[3]).toString(16).padStart(2, '0');
      return `#${r}${g}${b}`;
    }
    return rgba;
  }

  // 更新预览颜色和页面主色调
  function updatePreviewColors(theme) {
    const root = document.documentElement;
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    const primary = typeof theme?.primary === 'string' && theme.primary ? theme.primary : BUILT_IN_THEMES.default.primary;
    const tooltipWord = typeof theme?.tooltipWord === 'string' && theme.tooltipWord ? theme.tooltipWord : primary;
    
    // 更新预览相关的 CSS 变量
    root.style.setProperty('--preview-primary', primary);
    root.style.setProperty('--preview-underline', theme?.underline || primary);
    root.style.setProperty('--preview-bg', theme?.hoverBg || 'rgba(148,163,184,0.15)');
    root.style.setProperty('--preview-underline-width', theme?.underlineWidth || '2px');
    root.style.setProperty('--preview-underline-style', theme?.underlineStyle || 'solid');
    
    // 计算渐变的第二个颜色（稍微偏紫/深一点）
    const secondColor = getGradientEndColor(primary);
    
    // 亮色主题下使用 primary 颜色，暗色主题下使用 tooltipWord（浅色版本）
    if (currentTheme === 'light') {
      root.style.setProperty('--preview-tooltip-word', primary);
    } else {
      root.style.setProperty('--preview-tooltip-word', tooltipWord);
    }
    
    // 更新预览卡片背景色（如果有自定义设置）
    if (theme?.cardBg) {
      root.style.setProperty('--preview-card-bg', theme.cardBg);
    }
    if (theme?.cardBgLight) {
      root.style.setProperty('--preview-card-bg-light', theme.cardBgLight);
    }
    
    // 更新页面主色调（按钮、边框等）
    root.style.setProperty('--primary', primary);
    root.style.setProperty('--primary-light', tooltipWord);
    root.style.setProperty('--primary-dark', secondColor);
  }

  // 生成主题 CSS
  function generateThemeCss(theme) {
    return `/* VocabMeld 主题: ${theme.name || '自定义'} */
:root {
  --vocabmeld-primary: ${theme.primary};
  --vocabmeld-underline: ${theme.underline};
  --vocabmeld-underline-width: ${theme.underlineWidth || '2px'};
  --vocabmeld-underline-style: ${theme.underlineStyle || 'solid'};
  --vocabmeld-hover-bg: ${theme.hoverBg};
  --vocabmeld-word-color: ${theme.wordColor || ''};
  --vocabmeld-original-color: ${theme.originalColor || ''};
  --vocabmeld-tooltip-word: ${theme.tooltipWord};
  --vocabmeld-card-bg: ${theme.cardBg || '#1e293b'};
  --vocabmeld-card-bg-light: ${theme.cardBgLight || '#ffffff'};
}`;
  }

  // 解析主题 CSS
  function parseThemeCss(css) {
    try {
      const nameMatch = css.match(/主题:\s*([^\*\/\n]+)/);
      const primaryMatch = css.match(/--vocabmeld-primary:\s*([^;]+)/);
      const underlineMatch = css.match(/--vocabmeld-underline:\s*([^;]+)/);
      const underlineWidthMatch = css.match(/--vocabmeld-underline-width:\s*([^;]+)/);
      const underlineStyleMatch = css.match(/--vocabmeld-underline-style:\s*([^;]+)/);
      const hoverBgMatch = css.match(/--vocabmeld-hover-bg:\s*([^;]+)/);
      const wordColorMatch = css.match(/--vocabmeld-word-color:\s*([^;]+)/);
      const originalColorMatch = css.match(/--vocabmeld-original-color:\s*([^;]+)/);
      const tooltipWordMatch = css.match(/--vocabmeld-tooltip-word:\s*([^;]+)/);
      const cardBgMatch = css.match(/--vocabmeld-card-bg:\s*([^;]+)/);
      const cardBgLightMatch = css.match(/--vocabmeld-card-bg-light:\s*([^;]+)/);
      
      if (!primaryMatch) return null;
      
      return {
        name: nameMatch ? nameMatch[1].trim() : '导入主题',
        primary: primaryMatch[1].trim(),
        underline: underlineMatch ? underlineMatch[1].trim() : `${primaryMatch[1].trim()}80`,
        underlineWidth: underlineWidthMatch ? underlineWidthMatch[1].trim() : '2px',
        underlineStyle: underlineStyleMatch ? underlineStyleMatch[1].trim() : 'solid',
        hoverBg: hoverBgMatch ? hoverBgMatch[1].trim() : `${primaryMatch[1].trim()}1a`,
        wordColor: wordColorMatch ? wordColorMatch[1].trim() : '',
        originalColor: originalColorMatch ? originalColorMatch[1].trim() : '',
        tooltipWord: tooltipWordMatch ? tooltipWordMatch[1].trim() : primaryMatch[1].trim(),
        cardBg: cardBgMatch ? cardBgMatch[1].trim() : '#1e293b',
        cardBgLight: cardBgLightMatch ? cardBgLightMatch[1].trim() : '#ffffff'
      };
    } catch (e) {
      return null;
    }
  }

  // 十六进制转 RGBA
  function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // ============ Tooltip 相关 ============
  let wordTooltip = null;
  let tooltipHideTimeout = null;
  let currentTooltipWord = null;
  let dictCache = new Map();
  let currentSettings = {};

  function createWordTooltip() {
    if (wordTooltip) return wordTooltip;
    wordTooltip = document.createElement('div');
    wordTooltip.className = 'word-tooltip';
    document.body.appendChild(wordTooltip);

    wordTooltip.addEventListener('mouseenter', () => {
      if (tooltipHideTimeout) {
        clearTimeout(tooltipHideTimeout);
        tooltipHideTimeout = null;
      }
    });

    wordTooltip.addEventListener('mouseleave', () => {
      hideWordTooltip();
    });

    return wordTooltip;
  }

  function showWordTooltip(element, wordData) {
    if (!wordTooltip) createWordTooltip();
    if (tooltipHideTimeout) {
      clearTimeout(tooltipHideTimeout);
      tooltipHideTimeout = null;
    }

    const { original, translation, phonetic, difficulty } = wordData;
    const dictionaryType = currentSettings.dictionaryType || 'zh-en';

    wordTooltip.innerHTML = `
      <div class="word-tooltip-header">
        <span class="word-tooltip-word">${escapeHtml(original)}</span>
        ${difficulty ? `<span class="word-tooltip-badge">${escapeHtml(difficulty)}</span>` : ''}
      </div>
      ${phonetic ? `<div class="word-tooltip-phonetic">${escapeHtml(phonetic)}</div>` : ''}
      ${translation ? `<div class="word-tooltip-original">释义: ${escapeHtml(translation)}</div>` : ''}
      <div class="word-tooltip-dict">
        <div class="word-tooltip-dict-loading">加载词典...</div>
      </div>
    `;

    // 先显示再测量，靠近右边缘时翻到左侧而不是被视口裁掉
    wordTooltip.style.display = 'block';
    const rect = element.getBoundingClientRect();
    const tooltipRect = wordTooltip.getBoundingClientRect();
    const gap = 8;
    let left = rect.right + gap;
    if (left + tooltipRect.width > window.innerWidth - gap) {
      left = rect.left - tooltipRect.width - gap;
    }
    left = Math.max(gap, Math.min(left, window.innerWidth - tooltipRect.width - gap));
    const top = Math.max(gap, Math.min(rect.top, window.innerHeight - tooltipRect.height - gap));
    wordTooltip.style.left = left + 'px';
    wordTooltip.style.top = top + 'px';

    // 异步加载词典数据
    currentTooltipWord = original;
    fetchDictionaryData(original, dictionaryType).then(dictData => {
      // 悬停已切到别的词时丢弃过期结果，避免词典内容与标题对不上
      if (currentTooltipWord === original && wordTooltip.style.display !== 'none') {
        updateTooltipDictionary(dictData);
      }
    });
  }

  function hideWordTooltip() {
    if (tooltipHideTimeout) return;
    tooltipHideTimeout = setTimeout(() => {
      if (wordTooltip) {
        wordTooltip.style.display = 'none';
      }
      tooltipHideTimeout = null;
    }, 150);
  }

  function updateTooltipDictionary(dictData) {
    if (!wordTooltip) return;
    const dictContainer = wordTooltip.querySelector('.word-tooltip-dict');
    if (!dictContainer) return;

    if (!dictData || !dictData.meanings || dictData.meanings.length === 0) {
      dictContainer.innerHTML = '<div class="word-tooltip-dict-empty">暂无词典数据</div>';
      return;
    }

    let html = '';
    for (const meaning of dictData.meanings) {
      html += `<div class="word-tooltip-dict-entry">`;
      if (meaning.partOfSpeech) {
        html += `<span class="word-tooltip-dict-pos">${escapeHtml(meaning.partOfSpeech)}</span>`;
      }
      html += `<ul class="word-tooltip-dict-defs">`;
      for (const def of meaning.definitions) {
        html += `<li>${escapeHtml(def)}</li>`;
      }
      html += `</ul></div>`;
    }
    dictContainer.innerHTML = html;
  }

  async function fetchDictionaryData(word, dictionaryType) {
    const cacheKey = `${word.toLowerCase()}_${dictionaryType}`;
    if (dictCache.has(cacheKey)) {
      return dictCache.get(cacheKey);
    }

    try {
      let result = null;
      if (dictionaryType === 'zh-en') {
        result = await fetchYoudaoData(word);
      } else {
        result = await fetchWiktionaryData(word);
      }
      dictCache.set(cacheKey, result);
      return result;
    } catch (e) {
      console.error('[VocabMeld] Dictionary fetch error:', e);
      return null;
    }
  }

  async function fetchYoudaoData(word) {
    try {
      const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(word)}`;
      const response = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ action: 'fetchProxy', url, options: {} }, (resp) => {
          if (resp && resp.success) {
            resolve(resp.data);
          } else {
            reject(new Error(resp?.error || 'Fetch failed'));
          }
        });
      });

      const meanings = [];
      if (response?.ec?.word) {
        const trs = response.ec.word[0]?.trs || [];
        for (const tr of trs.slice(0, 3)) {
          const text = tr.tr?.[0]?.l?.i?.[0] || '';
          if (text) {
            const posMatch = text.match(/^([a-z]+\.)\s*/);
            if (posMatch) {
              meanings.push({
                partOfSpeech: posMatch[1],
                definitions: [text.replace(posMatch[0], '')]
              });
            } else {
              meanings.push({
                partOfSpeech: '',
                definitions: [text]
              });
            }
          }
        }
      }
      return meanings.length > 0 ? { meanings } : null;
    } catch (e) {
      console.error('[VocabMeld] Youdao fetch error:', e);
      return null;
    }
  }

  async function fetchWiktionaryData(word) {
    try {
      const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word.toLowerCase())}`;
      const response = await fetch(url);
      if (!response.ok) return null;

      const data = await response.json();
      const meanings = [];
      const seenPos = new Map();

      const entries = data.en || [];
      for (const entry of entries) {
        const pos = entry.partOfSpeech || '';
        const defs = (entry.definitions || []).slice(0, 3).map(d => {
          let def = d.definition || '';
          def = def.replace(/<[^>]+>/g, '');
          return def;
        }).filter(d => d);

        if (defs.length > 0) {
          if (seenPos.has(pos)) {
            const existingDefs = seenPos.get(pos);
            for (const def of defs) {
              if (!existingDefs.includes(def) && existingDefs.length < 3) {
                existingDefs.push(def);
              }
            }
          } else if (seenPos.size < 3) {
            seenPos.set(pos, defs);
            meanings.push({ partOfSpeech: pos, definitions: defs });
          }
        }
      }
      return meanings.length > 0 ? { meanings } : null;
    } catch (e) {
      console.error('[VocabMeld] Wiktionary fetch error:', e);
      return null;
    }
  }

  // 应用主题
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
  }

  // 更新站点列表显示
  function updateSiteListVisibility(mode) {
    if (mode === 'all') {
      elements.excludedSitesGroup.style.display = 'block';
      elements.allowedSitesGroup.style.display = 'none';
    } else {
      elements.excludedSitesGroup.style.display = 'none';
      elements.allowedSitesGroup.style.display = 'block';
    }
  }

  function renderVoiceOptions(voices, selectedVoice, resetIfMismatch = false) {
    const select = elements.ttsVoice;
    const targetLang = elements.targetLanguage.value;
    const langPrefix = getLangPrefix(targetLang);

    select.innerHTML = '<option value="">系统默认</option>';

    const matchingVoices = voices.filter(voice => {
      const voiceLang = voice.lang || '';
      return voiceLang.startsWith(langPrefix);
    });

    if (matchingVoices.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '无可用声音';
      option.disabled = true;
      select.appendChild(option);
      if (resetIfMismatch) {
        chrome.storage.sync.set({ ttsVoice: '' });
      }
      return;
    }

    const selectedVoiceMatches = selectedVoice && matchingVoices.some(v => v.voiceName === selectedVoice);
    if (resetIfMismatch && selectedVoice && !selectedVoiceMatches) {
      selectedVoice = '';
      chrome.storage.sync.set({ ttsVoice: '' });
    }

    matchingVoices.forEach(voice => {
      const option = document.createElement('option');
      option.value = voice.voiceName;
      const displayName = voice.voiceName
        .replace(/Google\s*/i, '')
        .replace(/Microsoft\s*/i, '')
        .replace(/Apple\s*/i, '');
      option.textContent = displayName;
      if (voice.voiceName === selectedVoice) {
        option.selected = true;
      }
      select.appendChild(option);
    });
  }

  function getWebSpeechVoices() {
    if (!window.speechSynthesis?.getVoices) {
      return Promise.resolve([]);
    }

    const initialVoices = window.speechSynthesis.getVoices() || [];
    if (initialVoices.length > 0) {
      return Promise.resolve(initialVoices);
    }

    return new Promise(resolve => {
      let settled = false;
      let timer = null;

      const done = (voices) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        window.speechSynthesis.removeEventListener?.('voiceschanged', onVoicesChanged);
        resolve(voices || []);
      };

      const onVoicesChanged = () => {
        done(window.speechSynthesis.getVoices() || []);
      };

      window.speechSynthesis.addEventListener?.('voiceschanged', onVoicesChanged);
      timer = setTimeout(() => {
        done(window.speechSynthesis.getVoices() || []);
      }, 1200);
    });
  }

  // 加载可用声音列表（只显示学习语言相关的声音）
  function loadVoices(selectedVoice, resetIfMismatch = false) {
    const renderFallbackVoices = () => {
      getWebSpeechVoices()
        .then(voices => voices.map(voice => ({
          voiceName: voice.name,
          lang: voice.lang || ''
        })))
        .then(mapped => renderVoiceOptions(mapped, selectedVoice, resetIfMismatch))
        .catch(() => renderVoiceOptions([], selectedVoice, resetIfMismatch));
    };

    if (!chrome?.runtime?.sendMessage) {
      renderFallbackVoices();
      return;
    }

    try {
      chrome.runtime.sendMessage({ action: 'getVoices' }, (response) => {
        const hasRuntimeError = !!chrome.runtime.lastError;
        const voices = response?.voices;
        if (hasRuntimeError || response?.error || !Array.isArray(voices) || voices.length === 0) {
          renderFallbackVoices();
          return;
        }
        renderVoiceOptions(voices, selectedVoice, resetIfMismatch);
      });
    } catch (error) {
      renderFallbackVoices();
    }
  }

  // 获取语言代码前缀
  function getLangPrefix(langCode) {
    const prefixMap = {
      'en': 'en',
      'zh-CN': 'zh',
      'zh-TW': 'zh',
      'ja': 'ja',
      'ko': 'ko',
      'fr': 'fr',
      'de': 'de',
      'es': 'es'
    };
    return prefixMap[langCode] || langCode.split('-')[0];
  }

  // 加载 API 节点列表
  function loadApiEndpoints(callback) {
    chrome.storage.sync.get(['apiEndpoints', 'apiConfigs', 'currentApiConfig', 'apiEndpoint', 'apiKey', 'modelName'], (result) => {
      let needsSave = false;

      // 如果已有新版节点配置，直接使用
      if (result.apiEndpoints && result.apiEndpoints.length > 0) {
        apiEndpoints = result.apiEndpoints;
      }
      // 迁移旧版多配置
      else if (result.apiConfigs && Object.keys(result.apiConfigs).length > 0) {
        apiEndpoints = migrateOldConfigs(result.apiConfigs, result.currentApiConfig);
        needsSave = true;
        console.log('[VocabMeld] 迁移旧版多配置');
      }
      // 迁移旧版单配置
      else if (result.apiEndpoint) {
        apiEndpoints = [{
          id: generateId(),
          name: '默认配置',
          endpoint: result.apiEndpoint,
          apiKey: result.apiKey || '',
          model: result.modelName || '',
          qpm: 60,
          enabled: true
        }];
        needsSave = true;
        console.log('[VocabMeld] 迁移旧版单配置');
      }
      // 全新安装，使用默认配置
      else {
        apiEndpoints = DEFAULT_API_ENDPOINTS.map(ep => ({ ...ep, id: generateId() }));
        needsSave = true;
      }

      // 保存迁移后的配置，避免重复迁移
      if (needsSave) {
        saveEndpoints().catch(() => showGlobalToast('节点迁移保存失败，请重试', 'error'));
      }

      renderEndpointsList();
      if (callback) callback();
    });
  }

  // 迁移旧版配置
  function migrateOldConfigs(oldConfigs, currentConfigName) {
    const endpoints = [];

    for (const [name, config] of Object.entries(oldConfigs)) {
      endpoints.push({
        id: generateId(),
        name: name,  // 保留原有配置名称
        endpoint: config.endpoint || '',
        apiKey: config.apiKey || '',
        model: config.model || '',
        qpm: 60,
        enabled: name === currentConfigName  // 只有当前使用的配置启用
      });
    }

    // 确保至少有一个激活的节点
    if (!endpoints.some(ep => ep.enabled) && endpoints.length > 0) {
      endpoints[0].enabled = true;
    }

    return endpoints;
  }

  // 渲染节点列表
  function renderEndpointsList() {
    if (!elements.endpointsList) return;

    if (apiEndpoints.length === 0) {
      elements.endpointsList.innerHTML = '<div class="empty-list">暂无 API 节点，请添加</div>';
      return;
    }

    // 获取使用统计
    chrome.storage.local.get('endpointUsage', (result) => {
      const usage = result.endpointUsage || {};
      const now = Date.now();
      const windowStart = now - 60000; // 1分钟窗口
      const focusedButton = elements.endpointsList.querySelector('button:focus');

      elements.endpointsList.innerHTML = apiEndpoints.map((ep, index) => {
        const epUsage = usage[ep.id] || { requests: [] };
        const recentRequests = (epUsage.requests || []).filter(t => t > windowStart).length;
        const qpmDisplay = ep.qpm > 0 ? `${recentRequests}/${ep.qpm}` : `${recentRequests}`;

        return `
          <div class="endpoint-card ${ep.enabled ? 'enabled' : 'disabled'}"
               data-id="${escapeHtml(ep.id)}"
               draggable="true">
            <div class="endpoint-drag-handle">
              <svg viewBox="0 0 24 24" width="16" height="16">
                <path fill="currentColor" d="M9,3H11V5H9V3M13,3H15V5H13V3M9,7H11V9H9V7M13,7H15V9H13V7M9,11H11V13H9V11M13,11H15V13H13V13M9,15H11V17H9V15M13,15H15V17H13V17M9,19H11V21H9V19M13,19H15V21H13V21Z"/>
              </svg>
            </div>
            <div class="endpoint-info">
              <div class="endpoint-header">
                <span class="endpoint-name">${escapeHtml(ep.name)}</span>
              </div>
              <div class="endpoint-usage">
                <span class="usage-badge" title="当前时间窗口请求数${ep.qpm > 0 ? '/限制' : ''}">
                  <svg viewBox="0 0 24 24" width="12" height="12">
                    <path fill="currentColor" d="M12,20A8,8 0 0,0 20,12A8,8 0 0,0 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20M12,2A10,10 0 0,1 22,12A10,10 0 0,1 12,22C6.47,22 2,17.5 2,12A10,10 0 0,1 12,2M12.5,7V12.25L17,14.92L16.25,16.15L11,13V7H12.5Z"/>
                  </svg>
                  ${qpmDisplay}
                </span>
              </div>
            </div>
            <div class="endpoint-actions">
              <button class="btn-icon endpoint-toggle ${ep.enabled ? 'enabled' : 'disabled'}" data-id="${escapeHtml(ep.id)}" title="${ep.enabled ? '点击停用' : '点击启用'}" aria-label="${ep.enabled ? '停用' : '启用'}节点 ${escapeHtml(ep.name)}">
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <path fill="currentColor" d="${ep.enabled ? 'M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z' : 'M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z'}"/>
                </svg>
              </button>
              <button class="btn-icon endpoint-edit" data-id="${escapeHtml(ep.id)}" title="编辑" aria-label="编辑节点 ${escapeHtml(ep.name)}">
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <path fill="currentColor" d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/>
                </svg>
              </button>
            </div>
          </div>
        `;
      }).join('');

      // 绑定事件
      bindEndpointCardEvents();

      if (focusedButton) {
        const selector = focusedButton.classList.contains('endpoint-edit') ? '.endpoint-edit' : '.endpoint-toggle';
        const replacement = Array.from(elements.endpointsList.querySelectorAll(selector))
          .find(button => button.dataset.id === focusedButton.dataset.id);
        (replacement || elements.addEndpointBtn).focus();
      }
    });
  }

  // 绑定节点卡片事件
  function bindEndpointCardEvents() {
    // 拖拽排序
    elements.endpointsList.querySelectorAll('.endpoint-card').forEach(card => {
      card.addEventListener('dragstart', handleDragStart);
      card.addEventListener('dragover', handleDragOver);
      card.addEventListener('drop', handleDrop);
      card.addEventListener('dragend', handleDragEnd);
    });

    // 切换启用状态 - 对勾按钮
    elements.endpointsList.querySelectorAll('.endpoint-toggle').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        toggleEndpoint(id);
      });
    });

    // 编辑
    elements.endpointsList.querySelectorAll('.endpoint-edit').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        openEndpointModal(id, btn);
      });
    });
  }

  // 拖拽处理函数
  function handleDragStart(e) {
    draggedItem = this;
    this.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  }

  function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    const afterElement = getDragAfterElement(elements.endpointsList, e.clientY);
    const dragging = elements.endpointsList.querySelector('.dragging');

    if (afterElement == null) {
      elements.endpointsList.appendChild(dragging);
    } else {
      elements.endpointsList.insertBefore(dragging, afterElement);
    }
  }

  function handleDrop(e) {
    e.preventDefault();
  }

  async function handleDragEnd(e) {
    this.classList.remove('dragging');

    // 更新顺序
    const newOrder = Array.from(elements.endpointsList.querySelectorAll('.endpoint-card'))
      .map(card => card.dataset.id);

    const previous = [...apiEndpoints];
    apiEndpoints.sort((a, b) => newOrder.indexOf(a.id) - newOrder.indexOf(b.id));
    try {
      await saveEndpoints();
    } catch (error) {
      apiEndpoints = previous;
      renderEndpointsList();
      showGlobalToast('节点排序保存失败，请重试', 'error');
    }
    draggedItem = null;
  }

  function getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('.endpoint-card:not(.dragging)')];

    return draggableElements.reduce((closest, child) => {
      const box = child.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;

      if (offset < 0 && offset > closest.offset) {
        return { offset, element: child };
      } else {
        return closest;
      }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
  }

  // 切换节点启用状态
  async function toggleEndpoint(id) {
    const endpoint = apiEndpoints.find(ep => ep.id === id);
    if (!endpoint) return;

    // 如果要禁用，检查是否是最后一个启用的节点
    if (endpoint.enabled) {
      const enabledCount = apiEndpoints.filter(ep => ep.enabled).length;
      if (enabledCount <= 1) {
        showGlobalToast('至少需要保持一个节点启用', 'error');
        return;
      }
    }

    endpoint.enabled = !endpoint.enabled;
    try {
      await saveEndpoints();
    } catch (error) {
      endpoint.enabled = !endpoint.enabled;
      showGlobalToast('节点状态保存失败，请重试', 'error');
    }
    renderEndpointsList();
  }

  // 初始化预设下拉菜单选项
  function initPresetSelect() {
    if (!elements.endpointPreset) return;
    elements.endpointPreset.innerHTML = '<option value="">OpenAI API 兼容格式</option>';
    Object.entries(API_PRESETS).forEach(([id, preset]) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = preset.name;
      elements.endpointPreset.appendChild(option);
    });
  }

  function getEndpointModalFocusableElements() {
    return Array.from(elements.endpointModal.querySelectorAll(
      'button, input, select, textarea, a[href], [tabindex]'
    )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
  }

  // 地址输入提示：只在会自动补全或写法有问题时出现
  function updateEndpointUrlHint() {
    const hint = elements.endpointUrlHint;
    if (!hint) return;

    const raw = elements.endpointUrl.value.trim();
    let message = '';
    let isError = false;

    if (raw && !/^https?:\/\//i.test(raw)) {
      message = '地址需以 https:// 或 http:// 开头';
      isError = true;
    } else if (raw && /generativelanguage\.googleapis\.com/i.test(raw) && !/\/models\//i.test(raw)) {
      message = 'Gemini 基础地址：请求时会补上 models/<模型名称>:generateContent';
    } else if (raw) {
      const resolved = resolveApiEndpoint(raw);
      if (resolved !== raw) message = `将自动补全为 ${resolved}`;
    }

    hint.textContent = message;
    hint.hidden = !message;
    hint.classList.toggle('error', isError);
  }

  // 打开节点编辑弹窗
  function openEndpointModal(id, trigger) {
    const endpoint = id ? apiEndpoints.find(ep => ep.id === id) : null;
    if (id && !endpoint) return;

    endpointModalPreviousFocus = trigger;
    editingEndpointId = id;
    initPresetSelect();

    if (endpoint) {
      elements.endpointModalTitle.textContent = '编辑节点';
      elements.endpointName.value = endpoint.name;
      elements.endpointUrl.value = endpoint.endpoint;
      elements.endpointApiKey.value = endpoint.apiKey;
      elements.endpointModel.value = endpoint.model;
      elements.endpointQpm.value = endpoint.qpm || 0;
      elements.deleteEndpointBtn.style.display = 'block';

      // 匹配预设
      const matchedPreset = Object.entries(API_PRESETS).find(
        ([, preset]) => preset.endpoint === resolveApiEndpoint(endpoint.endpoint)
      );
      elements.endpointPreset.value = matchedPreset ? matchedPreset[0] : '';
    } else {
      elements.endpointModalTitle.textContent = '添加节点';
      elements.endpointName.value = '';
      elements.endpointUrl.value = '';
      elements.endpointApiKey.value = '';
      elements.endpointModel.value = '';
      elements.endpointQpm.value = 360;
      elements.endpointPreset.value = '';
      elements.deleteEndpointBtn.style.display = 'none';
    }

    elements.endpointApiKey.type = 'password';
    elements.toggleEndpointApiKey.setAttribute('aria-label', '显示 API 密钥');
    elements.testEndpointResult.textContent = '';
    elements.testEndpointResult.className = 'test-result';
    endpointModalPointerDownOnOverlay = false;
    elements.endpointModal.classList.add('show');
    elements.endpointModal.setAttribute('aria-hidden', 'false');
    updateEndpointUrlHint();
    elements.endpointName.focus();
  }

  // 关闭节点编辑弹窗
  function closeEndpointModal() {
    elements.endpointModal.classList.remove('show');
    editingEndpointId = null;
    endpointModalPointerDownOnOverlay = false;
    const previousFocus = endpointModalPreviousFocus;
    endpointModalPreviousFocus = null;
    (previousFocus?.isConnected ? previousFocus : elements.addEndpointBtn).focus();
    elements.endpointModal.setAttribute('aria-hidden', 'true');
  }

  // 保存节点
  async function saveEndpoint() {
    const name = elements.endpointName.value.trim();
    // 保存规范化后的地址：基础地址补成完整接口地址，旧的完整地址原样保留
    const endpoint = resolveApiEndpoint(elements.endpointUrl.value.trim());
    const apiKey = elements.endpointApiKey.value.trim();
    const model = elements.endpointModel.value.trim();
    const qpm = parseInt(elements.endpointQpm.value) || 0;

    if (!name) {
      showEndpointToast('请输入节点名称', true);
      elements.endpointName.focus();
      return;
    }
    if (!endpoint) {
      showEndpointToast('请输入 API 地址', true);
      elements.endpointUrl.focus();
      return;
    }
    if (!model) {
      showEndpointToast('请输入模型名称', true);
      elements.endpointModel.focus();
      return;
    }

    const previous = apiEndpoints.map(ep => ({ ...ep }));
    if (editingEndpointId) {
      // 编辑现有节点 - 保留原有的 enabled 状态
      const idx = apiEndpoints.findIndex(ep => ep.id === editingEndpointId);
      if (idx >= 0) {
        const existingEnabled = apiEndpoints[idx].enabled;
        apiEndpoints[idx] = { ...apiEndpoints[idx], name, endpoint, apiKey, model, qpm, enabled: existingEnabled };
      }
    } else {
      // 添加新节点 - 默认启用
      apiEndpoints.push({
        id: generateId(),
        name,
        endpoint,
        apiKey,
        model,
        qpm,
        enabled: true
      });
    }

    try {
      await saveEndpoints();
    } catch (error) {
      apiEndpoints = previous;
      showEndpointToast('节点保存失败，请重试', true);
      return;
    }
    closeEndpointModal();
    renderEndpointsList();
  }

  // 删除节点
  async function deleteEndpoint() {
    if (!editingEndpointId) return;

    if (apiEndpoints.length <= 1) {
      showEndpointToast('至少保留一个节点', true);
      return;
    }

    if (!confirm('确定要删除此节点吗？')) return;

    const previous = apiEndpoints.map(ep => ({ ...ep }));
    apiEndpoints = apiEndpoints.filter(ep => ep.id !== editingEndpointId);

    // 确保至少有一个激活的节点
    if (!apiEndpoints.some(ep => ep.enabled) && apiEndpoints.length > 0) {
      apiEndpoints[0].enabled = true;
    }

    try {
      await saveEndpoints();
    } catch (error) {
      apiEndpoints = previous;
      showEndpointToast('节点删除失败，请重试', true);
      return;
    }
    closeEndpointModal();
    renderEndpointsList();
  }

  // 保存节点配置到存储
  function saveEndpoints() {
    const activeEndpoint = apiEndpoints.find(ep => ep.enabled);
    const values = { apiEndpoints };
    if (activeEndpoint) {
      values.apiEndpoint = activeEndpoint.endpoint;
      values.apiKey = activeEndpoint.apiKey;
      values.modelName = activeEndpoint.model;
    }
    return chrome.storage.sync.set(values);
  }

  // 测试节点连接
  async function testEndpointConnection() {
    const endpoint = elements.endpointUrl.value.trim();
    const apiKey = elements.endpointApiKey.value.trim();
    const model = elements.endpointModel.value.trim();

    if (!endpoint || !model) {
      showEndpointToast('请填写 API 地址和模型名称', true);
      return;
    }

    elements.testEndpointBtn.disabled = true;
    elements.testEndpointResult.innerHTML = '<span class="loading-spinner"></span>';
    elements.testEndpointResult.className = 'test-result';

    chrome.runtime.sendMessage({
      action: 'testApi',
      endpoint,
      apiKey,
      model
    }, (response) => {
      elements.testEndpointBtn.disabled = false;
      if (response?.success) {
        elements.testEndpointResult.innerHTML = '<span class="test-icon success">✓</span>';
        showGlobalToast('连接成功', 'success');
      } else {
        elements.testEndpointResult.innerHTML = '<span class="test-icon error">✗</span>';
        const message = response?.status === 403
          ? `${response.message}。若服务限制跨域来源，请在服务端允许 ${chrome.runtime.getURL('').replace(/\/$/, '')}；也请检查密钥权限。`
          : response?.message || chrome.runtime.lastError?.message || '连接失败';
        elements.testEndpointResult.textContent = message;
        elements.testEndpointResult.className = 'test-result error';
        showGlobalToast(message, 'error');
      }
    });
  }

  // 显示全局提示
  function showGlobalToast(message, type = 'info') {
    const toast = document.getElementById('globalToast');
    if (!toast) return;

    toast.textContent = message;
    toast.className = 'global-toast show' + (type !== 'info' ? ' ' + type : '');

    setTimeout(() => {
      toast.className = 'global-toast';
    }, 2500);
  }

  // 显示节点操作提示（弹窗内）
  function showEndpointToast(message, isError = false) {
    elements.testEndpointResult.textContent = message;
    elements.testEndpointResult.className = isError ? 'test-result error' : 'test-result success';
    setTimeout(() => {
      elements.testEndpointResult.textContent = '';
      elements.testEndpointResult.className = 'test-result';
    }, 2000);
  }

  // 加载配置
  async function loadSettings() {
    // 先加载 API 节点列表
    loadApiEndpoints();
    
    chrome.storage.sync.get(null, (result) => {
      // 主题
      const theme = result.theme || 'dark';
      applyTheme(theme);
      elements.themeRadios.forEach(radio => {
        radio.checked = radio.value === theme;
      });

      // API 配置现在通过 apiEndpoints 管理，不再需要旧字段
      // 迁移逻辑在 loadApiEndpoints 中处理
      
      // 学习偏好
      elements.nativeLanguage.value = result.nativeLanguage || 'zh-CN';
      elements.targetLanguage.value = result.targetLanguage || 'en';
      
      const storedRange = normalizeDifficultyRange(result.difficultyRange, result.difficultyLevel || 'B1');
      if (elements.difficultyRangeMin) {
        elements.difficultyRangeMin.value = storedRange.minIndex;
      }
      if (elements.difficultyRangeMax) {
        elements.difficultyRangeMax.value = storedRange.maxIndex;
      }
      updateDifficultyLabel();
      
      const intensity = result.intensity || 'medium';
      elements.intensityRadios.forEach(radio => {
        radio.checked = radio.value === intensity;
      });
      
      const processMode = result.processMode || 'both';
      elements.processModeRadios.forEach(radio => {
        radio.checked = radio.value === processMode;
      });
      
      // 行为设置
      elements.autoProcess.checked = result.autoProcess ?? false;
      elements.showPhonetic.checked = result.showPhonetic ?? true;
      const dictionaryType = result.dictionaryType || 'zh-en';
      elements.dictionaryTypeRadios.forEach(radio => {
        radio.checked = radio.value === dictionaryType;
      });
      currentSettings.dictionaryType = dictionaryType;
      elements.showAddMemorize.checked = result.showAddMemorize ?? true;
      
      const cacheMaxSize = result.cacheMaxSize || 2000;
      elements.cacheMaxSizeRadios.forEach(radio => {
        radio.checked = parseInt(radio.value) === cacheMaxSize;
      });
      
      const translationStyle = result.translationStyle || 'translation-original';
      elements.translationStyleRadios.forEach(radio => {
        radio.checked = radio.value === translationStyle;
      });
      
      // 主题样式
      const storedColorTheme = result.colorTheme || 'default';
      customTheme = result.customTheme && typeof result.customTheme === 'object' && !Array.isArray(result.customTheme)
        ? result.customTheme
        : null;
      syncCustomThemeOption();
      // 标了 custom 却没有对应配色时按默认紫处理，避免出现没有任何选中项的界面
      const colorTheme = storedColorTheme === 'custom' && !customTheme ? 'default' : storedColorTheme;
      
      // 加载保存的可修改内置主题配置
      if (result.customizedThemes) {
        ['ocean', 'forest', 'sunset'].forEach(themeId => {
          if (result.customizedThemes[themeId]) {
            BUILT_IN_THEMES[themeId] = result.customizedThemes[themeId];
            // 更新配色选择器中的预览和名称
            const optionEl = document.querySelector(`input[name="colorTheme"][value="${themeId}"]`)?.closest('.color-theme-option');
            if (optionEl) {
              const previewEl = optionEl.querySelector('.color-theme-preview');
              const nameEl = optionEl.querySelector('.color-theme-name');
              const theme = result.customizedThemes[themeId];
              if (previewEl) {
                previewEl.style.setProperty('--preview-underline', theme.underline);
                previewEl.style.setProperty('--preview-bg', theme.hoverBg);
                previewEl.style.setProperty('--underline-width', theme.underlineWidth || '2px');
                previewEl.style.setProperty('--underline-style', theme.underlineStyle || 'solid');
                if (theme.wordColor) previewEl.style.setProperty('--word-color', theme.wordColor);
                if (theme.originalColor) previewEl.style.setProperty('--original-color', theme.originalColor);
              }
              if (nameEl) nameEl.textContent = theme.name;
            }
          }
        });
      }
      
      elements.colorThemeRadios.forEach(radio => {
        radio.checked = radio.value === colorTheme;
      });
      
      // 更新预览
      updatePreviewColors(getColorTheme(colorTheme));
      
      // 更新编辑器状态
      setTimeout(() => {
        updateThemeEditorState(colorTheme);
      }, 0);
      
      // 站点规则
      const siteMode = result.siteMode || 'all';
      elements.siteModeRadios.forEach(radio => {
        radio.checked = radio.value === siteMode;
      });
      updateSiteListVisibility(siteMode);
      elements.excludedSitesInput.value = (result.excludedSites || result.blacklist || []).join('\n');
      elements.allowedSitesInput.value = (result.allowedSites || []).join('\n');
      
      // 发音设置
      elements.ttsRate.value = result.ttsRate || 1.0;
      elements.ttsRateValue.textContent = (result.ttsRate || 1.0).toFixed(1);
      
      // 加载可用声音列表
      loadVoices(result.ttsVoice || '');
      
      // 加载词汇列表和统计（从 local 获取词汇列表）
      chrome.storage.local.get(['learnedWords', 'memorizeList'], (localResult) => {
        const learnedWords = normalizeLearnedWords(localResult.learnedWords);
        const memorizeList = normalizeMemorizeWords(localResult.memorizeList);
        loadWordLists(result, learnedWords, memorizeList);
        loadStats(result, learnedWords, memorizeList);
      });
    });
  }

  // 存储原始数据（用于搜索和筛选）
  let allLearnedWords = [];
  let allMemorizeWords = [];
  let allCachedWords = [];

  // 规范化存储里的词条：损坏或空白的条目既无法显示也无法删除，直接剔除
  function normalizeLearnedWords(words) {
    return (Array.isArray(words) ? words : [])
      .filter(item => item && typeof item === 'object' && typeof item.original === 'string' && item.original.trim() !== '')
      .map(item => ({
        original: item.original,
        word: typeof item.word === 'string' ? item.word : '',
        addedAt: item.addedAt,
        difficulty: item.difficulty || 'B1'
      }));
  }

  function normalizeMemorizeWords(words) {
    return (Array.isArray(words) ? words : [])
      .filter(item => item && typeof item === 'object' && typeof item.word === 'string' && item.word.trim() !== '')
      .map(item => ({
        word: item.word,
        addedAt: item.addedAt,
        difficulty: item.difficulty || 'B1'
      }));
  }

  // 搜索同时匹配原文与译文，缺字段的条目不应让整张列表渲染失败
  function matchesWordSearch(word, searchTerm) {
    if (!searchTerm) return true;
    const original = typeof word?.original === 'string' ? word.original : '';
    const translation = typeof word?.word === 'string' ? word.word : '';
    return original.toLowerCase().includes(searchTerm) || translation.toLowerCase().includes(searchTerm);
  }

  // 缓存键格式为 词:源语言:目标语言，词本身可能含冒号，所以从右侧剥离两段
  function getCacheWordFromKey(key) {
    const parts = String(key).split(':');
    return parts.length > 2 ? parts.slice(0, -2).join(':') : String(key);
  }

  // 加载词汇列表
  function loadWordLists(result, learnedWords, memorizeList) {
    learnedWords = learnedWords || [];
    memorizeList = memorizeList || [];
    
    // 保存原始数据（包含难度信息）
    allLearnedWords = learnedWords.map(w => ({
      original: w.original,
      word: w.word,
      addedAt: w.addedAt,
      difficulty: w.difficulty || 'B1' // 如果已学会词汇有难度信息则使用，否则默认B1
    }));
    
    allMemorizeWords = memorizeList.map(w => ({
      original: w.word,
      word: '',
      addedAt: w.addedAt,
      difficulty: w.difficulty || 'B1' // 如果需记忆词汇有难度信息则使用，否则默认B1
    }));
    
    // 应用搜索和筛选
    filterLearnedWords();
    filterMemorizeWords();
    
    // 加载缓存
    chrome.storage.local.get('vocabmeld_word_cache', (data) => {
      const cache = Array.isArray(data.vocabmeld_word_cache) ? data.vocabmeld_word_cache : [];
      const cacheWords = cache.filter(item => item && typeof item.key === 'string' && item.key).map(item => {
        const word = getCacheWordFromKey(item.key);
        return { 
          original: word, 
          word: item.translation, 
          addedAt: item.timestamp,
          difficulty: item.difficulty || 'B1',
          phonetic: typeof item.phonetic === 'string' ? item.phonetic : '',
          cacheKey: item.key // 保存完整的缓存key用于删除
        };
      });
      
      // 保存原始数据
      allCachedWords = cacheWords;
      
      // 应用搜索和筛选
      filterCachedWords();
    });
  }

  // 渲染词汇列表
  function renderWordList(container, words, type) {
    if (words.length === 0) {
      container.innerHTML = '<div class="empty-list">暂无词汇</div>';
      return;
    }

    container.innerHTML = words.map(w => `
      <div class="word-item">
        <button class="word-speak" data-word="${escapeHtml(w.original)}" title="播放发音">
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path fill="currentColor" d="M14,3.23V5.29C16.89,6.15 19,8.83 19,12C19,15.17 16.89,17.84 14,18.7V20.77C18,19.86 21,16.28 21,12C21,7.72 18,4.14 14,3.23M16.5,12C16.5,10.23 15.5,8.71 14,7.97V16C15.5,15.29 16.5,13.76 16.5,12M3,9V15H7L12,20V4L7,9H3Z"/>
          </svg>
        </button>
        <span class="word-original" data-original="${escapeHtml(w.original)}" data-translation="${escapeHtml(w.word || '')}" data-phonetic="${escapeHtml(w.phonetic || '')}" data-difficulty="${escapeHtml(w.difficulty || '')}">${escapeHtml(w.original)}</span>
        ${w.word ? `<span class="word-translation">${escapeHtml(w.word)}</span>` : ''}
        ${w.difficulty ? `<span class="word-difficulty difficulty-${escapeHtml(String(w.difficulty).toLowerCase())}">${escapeHtml(w.difficulty)}</span>` : ''}
        <span class="word-date">${escapeHtml(formatDate(w.addedAt))}</span>
        ${type !== 'cached' ? `<button class="word-remove" data-word="${escapeHtml(w.original)}" data-type="${escapeHtml(type)}">&times;</button>` : `<button class="word-remove" data-key="${escapeHtml(w.cacheKey || '')}" data-type="cached">&times;</button>`}
      </div>
    `).join('');

    // 绑定发音事件
    container.querySelectorAll('.word-speak').forEach(btn => {
      btn.addEventListener('click', () => speakWord(btn.dataset.word));
    });

    // 绑定删除事件
    container.querySelectorAll('.word-remove').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.type === 'cached') {
          removeCacheItem(btn.dataset.key);
        } else {
          removeWord(btn.dataset.word, btn.dataset.type);
        }
      });
    });

    // 绑定单词 hover 事件显示 tooltip
    container.querySelectorAll('.word-original').forEach(span => {
      span.addEventListener('mouseenter', () => {
        const wordData = {
          original: span.dataset.original,
          translation: span.dataset.translation,
          phonetic: span.dataset.phonetic,
          difficulty: span.dataset.difficulty
        };
        showWordTooltip(span, wordData);
      });
      span.addEventListener('mouseleave', () => {
        hideWordTooltip();
      });
    });
  }
  
  // 删除单个缓存项
  async function removeCacheItem(key) {
    if (!key) return;
    try {
      const result = await chrome.runtime.sendMessage({ action: 'removeWordCache', key });
      if (!result?.success) throw new Error(result?.error || '删除失败');
      loadSettings();
    } catch (error) {
      showGlobalToast('删除缓存失败，请重试', 'error');
    }
  }

  function getPreferredSpeechVoice(preferredVoice, lang) {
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

  function speakViaWebSpeech(text, lang, rate, preferredVoice) {
    if (!text || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      return false;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang || 'en-US';

    const numericRate = Number(rate);
    utterance.rate = Number.isFinite(numericRate) ? numericRate : 1.0;

    const voice = getPreferredSpeechVoice(preferredVoice, utterance.lang);
    if (voice) {
      utterance.voice = voice;
    }

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  }

  function speakTextWithFallback(text, lang) {
    if (!text) return;

    chrome.storage.sync.get(['ttsRate', 'ttsVoice'], (settings) => {
      const ttsRate = Number(settings?.ttsRate);
      const rate = Number.isFinite(ttsRate) ? ttsRate : 1.0;
      const preferredVoice = settings?.ttsVoice || '';

      const fallback = () => {
        speakViaWebSpeech(text, lang, rate, preferredVoice);
      };

      if (!chrome?.runtime?.sendMessage) {
        fallback();
        return;
      }

      try {
        chrome.runtime.sendMessage({ action: 'speak', text, lang }, (response) => {
          if (chrome.runtime.lastError || !response?.success) {
            fallback();
          }
        });
      } catch (error) {
        fallback();
      }
    });
  }

  // 发音功能
  function speakWord(word) {
    if (!word) return;
    
    // 检测语言
    const isChinese = /[\u4e00-\u9fff]/.test(word);
    const isJapanese = /[\u3040-\u309f\u30a0-\u30ff]/.test(word);
    const isKorean = /[\uac00-\ud7af]/.test(word);
    
    let lang = 'en-US';
    if (isChinese) lang = 'zh-CN';
    else if (isJapanese) lang = 'ja-JP';
    else if (isKorean) lang = 'ko-KR';
    
    speakTextWithFallback(word, lang);
  }

  // 搜索和筛选已学会词汇
  function filterLearnedWords() {
    const searchTerm = (elements.learnedSearchInput?.value || '').toLowerCase().trim();
    const selectedDifficulty = document.querySelector('.difficulty-filter-btn.active[data-tab="learned"]')?.dataset.difficulty || 'all';
    
    let filtered = allLearnedWords;
    
    // 应用搜索
    if (searchTerm) {
      filtered = filtered.filter(w => matchesWordSearch(w, searchTerm));
    }
    
    // 应用难度筛选
    if (selectedDifficulty !== 'all') {
      filtered = filtered.filter(w => w.difficulty === selectedDifficulty);
    }
    
    // 渲染筛选后的列表
    renderWordList(elements.learnedList, filtered, 'learned');
  }

  // 搜索和筛选需记忆词汇
  function filterMemorizeWords() {
    const searchTerm = (elements.memorizeSearchInput?.value || '').toLowerCase().trim();
    const selectedDifficulty = document.querySelector('.difficulty-filter-btn.active[data-tab="memorize"]')?.dataset.difficulty || 'all';
    
    let filtered = allMemorizeWords;
    
    // 应用搜索
    if (searchTerm) {
      filtered = filtered.filter(w => matchesWordSearch(w, searchTerm));
    }
    
    // 应用难度筛选
    if (selectedDifficulty !== 'all') {
      filtered = filtered.filter(w => w.difficulty === selectedDifficulty);
    }
    
    // 渲染筛选后的列表
    renderWordList(elements.memorizeList, filtered, 'memorize');
  }

  // 搜索和筛选缓存词汇
  function filterCachedWords() {
    const searchTerm = (elements.cachedSearchInput?.value || '').toLowerCase().trim();
    const selectedDifficulty = document.querySelector('.difficulty-filter-btn.active[data-tab="cached"]')?.dataset.difficulty || 'all';
    
    let filtered = allCachedWords;
    
    // 应用搜索
    if (searchTerm) {
      filtered = filtered.filter(w => matchesWordSearch(w, searchTerm));
    }
    
    // 应用难度筛选
    if (selectedDifficulty !== 'all') {
      filtered = filtered.filter(w => w.difficulty === selectedDifficulty);
    }
    
    // 渲染筛选后的列表
    renderWordList(elements.cachedList, filtered, 'cached');
  }

  // 格式化日期
  function formatDate(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  // 删除词汇
  async function removeWord(word, type) {
    const list = type === 'learned' ? 'learnedWords' : 'memorizeList';
    try {
      const result = await chrome.runtime.sendMessage({ action: 'mutateWordList', list, operation: 'remove', word });
      if (!result?.success) throw new Error(result?.error || '删除失败');
      loadSettings();
    } catch (error) {
      showGlobalToast('删除词汇失败，请重试', 'error');
    }
  }

  // 加载统计数据
  function loadStats(result, learnedWords, memorizeList) {
    elements.statTotalWords.textContent = result.totalWords || 0;
    elements.statTodayWords.textContent = result.todayWords || 0;
    elements.statLearnedWords.textContent = (learnedWords || []).length;
    elements.statMemorizeWords.textContent = (memorizeList || []).length;
    
    const hits = result.cacheHits || 0;
    const misses = result.cacheMisses || 0;
    const total = hits + misses;
    const hitRate = total > 0 ? Math.round((hits / total) * 100) : 0;
    elements.statHitRate.textContent = hitRate + '%';
    
    chrome.storage.local.get('vocabmeld_word_cache', (data) => {
      const cache = data.vocabmeld_word_cache;
      const cacheSize = Array.isArray(cache) ? cache.length : 0;
      const checkedRadio = document.querySelector('input[name="cacheMaxSize"]:checked');
      const maxSize = checkedRadio ? parseInt(checkedRadio.value) : 2000;
      elements.statCacheSize.textContent = `${cacheSize}/${maxSize}`;
      elements.cacheProgress.style.width = (maxSize > 0 ? Math.min(100, cacheSize / maxSize * 100) : 0) + '%';
    });
  }

  // 保存设置（静默保存）
  async function saveSettings() {
    const currentRange = getCurrentDifficultyRange();
    // API 配置现在通过 saveEndpoints 单独保存，这里不再包含
    const settings = {
      theme: document.querySelector('input[name="theme"]:checked').value,
      nativeLanguage: elements.nativeLanguage.value,
      targetLanguage: elements.targetLanguage.value,
      difficultyLevel: currentRange.minLevel,
      difficultyRange: {
        min: currentRange.minLevel,
        max: currentRange.maxLevel
      },
      intensity: document.querySelector('input[name="intensity"]:checked').value,
      processMode: document.querySelector('input[name="processMode"]:checked')?.value || 'both',
      autoProcess: elements.autoProcess.checked,
      showPhonetic: elements.showPhonetic.checked,
      dictionaryType: document.querySelector('input[name="dictionaryType"]:checked')?.value || 'zh-en',
      showAddMemorize: elements.showAddMemorize.checked,
      cacheMaxSize: parseInt(document.querySelector('input[name="cacheMaxSize"]:checked').value),
      translationStyle: document.querySelector('input[name="translationStyle"]:checked').value,
      ttsVoice: elements.ttsVoice.value,
      ttsRate: parseFloat(elements.ttsRate.value),
      siteMode: document.querySelector('input[name="siteMode"]:checked').value,
      colorTheme: document.querySelector('input[name="colorTheme"]:checked')?.value || 'default',
      customTheme: customTheme,
      // 保存可修改的内置主题配置
      customizedThemes: {
        ocean: BUILT_IN_THEMES.ocean,
        forest: BUILT_IN_THEMES.forest,
        sunset: BUILT_IN_THEMES.sunset
      }
    };

    try {
      await chrome.storage.sync.set(settings);
      console.log('[VocabMeld] Settings saved automatically');
    } catch (error) {
      console.error('[VocabMeld] Failed to save settings:', error);
      showGlobalToast('设置保存失败，请检查存储空间后重试', 'error');
    }
  }

  const dirtySiteInputs = new Set();

  // 添加自动保存事件监听器
  function addAutoSaveListeners() {
    // 文本输入框 - 失焦时保存
    const textInputs = [
      elements.excludedSitesInput,
      elements.allowedSitesInput
    ].filter(Boolean);

    textInputs.forEach(input => {
      input.addEventListener('input', () => { dirtySiteInputs.add(input); });
      input.addEventListener('blur', async () => {
        if (!dirtySiteInputs.has(input)) return;
        const key = input === elements.excludedSitesInput ? 'excludedSites' : 'allowedSites';
        const value = input.value.split('\n').filter(s => s.trim());
        try {
          await chrome.storage.sync.set({ [key]: value });
          if (input.value.split('\n').filter(s => s.trim()).join('\n') === value.join('\n')) {
            dirtySiteInputs.delete(input);
          }
        } catch (error) {
          showGlobalToast('站点规则保存失败，请重试', 'error');
        }
      });
    });

    // 下拉框 - 改变时保存
    elements.nativeLanguage.addEventListener('change', () => debouncedSave(200));
    
    // 缓存上限 - 改变时保存
    elements.cacheMaxSizeRadios.forEach(radio => {
      radio.addEventListener('change', () => debouncedSave(200));
    });
    
    // 站点模式切换
    elements.siteModeRadios.forEach(radio => {
      radio.addEventListener('change', () => {
        updateSiteListVisibility(radio.value);
        debouncedSave(200);
      });
    });
    
    // 学习语言改变时，重新加载声音列表
    elements.targetLanguage.addEventListener('change', () => {
      debouncedSave(200);
      // 重新加载声音列表，并重置不匹配的声音设置
      loadVoices(elements.ttsVoice.value, true);
    });

    if (elements.difficultyRangeMin && elements.difficultyRangeMax) {
      const handleInput = (target) => handleDifficultyRangeInput(target);
      elements.difficultyRangeMin.addEventListener('input', () => handleInput(elements.difficultyRangeMin));
      elements.difficultyRangeMax.addEventListener('input', () => handleInput(elements.difficultyRangeMax));
      elements.difficultyRangeMin.addEventListener('change', () => handleInput(elements.difficultyRangeMin));
      elements.difficultyRangeMax.addEventListener('change', () => handleInput(elements.difficultyRangeMax));
    }

    // 单选按钮 - 改变时保存
    elements.intensityRadios.forEach(radio => {
      radio.addEventListener('change', () => debouncedSave(200));
    });

    elements.processModeRadios.forEach(radio => {
      radio.addEventListener('change', () => debouncedSave(200));
    });

    elements.translationStyleRadios.forEach(radio => {
      radio.addEventListener('change', () => debouncedSave(200));
    });

    // 主题 - 改变时立即应用并保存
    elements.themeRadios.forEach(radio => {
      radio.addEventListener('change', () => {
        applyTheme(radio.value);
        // 切换亮/暗主题时也需要更新预览颜色
        const colorTheme = document.querySelector('input[name="colorTheme"]:checked')?.value || 'default';
        updatePreviewColors(getColorTheme(colorTheme));
        debouncedSave(200);
      });
    });

    // 开关 - 改变时保存
    const checkboxes = [
      elements.autoProcess,
      elements.showPhonetic,
      elements.showAddMemorize
    ];

    checkboxes.forEach(checkbox => {
      checkbox.addEventListener('change', () => debouncedSave(200));
    });
    
    // 词典类型选择
    elements.dictionaryTypeRadios.forEach(radio => {
      radio.addEventListener('change', () => debouncedSave(200));
    });
    
    if (elements.difficultyPresetButtons?.length) {
      elements.difficultyPresetButtons.forEach(btn => {
        btn.addEventListener('click', () => {
          const minIdx = parseInt(btn.dataset.min, 10);
          const maxIdx = parseInt(btn.dataset.max, 10);
          if (!Number.isNaN(minIdx)) {
            elements.difficultyRangeMin.value = minIdx;
          }
          if (!Number.isNaN(maxIdx)) {
            elements.difficultyRangeMax.value = maxIdx;
          }
          updateDifficultyLabel();
          debouncedSave(200);
        });
      });
    }

    // 发音设置
    elements.ttsVoice.addEventListener('change', () => debouncedSave(200));
    
    elements.ttsRate.addEventListener('input', () => {
      elements.ttsRateValue.textContent = parseFloat(elements.ttsRate.value).toFixed(1);
    });
    elements.ttsRate.addEventListener('change', () => debouncedSave(200));
    
    // 测试发音按钮
    elements.testVoiceBtn.addEventListener('click', () => {
      const targetLang = elements.targetLanguage.value;
      const testTexts = {
        'en': 'Hello, this is a voice test.',
        'zh-CN': '你好，这是一个语音测试。',
        'zh-TW': '你好，這是一個語音測試。',
        'ja': 'こんにちは、これは音声テストです。',
        'ko': '안녕하세요, 음성 테스트입니다.',
        'fr': 'Bonjour, ceci est un test vocal.',
        'de': 'Hallo, dies ist ein Sprachtest.',
        'es': 'Hola, esta es una prueba de voz.'
      };
      const langCodes = {
        'en': 'en-US',
        'zh-CN': 'zh-CN',
        'zh-TW': 'zh-TW',
        'ja': 'ja-JP',
        'ko': 'ko-KR',
        'fr': 'fr-FR',
        'de': 'de-DE',
        'es': 'es-ES'
      };
      const testText = testTexts[targetLang] || testTexts['en'];
      const lang = langCodes[targetLang] || 'en-US';
      
      speakTextWithFallback(testText, lang);
    });
  }

  function getCurrentDifficultyRange() {
    const minValue = parseInt(elements.difficultyRangeMin?.value, 10);
    const maxValue = parseInt(elements.difficultyRangeMax?.value, 10);
    const minIndex = Number.isFinite(minValue) ? minValue : 0;
    const maxIndex = Number.isFinite(maxValue) ? maxValue : CEFR_LEVELS.length - 1;
    const safeMin = Math.max(0, Math.min(minIndex, maxIndex));
    const safeMax = Math.min(CEFR_LEVELS.length - 1, Math.max(minIndex, maxIndex));
    return {
      minIndex: safeMin,
      maxIndex: safeMax,
      minLevel: CEFR_LEVELS[safeMin] || 'A1',
      maxLevel: CEFR_LEVELS[safeMax] || 'C2'
    };
  }

  function handleDifficultyRangeInput(changedElement) {
    if (!elements.difficultyRangeMin || !elements.difficultyRangeMax) return;
    let minValue = parseInt(elements.difficultyRangeMin.value, 10);
    let maxValue = parseInt(elements.difficultyRangeMax.value, 10);
    if (Number.isNaN(minValue)) minValue = 0;
    if (Number.isNaN(maxValue)) maxValue = CEFR_LEVELS.length - 1;
    if (minValue > maxValue) {
      if (changedElement === elements.difficultyRangeMin) {
        minValue = maxValue;
        elements.difficultyRangeMin.value = maxValue;
      } else {
        maxValue = minValue;
        elements.difficultyRangeMax.value = minValue;
      }
    }
    updateDifficultyLabel();
    debouncedSave(200);
  }

  // 更新难度标签
  function updateDifficultyLabel() {
    if (!elements.selectedDifficulty) return;
    const range = getCurrentDifficultyRange();
    elements.selectedDifficulty.textContent = 
      range.minLevel === range.maxLevel ? range.minLevel : `${range.minLevel} - ${range.maxLevel}`;
    
    if (elements.difficultyRangeProgress) {
      const steps = CEFR_LEVELS.length - 1 || 1;
      const minPercent = (range.minIndex / steps) * 100;
      const maxPercent = (range.maxIndex / steps) * 100;
      elements.difficultyRangeProgress.style.left = `${minPercent}%`;
      elements.difficultyRangeProgress.style.width = `${Math.max(0, maxPercent - minPercent)}%`;
    }

    if (elements.difficultyPresetButtons?.length) {
      elements.difficultyPresetButtons.forEach(btn => {
        const btnMin = parseInt(btn.dataset.min, 10);
        const btnMax = parseInt(btn.dataset.max, 10);
        if (btnMin === range.minIndex && btnMax === range.maxIndex) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }
  }

  // 切换到指定页面
  function switchToSection(sectionId) {
    const hasSection = Array.from(elements.navItems).some(item => item.dataset.section === sectionId);
    const activeSectionId = hasSection ? sectionId : 'api';

    elements.navItems.forEach(item => {
      const active = item.dataset.section === activeSectionId;
      item.classList.toggle('active', active);
      if (active) {
        item.setAttribute('aria-current', 'page');
      } else {
        item.removeAttribute('aria-current');
      }
    });
    elements.sections.forEach(section => {
      section.classList.toggle('active', section.id === activeSectionId);
    });

    // 仅在主题样式页显示编辑器侧边栏
    const showThemeEditor = activeSectionId === 'style';
    if (elements.themeEditorSidebar) {
      elements.themeEditorSidebar.style.display = showThemeEditor ? '' : 'none';
    }
    elements.optionsContainer?.classList.toggle('theme-editor-open', showThemeEditor);
  }

  // 从 hash 加载页面
  function loadSectionFromHash() {
    switchToSection(window.location.hash.slice(1));
  }

  // 事件绑定
  function bindEvents() {
    // 导航切换
    elements.navItems.forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const section = item.dataset.section;
        
        // 更新 URL hash
        window.location.hash = section;
        
        switchToSection(section);
      });
    });

    // 监听 hash 变化（浏览器前进后退）
    window.addEventListener('hashchange', loadSectionFromHash);

    // API 节点相关事件
    if (elements.addEndpointBtn) {
      elements.addEndpointBtn.addEventListener('click', () => openEndpointModal(null, elements.addEndpointBtn));
    }

    if (elements.saveEndpointBtn) {
      elements.saveEndpointBtn.addEventListener('click', saveEndpoint);
    }

    if (elements.cancelEndpointBtn) {
      elements.cancelEndpointBtn.addEventListener('click', closeEndpointModal);
    }

    if (elements.cancelEndpointBtn2) {
      elements.cancelEndpointBtn2.addEventListener('click', closeEndpointModal);
    }

    if (elements.deleteEndpointBtn) {
      elements.deleteEndpointBtn.addEventListener('click', deleteEndpoint);
    }

    if (elements.testEndpointBtn) {
      elements.testEndpointBtn.addEventListener('click', testEndpointConnection);
    }

    // 预设选择变化时自动填充表单
    if (elements.endpointPreset) {
      elements.endpointPreset.addEventListener('change', () => {
        const presetId = elements.endpointPreset.value;
        if (presetId && API_PRESETS[presetId]) {
          const preset = API_PRESETS[presetId];
          try {
            if (elements.endpointUrl.value && new URL(elements.endpointUrl.value).origin !== new URL(preset.endpoint).origin) {
              elements.endpointApiKey.value = '';
            }
          } catch {
            elements.endpointApiKey.value = '';
          }
          elements.endpointName.value = preset.name;
          elements.endpointUrl.value = preset.endpoint;
          elements.endpointModel.value = preset.model;
          elements.endpointQpm.value = preset.qpm;
          updateEndpointUrlHint();
        }
      });
    }

    // 切换 API 密钥可见性
    if (elements.toggleEndpointApiKey) {
      elements.toggleEndpointApiKey.addEventListener('click', () => {
        const type = elements.endpointApiKey.type === 'password' ? 'text' : 'password';
        elements.endpointApiKey.type = type;
        elements.toggleEndpointApiKey.setAttribute('aria-label', type === 'password' ? '显示 API 密钥' : '隐藏 API 密钥');
      });
    }

    // 地址输入时实时提示实际请求地址
    if (elements.endpointUrl) {
      elements.endpointUrl.addEventListener('input', updateEndpointUrlHint);
    }

    document.addEventListener('keydown', (e) => {
      if (!elements.endpointModal?.classList.contains('show')) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        closeEndpointModal();
        return;
      }

      if (e.key !== 'Tab') return;

      const focusable = getEndpointModalFocusableElements();
      if (focusable.length === 0) {
        e.preventDefault();
        elements.endpointModal.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;
      if (!focusable.includes(activeElement) ||
          (e.shiftKey && activeElement === first) ||
          (!e.shiftKey && activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    });

    // 点击弹窗背景关闭（仅完整外部点击才关闭）
    if (elements.endpointModal) {
      elements.endpointModal.addEventListener('pointerdown', (e) => {
        endpointModalPointerDownOnOverlay = (e.target === elements.endpointModal);
      });
      elements.endpointModal.addEventListener('pointerup', (e) => {
        const pointerUpOnOverlay = (e.target === elements.endpointModal);
        if (endpointModalPointerDownOnOverlay && pointerUpOnOverlay) {
          closeEndpointModal();
        }
        endpointModalPointerDownOnOverlay = false;
      });
      elements.endpointModal.addEventListener('pointercancel', () => {
        endpointModalPointerDownOnOverlay = false;
      });
    }

    // 词汇标签切换
    elements.wordTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const tabName = tab.dataset.tab;

        elements.wordTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');

        document.querySelectorAll('.word-list').forEach(list => {
          list.classList.toggle('hidden', list.dataset.tab !== tabName);
        });
        
        // 显示/隐藏搜索和筛选器
        document.querySelectorAll('.word-filters').forEach(filter => {
          filter.classList.toggle('hidden', filter.dataset.tab !== tabName);
        });
      });
    });

    // 初始化时检查当前激活的标签
    const activeTab = document.querySelector('.word-tab.active');
    if (activeTab) {
      const tabName = activeTab.dataset.tab;
      document.querySelectorAll('.word-filters').forEach(filter => {
        filter.classList.toggle('hidden', filter.dataset.tab !== tabName);
      });
    }

    // 搜索输入事件（防抖，避免每次按键都重新渲染整个列表）
    const debounceSearch = (fn, delay = 150) => {
      let timer = null;
      return () => {
        clearTimeout(timer);
        timer = setTimeout(fn, delay);
      };
    };

    elements.learnedSearchInput?.addEventListener('input', debounceSearch(filterLearnedWords));
    elements.memorizeSearchInput?.addEventListener('input', debounceSearch(filterMemorizeWords));
    elements.cachedSearchInput?.addEventListener('input', debounceSearch(filterCachedWords));

    // 难度筛选按钮事件
    elements.difficultyFilterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        // 只激活同一tab的按钮
        document.querySelectorAll(`.difficulty-filter-btn[data-tab="${tab}"]`).forEach(b => {
          b.classList.remove('active');
        });
        btn.classList.add('active');
        
        // 根据tab调用对应的筛选函数
        if (tab === 'learned') {
          filterLearnedWords();
        } else if (tab === 'memorize') {
          filterMemorizeWords();
        } else if (tab === 'cached') {
          filterCachedWords();
        }
      });
    });

    // 清空按钮
    elements.clearLearnedBtn.addEventListener('click', async () => {
      if (confirm('确定要清空所有已学会词汇吗？')) {
        await clearData('clearLearnedWords');
      }
    });

    elements.clearMemorizeBtn.addEventListener('click', async () => {
      if (confirm('确定要清空需记忆列表吗？')) {
        await clearData('clearMemorizeList');
      }
    });

    elements.clearCacheBtn.addEventListener('click', async () => {
      if (confirm('确定要清空词汇缓存吗？')) {
        await clearData('clearCache');
      }
    });

    async function clearData(action, extra = {}) {
      try {
        const result = await chrome.runtime.sendMessage({ action, ...extra });
        if (!result?.success) throw new Error(result?.error || '操作失败');
        loadSettings();
        return true;
      } catch (error) {
        showGlobalToast('操作失败，请重试', 'error');
        return false;
      }
    }

    // 统计重置
    elements.resetTodayBtn.addEventListener('click', async () => {
      await clearData('resetStats', { todayOnly: true });
    });

    elements.resetAllBtn.addEventListener('click', async () => {
      if (confirm('确定要重置所有数据吗？这将清空所有统计和词汇列表。')) {
        for (const action of ['clearLearnedWords', 'clearMemorizeList', 'clearCache', 'resetStats']) {
          if (!await clearData(action)) break;
        }
      }
    });

    async function collectBackupData() {
      const exportData = {
        version: '1.0',
        exportDate: new Date().toISOString()
      };

      // 获取 sync 存储的数据
      const syncData = await chrome.storage.sync.get(null);
      
      // 根据勾选项添加数据
      if (elements.exportSettings.checked) {
        const includeApiKeys = elements.exportApiKeys.checked;
        const apiEndpoints = includeApiKeys ? syncData.apiEndpoints
          : syncData.apiEndpoints?.map(endpoint => ({ ...endpoint, apiKey: '' }));
        const apiConfigs = includeApiKeys ? syncData.apiConfigs
          : syncData.apiConfigs && Object.fromEntries(
            Object.entries(syncData.apiConfigs).map(([name, config]) => [name, { ...config, apiKey: '' }])
          );
        exportData.settings = {
          apiEndpoints,
          apiEndpoint: syncData.apiEndpoint,
          apiKey: includeApiKeys ? syncData.apiKey : '',
          modelName: syncData.modelName,
          apiConfigs,
          currentApiConfig: syncData.currentApiConfig,
          nativeLanguage: syncData.nativeLanguage,
          targetLanguage: syncData.targetLanguage,
          difficultyLevel: syncData.difficultyLevel,
          difficultyRange: syncData.difficultyRange,
          intensity: syncData.intensity,
          processMode: syncData.processMode,
          autoProcess: syncData.autoProcess,
          showPhonetic: syncData.showPhonetic,
          dictionaryType: syncData.dictionaryType,
          showAddMemorize: syncData.showAddMemorize,
          cacheMaxSize: syncData.cacheMaxSize,
          translationStyle: syncData.translationStyle,
          theme: syncData.theme,
          colorTheme: syncData.colorTheme,
          customTheme: syncData.customTheme,
          customizedThemes: syncData.customizedThemes,
          ttsVoice: syncData.ttsVoice,
          ttsRate: syncData.ttsRate,
          siteMode: syncData.siteMode,
          excludedSites: syncData.excludedSites,
          allowedSites: syncData.allowedSites
        };
      }
      
      if (elements.exportWords.checked) {
        // 词汇列表存储在 local 中
        const localWords = await chrome.storage.local.get(['learnedWords', 'memorizeList']);
        exportData.learnedWords = localWords.learnedWords || [];
        exportData.memorizeList = localWords.memorizeList || [];
      }
      
      if (elements.exportStats.checked) {
        exportData.stats = {
          totalWords: syncData.totalWords,
          todayWords: syncData.todayWords,
          lastResetDate: syncData.lastResetDate,
          cacheHits: syncData.cacheHits,
          cacheMisses: syncData.cacheMisses
        };
      }
      
      if (elements.exportCache.checked) {
        const localData = await chrome.storage.local.get('vocabmeld_word_cache');
        exportData.cache = localData.vocabmeld_word_cache || [];
      }

      if (!elements.exportSettings.checked && !elements.exportWords.checked &&
          !elements.exportStats.checked && !elements.exportCache.checked) {
        throw new Error('请至少选择一项备份内容');
      }
      return exportData;
    }

    // 导出数据
    elements.exportDataBtn.addEventListener('click', async () => {
      try {
        const exportData = await collectBackupData();
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `vocabmeld-backup-${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
      } catch (error) {
        showGlobalToast(`导出失败：${error.message}`, 'error');
      }
    });

    async function restoreBackupData(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          typeof data.version !== 'string' || !data.version ||
          !['settings', 'learnedWords', 'memorizeList', 'stats', 'cache'].some(key => key in data)) {
        throw new Error('无效的备份文件');
      }
      if ((data.settings && (typeof data.settings !== 'object' || Array.isArray(data.settings))) ||
          (data.stats && (typeof data.stats !== 'object' || Array.isArray(data.stats))) ||
          ['learnedWords', 'memorizeList', 'cache'].some(key => key in data && !Array.isArray(data[key]))) {
        throw new Error('备份数据格式不正确');
      }
      if ((data.settings?.apiEndpoints && !Array.isArray(data.settings.apiEndpoints)) ||
          (data.learnedWords && data.learnedWords.some(item => typeof item?.original !== 'string')) ||
          (data.memorizeList && data.memorizeList.some(item => typeof item?.word !== 'string'))) {
        throw new Error('备份数据格式不正确');
      }
      const syncUpdates = {};
      const localUpdates = {};
      const settingsKeys = [
        'apiEndpoints', 'apiEndpoint', 'apiKey', 'modelName', 'apiConfigs', 'currentApiConfig',
        'nativeLanguage', 'targetLanguage', 'difficultyLevel', 'difficultyRange', 'intensity',
        'processMode', 'autoProcess', 'showPhonetic', 'dictionaryType', 'showAddMemorize',
        'cacheMaxSize', 'translationStyle', 'theme', 'colorTheme', 'customTheme', 'customizedThemes',
        'ttsVoice', 'ttsRate', 'siteMode', 'excludedSites', 'allowedSites'
      ];
      const statsKeys = ['totalWords', 'todayWords', 'lastResetDate', 'cacheHits', 'cacheMisses'];
      for (const key of settingsKeys) {
        if (Object.hasOwn(data.settings || {}, key)) syncUpdates[key] = data.settings[key];
      }
      for (const key of statsKeys) {
        if (Object.hasOwn(data.stats || {}, key)) syncUpdates[key] = data.stats[key];
      }
      if (data.learnedWords) localUpdates.learnedWords = data.learnedWords;
      if (data.memorizeList) localUpdates.memorizeList = data.memorizeList;
      if (data.cache) {
        const seenKeys = new Set();
        localUpdates.vocabmeld_word_cache = data.cache.filter(item => {
          if (!item?.key || seenKeys.has(item.key)) return false;
          seenKeys.add(item.key);
          return true;
        });
      }
      const result = await chrome.runtime.sendMessage({ action: 'restoreData', syncUpdates, localUpdates });
      if (!result?.success) throw new Error(result?.error || '恢复失败');
    }

    async function webdavRequest(method, body) {
      const url = new URL(elements.webdavUrl.value.trim());
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
          url.pathname.endsWith('/')) {
        throw new Error('请输入不含凭据、查询参数或片段的 HTTPS 备份文件地址');
      }
      const username = elements.webdavUsername.value;
      const password = elements.webdavPassword.value;
      if (!username || !password || username.includes(':')) {
        throw new Error('请输入 WebDAV 用户名和密码（用户名不能包含冒号）');
      }
      const bytes = new TextEncoder().encode(`${username}:${password}`);
      const authorization = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
      const response = await fetch(url.href, {
        method,
        headers: {
          Authorization: `Basic ${authorization}`,
          ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {})
        },
        body,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer'
      });
      if (!response.ok) throw new Error(`WebDAV 请求失败：HTTP ${response.status}`);
      return response;
    }

    elements.webdavUpload.addEventListener('click', async () => {
      if (!confirm('上传会覆盖该地址已有的备份，确定继续吗？')) return;
      elements.webdavUpload.disabled = true;
      try {
        const data = await collectBackupData();
        await webdavRequest('PUT', JSON.stringify(data));
        showGlobalToast('WebDAV 备份成功', 'success');
      } catch (error) {
        showGlobalToast(`WebDAV 备份失败：${error.message}`, 'error');
      } finally {
        elements.webdavUpload.disabled = false;
      }
    });

    elements.webdavRestore.addEventListener('click', async () => {
      if (!confirm('恢复将覆盖备份中包含的本地数据，确定继续吗？')) return;
      elements.webdavRestore.disabled = true;
      try {
        const response = await webdavRequest('GET');
        const blob = await response.blob();
        if (blob.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 10 MB');
        const data = JSON.parse(await blob.text());
        await restoreBackupData(data);
        alert('恢复成功！页面将刷新。');
        location.reload();
      } catch (error) {
        showGlobalToast(`WebDAV 恢复失败：${error.message}`, 'error');
      } finally {
        elements.webdavRestore.disabled = false;
      }
    });

    // 导入数据
    elements.importDataBtn.addEventListener('click', () => {
      elements.importFileInput.click();
    });

    elements.importFileInput.addEventListener('change', async (e) => {
      const input = e.target;
      const file = input.files[0];
      if (!file) return;

      try {
        if (file.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 10 MB');
        const text = await file.text();
        const data = JSON.parse(text);

        if (!confirm('导入将覆盖现有数据，确定继续吗？')) return;
        await restoreBackupData(data);

        alert('导入成功！页面将刷新。');
        location.reload();
      } catch (err) {
        alert('导入失败：' + err.message);
      } finally {
        // 无论成功、取消还是失败都重置，保证再次选择同一个文件还能触发 change
        input.value = '';
      }
    });

    // ============ 主题样式事件 ============
    // 主题选择变化
    elements.colorThemeRadios.forEach(radio => {
      radio.addEventListener('change', () => {
        const themeId = radio.value;
        updatePreviewColors(getColorTheme(themeId));
        updateThemeEditorState(themeId);
        debouncedSave(200);
      });
    });
    
    // 初始化编辑器状态
    const initialTheme = document.querySelector('input[name="colorTheme"]:checked')?.value || 'default';
    updateThemeEditorState(initialTheme);

    // 导入主题按钮
    elements.importThemeBtn?.addEventListener('click', () => {
      const css = prompt('请粘贴主题 CSS 代码:');
      if (css) {
        const parsed = parseThemeCss(css);
        if (parsed) {
          const selectedThemeId = document.querySelector('input[name="colorTheme"]:checked')?.value;
          if (selectedThemeId && selectedThemeId !== 'default') {
            // 更新当前选中的主题
            if (selectedThemeId === 'custom') {
              customTheme = parsed;
              syncCustomThemeOption();
            } else {
              BUILT_IN_THEMES[selectedThemeId] = parsed;
            }
            updatePreviewColors(parsed);
            updateThemeEditorState(selectedThemeId);
            saveSettings();
            alert('主题导入成功！');
          } else {
            alert('请先选择一个可编辑的主题（海洋蓝/森林绿/日落橙）');
          }
        } else {
          alert('无法解析主题 CSS，请检查格式是否正确。');
        }
      }
    });

    // 导出主题按钮
    elements.exportThemeBtn?.addEventListener('click', () => {
      const selectedTheme = document.querySelector('input[name="colorTheme"]:checked')?.value;
      const theme = getColorTheme(selectedTheme);
      if (theme) {
        const css = generateThemeCss(theme);
        navigator.clipboard.writeText(css).then(() => {
          alert('主题 CSS 已复制到剪贴板！');
        }).catch(() => {
          prompt('复制以下主题 CSS:', css);
        });
      }
    });

    elements.primaryColor?.addEventListener('input', updateColorValues);
    elements.cardBgColor?.addEventListener('input', updateColorValues);
    elements.cardBgLightColor?.addEventListener('input', updateColorValues);
    elements.underlineColor?.addEventListener('input', updateColorValues);
    elements.hoverBgColor?.addEventListener('input', updateColorValues);
    elements.tooltipWordColor?.addEventListener('input', updateColorValues);
    elements.wordColor?.addEventListener('input', updateColorValues);
    elements.originalColor?.addEventListener('input', updateColorValues);
    
    // 译文/原文颜色启用切换
    elements.wordColorEnabled?.addEventListener('change', () => {
      elements.wordColor.disabled = !elements.wordColorEnabled.checked;
      document.getElementById('wordColorValue').textContent = 
        elements.wordColorEnabled.checked ? elements.wordColor.value : '保持原样';
    });
    elements.originalColorEnabled?.addEventListener('change', () => {
      elements.originalColor.disabled = !elements.originalColorEnabled.checked;
      document.getElementById('originalColorValue').textContent = 
        elements.originalColorEnabled.checked ? elements.originalColor.value : '保持原样';
    });

    // 保存主题（实时保存）
    elements.saveThemeBtn?.addEventListener('click', () => {
      const selectedThemeId = document.querySelector('input[name="colorTheme"]:checked')?.value;
      
      // 默认紫不可修改
      if (selectedThemeId === 'default') return;
      
      const name = elements.themeNameInput.value.trim() || getColorTheme(selectedThemeId).name || '自定义';
      const primary = elements.primaryColor.value;
      
      const updatedTheme = {
        name,
        primary,
        underline: hexToRgba(elements.underlineColor.value, 0.6),
        hoverBg: hexToRgba(elements.hoverBgColor.value, 0.15),
        tooltipWord: elements.tooltipWordColor.value,
        underlineWidth: elements.underlineWidth.value,
        underlineStyle: elements.underlineStyle.value,
        wordColor: elements.wordColorEnabled.checked ? elements.wordColor.value : '',
        originalColor: elements.originalColorEnabled.checked ? elements.originalColor.value : '',
        cardBg: elements.cardBgColor.value,
        cardBgLight: elements.cardBgLightColor.value
      };
      
      // 更新内置主题
      if (selectedThemeId === 'custom') {
        customTheme = updatedTheme;
      } else {
        BUILT_IN_THEMES[selectedThemeId] = updatedTheme;
      }
      
      // 更新显示
      elements.themeEditorTitle.textContent = name;
      
      // 更新配色选择器中的预览
      const previewEl = document.querySelector(`input[name="colorTheme"][value="${selectedThemeId}"]`)
        ?.closest('.color-theme-option')
        ?.querySelector('.color-theme-preview');
      if (previewEl) {
        previewEl.style.setProperty('--preview-underline', updatedTheme.underline);
        previewEl.style.setProperty('--preview-bg', updatedTheme.hoverBg);
        previewEl.style.setProperty('--underline-width', updatedTheme.underlineWidth);
        previewEl.style.setProperty('--underline-style', updatedTheme.underlineStyle);
        // 置空即移除变量，卡片回落到默认样式
        previewEl.style.setProperty('--word-color', updatedTheme.wordColor || '');
        previewEl.style.setProperty('--original-color', updatedTheme.originalColor || '');
      }
      
      // 更新名称
      const nameEl = document.querySelector(`input[name="colorTheme"][value="${selectedThemeId}"]`)
        ?.closest('.color-theme-option')
        ?.querySelector('.color-theme-name');
      if (nameEl) {
        nameEl.textContent = name;
      }
      
      updatePreviewColors(updatedTheme);
      saveSettings();
    });

    // 添加自动保存事件监听器
    addAutoSaveListeners();
  }

  // 初始化
  bindEvents();
  loadSettings();
  loadSectionFromHash(); // 从 hash 恢复页面

  // 监听 storage 变化（实时响应其他页面的主题切换）
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') {
      for (const [key, input] of [['excludedSites', elements.excludedSitesInput], ['allowedSites', elements.allowedSitesInput]]) {
        if (changes[key] && !dirtySiteInputs.has(input)) {
          input.value = (changes[key].newValue || []).join('\n');
        }
      }
    }
    if (areaName === 'sync' && changes.theme) {
      const newTheme = changes.theme.newValue;
      applyTheme(newTheme);
      elements.themeRadios.forEach(radio => {
        radio.checked = radio.value === newTheme;
      });
    }
  });
});
