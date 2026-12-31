/**
 * 可复用 UI 组件：
 *  - 有道词典结果
 *  - 作文批改结果（含红色错误 / 绿色亮点 / 黄色不规范、手写分数、可编辑原文）
 *  - 评分加载与错误状态
 */
import {
  escapeHtml,
  icon,
  markText,
  highlightText,
  markLegendHtml,
  markNotesHtml,
  splitFirstSentence,
  copyText,
  toast,
} from './utils.js';
import { addMaterialButtonHtml } from './material-actions.js';
import { getSettings } from './store.js';
import {
  formatGradeWording,
  gradeBadgeHtml,
  normalizeGradeStyle,
} from './grade-style.js';

/* ------------------------------- 有道词典 ------------------------------- */
export function dictionaryLoadingHtml(word = '') {
  return `
    <div class="dict-loading" aria-live="polite">
      <p class="muted" style="margin:0">正在有道词典查询 <strong>${escapeHtml(word)}</strong>…</p>
      <div class="skeleton line" style="width:38%;height:28px"></div>
      <div class="skeleton line" style="width:72%"></div>
      <div class="skeleton line" style="width:60%"></div>
      <div class="skeleton" style="height:90px;margin-top:8px"></div>
    </div>
  `;
}

export function dictionaryErrorHtml(message, word = '') {
  return `
    <div class="empty-state" style="padding:30px 16px;margin-top:16px">
      <div class="empty-ico">${icon('alert')}</div>
      <h3>没有查到 ${escapeHtml(word || '这个词')}</h3>
      <p>${escapeHtml(message || '请检查拼写，或稍后再试。也可以直接打开有道词典网页查询。')}</p>
      <a class="btn btn-ghost btn-sm" href="https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en" target="_blank" rel="noopener">打开有道词典网页 ${icon('external')}</a>
    </div>
  `;
}

/**
 * 渲染词典结果。
 * @param {Object} data
 * @param {{showExamples?: boolean}} options
 */
export function dictionaryHtml(data, { showExamples = true } = {}) {
  if (!data) return '';
  const materialContent =
    data.direction === 'zh-en'
      ? data.definitions?.[0]?.meaning || data.word || ''
      : data.word || '';
  const materialMeaning =
    data.direction === 'zh-en'
      ? data.word || ''
      : data.definitions?.[0]?.meaning || '';
  const phonetics = [];
  if (data.phonetic?.uk) {
    phonetics.push(`
      <span class="phonetic-item"><span>英 /${escapeHtml(data.phonetic.uk)}/</span>
        <button type="button" class="audio-btn" data-audio="${escapeHtml(data.audio?.uk || '')}" data-speak="${escapeHtml(data.word || '')}" data-lang="en-US" aria-label="播放英式发音">${icon('volume')}</button>
      </span>`);
  }
  if (data.phonetic?.us && data.phonetic.us !== data.phonetic.uk) {
    phonetics.push(`
      <span class="phonetic-item"><span>美 /${escapeHtml(data.phonetic.us)}/</span>
        <button type="button" class="audio-btn" data-audio="${escapeHtml(data.audio?.us || '')}" data-speak="${escapeHtml(data.word || '')}" data-lang="en-US" aria-label="播放美式发音">${icon('volume')}</button>
      </span>`);
  }

  const definitions = (data.definitions || []).length
    ? `<ul class="def-list">${data.definitions
        .map((item) => `<li><span class="def-pos">${escapeHtml(item.pos || '释义')}</span><span>${escapeHtml(item.meaning)}</span></li>`)
        .join('')}</ul>`
    : `<p class="muted" style="margin-top:16px">暂无中文释义。</p>`;

  const phrases = (data.phrases || []).length
    ? `<div class="phrase-row">${data.phrases
        .map((item) => `<span class="req-chip">${escapeHtml(item.phrase)} · ${escapeHtml(item.meaning)}</span>`)
        .join('')}</div>`
    : '';

  const examples =
    showExamples && (data.examples || []).length
      ? `<div class="example-list">
          ${data.examples
            .map(
              (item) => `
              <div class="example-item">
                <p>${escapeHtml(item.en)}</p>
                ${item.zh ? `<span>${escapeHtml(item.zh)}</span>` : ''}
                ${item.source ? `<span class="example-source">${escapeHtml(item.source)}</span>` : ''}
              </div>`,
            )
            .join('')}
        </div>`
      : '';

  return `
    <div class="dict-result">
      ${data.notice ? `<div class="dict-notice">${escapeHtml(data.notice)}</div>` : ''}
      <div class="word-head">
        <div>
          <h3>${escapeHtml(data.word || '')}</h3>
          ${phonetics.length ? `<div class="word-phonetics">${phonetics.join('')}</div>` : ''}
        </div>
        <div class="dict-head-actions">
          <span class="dict-source-tag">${escapeHtml(data.source || '有道词典')}</span>
          <button type="button" class="audio-btn dict-speak-btn" data-audio="${escapeHtml(data.audio?.uk || '')}" data-speak="${escapeHtml(data.word || '')}" data-lang="${data.direction === 'zh-en' ? 'zh-CN' : 'en-US'}" aria-label="朗读 ${escapeHtml(data.word || '')}" title="朗读">${icon('volume')}</button>
          ${addMaterialButtonHtml(materialContent, {
            meaning: materialMeaning,
            context: '词典查词',
            label: '加入素材',
            className: 'btn btn-soft btn-sm',
          })}
        </div>
      </div>
      ${definitions}
      ${phrases}
      ${examples}
      ${
        !showExamples && (data.examples || []).length
          ? `<p class="tiny muted" style="margin-top:14px">例句展示已在「设置 → 插件管理」中关闭。</p>`
          : ''
      }
    </div>
  `;
}

