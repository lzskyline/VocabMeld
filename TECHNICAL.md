# VocabMeld 技术文档

本文档描述当前实现的技术方案，可作为复刻或二次开发的参考；改动代码后请同步更新这里。

---

## 目录

- [项目结构](#项目结构)
- [技术栈](#技术栈)
- [架构设计](#架构设计)
- [核心流程](#核心流程)
- [LLM Prompt 设计](#llm-prompt-设计)
- [数据结构设计](#数据结构设计)
- [存储方案](#存储方案)
- [性能优化策略](#性能优化策略)
- [开发指南](#开发指南)
- [权限说明](#权限说明)
- [关键实现细节](#关键实现细节)
- [CEFR 难度体系](#cefr-难度体系)

---

## 项目结构

```
VocabMeld/
├── _locales/                    # 扩展名称与描述的国际化
│   ├── en/messages.json
│   └── zh_CN/messages.json
├── assets/                      # README 用的截图与打赏图，扩展运行时不加载
├── css/
│   ├── content.css              # 注入页面的样式（替换词汇、悬浮卡片）
│   ├── options.css              # 设置页面样式
│   └── popup.css                # 弹出窗口样式
├── icons/                       # 扩展图标，icon.svg 为源文件
├── js/
│   ├── background.js            # Service Worker：节点轮询、API 与词典代理、TTS、右键菜单、存储串行队列
│   ├── content.js               # 内容脚本：分段、翻译、替换、词卡（约 2900 行）
│   ├── options.js               # 设置页面脚本
│   └── popup.js                 # 弹出窗口脚本
├── scripts/build.js             # 打包前检查与图标生成器
├── tests/                       # node --test 回归测试
├── manifest.json                # Manifest V3 配置
├── options.html                 # 设置页面
├── popup.html                   # 弹出窗口
└── package.json
```

扩展没有打包步骤：manifest 与页面直接引用源码文件，四个脚本各自独立，不共享模块。

---

## 技术栈

- **Chrome Extension Manifest V3**
- **Vanilla JavaScript (ES6+)**：无框架、无打包器
- **CSS Variables + Modern CSS**：动态主题支持
- **Chrome Storage API**：sync 存配置，local 存词表、缓存与节点用量
- **Chrome TTS API**：单词发音，页面内回退到 Web Speech
- **Intersection Observer API**：视口检测，懒加载
- **MutationObserver API**：监听 DOM 变化，处理动态内容

---

## 架构设计

```
┌───────────────────────────────────────────────────────────────┐
│                          Chrome 扩展                           │
├───────────────┬─────────────────────────┬─────────────────────┤
│  background   │     content script      │   options / popup   │
│ (Service      │     (注入网页)           │   (扩展页面)         │
│  Worker)      │                         │                     │
├───────────────┼─────────────────────────┼─────────────────────┤
│ • 节点轮询     │ • 视口懒加载与分段        │ • 配置读写           │
│ • API 代理     │ • 语言检测与候选词提取     │ • 词汇与缓存管理      │
│ • 词典代理     │ • 文本替换与词卡          │ • 备份与恢复         │
│ • TTS         │ • 词缓存与统计            │ • 主题编辑           │
│ • 存储串行队列  │                         │                     │
└───────────────┴─────────────────────────┴─────────────────────┘
```

数据流：

1. content script 收集进入视口的容器，切成段落，按语言分组，每组发一次 `apiRequest`；请求体只有 `messages`，不携带端点与密钥。
2. background 从存储里挑一个已启用且未超 QPM 的节点调用 API，失败时换下一个节点重试，最多 3 次。
3. content script 先应用缓存命中的词，再应用接口返回的词；缓存与统计的写入都经后台串行队列合并，避免多标签页互相覆盖。

---

## 核心流程

### 1. 页面分段与懒加载

`setupIntersectionObserver()` 用 `rootMargin: 500px` 观察容器，进入视口的容器进入 `pendingContainers`；`processPendingContainers`（防抖 100ms）每轮最多取 20 个容器（`MAX_SEGMENTS_PER_BATCH`）。

每个容器：

- 文本少于 20 个字符，或 `isCodeText()` 判定为代码时跳过
- 用 `generateFingerprint(text, getElementPath(container))` 去重，处理过的指纹不再处理
- 已学会的词先从文本里剔除，再交给接口
- 段落文本最多取前 2000 个字符

### 2. 批处理与请求节奏

- 每个请求最多合并 5 个段落（`MAX_SEGMENTS_PER_REQUEST`），请求之间间隔 1 秒（`REQUEST_INTERVAL_MS`）
- `processBatchSegments()` 先按 `detectLanguage()` 分组，同语言的段落合并成一次请求；不同语言混在一起时，语言判断会被数量占优的那种带偏
- 每轮处理都带着 `processingGeneration`，禁用扩展或站点规则变化后，在途结果会被丢弃

### 3. 词缓存

- 内存里是一个 Map，键为 `word:sourceLang:targetLang`（词统一小写），访问时移到末尾实现 LRU，超出 `cacheMaxSize` 淘汰最早的
- 持久化不直接写存储，而是把脏键交给后台 `mergeWordCache` 串行合并
- 中文少于 2 个字、纯 ASCII 英文少于 5 个字符的词不入缓存
- 缓存保存所有难度的词，展示时再按用户区间过滤

### 4. 文本替换与词卡

- `applyReplacements()` 用 Range API 精确替换文本节点，`renderReplacementContent()` 按翻译样式生成译文与原文
- 替换词带 `tabindex=0`；词卡挂在 body 末尾，Tab 进不去，所以回车或空格会把焦点送进词卡，词卡嵌在链接或按钮里时保留宿主的激活行为
- 词卡位置由 `getTooltipPosition()` 计算，保证不越出视口
- `getDictionaryWord()` 统一词卡查询词与 `prefetchDictionaryData()` 的预取词，避免预取与展示查的不是同一个词

### 5. 语言检测

`detectLanguage()` 先按字符集比例判断日、韩、中，其余交给 `detectLatinLanguage()`：拉丁字母语言用高频虚词区分英、法、德、西。

- 唯一词数少于 5 直接返回英语，避免单个词误判
- 命中数不少于 4，或不少于 2 且命中比例不低于 10%，并且高于英语得分时才认定为该语言

### 6. 难度与强度

- `isDifficultyCompatible()` 把 CEFR 等级换算成索引，判断是否落在用户区间内
- `INTENSITY_CONFIG` 控制每段替换词数：较少 4 个、适中 8 个、较多 14 个

---

## LLM Prompt 设计

### 翻译请求

content script 发给后台的请求体：

```javascript
{
  messages: [
    { role: 'system', content: '你是一个专业的语言学习助手。始终返回有效的 JSON 格式。' },
    { role: 'user', content: prompt }
  ],
  temperature: 0.3,
  max_tokens: 8192
}
```

`prompt` 要求模型只返回 JSON 数组，每个元素包含 `original`、`translation`、`phonetic`、`difficulty`，并给出目标词数、难度区间与翻译方向。

### 响应解析

- 先 `JSON.parse`，失败则从文本里匹配最外层的数组片段
- 用 `isValidTranslationItem()` 过滤掉缺 `original` 或 `translation` 的条目
- 接口失败时段落不会标记为已处理，下一轮可以重试

---

## 数据结构设计

### 缓存项

```typescript
interface CacheItem {
  key: string;           // word:sourceLang:targetLang
  translation: string;
  phonetic: string;
  difficulty: string;    // CEFR 等级
  timestamp: number;
}
```

### 已学会词汇与需记忆词汇

```typescript
interface LearnedWord {
  original: string;      // 原词
  word: string;          // 译文
  difficulty: string;
  addedAt: number;
}

interface MemorizeWord {
  word: string;          // 要记住的词
  translation?: string;
  phonetic?: string;
  difficulty?: string;
  addedAt: number;
}
```

### API 节点

```typescript
interface ApiEndpoint {
  id: string;
  name: string;
  endpoint: string;
  apiKey: string;
  model: string;
  qpm: number;           // 0 表示不限速
  enabled: boolean;
}
```

### 主题配置

```typescript
interface ThemeConfig {
  primary: string;           // 主色调
  underline: string;         // 下划线颜色
  hoverBg: string;           // 悬停背景色
  tooltipWord: string;       // 词卡单词颜色
  underlineWidth: string;
  underlineStyle: string;    // solid / dashed / dotted / wavy
  wordColor: string;         // 译文颜色，空表示保持原样
  originalColor: string;     // 原文颜色，空表示保持原样
  cardBg?: string;
  cardBgLight?: string;
}
```

---

## 存储方案

### chrome.storage.sync（配置，有配额限制）

| 键名 | 类型 | 说明 |
|------|------|------|
| apiEndpoints | ApiEndpoint[] | 节点列表 |
| apiEndpoint / apiKey / modelName | string | 当前启用节点的镜像，供旧版本兼容 |
| nativeLanguage / targetLanguage | string | 母语与学习语言 |
| difficultyLevel / difficultyRange | string / object | 难度与区间 |
| intensity / processMode | string | 替换强度、处理范围 |
| autoProcess / showPhonetic / showAddMemorize | boolean | 行为开关 |
| dictionaryType / translationStyle | string | 词典类型、翻译样式 |
| cacheMaxSize | number | 缓存上限 |
| theme / colorTheme | string | 界面主题与配色 |
| customTheme / customizedThemes | object | 旧版自定义配色与可编辑的内置配色 |
| ttsVoice / ttsRate | string / number | 发音设置 |
| enabled | boolean | 扩展开关 |
| siteMode / excludedSites / allowedSites | string / string[] | 站点规则 |
| totalWords / todayWords / lastResetDate | number / string | 统计与跨日重置 |
| cacheHits / cacheMisses | number | 缓存命中统计 |

### chrome.storage.local（词表、缓存与用量）

| 键名 | 类型 | 说明 |
|------|------|------|
| learnedWords | LearnedWord[] | 已学会词汇 |
| memorizeList | MemorizeWord[] | 需记忆词汇 |
| vocabmeld_word_cache | CacheItem[] | 词汇缓存 |
| endpointUsage | object | 各节点最近一分钟的请求时间戳 |

词表放在 local 是为了避开 sync 的 8 KB 限制；升级时后台把 sync 里的旧词表合并到 local，写入成功后才删除旧数据。

---

## 性能优化策略

1. **视口优先**：IntersectionObserver 提前 500px 开始加载，只处理看得见的容器
2. **DOM 变化防抖**：MutationObserver 回调防抖 500ms，并带 2 秒的最大等待，避免频繁变化的页面永远不执行
3. **请求节奏**：每个请求最多 5 个段落、间隔 1 秒，并按语言分组，减少请求数同时不触发速率限制
4. **缓存优先**：先应用缓存命中的词，未缓存的词异步补齐，不阻塞页面
5. **指纹去重**：同一段文本只处理一次
6. **串行写入**：词表、缓存与统计的写入都经后台队列，多标签页并发不会互相覆盖
7. **统计批量写**：统计先在内存累加，约 2 秒写一次，降低 sync 写入频率

---

## 开发指南

### 环境要求

- Chrome 88+
- Node.js 18+（测试与打包前检查）

### 本地调试

1. 打开 `chrome://extensions/`
2. 开启开发者模式
3. 点击加载已解压的扩展程序，选择项目根目录

### 修改后刷新

- 修改 `js/content.js`、`js/popup.js`、`js/options.js`：在扩展页点击刷新，再刷新目标页面
- 修改 `js/background.js`：在扩展页点击刷新
- 修改 CSS：刷新目标页面即可

### 调试技巧

```javascript
// 查看缓存
chrome.storage.local.get('vocabmeld_word_cache', console.log);

// 查看配置
chrome.storage.sync.get(null, console.log);
```

### 构建发布

```bash
npm test         # 回归测试
npm run build    # 打包前检查：manifest 引用、页面引用、脚本语法
npm run icons    # 生成图标生成器页面（可选，生成后请删除）
```

上传商店时把项目目录打成 zip，并排除 README、TECHNICAL.md、assets/、tests/、scripts/ 与 .gitignore：扩展运行时不加载它们，留着只会增大包体。

---

## 权限说明

| 权限 | 用途 |
|------|------|
| `storage` | 保存设置、词表与缓存 |
| `activeTab` | 获取当前标签页信息 |
| `contextMenus` | 右键菜单：添加到需记忆列表、处理当前页面 |
| `tts` | 单词发音 |
| `host_permissions: <all_urls>` | 在所有网站上提供翻译 |

---

## 关键实现细节

### API 请求代理

content script 只发送请求体，端点与密钥由后台从存储里取，页面无法指定任意地址：

```javascript
// content.js
chrome.runtime.sendMessage({ action: 'apiRequest', body }, response => {
  if (response.success) { /* 处理 response.data */ }
});

// background.js：轮询挑节点、记录用量，失败时换节点重试
```

节点选择与用量记录串行执行，避免并发请求同时读写用量而超出 QPM；节点被删除后，它的用量记录会在下一次记录时清掉。

节点地址可以填完整接口地址，也可以只填到版本段的基础地址（例如 `https://dashscope.aliyuncs.com/compatible-mode/v1`）：请求时由 `resolveApiEndpoint()` 补上 `/chat/completions`。旧版存储里的完整地址原样使用，其他自定义路径不改写。Gemini 的模型名在 URL 里，由 `resolveGeminiEndpoint()` 按节点配置的模型生成。

### 通用 fetch 代理

词典请求走后台 `fetchProxy`，只允许 HTTPS 的 dict.youdao.com 与 en.wiktionary.org，其他地址一律拒绝。

### 存储串行队列与恢复

`queueStorageMutation()` 把词表、缓存、统计的写入排成队列。备份恢复 `restoreData` 只接受来自扩展页面的请求，并且只写入白名单里的键。

### 动态主题

`applyColorTheme()` 往页面注入一个 style 元素。波浪下划线用 `text-decoration` 实现，因为 `border-style` 不支持 wavy；主色不是 `#rrggbb` 时，渐变终点色保持原值，不会算出无效颜色。

---

## CEFR 难度体系

| 等级 | 描述 | 词汇特征 | 示例 |
|------|------|----------|------|
| A1 | 入门级 | 最基础的日常词汇 | hello, thank you, yes |
| A2 | 初级 | 简单日常交流词汇 | weather, family, happy |
| B1 | 中级 | 一般性话题词汇 | opinion, experience, difference |
| B2 | 中高级 | 抽象概念词汇 | consequence, implement, significant |
| C1 | 高级 | 专业/学术词汇 | ubiquitous, paradigm, pragmatic |
| C2 | 精通级 | 罕见/文学词汇 | ephemeral, quintessential, serendipity |
