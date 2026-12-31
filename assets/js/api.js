/**
 * 前端 API 封装
 * 所有需要 API Key 的请求都发给本地服务端，浏览器永远拿不到 Key。
 */
export class ApiError extends Error {
  constructor(message, status = 0, detail = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function requestJson(path, { method = 'GET', body, timeout = 25000 } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') {
      throw new ApiError('请求超时。AI 批改较慢时可以稍后再试，或检查网络。', 0, error.message);
    }
    throw new ApiError('无法连接本地服务，请确认网站服务仍在运行。', 0, error.message);
  }

  let data = null;
  const text = await response.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }

  if (!response.ok) {
    const message =
      data?.error ||
      data?.detail ||
      (response.status === 404 ? '接口不存在，请重启网站服务' : `请求失败（HTTP ${response.status}）`);
    throw new ApiError(message, response.status, data?.detail || '');
  }
  return data;
}

/** 读取公开配置（不含 API Key）。 */
export function getPublicConfig() {
  return requestJson('/api/config', { timeout: 10000 });
}

/** 配置 Key（写入服务端 config.json）。 */
export async function saveApiKey(deepseekApiKey) {
  const data = await requestJson('/api/settings', {
    method: 'POST',
    body: { deepseekApiKey },
    timeout: 15000,
  });
  return data.config;
}

export async function clearApiKey() {
  const data = await requestJson('/api/settings/key', { method: 'DELETE' });
  return data.config;
}

/** 切换当前文本模型来源：DeepSeek 云端或本地部署模型。 */
export async function setAiProvider(provider) {
  const data = await requestJson('/api/settings/provider', {
    method: 'POST',
    body: { provider },
    timeout: 15000,
  });
  return data.config;
}

/** 保存本地 OpenAI-compatible 服务的地址、模型名与可选访问令牌。 */
export async function saveLocalModelSettings(payload) {
  const data = await requestJson('/api/settings/local', {
    method: 'POST',
    body: payload,
    timeout: 20000,
  });
  return data.config;
}

/** 测试已保存本地服务的 /models 接口，返回发现的模型与延迟。 */
export function testLocalModelConnection() {
  return requestJson('/api/settings/local/test', {
    method: 'POST',
    timeout: 25000,
  });
}

/** 读取当前 Key 的掩码，用于设置页展示。 */
export function getMaskedKey() {
  return requestJson('/api/settings/key', { timeout: 10000 });
}

/** 有道词典查词。 */
export function lookupWord(word, { mode = 'bilingual' } = {}) {
  return requestJson('/api/dictionary', {
    method: 'POST',
    body: { word, mode },
    timeout: 30000,
  });
}

/** 把作文图片交给支持视觉的 DeepSeek 模型做高精度转录。 */
export function recognizeImageText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      requestJson('/api/ocr', {
        method: 'POST',
        body: { image: reader.result },
        timeout: 180000,
      }).then(resolve, reject);
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

/** 读取保存在网站文件中的素材库（data/materials.json）。 */
export function getMaterialLibrary() {
  return requestJson('/api/materials', { timeout: 20000 });
}

/** 保存整份素材库到 data/materials.json（服务端原子写入）。 */
export function saveMaterialLibrary(library) {
  return requestJson('/api/materials', {
    method: 'PUT',
    body: library,
    timeout: 30000,
  });
}

/**
 * 一键加入素材。organize=true 时由 DeepSeek 自动整理分组、释义、注释和例句。
 */
export function addMaterialItem(payload) {
  return requestJson('/api/materials/add', {
    method: 'POST',
    body: payload,
    timeout: 120000,
  });
}

/** DeepSeek token 用量。 */
export function getTokenUsage() {
  return requestJson('/api/usage', { timeout: 10000 });
}

/** 重置 token 用量统计。 */
export function resetTokenUsage() {
  return requestJson('/api/usage', { method: 'DELETE', timeout: 10000 });
}

/** 联网扩充首页词库 / 金句库。 */
export function updateHomeContent(type, count = 8, { exam = 'MIXED' } = {}) {
  return requestJson('/api/content/update', {
    method: 'POST',
    body: { type, count, exam },
    timeout: 180000,
  });
}

/** 本地学习用户（保存在服务端 data/users.json）。 */
export function getUsers() {
  return requestJson('/api/users', { timeout: 15000 });
}

export function createLocalUser(name) {
  return requestJson('/api/users', {
    method: 'POST',
    body: { name },
    timeout: 15000,
  });
}

export function updateLocalUser(id, patch) {
  return requestJson('/api/users', {
    method: 'PUT',
    body: { id, ...patch },
    timeout: 20000,
  });
}

export function deleteLocalUser(id, password) {
  return requestJson('/api/users', {
    method: 'DELETE',
    body: { id, password },
    timeout: 20000,
  });
}

/** 当前用户的学习历史（保存在 data/history.json）。 */
export function getUserHistory(userId) {
  return requestJson(`/api/history?userId=${encodeURIComponent(userId)}`, {
    timeout: 20000,
  });
}

export function saveUserHistory(userId, history) {
  return requestJson(`/api/history?userId=${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: history,
    timeout: 30000,
  });
}

export function summarizeContinuationPrompt(prompt) {
  return requestJson('/api/history/summary', {
    method: 'POST',
    body: { prompt },
    timeout: 60000,
  });
}

export function completePromptSource(prompt, taskType = 'application') {
  return requestJson('/api/history/complete-prompt', {
    method: 'POST',
    body: { prompt, taskType },
    timeout: 60000,
  });
}

/**
 * 作文 / 单句 / 分段批改。
 * @param {Object} payload
 * @param {'application'|'continuation'|'sentence'|'paragraph'} payload.taskType
 * @param {'application'|'continuation'} payload.mode
 * @param {string} payload.prompt 题目或场景
 * @param {string[]} payload.paragraphs 学生原文段落
 */
export function gradeWriting(payload) {
  return requestJson('/api/grade', {
    method: 'POST',
    body: payload,
    timeout: 180000,
  });
}

/**
 * 组装重批时要带上的上一轮摘要（只含分数、原文、标注与安全改法，不发送整份报告）。
 * 服务端据此保持同一表达的分类稳定，并在学生按标注修正后不把同一处换个理由再扣分。
 */
export function buildPreviousGradeContext({ result, paragraphs, taskType, mode }) {
  if (!result || !Array.isArray(paragraphs) || !paragraphs.length) return null;
  const score = Number(result.score);
  const scoreMax = Number(result.scoreMax);
  if (!Number.isFinite(score) || !Number.isFinite(scoreMax)) return null;
  return {
    score,
    scoreMax,
    taskType,
    mode,
    paragraphs: paragraphs.map((item) => String(item || '')),
    issues: (Array.isArray(result.issues) ? result.issues : []).slice(0, 30).map((item) => ({
      text: String(item?.text || ''),
      type: item?.type,
      category: String(item?.category || ''),
      paragraph: Number(item?.paragraph) || 1,
      note: String(item?.note || ''),
      suggestion: String(item?.suggestion || ''),
    })),
  };
}

/** 生成单句 / 分段练习题目。 */
export function generatePractice(payload) {
  return requestJson('/api/generate', {
    method: 'POST',
    body: payload,
    timeout: 150000,
  });
}