function speakWithBrowser(text, lang, button) {
  if (!('speechSynthesis' in window)) {
    button.classList.remove('playing');
    toast('当前浏览器不支持语音朗读，请检查网络或换浏览器', 'error');
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.9;
  utterance.onend = () => button.classList.remove('playing');
  utterance.onerror = () => {
    button.classList.remove('playing');
    toast('发音播放失败，请检查网络或系统语音', 'error');
  };
  window.speechSynthesis.speak(utterance);
}

function playPronunciation(button) {
  const text = button.getAttribute('data-speak') || '';
  const url = button.getAttribute('data-audio') || '';
  const lang = button.getAttribute('data-lang') || (/[\u3400-\u9fff]/.test(text) ? 'zh-CN' : 'en-US');
  if (!text && !url) {
    toast('没有可播放的发音', 'warning');
    return;
  }
  button.classList.add('playing');
  let fallbackCalled = false;
  const fallback = () => {
    if (fallbackCalled) return;
    fallbackCalled = true;
    speakWithBrowser(text, lang, button);
  };
  if (url) {
    const audio = new Audio(url);
    audio.addEventListener('ended', () => button.classList.remove('playing'), { once: true });
    audio.addEventListener('error', fallback, { once: true });
    audio.play().catch(fallback);
  } else {
    fallback();
  }
}

/** 绑定发音按钮。优先使用有道音频，失败时自动回退到浏览器语音合成。 */
export function bindDictionaryAudio(root) {
  root.querySelectorAll('[data-audio], [data-speak]').forEach((button) => {
    if (button.dataset.audioBound) return;
    button.dataset.audioBound = '1';
    button.addEventListener('click', () => playPronunciation(button));
  });
}

/* ------------------------------- 批改结果 ------------------------------- */
function taskLabel(taskType, mode) {
  if (taskType === 'sentence') return '单句练习';
  if (taskType === 'paragraph') return `分段练习 · ${mode === 'continuation' ? '读后续写' : '应用文'}`;
  return taskType === 'continuation' ? '读后续写' : '应用文';
}

function scoreHtml(score, scoreMax, gradeStyle = 'tier') {
  const value = Number(score);
  const display = Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : value.toFixed(1)) : '—';
  return `
    <div class="score-row">
      <span class="score-caption">本次得分</span>
      ${gradeBadgeHtml(value, scoreMax, gradeStyle)}
      <span class="score-hand" aria-label="得分 ${display} 分">${escapeHtml(display)}</span>
      <span class="score-max">/ ${escapeHtml(String(scoreMax))}</span>
    </div>
  `;
}

