/**
 * 通用工具与共享 UI
 * 调试提示：
 *  - 所有来自 API / localStorage 的文本在写入 innerHTML 前都必须经过 escapeHtml；
 *  - 批注渲染逻辑在 markText / highlightText；
 *  - 首句加粗逻辑在 splitFirstSentence / boldFirstSentenceHtml。
 */

/** 转义 HTML，防止批注或用户内容注入。 */
export function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 生成唯一 id。 */
export function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function clamp(num, min, max, fallback = min) {
  const n = Number(num);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function debounce(fn, wait = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

/** 英文词数统计（高考写作常用口径，按空格分词）。 */
export function countWords(text = '') {
  const trimmed = String(text).trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function countChars(text = '') {
  return String(text).length;
}

/** 把文本按第一个英文句号（可带问号/感叹号）切分为锁定首句与可编辑部分。 */
export function splitFirstSentence(text = '') {
  const value = String(text);
  const dot = value.indexOf('.');
  if (dot < 0) return { first: value, rest: '' };
  return { first: value.slice(0, dot + 1), rest: value.slice(dot + 1) };
}

/** 用于续写输入镜像层：首句加粗，其余正常。 */
export function boldFirstSentenceHtml(text = '') {
  const value = String(text);
  if (!value) return '';
  const dot = value.indexOf('.');
  if (dot < 0) return `<strong>${escapeHtml(value).replace(/\n/g, '<br>')}</strong>`;
  const first = value.slice(0, dot + 1);
  const rest = value.slice(dot + 1);
  return `<strong>${escapeHtml(first).replace(/\n/g, '<br>')}</strong>${escapeHtml(rest).replace(/\n/g, '<br>')}`;
}

/** 根据当前文本生成续写输入框的镜像 HTML（空状态显示 placeholder）。 */
export function paraMirrorHtml(text, placeholder = '') {
  if (!String(text || '').trim()) return `<span class="placeholder">${escapeHtml(placeholder)}</span>`;
  return boldFirstSentenceHtml(text);
}

/* ------------------------------- 图标 ------------------------------- */
const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  book: '<path d="M2 4h7a3 3 0 0 1 3 3v14a2 2 0 0 0-2-2H2Z"/><path d="M22 4h-7a3 3 0 0 0-3 3v14a2 2 0 0 1 2-2h8Z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21h-4v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3v-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3h4v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.55 1H21v4h-.09a1.7 1.7 0 0 0-1.55 1Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/>',
  upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/>',
  download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m6 6 1 15h10l1-15"/><path d="M10 11v6M14 11v6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  check: '<path d="m5 13 4 4L19 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  sparkles: '<path d="m12 3 1.8 4.6L18.5 9.5l-4.7 1.9L12 16l-1.8-4.6L5.5 9.5l4.7-1.9Z"/><path d="M19 14v4M17 16h4"/>',
  play: '<path d="m8 5 11 7-11 7Z"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  music: '<path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4Z"/><path d="M15 9a4 4 0 0 1 0 6"/><path d="M18 6.5a8 8 0 0 1 0 11"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 8-8"/><path d="m16 7 2 2M14 9l2 2"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.5 0 2.2-1 2.2-2 0-.6-.3-1-.6-1.5-.3-.4-.6-.8-.6-1.5 0-1.1.9-2 2-2h2c2.2 0 4-1.8 4-4A7 7 0 0 0 12 3Z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="10.5" r="1"/>',
  type: '<path d="M4 7V5h16v2"/><path d="M9 19h6M12 5v14"/>',
  puzzle: '<path d="M19 13v5a2 2 0 0 1-2 2h-5v-1.5a2 2 0 1 0-4 0V20H3a1 1 0 0 1-1-1v-5h1.5a2 2 0 1 0 0-4H2V5a2 2 0 0 1 2-2h5v1.5a2 2 0 1 0 4 0V3h4a2 2 0 0 1 2 2v5h-1.5a2 2 0 1 0 0 4Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M10.3 3.7 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  message: '<path d="M21 15a4 4 0 0 1-4 4H7l-4 3V6a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z"/>',
  external: '<path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  move: '<path d="M5 9 2 12l3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3"/><path d="M2 12h20M12 2v20"/>',
  star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.4l6.1-.9Z"/>',
  rotate: '<path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
};

export function icon(name, className = '') {
  const path = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg class="ico ${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${path}</svg>`;
}

/** 把 HTML 里的 data-icon 占位符替换为 SVG。 */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.getAttribute('data-icon');
    if (!name || el.querySelector('svg')) return;
    el.innerHTML = icon(name);
  });
}

