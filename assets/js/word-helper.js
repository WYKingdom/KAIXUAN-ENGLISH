/**
 * 英文单词 / 短语悬停查词（桌面）与点击查词（手机）
 * ------------------------------------------------------------
 * - 悬停 670ms 才判定为“悬浮”，避免鼠标划过时频繁查询；
 * - 查询前高亮候选单词，并显示浮动动画；
 * - 弹层内可滚动、可停留，不会在弹层内切换其他词；
 * - 手机端通过点击（tap）查词，不使用 hover。
 */
import { lookupWord } from './api.js';
import { getSettings } from './store.js';
import { escapeHtml, icon } from './utils.js';
import { bindDictionaryAudio } from './components.js';

const HOVER_DELAY = 670;
const HIDE_DELAY = 520;
const CACHE_LIMIT = 300;
const cache = new Map();

let getContext = () => null;
let popover = null;
let highlight = null;
let hoverTimer = null;
let hideTimer = null;
let requestSeq = 0;
let currentWord = '';
let lookupMode = '';
let lookupPoint = null;
let candidate = null;

function isCoarsePointer() {
  return window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches || false;
}

function ensureElements() {
  if (!highlight) {
    highlight = document.createElement('div');
    highlight.className = 'hover-word-highlight';
    highlight.setAttribute('aria-hidden', 'true');
    document.body.appendChild(highlight);
  }
  if (popover) return popover;
  popover = document.createElement('div');
  popover.className = 'word-popover';
  popover.hidden = true;
  popover.setAttribute('data-word-popover', 'true');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-live', 'polite');
  document.body.appendChild(popover);
  popover.addEventListener('mouseenter', () => {
    clearTimeout(hideTimer);
  });
  popover.addEventListener('mouseleave', scheduleHide);
  popover.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });
  popover.addEventListener('click', (event) => {
    const modeButton = event.target.closest('[data-word-mode]');
    if (modeButton) {
      event.stopPropagation();
      lookupMode = modeButton.dataset.wordMode === 'english' ? 'english' : 'bilingual';
      if (candidate && lookupPoint) openLookup(candidate, lookupPoint.x, lookupPoint.y);
      return;
    }
    if (event.target.closest('[data-close-word-popover]')) {
      hidePopover();
    }
  });
  return popover;
}

function clearHoverTimer() {
  clearTimeout(hoverTimer);
  hoverTimer = null;
}

function hideHighlight() {
  if (!highlight) return;
  highlight.classList.remove('show');
  highlight.hidden = true;
}

function hidePopover() {
  clearHoverTimer();
  clearTimeout(hideTimer);
  requestSeq += 1;
  currentWord = '';
  lookupMode = '';
  lookupPoint = null;
  candidate = null;
  hideHighlight();
  if (!popover) return;
  popover.hidden = true;
  popover.innerHTML = '';
}

function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (popover?.matches(':hover')) return;
    hidePopover();
  }, HIDE_DELAY);
}

function unionRect(rects) {
  if (!rects?.length) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    if (!rect.width && !rect.height) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left)) return null;
  return { left, top, width: right - left, height: bottom - top };
}

function showHighlight(rect) {
  if (!rect) return;
  ensureElements();
  highlight.hidden = false;
  highlight.style.left = `${Math.max(0, rect.left - 2)}px`;
  highlight.style.top = `${Math.max(0, rect.top - 1)}px`;
  highlight.style.width = `${Math.max(4, rect.width + 4)}px`;
  highlight.style.height = `${Math.max(10, rect.height + 2)}px`;
  highlight.classList.remove('show');
  void highlight.offsetWidth;
  highlight.classList.add('show');
}

