import test from 'node:test';
import assert from 'node:assert/strict';
import { averageSpeedOf, speedText, tokenUsageHtml } from '../assets/js/usage-view.js';

test('生成速度按输出 Token 汇总，空数据不会显示夸张速度', () => {
  assert.equal(averageSpeedOf({ speed: { completionTokens: 300, durationMs: 2000 } }), 150);
  assert.equal(averageSpeedOf({}), 0);
  assert.equal(speedText(150), '150 tok/s');
  assert.equal(speedText(0), '—');
});

test('用量卡片分开展示 DeepSeek 与本地模型，并含平均 / 最近速度和模型明细', () => {
  const usage = {
    totalTokens: 300,
    promptTokens: 200,
    completionTokens: 100,
    requests: 2,
    costCny: 0,
    byProvider: {
      deepseek: {
        totalTokens: 100,
        promptTokens: 80,
        completionTokens: 20,
        requests: 1,
        costCny: 0.001,
        speed: { completionTokens: 20, durationMs: 500, lastTokensPerSecond: 40, lastCompletionTokens: 20, lastDurationMs: 500, lastAt: 1 },
        models: { 'deepseek-chat': { requests: 1, totalTokens: 100, speed: { completionTokens: 20, durationMs: 500 } } },
      },
      local: {
        totalTokens: 200,
        promptTokens: 120,
        completionTokens: 80,
        requests: 1,
        costCny: 0,
        speed: { completionTokens: 80, durationMs: 400, lastTokensPerSecond: 200, lastCompletionTokens: 80, lastDurationMs: 400, lastAt: 2 },
        models: { 'qwen2.5:7b': { requests: 1, totalTokens: 200, speed: { completionTokens: 80, durationMs: 400 } } },
      },
    },
    recentCalls: [
      { at: 2, provider: 'local', model: 'qwen2.5:7b', completionTokens: 80, durationMs: 400, tokensPerSecond: 200, promptTokens: 120, totalTokens: 200 },
    ],
  };
  const html = tokenUsageHtml(usage, '', { currencySymbol: '￥', model: 'deepseek-flash', current: { label: '空闲时段', rates: { cacheHit: 0.02, cacheMiss: 1, output: 4 } } });
  for (const text of ['DeepSeek 云端', '本地部署模型', '40.0 tok/s', '200 tok/s', 'qwen2.5:7b', '不计费', '最近模型调用']) {
    assert.equal(html.includes(text), true, text);
  }
  assert.match(html, /deepseek-chat · 1 次 · 100 tok/);
  assert.match(html, /<details class="token-details settings-disclosure">/);
  assert.doesNotMatch(html, /保存在 data\/usage\.json/);
});
