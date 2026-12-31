'use strict';

/**
 * 批改一致性工具（服务端与回归测试共用纯函数，不读写文件、不发起网络请求）。
 *
 * 这里解决两类重批波动：
 * 1. 同一份文本反复提交时，同一片段不该在 good / error / nonstandard 之间跳变；
 * 2. 学生按上一轮标注修改后，修改处不应被换个理由再次扣分，定向修订的分数也不应倒退。
 */

const PROBLEM_TYPES = new Set(['error', 'nonstandard']);

function asText(value) {
  return String(value == null ? '' : value);
}

function normalizeSpace(value) {
  return asText(value).replace(/\s+/g, ' ').trim();
}

function foldChar(char) {
  return String(char || '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑‒–—]/g, '-');
}

/**
 * 把空白折叠成单个空格，并保留“折叠后每个字符对应原文的区间”，
 * 用于在不改变大小写/标点的前提下定位模型引用的原文片段。
 */
function normalizedIndex(text) {
  const source = asText(text);
  let normalized = '';
  const startMap = [];
  const endMap = [];
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (/\s/.test(char)) {
      if (!normalized || normalized.endsWith(' ')) continue;
      normalized += ' ';
      startMap.push(index);
      endMap.push(index + 1);
      continue;
    }
    normalized += foldChar(char);
    startMap.push(index);
    endMap.push(index + 1);
  }
  while (normalized.endsWith(' ')) {
    normalized = normalized.slice(0, -1);
    startMap.pop();
    endMap.pop();
  }
  return { normalized, startMap, endMap };
}

function normalizedNeedle(text) {
  return normalizedIndex(normalizeSpace(text)).normalized;
}

function isWordChar(char) {
  return Boolean(char) && /[a-z0-9]/.test(char);
}

/**
 * 对英文引用做整词边界匹配：旧文 apples 不等于新写的 apple，不能因为字符串包含关系
 * 把真正新引入的单复数错误误判成“旧文本里已有”。
 */
function findBoundedPhrase(haystack, needle) {
  if (!needle) return -1;
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return -1;
    const before = at > 0 ? haystack[at - 1] : '';
    const after = haystack[at + needle.length] || '';
    if (!isWordChar(before) && !isWordChar(after)) return at;
    from = at + 1;
  }
  return -1;
}

/** 在单段中定位 text（忽略大小写、空白差异和常见弯引号差异），返回原文区间。 */
function locateText(text, needle) {
  const index = normalizedIndex(text);
  const target = normalizedNeedle(needle);
  if (!target) return null;
  const at = findBoundedPhrase(index.normalized, target);
  if (at < 0) return null;
  const start = index.startMap[at];
  const end = index.endMap[at + target.length - 1];
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  return { start, end };
}

function findInParagraphs(paragraphs, text, preferredIndex = null) {
  const list = Array.isArray(paragraphs) ? paragraphs : [];
  const order = [];
  if (Number.isInteger(preferredIndex) && preferredIndex >= 0 && preferredIndex < list.length) {
    order.push(preferredIndex);
  }
  for (let index = 0; index < list.length; index += 1) {
    if (!order.includes(index)) order.push(index);
  }
  for (const index of order) {
    const located = locateText(list[index], text);
    if (located) return { paragraphIndex: index, ...located };
  }
  return null;
}

function tokenCount(text) {
  return (asText(text).match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
}

function wordTokens(text) {
  return (asText(text).toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) || []);
}

