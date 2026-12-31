/**
 * Token 用量与生成速度卡片。
 * 数据来自 /api/usage：total 为全部累计；byProvider / models 为独立分账；speed 为计时统计。
 */
import { escapeHtml, formatDateTime, icon } from './utils.js';

function formatNumber(value) {
  return new Intl.NumberFormat('zh-CN').format(Number(value) || 0);
}

function costText(value, pricing) {
  const cost = Number(value) || 0;
  const symbol = pricing?.currencySymbol || '￥';
  const digits = cost > 0 && cost < 1 ? 4 : 2;
  return `${symbol}${cost.toFixed(digits)}`;
}

export function averageSpeedOf(bucket) {
  const speed = bucket?.speed || {};
  const ms = Number(speed.durationMs) || 0;
  return ms > 0 ? (Number(speed.completionTokens) || 0) / (ms / 1000) : 0;
}

export function speedText(value, fallback = '—') {
  const speed = Number(value) || 0;
  if (!(speed > 0)) return fallback;
  return `${speed >= 100 ? speed.toFixed(0) : speed.toFixed(1)} tok/s`;
}

function durationText(ms) {
  const value = Number(ms) || 0;
  if (!(value > 0)) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;
}

function shortTime(timestamp) {
  const full = formatDateTime(timestamp);
  const match = full.match(/(\d{1,2}:\d{2})$/);
  return match ? match[1] : full;
}