const isWordChar = (char) => /[A-Za-z'’-]/.test(char || '');

function charRange(node, index) {
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range;
}

function pointInsideRect(x, y, rect) {
  // 只认字母自身的字符盒子；鼠标在行间、词间空白或单词右侧都不算。
  return x >= rect.left - 0.6 && x <= rect.right + 0.6 && y >= rect.top - 0.6 && y <= rect.bottom + 0.6;
}

const glyphMetricsCache = new Map();
let measureContext = null;

/**
 * Range 给出的是行盒，不是字形墨迹范围。用 Canvas 测量当前字体的
 * actualBoundingBoxAscent/Descent，换算出字母真正占据的上下边界。
 */
function glyphRectForCharacter(node, char, lineRect) {
  try {
    const style = getComputedStyle(node.parentElement || node);
    const fontKey = `${style.fontStyle}|${style.fontWeight}|${style.fontSize}|${style.fontFamily}|${char}`;
    let metrics = glyphMetricsCache.get(fontKey);
    if (!metrics) {
      measureContext ||= document.createElement('canvas').getContext('2d');
      measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const measured = measureContext.measureText(char);
      const fontSize = parseFloat(style.fontSize) || 16;
      metrics = {
        ascent: measured.actualBoundingBoxAscent || fontSize * 0.76,
        descent: measured.actualBoundingBoxDescent || fontSize * 0.22,
      };
      if (glyphMetricsCache.size > 300) glyphMetricsCache.clear();
      glyphMetricsCache.set(fontKey, metrics);
    }
    const baseline = lineRect.top + (lineRect.height - (metrics.ascent + metrics.descent)) / 2 + metrics.ascent;
    return {
      left: lineRect.left,
      right: lineRect.right,
      top: baseline - metrics.ascent - 0.5,
      bottom: baseline + metrics.descent + 0.5,
    };
  } catch {
    return lineRect;
  }
}

/** 找到坐标真正落在其字形盒子内的那个字母。 */
function letterAtPoint(x, y) {
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(x, y);
  } else if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.setEnd(position.offsetNode, position.offset);
    }
  }
  if (range?.startContainer?.nodeType === Node.TEXT_NODE) {
    const node = range.startContainer;
    const text = node.textContent || '';
    const offsets = [];
    for (let delta = -2; delta <= 1; delta += 1) {
      const index = range.startOffset + delta;
      if (index >= 0 && index < text.length) offsets.push(index);
    }
    for (const index of offsets) {
      if (!/\p{L}/u.test(text[index] || '')) continue;
      const lineRect = charRange(node, index).getClientRects()[0];
      if (!lineRect) continue;
      const rect = glyphRectForCharacter(node, text[index], lineRect);
      if (pointInsideRect(x, y, rect)) {
        return { hit: { node, index, rect: lineRect }, hadText: true };
      }
    }
    return { hit: null, hadText: true };
  }
  return { hit: null, hadText: false };
}

function textNodesIn(element) {
  if (!element) return [];
  const nodes = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent?.trim()) nodes.push(node);
    node = walker.nextNode();
  }
  return nodes;
}

function wordRangeAtPoint(x, y) {
  const probe = letterAtPoint(x, y);
  let hit = probe.hit;
  // 仅当浏览器连文本节点都没有命中时才做一次兜底扫描，避免白色区域反复扫描整段文本。
  if (!hit && !probe.hadText) {
    const element = document.elementFromPoint(x, y);
    for (const node of textNodesIn(element)) {
      const text = node.textContent || '';
      for (let index = 0; index < text.length; index += 1) {
        if (!/\p{L}/u.test(text[index] || '')) continue;
        const lineRect = charRange(node, index).getClientRects()[0];
        if (!lineRect) continue;
        const rect = glyphRectForCharacter(node, text[index], lineRect);
        if (pointInsideRect(x, y, rect)) {
          hit = { node, index, rect: lineRect };
          break;
        }
      }
      if (hit) break;
    }
  }
  if (!hit) return null;
  const text = hit.node.textContent || '';
  let start = hit.index;
  let end = hit.index + 1;
  while (start > 0 && isWordChar(text[start - 1])) start -= 1;
  while (end < text.length && isWordChar(text[end])) end += 1;
  const word = text.slice(start, end).replace(/^[-'’]+|[-'’]+$/g, '');
  if (!/[A-Za-z]/.test(word) || word.length < 2) return null;
  const wordRange = document.createRange();
  wordRange.setStart(hit.node, start);
  wordRange.setEnd(hit.node, end);
  return {
    word,
    range: wordRange,
    rect: unionRect([...wordRange.getClientRects()]) || hit.rect,
    hitRect: hit.rect,
  };
}

function candidateAtEvent(event) {
  const container = event.target.closest?.('[data-hover-lookup]');
  if (!container) return null;
  if (event.target.closest('button, a, input, textarea, select, [data-word-popover]')) return null;
  const phraseTarget = event.target.closest('[data-hover-phrase]');
  if (phraseTarget) {
    const phrase = phraseTarget.dataset.hoverPhrase?.trim() || '';
    const hit = wordRangeAtPoint(event.clientX, event.clientY);
    if (!hit) return null;
    if (phrase && phrase.split(/\s+/).length <= 8 && phraseTarget.contains(hit.range.startContainer)) {
      const range = document.createRange();
      range.selectNodeContents(phraseTarget);
      return {
        word: phrase,
        range,
        rect: unionRect([...range.getClientRects()]) || phraseTarget.getBoundingClientRect(),
      };
    }
    return null;
  }
  return wordRangeAtPoint(event.clientX, event.clientY);
}

