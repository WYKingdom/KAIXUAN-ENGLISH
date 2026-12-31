/**
 * 把一次批改报告打印/另存为 PDF。
 * 使用独立打印窗口，复用站内报告样式；不依赖设置页或结果页的 DOM。
 */
import { gradeResultHtml } from './components.js';
import { escapeHtml, formatDateTime } from './utils.js';

function recordPrompt(record) {
  return String(record?.prompt || '').trim();
}

function fallbackReportHtml(record) {
  const paragraphs = Array.isArray(record?.paragraphs) ? record.paragraphs : [];
  const essay = paragraphs.length
    ? paragraphs
        .map(
          (text, index) => `
            <div class="pdf-essay-block">
              ${record.taskType === 'continuation' ? `<span class="pdf-para-label">Para ${index + 1}</span>` : ''}
              <p>${escapeHtml(text || '（空）')}</p>
            </div>`,
        )
        .join('')
    : '<p>没有保存原文。</p>';
  const bestWords = Array.isArray(record?.bestWords) ? record.bestWords.filter(Boolean) : [];
  return `
    <div class="report-fallback">
      <div class="pdf-fallback-head">
        <h2>学生原文</h2>
        <span class="pdf-fallback-score">${escapeHtml(String(record?.score ?? '—'))}/${escapeHtml(String(record?.scoreMax ?? '—'))}</span>
      </div>
      <div class="pdf-essay">${essay}</div>
      ${
        record?.scoreComment
          ? `<div class="pdf-fallback-section"><h2>当时的总评</h2><p>${escapeHtml(record.scoreComment)}</p></div>`
          : ''
      }
      ${
        bestWords.length
          ? `<div class="pdf-fallback-section"><h2>当时记录的亮点表达</h2><ul>${bestWords
              .map((word) => `<li>${escapeHtml(word)}</li>`)
              .join('')}</ul></div>`
          : ''
      }
      <p class="pdf-old-note">这条记录保存于旧版本，仅包含题目、原文、分数与总评摘要；新版批改会自动保存完整报告。</p>
    </div>`;
}

