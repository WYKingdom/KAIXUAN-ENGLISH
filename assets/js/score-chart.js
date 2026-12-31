/**
 * 设置页得分历史折线图（纯 SVG，无第三方依赖）
 */
import { escapeHtml } from './utils.js';

const MODES = {
  total: { label: '总分（应用文 + 读后续写）', max: 40, key: 'total' },
  application: { label: '应用文平均分', max: 15, key: 'appAvg' },
  continuation: { label: '读后续写平均分', max: 25, key: 'contAvg' },
};

/**
 * @param {Array} series getWeeklyScoreSeries() 的返回值（从旧到新）
 * @param {'total'|'application'|'continuation'} mode
 */
export function scoreChartHtml(series, mode = 'total') {
  const config = MODES[mode] || MODES.total;
  if (!series?.length || !series.some((bucket) => bucket.count > 0)) {
    return `
      <div class="chart-empty">
        <span class="chart-empty-ico">${'▁▃▅▂'}</span>
        <p>还没有正式作文批改记录。完成一次应用文或读后续写批改后，这里会自动生成折线图。</p>
      </div>`;
  }

  const width = 760;
  const height = 250;
  const padding = { top: 22, right: 20, bottom: 38, left: 42 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const values = series.map((bucket) => Number(bucket[config.key]) || 0);
  const maxY = config.max;
  const xAt = (index) =>
    padding.left + (series.length <= 1 ? innerW / 2 : (innerW * index) / (series.length - 1));
  const yAt = (value) => padding.top + innerH * (1 - Math.max(0, Math.min(maxY, value)) / maxY);
  const points = values.map((value, index) => `${xAt(index).toFixed(1)},${yAt(value).toFixed(1)}`);
  const areaPath = `M ${xAt(0).toFixed(1)} ${(padding.top + innerH).toFixed(1)} L ${points.join(' L ')} L ${xAt(series.length - 1).toFixed(1)} ${(padding.top + innerH).toFixed(1)} Z`;
  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const value = maxY * ratio;
      const y = yAt(value);
      return `
        <line x1="${padding.left}" y1="${y.toFixed(1)}" x2="${width - padding.right}" y2="${y.toFixed(1)}" class="chart-grid-line" />
        <text x="${padding.left - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="chart-y-label">${Number.isInteger(value) ? value : value.toFixed(1)}</text>`;
    })
    .join('');
  const lastIndex = series.length - 1;
  const circles = series
    .map((bucket, index) => {
      const value = values[index];
      const hasData = bucket.count > 0;
      return `
        <g class="chart-point-group">
          <circle cx="${xAt(index).toFixed(1)}" cy="${yAt(value).toFixed(1)}" r="${index === lastIndex ? 6 : 4}" class="chart-point ${index === lastIndex ? 'latest' : ''} ${hasData ? 'has-data' : 'no-data'}" />
          <title>${escapeHtml(bucket.rangeLabel)}：${hasData ? `${value} 分（${bucket.count} 篇）` : '无记录'}</title>
        </g>`;
    })
    .join('');
  const xLabels = series
    .map(
      (bucket, index) =>
        `<text x="${xAt(index).toFixed(1)}" y="${height - 12}" text-anchor="middle" class="chart-x-label ${index === lastIndex ? 'latest' : ''}">${escapeHtml(bucket.label)}</text>`,
    )
    .join('');

  return `
    <div class="chart-wrap">
      <div class="chart-toolbar">
        <strong>${escapeHtml(config.label)}</strong>
      </div>
      <svg class="score-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(config.label)}折线图">
        <defs>
          <linearGradient id="scoreArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.24" />
            <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
          </linearGradient>
        </defs>
        ${gridLines}
        <path d="${areaPath}" class="chart-area" fill="url(#scoreArea)" />
        <polyline points="${points.join(' ')}" class="chart-line" fill="none" />
        ${circles}
        ${xLabels}
        <text x="${padding.left}" y="${height - 2}" class="chart-caption">较早</text>
        <text x="${width - padding.right}" y="${height - 2}" text-anchor="end" class="chart-caption">最近 7 天 →</text>
      </svg>
    </div>`;
}