function uniqHighlights(polished) {
  const seen = new Set();
  const result = [];
  for (const paragraph of polished) {
    for (const text of paragraph.highlights || []) {
      const clean = String(text || '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(clean);
    }
  }
  return result.slice(0, 8);
}

function scoreBreakdownHtml(rows = []) {
  if (!rows.length) return '';
  return `
    <div class="score-breakdown">
      <div class="score-breakdown-head"><strong>分项评分</strong><span>评分维度与扣分点</span></div>
      ${rows
        .map((row) => {
          const max = Number(row.max) || 1;
          const value = Math.max(0, Math.min(max, Number(row.score) || 0));
          const percent = Math.max(0, Math.min(100, (value / max) * 100));
          return `
            <div class="breakdown-row">
              <div class="breakdown-line">
                <span>${escapeHtml(row.name || '评分项')}</span>
                <strong>${escapeHtml(Number.isInteger(value) ? String(value) : value.toFixed(1))}<i>/${escapeHtml(String(row.max ?? ''))}</i></strong>
              </div>
              <div class="breakdown-bar"><i style="width:${percent}%"></i></div>
              ${row.comment ? `<p>${escapeHtml(row.comment)}</p>` : ''}
            </div>`;
        })
        .join('')}
    </div>`;
}

function extrasHtml({ result }) {
  const replacements = Array.isArray(result.replacements) ? result.replacements : [];
  const powerSentences = Array.isArray(result.powerSentences) ? result.powerSentences : [];
  const advice = result.advice || '';
  if (!replacements.length && !powerSentences.length && !advice) return '';

  const replacementHtml = replacements.length
    ? `
      <article class="result-card extra-card" data-hover-lookup>
        <div class="result-card-head">
          <h3>高分替换词 <span class="readonly-tag">${replacements.length} 组</span></h3>
        </div>
        <div class="upgrade-list">
          ${replacements
            .map(
              (item) => `
              <div class="upgrade-item">
                <div class="upgrade-swap">
                  <span class="upgrade-original">${escapeHtml(item.original || '')}</span>
                  <span class="upgrade-arrow">→</span>
                  <span class="upgrade-new">${escapeHtml(item.replacement || '')}</span>
                </div>
                ${
                  item.scene || item.themes
                    ? `<div class="upgrade-meta">
                        ${item.scene ? `<span>${escapeHtml(item.scene)}</span>` : ''}
                        ${item.themes ? `<span>${escapeHtml(item.themes)}</span>` : ''}
                      </div>`
                    : ''
                }
                ${item.example ? `<p class="upgrade-example">${escapeHtml(item.example)}</p>` : ''}
                <div class="upgrade-actions">
                  ${item.replacement ? addMaterialButtonHtml(item.replacement, {
                    meaning: item.scene || '',
                    context: '提分工具箱·高分替换词',
                    label: '加入素材',
                    className: 'btn btn-ghost btn-sm',
                  }) : ''}
                </div>
              </div>`,
            )
            .join('')}
        </div>
      </article>`
    : '';

  const powerHtml =
    powerSentences.length || advice
      ? `
      <article class="result-card extra-card" data-hover-lookup>
        <div class="result-card-head">
          <h3>万能功能句 / 句式 ${powerSentences.length ? `<span class="readonly-tag">${powerSentences.length} 句</span>` : ''}</h3>
        </div>
        ${
          powerSentences.length
            ? `<div class="power-list">
                ${powerSentences
                  .map(
                    (item) => `
                    <div class="power-item">
                      <p class="power-sentence">“${escapeHtml(item.sentence || '')}”</p>
                      ${item.scene ? `<span class="power-scene">${escapeHtml(item.scene)}</span>` : ''}
                      ${item.explanation ? `<p class="power-note">${escapeHtml(item.explanation)}</p>` : ''}
                      <div class="power-actions">
                        ${addMaterialButtonHtml(item.sentence || '', {
                          context: '批改结果·万能功能句 / 句式',
                          label: '加入素材',
                          className: 'btn btn-ghost btn-sm',
                        })}
                      </div>
                    </div>`,
                  )
                  .join('')}
              </div>`
            : ''
        }
        ${
          advice
            ? `<div class="advice-box">${icon('sparkles')}<div><strong>一句话建议</strong><p>${escapeHtml(advice)}</p></div></div>`
            : ''
        }
      </article>`
      : '';

  return `
    <div class="result-extras">
      <div class="result-extras-head">
        <span class="eyebrow">UPGRADE KIT</span>
        <h3>提分工具箱</h3>
      </div>
      <div class="result-extra-grid">
        ${replacementHtml}
        ${powerHtml}
      </div>
    </div>`;
}

function originalEditorHtml({
  text,
  issues,
  paragraph,
  lockFirst = false,
  readOnly = false,
  filterByParagraph = true,
}) {
  const issueParagraph = filterByParagraph ? paragraph : null;
  if (readOnly) {
    if (!lockFirst) {
      return `<div class="original-editor is-readonly" contenteditable="false" spellcheck="false" data-original-editor data-hover-lookup data-paragraph="${paragraph}" aria-label="第 ${paragraph} 段原文（只读）">${markText(text, issues, issueParagraph)}</div>`;
    }
    const { first, rest } = splitFirstSentence(text);
    return `
    <div class="original-editor is-readonly" contenteditable="false" spellcheck="false" data-original-editor data-hover-lookup data-paragraph="${paragraph}" aria-label="第 ${paragraph} 段原文（只读）">
      <span class="locked-sentence"><strong>${markText(first, issues, issueParagraph)}</strong></span>${markText(rest, issues, issueParagraph)}
    </div>`;
  }
  if (!lockFirst) {
    return `<div class="original-editor" contenteditable="true" spellcheck="false" data-original-editor data-hover-lookup data-paragraph="${paragraph}" role="textbox" aria-multiline="true" aria-label="第 ${paragraph} 段原文，可编辑">${markText(text, issues, issueParagraph)}</div>`;
  }
  const { first, rest } = splitFirstSentence(text);
  return `
    <div class="original-editor" contenteditable="true" spellcheck="false" data-original-editor data-hover-lookup data-paragraph="${paragraph}" role="textbox" aria-multiline="true" aria-label="第 ${paragraph} 段原文，首句已锁定">
      <span class="locked-sentence" contenteditable="false" title="所给首句已锁定，不能修改"><strong>${markText(first, issues, issueParagraph)}</strong></span>${markText(rest, issues, issueParagraph)}
    </div>`;
}

/**
 * 生成批改结果 HTML。
 * @param {Object} options
 * @param {Object} options.result 服务端返回
 * @param {string} options.taskType
 * @param {string} options.mode
 * @param {string[]} options.paragraphs 当前原文（决定原文框内容）
 * @param {boolean} [options.lockFirstSentence] 读后续写是否锁定首句
 * @param {string} [options.contextLabel]
 */
export function gradeResultHtml({
  result,
  taskType,
  mode,
  paragraphs,
  lockFirstSentence = false,
  contextLabel = '',
  extraActionsHtml = '',
  actionLayout = 'end',
  prompt = '',
  readOnly = false,
  exportable = false,
  gradeStyle = '',
}) {
  const activeGradeStyle = normalizeGradeStyle(gradeStyle || getSettings().gradeStyle);
  const formatForStyle = (value) =>
    formatGradeWording(value, result.score, result.scoreMax, activeGradeStyle);
  const issues = (Array.isArray(result.issues) ? result.issues : []).map((item, index) =>
    item && typeof item === 'object'
      ? { ...item, note: formatForStyle(item.note), __markId: index }
      : item,
  );
  const polished = result.polished?.paragraphs?.length
    ? result.polished.paragraphs
    : [{ text: '', highlights: [] }];
  const diagnosis = (Array.isArray(result.diagnosis) ? result.diagnosis : []).map((item) => ({
    ...item,
    title: formatForStyle(item?.title),
    detail: formatForStyle(item?.detail),
  }));
  // 模型/旧历史记录中的旧档位措辞只在展示时换成当前选择，不改写历史记录本身。
  result = {
    ...result,
    scoreComment: formatForStyle(result.scoreComment),
    deductionReview: formatForStyle(result.deductionReview),
    scoreBreakdown: (Array.isArray(result.scoreBreakdown) ? result.scoreBreakdown : []).map((row) => ({
      ...row,
      comment: formatForStyle(row?.comment),
    })),
    diagnosis,
    advice: formatForStyle(result.advice),
  };
  const scoreMax = Number(result.scoreMax) || 15;
  const isContinuation = taskType === 'continuation';

  const originalBlocks = paragraphs
    .map((text, index) => {
      const lock = lockFirstSentence && index === 0 ? true : lockFirstSentence;
      return `
        <div class="original-block">
          ${
            isContinuation
              ? `<div class="para-result-head"><span class="para-fancy">Para ${index + 1}:</span></div>`
              : ''
          }
          ${originalEditorHtml({
            text,
            issues,
            paragraph: index + 1,
            lockFirst: lock,
            readOnly,
            filterByParagraph: taskType === 'continuation',
          })}
        </div>`;
    })
    .join('');

  const polishedBlocks = polished
    .map((item, index) => {
      const label = isContinuation
        ? `<span class="polished-label">Para ${index + 1}:</span>`
        : '';
      return `<div class="polished-para">${label}${highlightText(item.text || '', item.highlights || [])}</div>`;
    })
    .join('');
  const highlightExpressions = uniqHighlights(polished);

  const diagHtml = diagnosis.length
    ? diagnosis
        .map(
          (item, index) => `
          <div class="diagnosis-item">
            <span class="diag-num">${index + 1}</span>
            <div>
              <h4>${escapeHtml(item.title || `要点 ${index + 1}`)}</h4>
              <p>${escapeHtml(item.detail || '')}</p>
            </div>
          </div>`,
        )
        .join('')
    : `<p class="muted" style="font-size:.85rem;margin:0">本次没有额外诊断。</p>`;

  const notes = markNotesHtml(issues);
  const breakdown = scoreBreakdownHtml(result.scoreBreakdown || []);
  const deduction = result.deductionReview
    ? `<div class="deduction-review"><strong>扣分复盘</strong><p>${escapeHtml(result.deductionReview)}</p></div>`
    : '';

  return `
    <section class="result-section" id="gradeResult" aria-live="polite">
      <div class="result-topline">
        <div>
          <span class="eyebrow">AI REVIEW</span>
          <h2>批改结果</h2>
        </div>
        <div class="result-meta">
          ${exportable ? `<button type="button" class="btn btn-ghost btn-sm" data-action="export-report">${icon('download')}导出 PDF</button>` : ''}
          <span class="pill">${escapeHtml(contextLabel || taskLabel(taskType, mode))}</span>
          ${result.demo ? '<span class="pill warm">演示模式</span>' : `<span class="pill green">${escapeHtml(result.generationMetrics?.provider === 'local' ? '本地模型批改' : 'DeepSeek 批改')}</span>`}
        </div>
      </div>
      ${
        result.demoNotice
          ? `<div class="demo-banner">${icon('info')}<span>${escapeHtml(result.demoNotice)}</span></div>`
          : ''
      }
      ${
        prompt
          ? `<article class="result-prompt-card">
              <div class="result-card-head">
                <h3>题目 / 场景</h3>
                <span class="pill">只读 · 不可修改</span>
              </div>
              <div class="result-prompt-text">${escapeHtml(prompt).replace(/\n/g, '<br>')}</div>
            </article>`
          : ''
      }
      <div class="result-grid">
        <article class="result-card original-card">
          <div class="result-card-head">
            <h3>我的作文 · 留痕批改</h3>
            <div class="legend">${markLegendHtml()}</div>
          </div>
          ${scoreHtml(result.score, scoreMax, activeGradeStyle)}
          ${result.scoreComment ? `<p class="score-comment">${escapeHtml(result.scoreComment)}</p>` : ''}
          <div class="original-editors">${originalBlocks}</div>
          ${
            readOnly
              ? ''
              : `<div class="original-card-foot">
                  <p class="edit-hint">${icon('edit')}<span>直接修改原文；修改过的那一处标记会自动消失。改完可点击右侧按钮重新评分。</span></p>
                  <button type="button" class="btn btn-primary resubmit-btn" data-action="resubmit">${icon('refresh')}重新提交批改</button>
                </div>`
          }
        </article>
        <article class="result-card polished-card">
          <div class="result-card-head">
            <h3>满分润色版</h3>
            <button type="button" class="icon-btn" data-copy-polished aria-label="复制润色版" title="复制润色版">${icon('copy')}</button>
          </div>
          <div class="polished-body" data-polished-body data-hover-lookup>${polishedBlocks}</div>
          ${
            highlightExpressions.length
              ? `<div class="polished-highlights">
                  <span class="polished-highlights-label">${icon('sparkles')}高分表达</span>
                  ${highlightExpressions
                    .map((text) =>
                      addMaterialButtonHtml(text, {
                        context: '满分润色版的高分表达',
                        label: text,
                        className: 'highlight-add-chip',
                      }),
                    )
                    .join('')}
                </div>`
              : ''
          }
        </article>
      </div>
      <div class="result-lower">
        <article class="result-card diagnosis-card">
          <div class="result-card-head">
            <h3>要点诊断</h3>
          </div>
          ${breakdown}
          ${deduction}
          <div class="diagnosis-scroll">${diagHtml}</div>
        </article>
        <article class="result-card mark-notes-card">
          <div class="result-card-head">
            <h3>标注说明</h3>
            <span class="tiny muted" data-mark-count>${issues.length} 处标记</span>
          </div>
          <div class="mark-notes">${notes}</div>
        </article>
      </div>
      ${extrasHtml({ result })}
      ${
        extraActionsHtml
          ? `<div class="result-actions ${actionLayout === 'practice' ? 'practice-actions' : ''}">${extraActionsHtml}</div>`
          : ''
      }
      <div data-resubmit-status aria-live="polite"></div>
    </section>
  `;
}

/** 为结果区的原文编辑器增加纯文本粘贴、快捷键等行为。 */
export function bindGradeResult(root, { onResubmit, onExportReport } = {}) {
  root.querySelectorAll('[data-original-editor]').forEach((editor) => {
    editor.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') || '';
      document.execCommand('insertText', false, text);
    });
    // 按 Ctrl/Cmd + Enter 快捷重新提交。
    editor.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        const button = root.querySelector('[data-action="resubmit"]');
        button?.click();
      }
    });
    // 留痕批改：用户只要改动了被标出的那一段，就解除这一处标记和说明。
    editor.addEventListener('input', () => {
      const selection = captureEditorSelection(editor);
      pruneResolvedMarks(root);
      restoreEditorSelection(editor, selection);
    });
  });

  const copyButton = root.querySelector('[data-copy-polished]');
  if (copyButton) {
    copyButton.addEventListener('click', () => {
      const body = root.querySelector('[data-polished-body]');
      if (body) copyText(body.innerText.trim());
    });
  }

  const resubmit = root.querySelector('[data-action="resubmit"]');
  if (resubmit && typeof onResubmit === 'function') {
    resubmit.addEventListener('click', () => onResubmit());
  }
  const exportReport = root.querySelector('[data-action="export-report"]');
  if (exportReport && typeof onExportReport === 'function') {
    exportReport.addEventListener('click', () => onExportReport());
  }
}