/* ------------------------------- Toast ------------------------------- */
export function toast(message, type = 'info', duration = 3600) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  root.appendChild(el);
  const remove = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 230);
  };
  const timer = setTimeout(remove, duration);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}

/* ------------------------------- 弹窗 ------------------------------- */
/**
 * 通用弹窗。
 * @param {Object} options
 * @param {string} options.title
 * @param {string} [options.subtitle]
 * @param {string} [options.content] HTML（调用方负责转义动态内容）
 * @param {Array} [options.buttons] [{ label, variant, icon, onClick, closeAfter }]
 * @param {Function} [options.onOpen] (dialog, close) => void
 * @returns {{close: Function, dialog: HTMLDialogElement}}
 */
export function openDialog({ title, subtitle = '', content = '', buttons = [], onOpen, className = '' }) {
  const host = document.getElementById('modalRoot');
  const dialog = document.createElement('dialog');
  dialog.className = `dialog ${className}`.trim();
  dialog.setAttribute('aria-labelledby', 'dialogTitle');
  const foot = buttons.length
    ? `<div class="dialog-foot">${buttons
        .map(
          (btn, index) =>
            `<button type="button" class="btn ${btn.variant || 'btn-ghost'}" data-dialog-btn="${index}">${btn.icon ? icon(btn.icon) : ''}${escapeHtml(btn.label)}</button>`,
        )
        .join('')}</div>`
    : '';
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="dialogTitle">${escapeHtml(title)}</h2>
        ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
      </div>
      <button type="button" class="icon-btn" data-dialog-close aria-label="关闭弹窗">${icon('x')}</button>
    </div>
    <div class="dialog-body">${content}</div>
    ${foot}
  `;
  host.appendChild(dialog);

  let closed = false;
  let modalMode = typeof dialog.showModal === 'function';
  let fallbackBackdrop = null;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close();
      else dialog.removeAttribute('open');
    } catch {
      dialog.removeAttribute('open');
    }
    dialog.remove();
    if (fallbackBackdrop) {
      fallbackBackdrop.remove();
      fallbackBackdrop = null;
    }
    if (!modalMode) dialog.dispatchEvent(new Event('close'));
  };
  const closeBtn = dialog.querySelector('[data-dialog-close]');
  closeBtn.addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  buttons.forEach((btn, index) => {
    const el = dialog.querySelector(`[data-dialog-btn="${index}"]`);
    el.addEventListener('click', async () => {
      if (btn.onClick) {
        el.disabled = true;
        try {
          const result = await btn.onClick(dialog);
          if (result === false) {
            el.disabled = false;
            return;
          }
        } catch (err) {
          console.error(err);
          toast(err.message || '操作失败', 'error');
          el.disabled = false;
          return;
        }
        el.disabled = false;
      }
      if (btn.closeAfter !== false) close();
    });
  });

  if (modalMode) {
    try {
      dialog.showModal();
    } catch {
      modalMode = false;
    }
  }
  if (!modalMode) {
    // 兼容不支持 <dialog>.showModal 的旧浏览器：改为普通固定定位弹层。
    dialog.setAttribute('open', '');
    dialog.classList.add('dialog-fallback');
    fallbackBackdrop = document.createElement('div');
    fallbackBackdrop.className = 'dialog-backdrop';
    fallbackBackdrop.addEventListener('click', close);
    host.appendChild(fallbackBackdrop);
  }
  hydrateIcons(dialog);
  if (typeof onOpen === 'function') onOpen(dialog, close);
  return { close, dialog };
}

/** 确认框，返回 Promise<boolean>。 */
export function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const result = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const { dialog } = openDialog({
      title,
      content: `<p style="margin:0;color:var(--ink-soft);line-height:1.7">${escapeHtml(message)}</p>`,
      buttons: [
        { label: cancelText, variant: 'btn-ghost', onClick: () => result(false) },
        {
          label: confirmText,
          variant: danger ? 'btn-danger' : 'btn-primary',
          onClick: () => result(true),
        },
      ],
    });
    // 用户点右上角 ×、背景或按 Esc 关闭时视为取消。
    dialog.addEventListener('close', () => result(false), { once: true });
  });
}

/* ------------------------------- 剪贴板 / 时间 ------------------------------- */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制到剪贴板', 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('已复制到剪贴板', 'success');
    } catch {
      toast('复制失败，请手动选择文本', 'error');
    }
    ta.remove();
  }
}

export function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function relativeTime(timestamp) {
  const diff = Date.now() - Number(timestamp || 0);
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 86400 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  return formatDateTime(timestamp).slice(0, 10);
}

/* ------------------------------- 批注渲染 ------------------------------- */
const MARK_META = {
  error: { className: 'mark-error', label: '错误' },
  good: { className: 'mark-good', label: '好词好句' },
  nonstandard: { className: 'mark-warn', label: '不规范表达' },
};

function rangesOverlap(ranges, start, end) {
  return ranges.some((range) => start < range.end && end > range.start);
}

/**
 * 把原文渲染成带红色错误、绿色波浪线亮点、黄色不规范标记的 HTML。
 * @param {string} text
 * @param {Array<{text:string,type:string,note?:string,paragraph?:number}>} issues
 * @param {number} [paragraph]
 */
export function markText(text, issues = [], paragraph = null) {
  const source = String(text || '');
  if (!source) return '';
  const usable = (issues || [])
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (!item || !item.text) return false;
      if (paragraph != null && item.paragraph && Number(item.paragraph) !== Number(paragraph)) return false;
      return MARK_META[item.type] || item.type === 'warn';
    });
  if (!usable.length) return escapeHtml(source);

  const lower = source.toLowerCase();
  const ranges = [];
  for (const { item, index: issueIndex } of usable) {
    const needle = String(item.text).toLowerCase();
    if (!needle.trim()) continue;
    let from = 0;
    while (from <= lower.length) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      const end = index + needle.length;
      const type = MARK_META[item.type] ? item.type : 'nonstandard';
      const markId = Number.isFinite(Number(item.__markId)) ? Number(item.__markId) : issueIndex;
      ranges.push({
        start: index,
        end,
        type,
        note: item.note || MARK_META[type].label,
        markId,
      });
      break;
    }
  }
  if (!ranges.length) return escapeHtml(source);
  // 按所有标注边界切成片段：同一段同时有红色 error 与黄色 nonstandard 时合并为橙色；
  // 绿色 good 在视觉上优先（绿色字体 + 绿色波浪线），但保留红 / 黄 / 橙的荧光笔底色。
  const points = [...new Set(ranges.flatMap((range) => [range.start, range.end]))].sort((a, b) => a - b);
  let html = '';
  let cursor = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    if (start > cursor) html += escapeHtml(source.slice(cursor, start));
    const active = ranges.filter((range) => range.start <= start && range.end >= end);
    if (!active.length) {
      html += escapeHtml(source.slice(start, end));
      cursor = end;
      continue;
    }
    const hasError = active.some((range) => range.type === 'error');
    const hasWarn = active.some((range) => range.type === 'nonstandard');
    const hasGood = active.some((range) => range.type === 'good');
    let type;
    let className;
    let bgType = '';
    if (hasGood) {
      type = 'good';
      className = 'mark-good';
      bgType = hasError && hasWarn ? 'mixed' : hasError ? 'error' : hasWarn ? 'warn' : '';
      if (bgType) className += ` mark-bg-${bgType}`;
    } else if (hasError && hasWarn) {
      type = 'mixed';
      className = 'mark-mixed';
    } else if (hasError) {
      type = 'error';
      className = 'mark-error';
    } else if (hasWarn) {
      type = 'nonstandard';
      className = 'mark-warn';
    } else {
      type = 'good';
      className = 'mark-good';
    }
    const original = source.slice(start, end);
    const ids = [...new Set(active.map((range) => range.markId))];
    const notes = [...new Set(active.map((range) => range.note).filter(Boolean))];
    html += `<span class="${className}" title="${escapeHtml(notes.join('；'))}" data-mark="${type}" data-mark-bg="${bgType}" data-mark-original="${escapeHtml(original)}" data-mark-ids="${ids.join(',')}">${escapeHtml(original)}</span>`;
    cursor = end;
  }
  html += escapeHtml(source.slice(cursor));
  return html;
}

/**
 * 渲染润色文：highlight 短语出现的地方包成绿色。
 */
export function highlightText(text, highlights = []) {
  const source = String(text || '');
  if (!source) return '';
  const usable = (highlights || []).filter((item) => typeof item === 'string' && item.trim());
  if (!usable.length) return escapeHtml(source);
  const lower = source.toLowerCase();
  const ranges = [];
  for (const item of usable) {
    const needle = item.toLowerCase();
    let from = 0;
    while (from <= lower.length) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      const end = index + needle.length;
      if (!rangesOverlap(ranges, index, end)) {
        ranges.push({ start: index, end });
        break;
      }
      from = index + 1;
    }
  }
  if (!ranges.length) return escapeHtml(source);
  ranges.sort((a, b) => a.start - b.start);
  let html = '';
  let cursor = 0;
  for (const range of ranges) {
    html += escapeHtml(source.slice(cursor, range.start));
    const phrase = source.slice(range.start, range.end);
    html += `<span class="improve" data-hover-phrase="${escapeHtml(phrase)}">${escapeHtml(phrase)}</span>`;
    cursor = range.end;
  }
  html += escapeHtml(source.slice(cursor));
  return html;
}

export function markLegendHtml() {
  return `
    <span><i class="legend-dot error"></i>错误</span>
    <span><i class="legend-dot good"></i>好词好句</span>
    <span><i class="legend-dot warn"></i>不规范</span>
    <span><i class="legend-dot mixed"></i>错误 + 不规范</span>
  `;
}

/** 将文本中的标注说明整理为右侧列表。 */
export function markNotesHtml(issues = []) {
  if (!issues.length) {
    return `<div class="empty-state" style="padding:24px 12px;border:0;background:transparent"><p>本次没有检测到需要特别标注的片段，继续保持。</p></div>`;
  }
  const categoryLabels = {
    grammar: '语法',
    spelling: '拼写',
    collocation: '搭配',
    tense: '时态',
    chinglish: '中式英语',
    redundancy: '冗余',
    template: '模板化',
    content: '内容',
    format: '格式',
    cohesion: '衔接',
    highlight: '亮点',
  };
  return issues
    .map((item, index) => {
      const type = MARK_META[item.type] ? item.type : 'nonstandard';
      const markId = Number.isFinite(Number(item.__markId)) ? Number(item.__markId) : index;
      const category = categoryLabels[String(item.category || '').toLowerCase()] || '';
      return `
        <div class="mark-note" data-mark-id="${markId}" data-mark-text="${escapeHtml(item.text)}" data-mark-type="${type}">
          <i class="legend-dot ${type === 'nonstandard' ? 'warn' : type}"></i>
          <div>
            <strong>${MARK_META[type].label}${category ? ` · ${category}` : ''}</strong>
            <span class="quote">“${escapeHtml(item.text)}”</span>
            <span>${escapeHtml(item.note || '')}</span>
          </div>
        </div>`;
    })
    .join('');
}

/* ------------------------------- 其他 ------------------------------- */
export function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === 'true') return resolve();
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('脚本加载失败')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.addEventListener('load', () => {
      script.dataset.loaded = 'true';
      resolve();
    });
    script.addEventListener('error', () => reject(new Error(`无法加载脚本：${src}`)));
    document.head.appendChild(script);
  });
}

export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

export function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function setButtonLoading(button, loading, label = '处理中…') {
  if (!button) return;
  if (loading) {
    button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = `<span class="spinner spinner-light"></span><span>${escapeHtml(label)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}
