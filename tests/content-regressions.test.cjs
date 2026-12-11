const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('js/content.js', 'utf8');

function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing source section: ${start}`);
  return source.slice(first, last);
}

const matcher = section('  function targetWordPattern(', '  async function processSpecificWords(');

test('container discovery includes semantic paragraphs with nested or split short text nodes', () => {
  const paragraphWithNestedText = {
    tagName: 'P',
    childNodes: [{ nodeType: 1 }],
    textContent: 'A paragraph whose content is entirely inside inline elements.'
  };
  const paragraphWithSplitText = {
    tagName: 'P',
    childNodes: [
      { nodeType: 3, textContent: 'Short ' },
      { nodeType: 3, textContent: 'text nodes ' },
      { nodeType: 3, textContent: 'combine.' }
    ],
    textContent: 'Short text nodes combine.'
  };
  const wrapper = { tagName: 'ARTICLE', childNodes: [], textContent: paragraphWithNestedText.textContent };
  const nodes = [paragraphWithNestedText, paragraphWithSplitText, wrapper];
  const context = {
    Node: { TEXT_NODE: 3 },
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 },
    shouldSkipNode: () => false,
    document: {
      createTreeWalker(root, type, filter) {
        const accepted = nodes.filter(node => filter.acceptNode(node) === 1);
        let index = 0;
        return { nextNode: () => accepted[index++] || null };
      }
    }
  };
  const discovery = section('  function findTextContainers(', '  function getTextContent(');
  vm.runInNewContext(discovery + '\nthis.find = findTextContainers;', context);
  const found = context.find({});
  assert.equal(found.length, 2);
  assert.equal(found[0], paragraphWithNestedText);
  assert.equal(found[1], paragraphWithSplitText);
});

test('word matching escapes metacharacters and respects Unicode boundaries', () => {
  const context = {};
  vm.runInNewContext(matcher + '\nthis.match = (text, word) => targetWordPattern(word).test(text);', context);
  assert.equal(context.match('a cat sits', 'cat'), true);
  assert.equal(context.match('concatenate', 'cat'), false);
  assert.equal(context.match('écat', 'cat'), false);
  assert.equal(context.match('cat\u0301', 'cat'), false);
  assert.equal(context.match('use cc++ today', 'cc++'), true);
  assert.equal(context.match('这是中文词汇', '中文词'), true);
});

test('stacked replacement content treats translation text as plain text', () => {
  const context = {
    document: {
      createElement: () => ({ className: '', textContent: '' })
    }
  };
  const renderer = section('  function renderReplacementContent(', '  function applyReplacements(');
  vm.runInNewContext(renderer + '\nthis.render = renderReplacementContent;', context);
  const wrapper = {
    children: [],
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); }
  };
  context.render(wrapper, '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', 'translation-stacked');
  assert.deepEqual(wrapper.children.map(child => [child.className, child.textContent]), [
    ['vocabmeld-word', '<svg onload=alert(1)>'],
    ['vocabmeld-original', '<img src=x onerror=alert(1)>']
  ]);
});

test('tooltip placement stays within the viewport and moves above a lower-edge anchor', () => {
  const positioner = section('  function getTooltipPosition(', '  function showTooltip(');
  const context = {};
  vm.runInNewContext(positioner + '\nthis.position = getTooltipPosition;', context);
  const position = context.position(
    { left: 290, top: 170, bottom: 190 },
    { width: 180, height: 100 },
    320,
    200
  );
  assert.equal(position.left, 132);
  assert.equal(position.top, 62);
});

test('replacement skips partial and translated words and can replace all occurrences', () => {
  const parent = {
    closest: () => null, tagName: 'P', className: '', offsetParent: {}, isContentEditable: false
  };
  const translatedParent = { ...parent, closest: () => ({}) };
  let nodes = [
    { parentElement: parent, textContent: 'concatenate cat cat' },
    { parentElement: translatedParent, textContent: 'cat' }
  ];
  const element = { contains: node => nodes.includes(node), setAttribute() {} };
  let inserted = 0;
  let walks = 0;
  const context = {
    SKIP_TAGS: [], SKIP_CLASSES: [],
    Node: { TEXT_NODE: 3 },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    document: {
      createTreeWalker(root, type, filter) {
        walks++;
        const accepted = nodes.filter(node => filter.acceptNode(node) === 1);
        let index = 0;
        return { nextNode: () => accepted[index++] || null };
      },
      createRange() {
        let node, start, end;
        return {
          setStart(n, position) { node = n; start = position; },
          setEnd(n, position) { end = position; },
          toString() { return node.textContent.slice(start, end); },
          deleteContents() {},
          insertNode(wrapper) {
            const after = { nodeType: 3, parentElement: parent, textContent: node.textContent.slice(end) };
            node.textContent = node.textContent.slice(0, start);
            wrapper.nextSibling = after;
            nodes.splice(nodes.indexOf(node) + 1, 0, wrapper, after);
            inserted++;
          }
        };
      }
    },
    createReplacementElement: () => ({}), console
  };
  const replacement = section('  function applyReplacements(', '  function restoreOriginal(');
  vm.runInNewContext(matcher + replacement + '\nthis.apply = applyReplacements;', context);
  assert.equal(context.apply(element, [{ original: 'cat', translation: '猫' }], true), 2);
  assert.equal(inserted, 2);
  assert.equal(walks, 1);
  assert.equal(nodes[0].textContent, 'concatenate ');
});

test('specific-word processing includes short and repeated identical containers', async () => {
  const calls = [];
  function parent(translated = false) {
    return {
      tagName: 'P', className: '', offsetParent: {}, style: {}, isContentEditable: false,
      closest(selector) { return selector === '.vocabmeld-translated' && translated ? {} : null; }
    };
  }
  const first = parent();
  const second = parent();
  const nodes = [
    { parentElement: parent(true), textContent: 'cat' },
    { parentElement: first, textContent: 'cat' },
    { parentElement: first, textContent: 'cat' },
    { parentElement: second, textContent: 'cat' },
    { parentElement: parent(), textContent: 'caterpillar' }
  ];
  const context = {
    config: { enabled: true }, SKIP_TAGS: [], SKIP_CLASSES: [],
    shouldProcessSite: () => true, processingGeneration: 0,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    document: {
      body: {},
      createTreeWalker(root, type, filter) {
        const accepted = nodes.filter(node => filter.acceptNode(node) === 1);
        let index = 0;
        return { nextNode: () => accepted[index++] || null };
      }
    },
    isCodeText: () => false, getTextContent: () => 'cat',
    translateSpecificWords: async () => [{ original: 'cat', translation: '猫' }],
    applyReplacements: (element, replacements, all) => { calls.push({ element, all }); return 1; },
    prefetchDictionaryData: () => {}
  };
  const process = section('  async function processSpecificWords(', '  // ============ 页面处理 ============');
  vm.runInNewContext(matcher + process + '\nthis.process = processSpecificWords;', context);
  assert.equal(await context.process(['cat']), 2);
  assert.deepEqual(calls.map(call => call.element), [first, second]);
  assert.equal(calls.every(call => call.all), true);
});

test('learned metacharacter words are filtered and processing marks are cleared on failure', async () => {
  function container(text) {
    const attributes = new Set();
    return {
      text, attributes,
      hasAttribute: name => attributes.has(name),
      setAttribute: name => attributes.add(name),
      removeAttribute: name => attributes.delete(name)
    };
  }
  const eligible = container('The cc++ language and 中文词 appear in this sufficiently long paragraph about programming.');
  const shortParagraph = container('This paragraph is short, but should still be processed.');
  const tooShort = container('short text');
  const batches = [];
  const context = {
    config: { enabled: true, learnedWords: [{ original: 'cc++' }, { original: '中文词' }] },
    shouldProcessSite: () => true, processingGeneration: 0,
    pendingContainers: new Set([eligible, shortParagraph, tooShort]), processedFingerprints: new Set(),
    MAX_SEGMENTS_PER_BATCH: 10, MAX_SEGMENTS_PER_REQUEST: 5, REQUEST_INTERVAL_MS: 0,
    debounce: fn => fn, getTextContent: element => element.text, isCodeText: () => false,
    getElementPath: () => 'p', generateFingerprint: text => text,
    processBatchSegments: async batch => { batches.push(batch); }
  };
  const pending = section('  const processPendingContainers = debounce(', '  // 批量处理多个段落');
  vm.runInNewContext(matcher + '\nlet isProcessing = false;\n' + pending +
    '\nthis.process = processPendingContainers;', context);
  await context.process();
  assert.doesNotMatch(batches[0][0].filteredText, /cc\+\+|中文词/i);
  assert.equal(batches[0].length, 2);
  assert.equal(batches[0][1].element, shortParagraph);
  assert.equal(eligible.hasAttribute('data-vocabmeld-processing'), false);
  assert.equal(tooShort.hasAttribute('data-vocabmeld-processing'), false);
  context.pendingContainers.add(eligible);
  context.processBatchSegments = async () => { throw new Error('test failure'); };
  await assert.rejects(context.process(), /test failure/);
  assert.equal(eligible.hasAttribute('data-vocabmeld-processing'), false);
});

test('memorized words use the learning language and selected words avoid duplicate requests', async () => {
  const processed = [];
  let added = true;
  const context = {
    config: { nativeLanguage: 'zh-CN' }, showToast() {}, console,
    translateSpecificWords: async words => [{
      original: words[0], translation: words[0] === 'apple' ? '苹果' : 'apple'
    }],
    addToMemorizeList: async word => { if (added) processed.push(word); return added; },
    processSpecificWords: async words => { processed.push(words[0]); }
  };
  const language = section('  function detectLanguage(', '  function isCodeText(');
  const selection = section('  async function translateAndAddToMemorize(', '  async function removeFromMemorizeList(');
  vm.runInNewContext(language + selection + '\nthis.add = translateAndAddToMemorize;', context);
  await context.add('apple');
  assert.deepEqual(processed, ['apple']);
  processed.length = 0;
  added = false;
  await context.add('apple');
  assert.deepEqual(processed, ['apple']);
  processed.length = 0;
  added = true;
  await context.add('苹果');
  assert.deepEqual(processed, ['apple', '苹果']);
});

test('language detection separates Latin-script languages and keeps short input as English', () => {
  const language = section('  function detectLanguage(', '  function isCodeText(');
  const context = {};
  vm.runInNewContext(language + '\nthis.detect = detectLanguage;', context);
  assert.equal(context.detect('The children play in the garden with their friends while the parents talk.'), 'en');
  assert.equal(context.detect('Les enfants jouent dans le jardin avec leurs amis pendant que les parents discutent.'), 'fr');
  assert.equal(context.detect('Die Kinder spielen nicht mit den Freunden, aber sie haben immer Zeit dafür.'), 'de');
  assert.equal(context.detect('Los niños juegan en el parque con sus amigos, pero siempre vuelven a casa.'), 'es');
  assert.equal(context.detect('这是中文词汇的一段文字'), 'zh');
  assert.equal(context.detect('これはテストです'), 'ja');
  assert.equal(context.detect('이것은 테스트입니다'), 'ko');
  assert.equal(context.detect('apple'), 'en');
  assert.equal(context.detect('Möglichkeiten'), 'en');
});

test('pure hangul and accented Latin text still reach the model', async () => {
  const requests = [];
  const context = {
    config: {
      apiEndpoint: 'https://api.example', nativeLanguage: 'zh-CN', targetLanguage: 'en',
      intensity: 'medium', difficultyRange: null, cacheMaxSize: 100,
      memorizeList: [], learnedWords: []
    },
    INTENSITY_CONFIG: { medium: { maxPerParagraph: 8 } },
    ensureWordCacheLoaded: async () => {},
    wordCache: new Map(),
    updateStats() {}, setWordCacheEntry() {}, saveWordCache: async () => {},
    isDifficultyCompatible: () => true,
    console,
    chrome: { runtime: { sendMessage(message, callback) {
      requests.push(message);
      callback({ success: true, data: { choices: [{ message: { content: '[]' } }] } });
    } } }
  };
  const language = section('  function detectLanguage(', '  function isCodeText(');
  const reconstruct = section('  // 重建文本，只保留指定的词汇', '  // ============ 发音能力 ============');
  const translate = section('  async function translateText(', '  // ============ 特定单词处理 ============');
  vm.runInNewContext(language + reconstruct + matcher + translate + '\nthis.translate = translateText;', context);

  await context.translate('이것은 한국어 문장입니다. 여러 단어가 포함되어 있어서 모델이 직접 분석해야 합니다. 충분히 긴 문장이 필요합니다.');
  assert.equal(requests.length, 1, 'pure hangul is no longer skipped for lack of candidates');
  assert.match(requests[0].body.messages[1].content, /한국어/);
  assert.match(requests[0].body.messages[1].content, /从 ko 翻译到 zh-CN/);

  await context.translate('Les possibilités offertes par cette méthode réduisent les coûts élevés.');
  assert.equal(requests.length, 2);
  assert.match(requests[1].body.messages[1].content, /从 fr 翻译到 zh-CN/);
  assert.match(requests[1].body.messages[1].content, /possibilités/, 'accented words are not cut into fragments');
});

test('memorize list changes go through the serialized background mutation', async () => {
  const calls = [];
  const context = {
    config: { memorizeList: [{ word: 'Apple' }], enabled: false },
    sendStorageMutation: async message => {
      calls.push(message);
      return { list: message.operation === 'add' ? [message.item] : [] };
    },
    showToast() {},
    console
  };
  const add = section('  const pendingMemorizeWords = new Set();', '  // 翻译后添加到记忆列表');
  const remove = section('  async function removeFromMemorizeList(', '  // ============ DOM 处理 ============');
  vm.runInNewContext(add + remove + '\nthis.add = addToMemorizeList; this.remove = removeFromMemorizeList;', context);

  assert.equal(await context.add(' apple '), true);
  assert.equal(calls[0].action, 'mutateWordList');
  assert.equal(calls[0].list, 'memorizeList');
  assert.equal(calls[0].operation, 'add');
  assert.equal(calls[0].item.word, 'apple');
  assert.equal(typeof calls[0].item.addedAt, 'number');
  assert.equal(context.config.memorizeList.length, 1);

  await context.remove('APPLE');
  assert.equal(calls[1].operation, 'remove');
  assert.equal(calls[1].word, 'APPLE');
  assert.equal(context.config.memorizeList.length, 0);

  assert.equal(await context.add('   '), undefined);
  assert.equal(calls.length, 2, 'a blank word never reaches storage');
});

test('site rules match exact domains and subdomains only', () => {
  const context = {};
  vm.runInNewContext(section('  function normalizeSiteRule(', '  function shouldProcessSite(') + '\nthis.matches = hostnameMatchesSite;', context);
  assert.equal(context.matches('x.com', 'x.com'), true);
  assert.equal(context.matches('mobile.x.com', 'x.com'), true);
  assert.equal(context.matches('netflix.com', 'x.com'), false);
  assert.equal(context.matches('www.example.com', 'https://Example.com/path'), true);
  assert.equal(context.matches('docs.example.com', '*.example.com'), true);
  assert.equal(context.matches('example.com', ''), false);
});

test('combined word pattern prefers longer phrases and respects word boundaries', () => {
  const context = {};
  vm.runInNewContext(matcher + '\nthis.wordsPattern = wordsPattern;', context);
  const found = [];
  const text = 'Machine learning helps learners; 机器学习很有趣';
  const pattern = context.wordsPattern(['learn', 'machine learning', '机器'], 'giu');
  for (const match of text.matchAll(pattern)) {
    found.push(match[0].slice((match[1] || '').length));
  }
  assert.deepEqual(found, ['Machine learning', '机器']);
});

test('specific-word processing respects the site rule and cancels stale responses', async () => {
  let finish;
  let translations = 0;
  let replacements = 0;
  let allowed = false;
  const node = {
    textContent: 'A garden in the countryside',
    parentElement: { tagName: 'P', className: '', offsetParent: {}, style: {}, isContentEditable: false, closest: () => null }
  };
  const context = {
    config: { enabled: true }, processingGeneration: 0,
    shouldProcessSite: () => allowed, SKIP_TAGS: [], SKIP_CLASSES: [],
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    document: { body: {}, createTreeWalker(root, type, filter) {
      let visited = false;
      return { nextNode() { if (visited) return null; visited = true; return filter.acceptNode(node) === 1 ? node : null; } };
    } },
    isCodeText: () => false, getTextContent: () => node.textContent,
    translateSpecificWords: () => { translations++; return new Promise(resolve => { finish = resolve; }); },
    applyReplacements: () => { replacements++; return 1; }, prefetchDictionaryData() {}
  };
  const process = section('  async function processSpecificWords(', '  // ============ 页面处理 ============');
  vm.runInNewContext(matcher + process + '\nthis.process = processSpecificWords;', context);
  assert.equal(await context.process(['garden']), 0);
  assert.equal(translations, 0);
  allowed = true;
  const pending = context.process(['garden']);
  context.processingGeneration++;
  finish([{ original: 'garden', translation: '花园' }]);
  assert.equal(await pending, 0);
  assert.equal(replacements, 0);
});

test('batch processing keeps different languages in separate requests', async () => {
  const requests = [];
  const context = {
    config: { enabled: true }, processingGeneration: 0, shouldProcessSite: () => true,
    processedFingerprints: new Set(), console: { error() {} },
    REQUEST_INTERVAL_MS: 0, setTimeout,
    detectLanguage: text => (text.includes('한국어') ? 'ko' : 'en'),
    translateText: async text => { requests.push(text); return { immediate: [], async: null }; },
    applyReplacements() {}, prefetchDictionaryData() {}
  };
  const batch = section('  async function processBatchSegments(', '  // 检查元素是否在视口内');
  vm.runInNewContext(batch + '\nthis.process = processBatchSegments;', context);
  const element = { setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [] };
  await context.process([
    { element, text: 'an english paragraph', filteredText: 'an english paragraph', fingerprint: 'a' },
    { element, text: '한국어 문장입니다', filteredText: '한국어 문장입니다', fingerprint: 'b' },
    { element, text: 'another english paragraph', filteredText: 'another english paragraph', fingerprint: 'c' }
  ], new Set());
  assert.equal(requests.length, 2, 'same-language segments still share one request');
  assert.match(requests[0], /an english paragraph/);
  assert.match(requests[0], /another english paragraph/);
  assert.match(requests[1], /한국어/);
});

test('batch processing retries failed results and discards results after restore', async () => {
  let finish;
  let applications = 0;
  let request;
  const fingerprints = new Set();
  const attributes = new Set();
  const element = {
    setAttribute: name => attributes.add(name),
    removeAttribute: name => attributes.delete(name),
    querySelectorAll: () => []
  };
  const context = {
    config: { enabled: true }, processingGeneration: 0, shouldProcessSite: () => true,
    processedFingerprints: fingerprints, console: { error() {} },
    detectLanguage: () => 'en', REQUEST_INTERVAL_MS: 0, setTimeout,
    translateText: async () => ({ immediate: [], async: request }),
    applyReplacements: () => { applications++; attributes.add('data-vocabmeld-processed'); },
    prefetchDictionaryData() {}
  };
  const batch = section('  async function processBatchSegments(', '  // 检查元素是否在视口内');
  vm.runInNewContext(batch + '\nthis.process = processBatchSegments;', context);
  const segments = [{ element, text: 'a garden', filteredText: 'a garden', fingerprint: 'one' }];
  request = Promise.reject(new Error('offline'));
  await context.process(segments, new Set());
  assert.equal(fingerprints.has('one'), false);
  request = new Promise(resolve => { finish = resolve; });
  const pending = context.process(segments, new Set());
  await Promise.resolve();
  context.processingGeneration++;
  finish([{ original: 'garden', translation: '花园' }]);
  await pending;
  assert.equal(applications, 0);
  assert.equal(fingerprints.has('one'), false);
  request = Promise.resolve([{ original: 'garden', translation: '花园' }]);
  await context.process(segments, new Set());
  assert.equal(applications, 1);
  assert.equal(fingerprints.has('one'), true);
});