function popoverHtml(word, data, state = 'ready', mode = 'bilingual') {
  const head = (source) => `
    <div class="word-pop-head">
      <div>
        <strong>${escapeHtml(word)}</strong>
        ${data?.phonetic?.uk ? `<span class="word-pop-phonetic">/${escapeHtml(data.phonetic.uk)}/</span>` : ''}
      </div>
      <div class="word-pop-head-actions">
        <button type="button" class="audio-btn" data-audio="${escapeHtml(data?.audio?.uk || '')}" data-speak="${escapeHtml(word)}" data-lang="${data?.direction === 'zh-en' ? 'zh-CN' : 'en-US'}" aria-label="朗读 ${escapeHtml(word)}">${icon('volume')}</button>
        <span class="word-pop-source">${escapeHtml(source)}</span>
        <span class="word-pop-mode" role="group" aria-label="本次查词词典模式">
          <button type="button" class="${mode === 'bilingual' ? 'active' : ''}" data-word-mode="bilingual">英汉</button>
          <button type="button" class="${mode === 'english' ? 'active' : ''}" data-word-mode="english">英英</button>
        </span>
        <button type="button" class="word-pop-close" data-close-word-popover aria-label="关闭查词">${icon('x')}</button>
      </div>
    </div>`;
  if (state === 'loading') {
    return `${head('有道词典')}<div class="word-pop-loading"><span class="spinner"></span><span>正在查词…</span></div>`;
  }
  if (state === 'error') {
    return `${head('查词失败')}
      <p class="word-pop-empty">${escapeHtml(data?.message || '暂时没有查到释义')}</p>
      <div class="word-pop-actions">
        <button type="button" class="btn btn-soft btn-sm" data-material-content="${escapeHtml(word)}" data-material-context="批改界面自动查词">${icon('plus')}加入素材</button>
        <a class="word-pop-link" href="https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en" target="_blank" rel="noopener">有道网页</a>
      </div>`;
  }
  const definitions = (data.definitions || []).slice(0, 4);
  const examples = (data.examples || []).slice(0, 2);
  return `${head(data.source || '有道词典')}
    ${data.notice ? `<div class="dict-notice">${escapeHtml(data.notice)}</div>` : ''}
    ${
      definitions.length
        ? `<ul class="word-pop-defs">${definitions
            .map(
              (item) =>
                `<li><span>${escapeHtml(item.pos || '')}</span>${escapeHtml(item.meaning)}</li>`,
            )
            .join('')}</ul>`
        : '<p class="word-pop-empty">暂无释义</p>'
    }
    ${
      examples.length
        ? `<div class="word-pop-example"><p>${escapeHtml(examples[0].en)}</p>${examples[0].zh ? `<span>${escapeHtml(examples[0].zh)}</span>` : ''}</div>`
        : ''
    }
    <div class="word-pop-actions">
      <button type="button" class="btn btn-primary btn-sm" data-material-content="${escapeHtml(data.direction === 'zh-en' ? definitions[0]?.meaning || word : data.word || word)}" data-material-meaning="${escapeHtml(data.direction === 'zh-en' ? word : definitions[0]?.meaning || '')}" data-material-context="批改界面自动查词">${icon('plus')}加入素材</button>
      <a class="word-pop-link" href="https://dict.youdao.com/result?word=${encodeURIComponent(data.word || word)}&lang=en" target="_blank" rel="noopener">完整释义 ${icon('external')}</a>
    </div>`;
}

function positionPopover(x, y) {
  const node = ensureElements();
  node.hidden = false;
  node.style.visibility = 'hidden';
  node.style.left = '0px';
  node.style.top = '0px';
  const rect = node.getBoundingClientRect();
  const margin = 14;
  let left = x + 16;
  let top = y + 18;
  if (left + rect.width > window.innerWidth - margin) left = window.innerWidth - rect.width - margin;
  if (top + rect.height > window.innerHeight - margin) top = y - rect.height - 16;
  node.style.left = `${Math.max(margin, left)}px`;
  node.style.top = `${Math.max(margin, top)}px`;
  node.style.visibility = 'visible';
}