export function exportReportPdf(record) {
  if (!record) throw new Error('没有可导出的报告');
  const printWindow = window.open('', '_blank', 'width=1040,height=820');
  if (!printWindow) {
    throw new Error('浏览器拦截了导出窗口，请允许本站在新窗口打开后重试');
  }
  const origin = window.location.origin;
  const labelMap = {
    application: '应用文',
    continuation: '读后续写',
    sentence: '单句练习',
    paragraph: '分段练习',
  };
  const label = labelMap[record.taskType] || (record.mode === 'continuation' ? '读后续写' : '应用文');
  const prompt = recordPrompt(record);
  const report = record.report && typeof record.report === 'object' ? record.report : null;
  const reportHtml = report
    ? gradeResultHtml({
        result: report,
        taskType: record.taskType,
        mode: record.mode || record.taskType,
        paragraphs: Array.isArray(record.paragraphs) ? record.paragraphs : [],
        lockFirstSentence: record.taskType === 'continuation',
        readOnly: true,
        prompt: '',
        contextLabel: '批改报告',
      })
    : fallbackReportHtml(record);
  const dateText = formatDateTime(record.date || Date.now());
  const scoreText = `${record.score ?? report?.score ?? '—'}/${record.scoreMax ?? report?.scoreMax ?? '—'}`;
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>凯旋英语 · ${escapeHtml(label)}批改报告 · ${escapeHtml(dateText)}</title>
  <base href="${escapeHtml(origin)}/" />
  <link rel="stylesheet" href="${escapeHtml(origin)}/assets/css/style.css" />
  <style>
    @page { size: A4; margin: 14mm 12mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff !important; color: #17233b; }
    body {
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      padding: 18px;
    }
    .pdf-page { max-width: 980px; margin: 0 auto; }
    .pdf-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 2px solid #2456d9;
    }
    .pdf-header-brand { display: flex; align-items: center; gap: 14px; }
    .pdf-brand { height: 42px; width: auto; }
    .pdf-header h1 { margin: 0; font-size: 20px; letter-spacing: 0.02em; }
    .pdf-header-meta { margin: 4px 0 0; color: #68758c; font-size: 11px; }
    .pdf-header-side { text-align: right; color: #68758c; font-size: 10px; line-height: 1.6; }
    .pdf-score-big { font-size: 24px; color: #b3261e; font-family: Georgia, serif; font-weight: 700; }
    .pdf-prompt {
      margin-bottom: 14px;
      padding: 11px 13px;
      border: 1px solid #dfe6f2;
      border-radius: 10px;
      background: #f8faff;
      break-inside: avoid;
    }
    .pdf-prompt h2 { margin: 0 0 5px; font-size: 12px; color: #2456d9; letter-spacing: 0.04em; }
    .pdf-prompt p { margin: 0; font-size: 11.5px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
    .report-export .result-section { margin: 0; }
    .report-export .result-topline { display: none !important; }
    .report-export .result-prompt-card { display: none !important; }
    .report-export .result-grid,
    .report-export .result-lower,
    .report-export .result-extra-grid { grid-template-columns: 1fr !important; gap: 10px !important; }
    .report-export .result-lower,
    .report-export .result-extra-grid { margin-top: 10px !important; }
    .report-export .result-card {
      padding: 12px 14px !important;
      box-shadow: none !important;
      border: 1px solid #dfe6f2 !important;
      border-radius: 10px !important;
      break-inside: auto !important;
      animation: none !important;
    }
    .report-export .result-card-head { margin-bottom: 8px !important; }
    .report-export .original-editor {
      min-height: 0 !important;
      padding: 9px 11px !important;
      background: #f8faff !important;
      border: 1px solid #dfe6f2 !important;
      font-size: 0.92rem !important;
      line-height: 1.8 !important;
    }
    .report-export .original-card-foot,
    .report-export .result-actions,
    .report-export .add-material-btn,
    .report-export .highlight-add-chip,
    .report-export [data-copy-polished],
    .report-export .icon-btn { display: none !important; }
    .report-export .mark-notes,
    .report-export .diagnosis-scroll { max-height: none !important; overflow: visible !important; }
    .report-export .result-card-head,
    .report-export .result-card-head h3 { break-after: avoid; }
    .report-export .result-extra-grid .result-card + .result-card { margin-top: 0; }
    .report-fallback { padding: 0; }
    .pdf-fallback-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
    .pdf-fallback-head h2, .pdf-fallback-section h2 { margin: 0 0 7px; font-size: 15px; }
    .pdf-fallback-score { font-size: 20px; color: #b3261e; font-family: Georgia, serif; font-weight: 700; }
    .pdf-essay { padding: 11px 13px; border: 1px solid #dfe6f2; border-radius: 9px; background: #f8faff; }
    .pdf-essay-block + .pdf-essay-block { margin-top: 10px; padding-top: 10px; border-top: 1px dashed #dfe6f2; }
    .pdf-essay-block p { margin: 0; font-size: 12px; line-height: 1.8; white-space: pre-wrap; word-break: break-word; }
    .pdf-para-label { display: block; margin-bottom: 4px; color: #2456d9; font-weight: 700; }
    .pdf-fallback-section { margin-top: 14px; break-inside: avoid; }
    .pdf-fallback-section p { margin: 0; font-size: 12px; line-height: 1.75; white-space: pre-wrap; }
    .pdf-fallback-section ul { margin: 0; padding-left: 20px; font-size: 12px; line-height: 1.8; }
    .pdf-old-note { margin-top: 14px; padding: 8px 10px; border-radius: 8px; background: #fff7e6; color: #7a4a00; font-size: 10.5px; }
    .pdf-footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #dfe6f2; color: #8b9ab2; font-size: 10px; display: flex; justify-content: space-between; gap: 12px; }
    @media print {
      body { padding: 0; }
      .pdf-page { max-width: none; }
    }
  </style>
</head>
<body>
  <main class="pdf-page">
    <header class="pdf-header">
      <div class="pdf-header-brand">
        <img class="pdf-brand" src="${escapeHtml(origin)}/assets/brand.png" alt="凯旋英语" />
        <div>
          <h1>${escapeHtml(label)} · AI 批改报告</h1>
          <p class="pdf-header-meta">${escapeHtml(dateText)} · 凯旋英语</p>
        </div>
      </div>
      <div class="pdf-header-side">
        <div class="pdf-score-big">${escapeHtml(scoreText)}</div>
        <div>${escapeHtml(label)}评分</div>
      </div>
    </header>
    ${
      prompt
        ? `<section class="pdf-prompt"><h2>题目 / 场景</h2><p>${escapeHtml(prompt)}</p></section>`
        : ''
    }
    <div class="report-export">${reportHtml}</div>
    <footer class="pdf-footer">
      <span>凯旋英语 · KAIXUAN ENGLISH</span>
      <span>为每一次落笔，准备一场凯旋。</span>
    </footer>
  </main>
</body>
</html>`;
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.focus();
  const triggerPrint = () => {
    try {
      printWindow.print();
    } catch {
      /* ignore */
    }
  };
  if (printWindow.document.readyState === 'complete') {
    setTimeout(triggerPrint, 800);
  } else {
    printWindow.addEventListener('load', () => setTimeout(triggerPrint, 800), { once: true });
  }
  return printWindow;
}