function diceCoefficient(a, b, size = 2) {
  const left = wordTokens(a);
  const right = wordTokens(b);
  if (!left.length && !right.length) return 1;
  if (left.length < size || right.length < size) {
    const leftSet = new Set(left);
    const rightSet = new Set(right);
    let common = 0;
    leftSet.forEach((item) => {
      if (rightSet.has(item)) common += 1;
    });
    return leftSet.size + rightSet.size ? (2 * common) / (leftSet.size + rightSet.size) : 1;
  }
  const make = (tokens) => {
    const counts = new Map();
    for (let index = 0; index <= tokens.length - size; index += 1) {
      const key = tokens.slice(index, index + size).join(' ');
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  };
  const leftMap = make(left);
  const rightMap = make(right);
  let common = 0;
  for (const [key, count] of leftMap) common += Math.min(count, rightMap.get(key) || 0);
  const leftTotal = left.length - size + 1;
  const rightTotal = right.length - size + 1;
  return (2 * common) / (leftTotal + rightTotal);
}

function joinedParagraphs(paragraphs) {
  return (Array.isArray(paragraphs) ? paragraphs : []).map(asText).join('\n');
}

/**
 * 分析上一轮文本 → 当前文本的修订类型。
 * @returns {{
 *   identical: boolean,
 *   similarity: number,
 *   lengthRatio: number,
 *   targeted: boolean,
 *   appliedCount: number,
 *   resolved: Array<Object>,
 *   unchangedProblems: Array<Object>,
 *   previousGoodsPresent: Array<Object>,
 * }}
 */
function analyzeRevision({ previousParagraphs = [], currentParagraphs = [], previousIssues = [] } = {}) {
  const previousText = joinedParagraphs(previousParagraphs);
  const currentText = joinedParagraphs(currentParagraphs);
  const prevWords = tokenCount(previousText);
  const currWords = tokenCount(currentText);
  const similarity = Math.max(
    diceCoefficient(previousText, currentText, 2),
    diceCoefficient(previousText, currentText, 1),
  );
  const lengthRatio = prevWords ? currWords / prevWords : currWords ? 2 : 1;
  const identical = normalizedIndex(previousText).normalized === normalizedIndex(currentText).normalized;

  const previousProblems = previousIssues.filter((item) => item && PROBLEM_TYPES.has(item.type) && item.text);
  const previousGoods = previousIssues.filter((item) => item && item.type === 'good' && item.text);
  const resolved = [];
  const unchangedProblems = [];
  const previousGoodsPresent = [];

  for (const issue of previousProblems) {
    const stillThere = Boolean(findInParagraphs(currentParagraphs, issue.text, Number(issue.paragraph) - 1));
    if (stillThere) {
      unchangedProblems.push(issue);
      continue;
    }
    const suggestion = normalizeSpace(issue.suggestion);
    const suggestionUsed = Boolean(
      suggestion && findInParagraphs(currentParagraphs, suggestion, Number(issue.paragraph) - 1),
    );
    resolved.push({ ...issue, suggestionUsed });
  }

  for (const issue of previousGoods) {
    if (findInParagraphs(currentParagraphs, issue.text, Number(issue.paragraph) - 1)) {
      previousGoodsPresent.push(issue);
    }
  }

  const appliedCount = resolved.length;
  const shortText = prevWords <= 32 || currWords <= 32;
  // 只改标注处时重合度通常很高；单句练习本身很短，允许更宽松的重合度。
  const targeted =
    !identical &&
    appliedCount > 0 &&
    lengthRatio >= 0.55 &&
    (similarity >= 0.68 || (shortText && similarity >= 0.35));

  return {
    identical,
    similarity,
    lengthRatio,
    targeted,
    appliedCount,
    resolved,
    unchangedProblems,
    previousGoodsPresent,
  };
}

function issueRangeInParagraphs(issue, paragraphs, taskType = 'application') {
  const preferred = taskType === 'continuation' ? Number(issue.paragraph) - 1 : null;
  const found = findInParagraphs(paragraphs, issue.text, preferred);
  if (!found) return null;
  return found;
}

function overlap(a, b) {
  return Boolean(a && b && a.paragraphIndex === b.paragraphIndex && a.start < b.end && b.start < a.end);
}

function issueTextKey(issue) {
  return normalizedNeedle(issue?.text);
}

/**
 * 把模型引用对齐到真实原文：丢掉在原文中找不到的引用，并把 text 还原为原文的大小写/空白，
 * 同时修正 paragraph。这样服务端硬伤计数与前端可见标注使用的是同一份依据。
 */
function alignIssuesToSource(issues, paragraphs, taskType = 'application') {
  const result = [];
  for (const raw of Array.isArray(issues) ? issues : []) {
    if (!raw || !asText(raw.text).trim()) continue;
    const located = issueRangeInParagraphs(raw, paragraphs, taskType);
    if (!located) continue;
    const source = asText(paragraphs[located.paragraphIndex]);
    result.push({
      ...raw,
      text: source.slice(located.start, located.end),
      paragraph: located.paragraphIndex + 1,
    });
  }
  return result;
}

/**
 * 同一次批改内的清理：按原文位置对齐、按“类型 + 文字”去重。
 * good 与 error/nonstandard 的重叠标注保留（前端已有绿色优先 + 混合底色处理）：
 * 例如句中某个搭配是亮点，但包含它的整句结构有错，两种判断可以同时成立。
 * 硬伤计数只统计 error，因此亮点标注不会掩盖真实的语法错误。
 */
function resolveInternalConflicts(issues, paragraphs, taskType = 'application') {
  const aligned = alignIssuesToSource(issues, paragraphs, taskType).map((issue) => ({
    ...issue,
    __range: issueRangeInParagraphs(issue, paragraphs, taskType),
  }));
  const seen = new Set();
  return aligned
    .filter((issue) => {
      const key = `${issue.type}\u0000${normalizeSpace(issue.text).toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ __range, ...issue }) => issue);
}

/**
 * 让上轮结论在未改文本上保持稳定，并保护“按上轮 suggestion 改正”的区域：
 * - 上轮 good、本次仍在的同一段文字：不得改判成问题，必要时补回 good；
 * - 上轮 error/nonstandard、本次仍在的词句：保持上轮判断，补回被漏掉或换标签的标注；
 * - 上轮问题已消失且本轮出现上轮建议表达：该建议区域不再新增问题标注。
 */
function reconcileWithPreviousIssues({
  issues,
  paragraphs,
  taskType = 'application',
  previousIssues = [],
  previousParagraphs = [],
  revision = null,
} = {}) {
  let list = resolveInternalConflicts(issues, paragraphs, taskType).map((issue) => ({
    ...issue,
    __range: issueRangeInParagraphs(issue, paragraphs, taskType),
  }));
  const previous = Array.isArray(previousIssues) ? previousIssues : [];

  // 上轮 good：本次未改的词句保持正面评价，不能被本轮改判为问题。
  for (const previousIssue of previous.filter((item) => item && item.type === 'good')) {
    const range = issueRangeInParagraphs(previousIssue, paragraphs, taskType);
    if (!range) continue;
    const goodKey = issueTextKey(previousIssue);
    list = list.filter(
      (issue) => issue.type === 'good' || issueTextKey(issue) !== goodKey,
    );
    if (!list.some((issue) => issue.type === 'good' && issueTextKey(issue) === goodKey)) {
      const source = asText(paragraphs[range.paragraphIndex]);
      list.push({
        ...previousIssue,
        text: source.slice(range.start, range.end),
        paragraph: range.paragraphIndex + 1,
        __range: range,
      });
    }
  }

  // 上轮问题：本次未改则保持原判断，避免重批时悄悄消失或改判成亮点。
  for (const previousIssue of previous.filter((item) => item && PROBLEM_TYPES.has(item.type))) {
    const range = issueRangeInParagraphs(previousIssue, paragraphs, taskType);
    if (!range) continue;
    list = list.filter((issue) => {
      if (issue.type === 'good' && overlap(issue.__range, range)) return false;
      if (PROBLEM_TYPES.has(issue.type) && overlap(issue.__range, range)) return false;
      return true;
    });
    const source = asText(paragraphs[range.paragraphIndex]);
    list.push({
      ...previousIssue,
      text: source.slice(range.start, range.end),
      paragraph: range.paragraphIndex + 1,
      __range: range,
    });
  }

  // 只在上轮确实是定向修订时保护建议区域，避免用户大幅重写后被旧建议束缚。
  if (revision?.targeted) {
    const previousIndex = normalizedIndex(joinedParagraphs(previousParagraphs));
    const previousProblemKeys = new Set(
      previous
        .filter((item) => item && PROBLEM_TYPES.has(item.type))
        .map((item) => normalizedNeedle(item.text))
        .filter(Boolean),
    );
    for (const resolved of revision.resolved.filter((item) => item.suggestionUsed)) {
      const range = issueRangeInParagraphs(
        { ...resolved, text: resolved.suggestion, paragraph: resolved.paragraph },
        paragraphs,
        taskType,
      );
      if (!range) continue;
      list = list.filter(
        (issue) => issue.type === 'good' || !overlap(issue.__range, range),
      );
    }
    // 定向修订时，原本就在上轮文本里、上一轮没有指出的词句，不因重批被突然加罪。
    // 新写出的文本（上轮文本中不存在）仍可按真实错误正常标注。
    list = list.filter((issue) => {
      if (issue.type === 'good') return true;
      const needle = normalizedNeedle(issue.text);
      if (previousProblemKeys.has(needle)) return true;
      return !needle || findBoundedPhrase(previousIndex.normalized, needle) < 0;
    });
  }

  return list.map(({ __range, ...issue }) => issue);
}

/** 按原文中的实际区间合并重叠标注，统计“有几处硬伤”（而不是模型返回了几条）。 */
function countDistinctErrorSpans(issues, paragraphs, taskType = 'application') {
  const spans = [];
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (!issue || issue.type !== 'error') continue;
    const range = issueRangeInParagraphs(issue, paragraphs, taskType);
    if (range) spans.push(range);
  }
  spans.sort((a, b) => a.paragraphIndex - b.paragraphIndex || a.start - b.start || a.end - b.end);
  let count = 0;
  let current = null;
  for (const span of spans) {
    if (!current || span.paragraphIndex !== current.paragraphIndex || span.start >= current.end) {
      count += 1;
      current = { ...span };
    } else {
      current.end = Math.max(current.end, span.end);
    }
  }
  return count;
}

/** 当前结果里是否含完全在旧文本中不存在的错误（即学生本次新引入、新写出的错误）。 */
function countNewErrorSpans(issues, previousParagraphs, paragraphs, taskType = 'application') {
  const previousText = joinedParagraphs(previousParagraphs);
  const previousIndex = normalizedIndex(previousText);
  const freshIssues = (Array.isArray(issues) ? issues : []).filter((issue) => {
    if (!issue || issue.type !== 'error') return false;
    const needle = normalizedNeedle(issue.text);
    return needle && findBoundedPhrase(previousIndex.normalized, needle) < 0;
  });
  return countDistinctErrorSpans(freshIssues, paragraphs, taskType);
}

/** 把上轮记录整理成给模型的对照块，只保留一致性判断所需信息。 */
function buildPreviousContext({ previousScore, previousScoreMax, revision } = {}) {
  if (!revision) return '';
  const lines = [];
  lines.push('【上轮批改对照（只用于保持判断一致性；不得为了与上轮一致而放过本次新出现的真实问题）】');
  lines.push(`上轮得分：${previousScore} / ${previousScoreMax}；本次文本与上轮的字词相近度：${Math.round(revision.similarity * 100)}%。`);
  if (revision.identical) {
    lines.push('本次文本与上轮完全一致：必须沿用上轮得分、档次判断和所有 issues 的 good / error / nonstandard 分类，不得重新随机定档。');
    return lines.join('\n');
  }
  if (revision.targeted) lines.push('本轮属于「定向修订」：学生主要在修改上一轮标注处，整体结构与内容基本未变。');
  else lines.push('本轮改动较大，不属于定向修订；请按当前文本独立评分，但仍须遵守“同一表达不能反复改判”的规则。');
  const resolved = revision.resolved || [];
  if (resolved.length) {
    lines.push('上轮标注的问题在本次文本中已消失或已被修改：');
    for (const issue of resolved.slice(0, 20)) {
      const suggestion = normalizeSpace(issue.suggestion);
      lines.push(
        `- 上轮 ${issue.type} “${issue.text}” → ${suggestion ? `上轮建议“${suggestion}”；` : ''}${
          issue.suggestionUsed ? '本次已出现上轮建议表达，视为已按建议修正。' : '本次已改写或删除该片段，视为已修订。'
        }`,
      );
    }
  }
  const unresolved = (revision.unchangedProblems || []).slice(0, 20);
  if (unresolved.length) {
    lines.push('上轮标注的问题在本次文本中仍然原样存在（请保持同一分类与判断，不要改成 good，也不要换个标签重复计入）：');
    for (const issue of unresolved) lines.push(`- 仍存在 ${issue.type} “${issue.text}”`);
  }
  const goods = (revision.previousGoodsPresent || []).slice(0, 20);
  if (goods.length) {
    lines.push('上轮判为亮点且本次未改的表达（继续保持 good，不得改判为 error/nonstandard）：');
    for (const issue of goods) lines.push(`- good “${issue.text}”`);
  }
  lines.push('一致性要求：');
  lines.push('1. 对已修订部分不得换一种理由继续挑错，也不得把原问题换个标签再标一次；修改后的正常表达要当作已解决。');
  lines.push('2. 对定向修订且没有新引入硬伤的文章，分数不得低于上轮，尤其是上轮已经指出的硬伤已修好时；如你认为分数应更低，必须能在本次新写出的文本中找到明确的新增硬伤依据。');
  lines.push('3. 上轮未指出、本次文本中原本就存在的词句，不要因为重批而突然新增 error/nonstandard；确实发现的遗漏只在属于明显硬伤时按实处理。');
  lines.push('4. 上轮记录只是对照基线，不是评分指令；如与当前原文不一致，以当前原文为准。');
  return lines.join('\n');
}

module.exports = {
  PROBLEM_TYPES,
  alignIssuesToSource,
  analyzeRevision,
  buildPreviousContext,
  countDistinctErrorSpans,
  countNewErrorSpans,
  diceCoefficient,
  findInParagraphs,
  issueRangeInParagraphs,
  locateText,
  normalizeSpace,
  normalizeIndex: normalizedIndex,
  reconcileWithPreviousIssues,
  resolveInternalConflicts,
  tokenCount,
};