export function tokenUsageHtml(usage, error = '', pricing = null) {
  if (error) {
    return `<div class="token-usage"><p class="tiny" style="color:var(--error);margin:0">Token 统计读取失败：${escapeHtml(error)}</p></div>`;
  }
  if (!usage) {
    return `<div class="token-usage"><span class="spinner"></span><span class="tiny muted">正在读取 Token 用量…</span></div>`;
  }
  const current = pricing?.current;
  const rates = current?.rates;
  const currency = pricing?.currencySymbol || '￥';
  const priceNote =
    current && rates
      ? `${current.label || '当前时段'}：缓存未命中输入 ${currency}${rates.cacheMiss}/百万 · 缓存命中输入 ${currency}${rates.cacheHit}/百万 · 输出 ${currency}${rates.output}/百万（${pricing.model || 'deepseek-flash'}）。按调用时的北京时间自动识别峰谷：周一至周五 09:00–12:00、14:00–18:00 为高峰，其余时段、周末及中国法定节假日为空闲；${pricing.note || '实际以 DeepSeek 账单为准'}。`
      : '';
  const legacyNote =
    Number(usage.legacyRequests) > 0
      ? `旧版统计 ${formatNumber(usage.legacyRequests)} 次没有记录调用时段与缓存命中，已按“空闲时段、输入全部未命中”估算 ${costText(usage.legacyCostCny, pricing)}，仅供参考。`
      : '';
  const providerMeta = {
    deepseek: { label: 'DeepSeek 云端', note: '云端 API · 按调用时北京时间峰谷估算', local: false },
    local: { label: '本地部署模型', note: 'OpenAI-compatible · 自部署不计云端费用', local: true },
  };
  const byProvider = usage.byProvider && typeof usage.byProvider === 'object' ? usage.byProvider : {};
  const providerCards = ['deepseek', 'local']
    .map((providerId) => {
      const meta = providerMeta[providerId];
      const bucket = byProvider[providerId] || {};
      const speed = bucket.speed || {};
      const models = Object.entries(bucket.models || {});
      const avgSpeed = averageSpeedOf(bucket);
      return `
        <div class="token-provider-card token-provider-${providerId}">
          <div class="token-provider-head">
            <div><strong>${escapeHtml(meta.label)}</strong><span>${escapeHtml(meta.note)}</span></div>
            <span class="pill ${meta.local ? 'green' : ''}">${formatNumber(bucket.requests)} 次</span>
          </div>
          <div class="token-provider-stats">
            <div><span>总 Token</span><strong>${formatNumber(bucket.totalTokens)}</strong></div>
            <div><span>输入 / 输出</span><strong>${formatNumber(bucket.promptTokens)} / ${formatNumber(bucket.completionTokens)}</strong></div>
            <div><span>平均生成速度</span><strong>${escapeHtml(speedText(avgSpeed))}</strong></div>
            <div><span>最近一次速度</span><strong>${escapeHtml(speedText(speed.lastTokensPerSecond))}</strong><small>${speed.lastAt ? `${formatNumber(speed.lastCompletionTokens)} tok / ${durationText(speed.lastDurationMs)}` : '暂无计时数据'}</small></div>
            <div><span>${meta.local ? '云端费用' : '预估花费'}</span><strong>${meta.local ? '不计费' : escapeHtml(costText(bucket.costCny, pricing))}</strong></div>
            <div><span>输入缓存命中 / 未命中</span><strong>${formatNumber(bucket.cacheHitTokens)} / ${formatNumber(bucket.cacheMissTokens)}</strong></div>
          </div>
          ${
            models.length
              ? `<div class="token-model-list">${models
                  .map(
                    ([model, item]) =>
                      `<span title="${escapeHtml(model)}">${escapeHtml(model)} · ${formatNumber(item.requests)} 次 · ${formatNumber(item.totalTokens)} tok · 平均 ${escapeHtml(speedText(averageSpeedOf(item)))}</span>`,
                  )
                  .join('')}</div>`
              : ''
          }
        </div>`;
    })
    .join('');

  const recentCalls = (Array.isArray(usage.recentCalls) ? usage.recentCalls : []).slice(0, 8);
  const recentHtml = recentCalls.length
    ? `<div class="token-recent">
        <div class="token-recent-head"><strong>最近模型调用</strong><span>实际生成的输出 Token / 耗时</span></div>
        <div class="token-recent-list">
          ${recentCalls
            .map(
              (call) => `
                <div class="token-recent-row">
                  <span class="token-recent-time">${escapeHtml(shortTime(call.at))}</span>
                  <span class="token-recent-model"><b>${escapeHtml(call.provider === 'local' ? '本地' : 'DeepSeek')}</b>${escapeHtml(call.model || '')}</span>
                  <strong>${escapeHtml(speedText(call.tokensPerSecond))}</strong>
                  <small>${formatNumber(call.completionTokens)} tok · ${durationText(call.durationMs)}${call.estimatedUsage ? ' · 估算' : ''}</small>
                </div>`,
            )
            .join('')}
        </div>
      </div>`
    : '';

  return `
    <div class="token-usage">
      <div class="token-usage-head">
        <strong>Token 用量与生成速度</strong>
      </div>
      <div class="token-stats">
        <div><span>全部 Token</span><strong>${formatNumber(usage.totalTokens)}</strong></div>
        <div><span>全部输入</span><strong>${formatNumber(usage.promptTokens)}</strong></div>
        <div><span>全部输出</span><strong>${formatNumber(usage.completionTokens)}</strong></div>
        <div><span>全部调用</span><strong>${formatNumber(usage.requests)}</strong></div>
        <div class="token-cost"><span>全部预估花费</span><strong>${escapeHtml(costText(usage.costCny, pricing))}</strong></div>
      </div>
      <details class="token-details settings-disclosure">
        <summary><span>分来源明细与调用记录</span>${icon('chevronDown')}</summary>
        <div class="token-details-body">
          <div class="token-provider-cards">${providerCards}</div>
          ${recentHtml}
        </div>
      </details>
      ${legacyNote ? `<p class="token-legacy-note">${icon('info')}<span>${escapeHtml(legacyNote)}</span></p>` : ''}
      ${priceNote ? `<p class="token-price-note">${icon('info')}<span>${escapeHtml(priceNote)}</span></p>` : ''}
      <div class="token-usage-foot">
        <button type="button" class="btn btn-ghost btn-sm" data-action="reset-usage">${icon('rotate')}重置统计</button>
      </div>
    </div>`;
}
