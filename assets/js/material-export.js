/**
 * 素材库导出：
 *  - exportMaterialsPdf：把选中的素材按“内容 / 释义”两列生成打印页，浏览器打印为 PDF；
 *  - exportMaterialsExcel：把整份素材库导出为 Excel 可打开的 .xls 表格，保留全部字段。
 */
import { escapeHtml } from './utils.js';

function formatDate(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function safeCell(value) {
  const text = String(value ?? '');
  // 防止 Excel 把以 = + - @ 开头的内容当成公式。
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

function groupName(groups, groupId) {
  return groups.find((group) => group.id === groupId)?.name || '未分组';
}

/** 导出选中素材为打印页，用户可在打印对话框选择“另存为 PDF”。 */
export function exportMaterialsPdf(materials, groups = [], { title = '素材精选' } = {}) {
  if (!Array.isArray(materials) || !materials.length) {
    throw new Error('请先选择要导出的素材');
  }
  const printWindow = window.open('', '_blank', 'width=920,height=760');
  if (!printWindow) throw new Error('浏览器拦截了导出窗口，请允许本站弹出窗口后重试');
  const rows = materials
    .map(
      (material, index) => `
        <tr>
          <td class="content">${escapeHtml(material.content || '')}</td>
          <td class="meaning">${escapeHtml(material.meaning || '')}</td>
        </tr>`,
    )
    .join('');
  printWindow.document.write(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4; margin: 16mm 13mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #1f2937; }
    h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: .02em; }
    .sub { color: #6b7280; font-size: 11px; margin: 0 0 16px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #d1d5db; padding: 9px 10px; vertical-align: top; text-align: left; }
    th { background: #f3f4f6; font-size: 12px; }
    td { font-size: 12px; line-height: 1.6; word-break: break-word; }
    .content { width: 48%; font-weight: 600; color: #111827; }
    .meaning { width: 48%; }
    tr { break-inside: avoid; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p class="sub">共 ${materials.length} 条 · 生成于 ${formatDate(Date.now())}</p>
  <table>
    <thead><tr><th class="content">内容</th><th class="meaning">释义</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => printWindow.print(), 400);
  return printWindow;
}

/** 导出完整素材库为 Excel 可打开的表格，保留素材的所有字段。 */
export function exportMaterialsExcel(materials, groups = [], favorites = {}, { userName = '' } = {}) {
  const header = [
    '分组',
    '内容',
    '释义',
    '英文例句',
    '例句翻译',
    '使用注释',
    '初始收藏热度',
    '当前用户收藏数',
    '是否新素材',
    '创建时间',
    '更新时间',
  ];
  const rows = (materials || []).map((material) => [
    groupName(groups, material.groupId),
    material.content || '',
    material.meaning || '',
    material.example || '',
    material.exampleZh || '',
    material.note || '',
    Number(material.score) || 0,
    Number(favorites[material.id]) || 0,
    material.isNew ? '是' : '否',
    formatDate(material.createdAt),
    formatDate(material.updatedAt),
  ]);
  const table = `
    <table>
      <thead><tr>${header.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead>
      <tbody>
        ${rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell) => `<td>${escapeHtml(safeCell(cell)).replace(/\n/g, '<br>')}</td>`)
                .join('')}</tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
  const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head>
      <meta charset="utf-8" />
      <style>
        table { border-collapse: collapse; font-family: "Microsoft YaHei", sans-serif; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; mso-number-format:"\\@"; }
        th { background: #eff6ff; font-weight: 700; }
      </style>
    </head>
    <body>
      <h3>凯旋英语 · 素材库${userName ? `（${escapeHtml(userName)}）` : ''}</h3>
      ${table}
    </body>
  </html>`;
  const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `凯旋英语-素材库-${new Date().toISOString().slice(0, 10)}.xls`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