async function openLookup(candidateData, x, y) {
  if (!candidateData) return;
  const ctx = getContext();
  if (!ctx || !ctx.isPluginEnabled('dictionary')) return;
  const node = ensureElements();
  if (currentWord !== candidateData.word) lookupMode = '';
  currentWord = candidateData.word;
  candidate = candidateData;
  lookupPoint = { x, y };
  showHighlight(candidateData.rect);
  const seq = ++requestSeq;
  const settings = getSettings();
  const mode = lookupMode || (settings.dictionaryMode === 'english' ? 'english' : 'bilingual');
  node.innerHTML = popoverHtml(candidateData.word, null, 'loading', mode);
  positionPopover(x, y);
  const cacheKey = `${candidateData.word.toLowerCase()}|${mode}`;
  let data = cache.get(cacheKey);
  if (!data) {
    try {
      data = await lookupWord(candidateData.word, { mode });
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
      cache.set(cacheKey, data);
    } catch (error) {
      if (seq !== requestSeq) return;
      node.innerHTML = popoverHtml(candidateData.word, { message: error.message }, 'error', mode);
      positionPopover(x, y);
      return;
    }
  }
  if (seq !== requestSeq) return;
  node.innerHTML = popoverHtml(candidateData.word, data, 'ready', mode);
  bindDictionaryAudio(node);
  positionPopover(x, y);
}

function handleMouseOver(event) {
  const ctx = getContext();
  if (!ctx || !ctx.isPluginEnabled('dictionary')) return;
  if (isCoarsePointer()) return;
  if (event.pointerType && event.pointerType !== 'mouse') return;
  if (event.target.closest('[data-word-popover]')) {
    clearTimeout(hideTimer);
    clearHoverTimer();
    return;
  }
  const container = event.target.closest('[data-hover-lookup]');
  if (!container) {
    clearHoverTimer();
    candidate = null;
    if (!popover || popover.hidden) hideHighlight();
    if (popover && !popover.hidden) scheduleHide();
    return;
  }
  clearTimeout(hideTimer);
  const next = candidateAtEvent(event);
  if (!next) {
    clearHoverTimer();
    candidate = null;
    if (!popover || popover.hidden) hideHighlight();
    if (popover && !popover.hidden) scheduleHide();
    return;
  }
  if (popover && !popover.hidden && currentWord && currentWord === next.word) {
    return;
  }
  // 在同一个词内轻微移动时不要重置 670ms 计时器，避免一直判不出来。
  if (candidate && candidate.word === next.word && hoverTimer) {
    candidate.rect = next.rect || candidate.rect;
    return;
  }
  clearHoverTimer();
  candidate = next;
  const x = event.clientX;
  const y = event.clientY;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    openLookup(next, x, y);
  }, HOVER_DELAY);
}

function handleTap(event) {
  if (!isCoarsePointer()) return;
  const ctx = getContext();
  if (!ctx || !ctx.isPluginEnabled('dictionary')) return;
  if (event.target.closest('[data-word-popover]')) return;
  if (event.target.closest('button, a, input, textarea, select')) return;
  const next = candidateAtEvent(event);
  if (!next) {
    hidePopover();
    return;
  }
  openLookup(next, event.clientX, event.clientY);
}

/** 安装全局悬停 / 点击查词。getContext 应返回当前路由的 ctx。 */
export function installWordHelper(getContextFn) {
  getContext = getContextFn;
  ensureElements();
  document.addEventListener('mouseover', handleMouseOver);
  let lastPointerCheck = 0;
  document.addEventListener(
    'mousemove',
    (event) => {
      const now = performance.now();
      if (now - lastPointerCheck < 35) return;
      lastPointerCheck = now;
      handleMouseOver(event);
    },
    { passive: true },
  );
  document.addEventListener('click', handleTap);
  document.addEventListener('scroll', (event) => {
    if (popover?.contains(event.target)) return;
    hidePopover();
  }, true);
  document.addEventListener('click', (event) => {
    if (!popover || popover.hidden) return;
    if (popover.contains(event.target)) return;
    if (event.target.closest('[data-hover-lookup]')) return;
    hidePopover();
  });
  window.addEventListener('resize', hidePopover);
  window.addEventListener('kaixuan:route', hidePopover);
  window.addEventListener('kaixuan:user-changed', hidePopover);
  window.addEventListener('kaixuan:settings', () => {
    if (!popover || popover.hidden) return;
    hidePopover();
  });
}

export { hidePopover };