function normalizeMarkText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/** 记录编辑器内的光标 / 选区字符偏移，避免解除标记时 DOM 重排导致光标跳到末尾。 */
function captureEditorSelection(editor) {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return null;
  const offsetOf = (container, offset) => {
    try {
      const before = document.createRange();
      before.selectNodeContents(editor);
      before.setEnd(container, offset);
      return before.toString().length;
    } catch {
      return 0;
    }
  };
  const start = offsetOf(range.startContainer, range.startOffset);
  const end =
    range.endContainer && editor.contains(range.endContainer)
      ? offsetOf(range.endContainer, range.endOffset)
      : start;
  return { start, end };
}

function locateEditorOffset(editor, target) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, Number(target) || 0);
  let last = null;
  let node;
  while ((node = walker.nextNode())) {
    const length = node.textContent.length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
    last = node;
  }
  if (last) return { node: last, offset: last.textContent.length };
  return { node: editor, offset: 0 };
}

function restoreEditorSelection(editor, saved) {
  if (!saved) return;
  const selection = window.getSelection();
  if (!selection) return;
  const start = locateEditorOffset(editor, saved.start);
  const end = locateEditorOffset(editor, saved.end);
  try {
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    /* 光标恢复失败时不影响编辑 */
  }
}

function pruneResolvedMarks(root) {
  let changed = false;
  const marks = [...root.querySelectorAll('[data-original-editor] [data-mark]')];
  const resolvedIds = new Set();
  const changedMarks = new Set();
  const pendingNotes = [];
  marks.forEach((mark) => {
    const original = normalizeMarkText(mark.dataset.markOriginal || mark.textContent);
    const current = normalizeMarkText(mark.textContent);
    if (!original || original === current) return;
    const type = mark.dataset.mark || 'nonstandard';
    changedMarks.add(mark);
    const ids = String(mark.dataset.markIds || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    ids.forEach((id) => resolvedIds.add(id));
    pendingNotes.push({ ids, original, type });
  });
  if (!changedMarks.size) return;
  changed = true;
  // 重叠标注可能被拆成多个片段；只要其中一个片段被修改，同一个 issue 的其余片段也一起解除。
  marks.forEach((mark) => {
    if (!mark.isConnected) return;
    const ids = String(mark.dataset.markIds || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const resolvedByIssue = ids.some((id) => resolvedIds.has(id));
    if (!changedMarks.has(mark) && !resolvedByIssue) return;
    const parent = mark.parentNode;
    if (parent) {
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    }
    mark.remove();
  });
  pendingNotes.forEach(({ ids, original, type }) => {
    const notes = [...root.querySelectorAll('.mark-note:not([hidden])')];
    if (ids.length) {
      ids.forEach((id) => {
        const note = notes.find((item) => item.dataset.markId === id);
        if (note) note.hidden = true;
      });
      return;
    }
    // 兼容没有 data-mark-id 的旧结果：按原文和类型匹配。
    const note = notes.find(
      (item) =>
        normalizeMarkText(item.dataset.markText) === original &&
        (item.dataset.markType || 'nonstandard') === type,
    );
    if (note) note.hidden = true;
  });
  if (!changed) return;
  const count = root.querySelector('[data-mark-count]');
  if (count) {
    const remaining = root.querySelectorAll('.mark-note:not([hidden])').length;
    count.textContent = `${remaining} 处标记`;
  }
}

/** 从结果区提取当前原文（用户可能已经修改过）。 */
export function extractGradeParagraphs(root) {
  return [...root.querySelectorAll('[data-original-editor]')].map((editor) =>
    (editor.innerText || editor.textContent || '').replace(/\u00a0/g, ' ').trim(),
  );
}

/* ------------------------------- 状态组件 ------------------------------- */
export function gradeLoadingHtml(label = 'AI 正在逐句批改') {
  return `
    <div class="result-loading" aria-live="polite">
      <div class="result-loading-head">
        <span class="spinner"></span>
        <div>
          <strong>${escapeHtml(label)}…</strong>
          <span>正在分析内容要点、语言表达与篇章结构，通常需要 10–40 秒。</span>
        </div>
      </div>
      <div class="result-loading-grid">
        <div>
          <div class="skeleton skeleton-line" style="width:34%"></div>
          <div class="skeleton skeleton-block"></div>
        </div>
        <div>
          <div class="skeleton skeleton-line" style="width:28%"></div>
          <div class="skeleton skeleton-block"></div>
        </div>
      </div>
    </div>
  `;
}

export function gradeErrorHtml(message, { onRetry } = {}) {
  return `
    <div class="result-error" role="alert">
      <h3>批改没有完成</h3>
      <p>${escapeHtml(message || 'AI 服务暂时不可用，请稍后重试。')}</p>
      <button type="button" class="btn btn-ghost" data-retry>${icon('rotate')}重试</button>
    </div>
  `;
}
