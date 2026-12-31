'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildChatEndpoint,
  buildModelsEndpoint,
  isLocalModelConfigured,
  normalizeBaseUrl,
  normalizeProviderId,
} = require('../lib/model-providers');

test('本地模型地址兼容根地址、/v1 与完整 /chat/completions', () => {
  assert.equal(buildChatEndpoint('local', 'http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(buildChatEndpoint('local', 'http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(
    buildChatEndpoint('local', 'http://127.0.0.1:11434/v1/chat/completions'),
    'http://127.0.0.1:11434/v1/chat/completions',
  );
  assert.equal(buildModelsEndpoint('local', 'http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/models');
});

test('DeepSeek 保持原有地址拼接方式', () => {
  assert.equal(buildChatEndpoint('deepseek', 'https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.equal(buildChatEndpoint('deepseek', 'https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
});

test('地址校验拒绝非 http(s) 与空配置，来源只接受已知值', () => {
  assert.equal(normalizeBaseUrl('file:///etc/passwd'), '');
  assert.equal(normalizeBaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeProviderId('local'), 'local');
  assert.equal(normalizeProviderId('something-else'), 'deepseek');
  assert.equal(isLocalModelConfigured({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' }), true);
  assert.equal(isLocalModelConfigured({ baseUrl: 'http://127.0.0.1:11434/v1', model: '' }), false);
});
