'use strict';

/**
 * 文本模型来源的纯函数：DeepSeek 云端 / 本地 OpenAI-compatible 服务。
 * 不在这里读写配置或发请求，方便做单元测试。
 */

const PROVIDER_IDS = ['deepseek', 'local'];
const PROVIDER_LABELS = {
  deepseek: 'DeepSeek 云端',
  local: '本地部署模型',
};

function normalizeProviderId(value) {
  return value === 'local' ? 'local' : 'deepseek';
}

function providerLabel(id) {
  return PROVIDER_LABELS[normalizeProviderId(id)] || PROVIDER_LABELS.deepseek;
}

function cleanUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

/** 仅接受 http/https URL，去掉尾斜杠；空值返回空字符串。 */
function normalizeBaseUrl(value) {
  const input = cleanUrl(value);
  if (!input) return '';
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  return input;
}

function isLocalModelConfigured(local = {}) {
  return Boolean(normalizeBaseUrl(local?.baseUrl) && String(local?.model || '').trim());
}

/**
 * 构造 OpenAI-compatible 的 /chat/completions 地址。
 * 本地模型支持用户只填 http://host:port（自动补 /v1/chat/completions）、
 * 填到 /v1 或者直接填完整的 /chat/completions。
 */
function buildChatEndpoint(providerId, baseUrl) {
  const id = normalizeProviderId(providerId);
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v\d+$/i.test(base)) return `${base}/chat/completions`;
  if (id === 'local') {
    try {
      const parsed = new URL(base);
      if (parsed.pathname === '/' || parsed.pathname === '') return `${base}/v1/chat/completions`;
    } catch {
      /* normalizeBaseUrl 已校验，不重复处理 */
    }
  }
  return `${base}/chat/completions`;
}

/** 把 /chat/completions 对应到同源的 /models，用于测试连接。 */
function buildModelsEndpoint(providerId, baseUrl) {
  const chat = buildChatEndpoint(providerId, baseUrl);
  return chat ? chat.replace(/\/chat\/completions$/i, '/models') : '';
}

module.exports = {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  buildChatEndpoint,
  buildModelsEndpoint,
  cleanUrl,
  isLocalModelConfigured,
  normalizeBaseUrl,
  normalizeProviderId,
  providerLabel,
};
