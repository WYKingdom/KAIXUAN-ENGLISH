#!/usr/bin/env node
/**
 * 凯旋英语 · 本地服务端
 * ------------------------------------------------------------
 * 目标：一个零运行时依赖的 Node.js 小服务，负责：
 *   1. 托管前端静态文件；
 *   2. 代理有道词典查询（避免浏览器跨域限制）；
 *   3. 代理 DeepSeek API（API Key 只留在服务端，不发送给浏览器）；
 *   4. 在「设置」页保存 API Key 时加密写入运行时缓存，config.json 不保存明文密钥。
 *
 * 运行方式：在项目根目录执行 `node server.js`（或双击“启动网站.bat”）。
 * 调试重点：
 *   - 修改 config.json 后需要重启本服务；
 *   - 没有配置 API Key 时会自动进入「演示模式」，便于先体验界面；
 *   - 有道默认走公开查询接口，无需任何 Key。
 */
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const VOCAB_PATH = path.join(ROOT, 'data', 'vocabulary.json');
const MATERIALS_PATH = path.join(ROOT, 'data', 'materials.json');
const QUOTES_PATH = path.join(ROOT, 'data', 'quotes.json');
const USAGE_PATH = path.join(ROOT, 'data', 'usage.json');
const USERS_PATH = path.join(ROOT, 'data', 'users.json');
const HISTORY_PATH = path.join(ROOT, 'data', 'history.json');
const GRADE_CACHE_PATH = path.join(ROOT, 'data', 'grade-cache.json');
const GRADE_CACHE_VERSION = 2;
const GRADE_CACHE_MAX_ENTRIES = 240;
const GRADING_STABILITY_REVISION = 1;

const {
  alignIssuesToSource,
  analyzeRevision,
  buildPreviousContext,
  countDistinctErrorSpans,
  countNewErrorSpans,
  findInParagraphs,
  reconcileWithPreviousIssues,
  resolveInternalConflicts,
} = require('./lib/grading-stability');
const {
  buildChatEndpoint,
  buildModelsEndpoint,
  isLocalModelConfigured,
  normalizeBaseUrl,
  normalizeProviderId,
  providerLabel,
} = require('./lib/model-providers');
const credentialVault = require('./lib/credential-vault');

// ---------------------------------------------------------------------------
// 配置读取
// ---------------------------------------------------------------------------
function readConfig() {
  let parsed;
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error('[配置错误] 无法读取或解析 config.json：', err.message);
    console.error('请检查 JSON 逗号、引号是否完整。');
    process.exit(1);
  }

  // 兼容旧版 config.json：把内联的 apiKey 迁出到加密缓存，再移除旧字段。
  const hasDeepseekKeyField = Boolean(
    parsed.deepseek && Object.prototype.hasOwnProperty.call(parsed.deepseek, 'apiKey'),
  );
  const hasLocalKeyField = Boolean(
    parsed.localModel && Object.prototype.hasOwnProperty.call(parsed.localModel, 'apiKey'),
  );
  const plaintext = {
    deepseek: hasDeepseekKeyField ? String(parsed.deepseek.apiKey || '').trim() : '',
    local: hasLocalKeyField ? String(parsed.localModel.apiKey || '').trim() : '',
  };

  let stored = { deepseek: '', local: '' };
  try {
    stored = credentialVault.loadSecrets();
  } catch (error) {
    console.error('[凭据] 读取加密缓存失败，API Key 将按未配置处理：', error.message);
  }

  const credentials = {
    deepseek: plaintext.deepseek || stored.deepseek,
    local: plaintext.local || stored.local,
  };

  if (hasDeepseekKeyField || hasLocalKeyField) {
    try {
      const patch = {};
      if (plaintext.deepseek) patch.deepseek = plaintext.deepseek;
      if (plaintext.local) patch.local = plaintext.local;
      if (Object.keys(patch).length) credentialVault.saveSecrets(patch);
      if (parsed.deepseek) delete parsed.deepseek.apiKey;
      if (parsed.localModel) delete parsed.localModel.apiKey;
      if (typeof parsed['_说明_localModel'] === 'string' && parsed['_说明_localModel'].includes('apiKey')) {
        parsed['_说明_localModel'] =
          'aiProvider 为 deepseek 或 local；localModel 指向 OpenAI-compatible 服务（Ollama / LM Studio / vLLM / llama.cpp 等）。访问令牌改为加密保存，不再写入本文件。';
      }
      const tempPath = `${CONFIG_PATH}.tmp`;
      fs.writeFileSync(tempPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
      fs.renameSync(tempPath, CONFIG_PATH);
      console.log('[凭据] 已将 config.json 中的旧版凭据字段迁出到加密缓存。');
    } catch (error) {
      console.error('[凭据] 加密迁出失败，为避免明文回写已停止启动：', error.message);
      process.exit(1);
    }
  }

  // 只在内存中保留明文，供现有模型调用使用；写入磁盘前会再次剔除。
  if (parsed.deepseek) parsed.deepseek = { ...parsed.deepseek, apiKey: credentials.deepseek };
  if (parsed.localModel) parsed.localModel = { ...parsed.localModel, apiKey: credentials.local };
  return parsed;
}

let config = readConfig();
let vocabulary = [];
try {
  vocabulary = JSON.parse(fs.readFileSync(VOCAB_PATH, 'utf8').replace(/^\uFEFF/, ''));
} catch (err) {
  console.warn('[词库] data/vocabulary.json 读取失败，离线词库不可用：', err.message);
}

const PORT = Number(process.env.PORT || config.app?.port || 5174);
const HOST = process.env.HOST || config.app?.host || '0.0.0.0';

/** DeepSeek 云端 Key 是否已真正填写（排除配置模板里的占位文字）。 */
function deepseekKeyConfigured() {
  const key = String(config.deepseek?.apiKey || '').trim();
  return /^sk-[A-Za-z0-9_-]{12,}$/.test(key) && !key.includes('填写');
}

function activeProviderId() {
  return normalizeProviderId(config.aiProvider);
}

function localModelConfigured() {
  return isLocalModelConfigured(config.localModel);
}

/** 当前选中的模型来源是否已经可用（本地模型不要求云端 Key）。 */
function apiKeyConfigured() {
  return activeProviderId() === 'local' ? localModelConfigured() : deepseekKeyConfigured();
}

function activeModelProvider() {
  const id = activeProviderId();
  if (id === 'local') {
    const local = config.localModel || {};
    return {
      id,
      label: providerLabel(id),
      configured: localModelConfigured(),
      baseUrl: normalizeBaseUrl(local.baseUrl),
      model: String(local.model || '').trim(),
      apiKey: String(local.apiKey || '').trim(),
      timeoutMs: Math.max(5000, Number(local.timeoutMs) || 300000),
      temperature: Number.isFinite(Number(local.temperature)) ? Number(local.temperature) : 0.35,
      gradingTemperature: Number.isFinite(Number(local.gradingTemperature))
        ? Number(local.gradingTemperature)
        : 0,
      visionModel: String(local.visionModel || '').trim(),
      supportsJsonMode: local.supportsJsonMode !== false,
    };
  }
  return {
    id: 'deepseek',
    label: providerLabel('deepseek'),
    configured: deepseekKeyConfigured(),
    baseUrl: normalizeBaseUrl(config.deepseek?.baseUrl) || 'https://api.deepseek.com',
    model: String(config.deepseek?.model || 'deepseek-chat').trim(),
    apiKey: String(config.deepseek?.apiKey || '').trim(),
    timeoutMs: Math.max(5000, Number(config.deepseek?.timeoutMs) || 120000),
    temperature: Number.isFinite(Number(config.deepseek?.temperature))
      ? Number(config.deepseek.temperature)
      : 0.35,
    gradingTemperature: Number.isFinite(Number(config.deepseek?.gradingTemperature))
      ? Number(config.deepseek.gradingTemperature)
      : 0,
    visionModel: String(config.deepseek?.visionModel || 'deepseek-flash').trim(),
    supportsJsonMode: true,
  };
}

// ---------------------------------------------------------------------------
// 批改结果缓存（同一任务 / 题目 / 文本 / 提示词直接复用同一份报告）
// ---------------------------------------------------------------------------
const gradeResultCache = new Map();
let gradeCacheLoaded = false;
let gradeCacheSaveTimer = null;

function loadGradeResultCache() {
  if (gradeCacheLoaded) return;
  gradeCacheLoaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(GRADE_CACHE_PATH, 'utf8').replace(/^\uFEFF/, ''));
    if (Number(raw?.version) !== GRADE_CACHE_VERSION || !raw.entries || typeof raw.entries !== 'object') return;
    for (const [key, entry] of Object.entries(raw.entries)) {
      if (!/^[a-f0-9]{64}$/.test(key) || !entry?.result || typeof entry.result !== 'object') continue;
      gradeResultCache.set(key, { createdAt: Number(entry.createdAt) || Date.now(), result: entry.result });
      if (gradeResultCache.size >= GRADE_CACHE_MAX_ENTRIES) break;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[批改缓存] 读取失败，将重新建立：', error.message);
  }
}

function persistGradeResultCache() {
  if (gradeCacheSaveTimer) {
    clearTimeout(gradeCacheSaveTimer);
    gradeCacheSaveTimer = null;
  }
  try {
    const entries = Object.fromEntries(
      [...gradeResultCache.entries()].slice(-GRADE_CACHE_MAX_ENTRIES),
    );
    const target = `${GRADE_CACHE_PATH}.tmp`;
    fs.writeFileSync(target, JSON.stringify({ version: GRADE_CACHE_VERSION, updatedAt: nowIso(), entries }), 'utf8');
    fs.renameSync(target, GRADE_CACHE_PATH);
  } catch (error) {
    console.warn('[批改缓存] 保存失败（不影响本次批改）：', error.message);
  }
}

function scheduleGradeResultCacheSave() {
  if (gradeCacheSaveTimer) clearTimeout(gradeCacheSaveTimer);
  gradeCacheSaveTimer = setTimeout(persistGradeResultCache, 350);
  gradeCacheSaveTimer.unref?.();
}

function gradeRequestCacheKey(systemPrompt, userPrompt) {
  const provider = activeModelProvider();
  return crypto
    .createHash('sha256')
    .update(
      [
        `v${GRADE_CACHE_VERSION}`,
        provider.id,
        provider.baseUrl,
        provider.model,
        provider.supportsJsonMode ? 'json' : 'text',
        String(provider.gradingTemperature),
        systemPrompt,
        userPrompt,
      ].join('\u0000'),
    )
    .digest('hex');
}

function readGradeResultCache(key) {
  loadGradeResultCache();
  const entry = gradeResultCache.get(key);
  if (!entry) return null;
  // 命中后移到队尾，保存时自然淘汰最久未用的结果。
  gradeResultCache.delete(key);
  gradeResultCache.set(key, entry);
  return JSON.parse(JSON.stringify(entry.result));
}

function writeGradeResultCache(key, result) {
  loadGradeResultCache();
  gradeResultCache.delete(key);
  gradeResultCache.set(key, { createdAt: Date.now(), result: JSON.parse(JSON.stringify(result)) });
  while (gradeResultCache.size > GRADE_CACHE_MAX_ENTRIES) {
    gradeResultCache.delete(gradeResultCache.keys().next().value);
  }
  scheduleGradeResultCacheSave();
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------
function nowIso() {
  return new Date().toISOString();
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/** 去掉 HTML 标签、还原常见实体，用于有道返回内容。 */
function stripHtml(value = '') {
  return String(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+\n/g, '\n')
    .trim();
}

function uniqBy(arr, keyFn) {
  const seen = new Set();
  return arr.filter((item) => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function clamp(num, min, max, fallback) {
  const n = Number(num);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pickString(...args) {
  for (const value of args) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

// ---------------------------------------------------------------------------
// 素材库（服务端本地 JSON 文件）
// ---------------------------------------------------------------------------
function cleanText(value, maxLength = 1200) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, maxLength);
}

/**
 * 读取并校验 data/materials.json。
 * 素材库直接保存在网站文件中，复制整个网站目录即可带走。
 */
function readMaterialLibrary() {
  let raw;
  try {
    raw = fs.readFileSync(MATERIALS_PATH, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    if (err.code === 'ENOENT') {
      return {
        version: 1,
        updatedAt: nowIso(),
        groups: [{ id: 'default', name: '未分组', system: true, createdAt: 1 }],
        materials: [],
      };
    }
    throw Object.assign(new Error(`读取素材库失败：${err.message}`), { status: 500 });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw Object.assign(new Error(`data/materials.json 不是合法 JSON：${err.message}`), {
      status: 500,
    });
  }
  return normalizeMaterialLibrary(parsed);
}

function normalizeMaterialLibrary(input) {
  if (!input || typeof input !== 'object') {
    throw Object.assign(new Error('素材库数据格式不正确'), { status: 400 });
  }
  const rawGroups = Array.isArray(input.groups) ? input.groups : [];
  const groups = [];
  const groupIds = new Set();
  for (const [index, group] of rawGroups.slice(0, 80).entries()) {
    const name = cleanText(group?.name, 30);
    let id = cleanText(group?.id, 80) || `group-${index + 1}`;
    if (!name) continue;
    while (groupIds.has(id)) id = `${id}-${index + 1}`;
    groupIds.add(id);
    groups.push({
      id,
      name,
      system: Boolean(group?.system),
      createdAt: Number(group?.createdAt) || Date.now(),
    });
  }
  if (!groupIds.has('default')) {
    groups.unshift({ id: 'default', name: '未分组', system: true, createdAt: 1 });
    groupIds.add('default');
  }
  // 默认分组必须排在最前面，前端侧边栏会直接使用这个顺序。
  groups.sort((a, b) => (a.id === 'default' ? -1 : b.id === 'default' ? 1 : 0));

  const rawMaterials = Array.isArray(input.materials) ? input.materials : [];
  const materials = [];
  const materialIds = new Set();
  for (const [index, material] of rawMaterials.slice(0, 5000).entries()) {
    const content = cleanText(material?.content, 600);
    if (!content) continue;
    let id = cleanText(material?.id, 100) || `material-${Date.now()}-${index + 1}`;
    while (materialIds.has(id)) id = `${id}-${index + 1}`;
    materialIds.add(id);
    const groupId = groupIds.has(cleanText(material?.groupId, 80)) ? cleanText(material?.groupId, 80) : 'default';
    const createdAt = Number(material?.createdAt) || Date.now();
    materials.push({
      id,
      groupId,
      content,
      meaning: cleanText(material?.meaning, 600),
      example: cleanText(material?.example, 1600),
      exampleZh: cleanText(material?.exampleZh, 1600),
      note: cleanText(material?.note, 1600),
      score: Math.max(0, Math.min(9999, Math.floor(Number(material?.score) || 0))),
      isNew: Boolean(material?.isNew),
      createdAt,
      updatedAt: Number(material?.updatedAt) || createdAt,
    });
  }

  return {
    version: Number(input.version) || 1,
    updatedAt: nowIso(),
    meta: {
      name: cleanText(input.meta?.name, 80) || '凯旋英语素材库',
      note:
        cleanText(input.meta?.note, 400) ||
        '该文件是素材库的本地数据源，可直接复制、备份或手动编辑；网站内修改也会写回本文件。',
    },
    groups,
    materials,
  };
}

async function saveMaterialLibrary(input) {
  const library = normalizeMaterialLibrary(input);
  const tempPath = `${MATERIALS_PATH}.tmp`;
  await fsp.mkdir(path.dirname(MATERIALS_PATH), { recursive: true });
  await fsp.writeFile(tempPath, `${JSON.stringify(library, null, 2)}\n`, 'utf8');
  await fsp.rename(tempPath, MATERIALS_PATH);
  return library;
}

// ---------------------------------------------------------------------------
// DeepSeek Token 用量与人民币峰谷计价（data/usage.json）
// 官方规则：北京时间周一至周五 09:00–12:00、14:00–18:00 为高峰；
// 周末、中国法定节假日与其余时段为空闲；空闲价为高峰价的一半。
// ---------------------------------------------------------------------------
const DEFAULT_PRICING_MODELS = {
  'deepseek-flash': {
    cacheHit: { offPeak: 0.02, peak: 0.04 },
    cacheMiss: { offPeak: 1, peak: 2 },
    output: { offPeak: 4, peak: 8 },
  },
  'deepseek-v4-pro': {
    cacheHit: { offPeak: 0.15, peak: 0.3 },
    cacheMiss: { offPeak: 4.5, peak: 9 },
    output: { offPeak: 13.5, peak: 27 },
  },
};
const DEFAULT_PEAK_DAYS = [1, 2, 3, 4, 5];
const DEFAULT_PEAK_WINDOWS = [
  { start: '09:00', end: '12:00' },
  { start: '14:00', end: '18:00' },
];
const DEFAULT_HOLIDAY_RANGES = [
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  ['2027-01-01', '2027-01-03'],
  ['2027-02-05', '2027-02-13'],
  ['2027-04-03', '2027-04-05'],
  ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'],
  ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
];

function beijingClock(timestamp = Date.now()) {
  const shifted = new Date(Number(timestamp) + 8 * 3600 * 1000);
  return {
    dateKey: `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(
      shifted.getUTCDate(),
    ).padStart(2, '0')}`,
    weekday: shifted.getUTCDay(),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function clockMinutes(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return fallback;
  return Math.min(24 * 60, Math.max(0, Number(match[1]) * 60 + Number(match[2])));
}

function expandHolidayRanges(ranges = []) {
  const dates = new Set();
  for (const range of ranges) {
    const [start, end] = Array.isArray(range) ? range : [];
    const startAt = Date.parse(`${start}T00:00:00Z`);
    const endAt = Date.parse(`${end || start}T00:00:00Z`);
    if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt < startAt) continue;
    for (let at = startAt; at <= endAt; at += 24 * 3600 * 1000) {
      dates.add(new Date(at).toISOString().slice(0, 10));
    }
  }
  return dates;
}

function pricingSettings() {
  return config.deepseek?.pricing && typeof config.deepseek.pricing === 'object' ? config.deepseek.pricing : {};
}

function holidayDateSet() {
  const ranges = pricingSettings().holidayRanges;
  return expandHolidayRanges(Array.isArray(ranges) && ranges.length ? ranges : DEFAULT_HOLIDAY_RANGES);
}

/** 按北京时间判断某个调用时刻是否属于高峰时段。 */
function isPeakTime(timestamp = Date.now()) {
  const settings = pricingSettings();
  const peakDays =
    Array.isArray(settings.peakDays) && settings.peakDays.length
      ? settings.peakDays.map(Number).filter(Number.isFinite)
      : DEFAULT_PEAK_DAYS;
  const clock = beijingClock(timestamp);
  if (!peakDays.includes(clock.weekday)) return false;
  if (holidayDateSet().has(clock.dateKey)) return false;
  const windows =
    Array.isArray(settings.peakWindows) && settings.peakWindows.length ? settings.peakWindows : DEFAULT_PEAK_WINDOWS;
  return windows.some((window) => {
    const start = clockMinutes(window?.start, 0);
    const end = clockMinutes(window?.end, 0);
    return end > start && clock.minutes >= start && clock.minutes < end;
  });
}

function pricingModelKey(model) {
  const name = String(model || 'deepseek-flash').toLowerCase();
  return name.includes('pro') ? 'deepseek-v4-pro' : 'deepseek-flash';
}

function pricingModels() {
  const configured = pricingSettings().models;
  return {
    ...DEFAULT_PRICING_MODELS,
    ...(configured && typeof configured === 'object' ? configured : {}),
  };
}

function safeRate(value, fallback) {
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0 ? rate : fallback;
}

function modelRates(model, peak) {
  const key = pricingModelKey(model);
  const models = pricingModels();
  const entry = models[key] || DEFAULT_PRICING_MODELS[key] || DEFAULT_PRICING_MODELS['deepseek-flash'];
  const rate = (bucket, field) =>
    safeRate(entry?.[bucket]?.[field], DEFAULT_PRICING_MODELS[key]?.[bucket]?.[field] ?? 0);
  return {
    model: key,
    period: peak ? 'peak' : 'offPeak',
    cacheHit: rate('cacheHit', peak ? 'peak' : 'offPeak'),
    cacheMiss: rate('cacheMiss', peak ? 'peak' : 'offPeak'),
    output: rate('output', peak ? 'peak' : 'offPeak'),
  };
}

function roundCost(value) {
  return Math.round((Number(value) || 0) * 1e8) / 1e8;
}

/**
 * 计算一次调用的预估费用（人民币）。传入调用开始时刻，自动识别峰谷。
 * usage 中的缓存命中/未命中字段缺失时，按“输入全部未命中”保守估算。
 */
function calculateUsageCost({
  at = Date.now(),
  model = 'deepseek-flash',
  promptTokens = 0,
  completionTokens = 0,
  cacheHitTokens,
  cacheMissTokens,
  forceOffPeak = false,
} = {}) {
  const peak = forceOffPeak ? false : isPeakTime(at);
  const rates = modelRates(model, peak);
  let prompt = Math.max(0, Number(promptTokens) || 0);
  let hit = Number(cacheHitTokens);
  let miss = Number(cacheMissTokens);
  hit = Number.isFinite(hit) && hit > 0 ? hit : 0;
  miss = Number.isFinite(miss) && miss > 0 ? miss : 0;
  if (!prompt) prompt = hit + miss;
  if (prompt > 0) {
    hit = Math.min(hit, prompt);
    miss = Math.max(0, prompt - hit);
  }
  const output = Math.max(0, Number(completionTokens) || 0);
  const cost =
    (hit / 1e6) * rates.cacheHit + (miss / 1e6) * rates.cacheMiss + (output / 1e6) * rates.output;
  return {
    peak,
    rates,
    promptTokens: prompt,
    completionTokens: output,
    cacheHitTokens: hit,
    cacheMissTokens: miss,
    costCny: roundCost(cost),
  };
}

const USAGE_VERSION = 3;
const USAGE_COUNTER_KEYS = [
  'totalTokens',
  'promptTokens',
  'completionTokens',
  'requests',
  'cacheHitTokens',
  'cacheMissTokens',
  'peakRequests',
  'offPeakRequests',
  'peakPromptTokens',
  'offPeakPromptTokens',
  'peakCompletionTokens',
  'offPeakCompletionTokens',
  'peakCostCny',
  'offPeakCostCny',
  'legacyRequests',
  'legacyPromptTokens',
  'legacyCompletionTokens',
  'legacyCostCny',
  'costCny',
];

function defaultSpeedStats() {
  return {
    samples: 0,
    completionTokens: 0,
    durationMs: 0,
    lastTokensPerSecond: 0,
    lastCompletionTokens: 0,
    lastDurationMs: 0,
    lastAt: null,
  };
}

function normalizeSpeedStats(raw) {
  const base = { ...defaultSpeedStats(), ...(raw && typeof raw === 'object' ? raw : {}) };
  for (const key of ['samples', 'completionTokens', 'durationMs', 'lastTokensPerSecond', 'lastCompletionTokens', 'lastDurationMs']) {
    base[key] = Math.max(0, Number(base[key]) || 0);
  }
  base.lastAt = base.lastAt || null;
  return base;
}

function blankUsageCounter() {
  const result = {};
  for (const key of USAGE_COUNTER_KEYS) result[key] = 0;
  result.pricingVersion = 2;
  result.updatedAt = null;
  result.speed = defaultSpeedStats();
  return result;
}

function fillUsageCounter(raw) {
  const base = blankUsageCounter();
  for (const key of USAGE_COUNTER_KEYS) {
    base[key] = key.endsWith('CostCny')
      ? roundCost(raw?.[key])
      : Math.max(0, Number(raw?.[key]) || 0);
  }
  base.pricingVersion = 2;
  base.updatedAt = raw?.updatedAt || null;
  base.speed = normalizeSpeedStats(raw?.speed);
  return base;
}

/** 每个来源（以及来源下的每个模型）都保存同一套计数字段，互不混账。 */
function normalizeUsageBucket(raw) {
  const bucket = fillUsageCounter(raw);
  bucket.models = {};
  if (raw?.models && typeof raw.models === 'object') {
    for (const [model, stats] of Object.entries(raw.models)) {
      const name = cleanText(model, 120);
      if (name) bucket.models[name] = fillUsageCounter(stats);
    }
  }
  return bucket;
}

function defaultUsage() {
  return {
    ...blankUsageCounter(),
    usageVersion: USAGE_VERSION,
    byProvider: {},
    recentCalls: [],
  };
}

function normalizeRecentCall(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    at: Number(raw.at) || Date.now(),
    provider: normalizeProviderId(raw.provider),
    model: cleanText(raw.model, 120) || 'unknown',
    promptTokens: Math.max(0, Number(raw.promptTokens) || 0),
    completionTokens: Math.max(0, Number(raw.completionTokens) || 0),
    totalTokens: Math.max(0, Number(raw.totalTokens) || 0),
    durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
    tokensPerSecond: Math.max(0, Number(raw.tokensPerSecond) || 0),
    cacheHitTokens: Math.max(0, Number(raw.cacheHitTokens) || 0),
    cacheMissTokens: Math.max(0, Number(raw.cacheMissTokens) || 0),
    estimatedUsage: Boolean(raw.estimatedUsage),
  };
}

function normalizeUsageState(raw) {
  const state = { ...fillUsageCounter(raw), usageVersion: USAGE_VERSION, byProvider: {}, recentCalls: [] };
  if (raw?.byProvider && typeof raw.byProvider === 'object') {
    for (const provider of ['deepseek', 'local']) {
      if (raw.byProvider[provider]) state.byProvider[provider] = normalizeUsageBucket(raw.byProvider[provider]);
    }
  }
  state.recentCalls = (Array.isArray(raw?.recentCalls) ? raw.recentCalls : [])
    .map(normalizeRecentCall)
    .filter(Boolean)
    .slice(0, 30);
  return state;
}

let usageMigrated = false;

/** 老版本 usage.json 只有总体计数，归到 DeepSeek 来源；不重算、不丢失原统计。 */
function ensureUsageBuckets(state) {
  if (Object.keys(state.byProvider || {}).length) return state;
  const legacyBucket = normalizeUsageBucket(state);
  const legacyModel = config.deepseek?.model || 'deepseek-chat';
  legacyBucket.models[legacyModel] = fillUsageCounter(legacyBucket);
  state.byProvider = { deepseek: legacyBucket };
  usageMigrated = true;
  return state;
}

function readUsage() {
  try {
    const raw = fs.readFileSync(USAGE_PATH, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultUsage();
    if (!Number.isFinite(Number(parsed.pricingVersion)) || Number(parsed.pricingVersion) < 2) {
      // 旧版只保存总输入/输出，没有调用时刻和缓存命中记录。
      // 迁移时按空闲时段、输入全部未命中保守估算，并单独标记为“旧统计”。
      const prompt = Math.max(0, Number(parsed.promptTokens) || 0);
      const completion = Math.max(0, Number(parsed.completionTokens) || 0);
      const requests = Math.max(0, Number(parsed.requests) || 0);
      const calc = calculateUsageCost({
        at: Date.parse(parsed.updatedAt) || Date.now(),
        model: config.deepseek?.model || 'deepseek-chat',
        promptTokens: prompt,
        completionTokens: completion,
        forceOffPeak: true,
      });
      usageMigrated = true;
      const legacyState = {
        ...defaultUsage(),
        totalTokens: Math.max(0, Number(parsed.totalTokens) || prompt + completion),
        promptTokens: prompt,
        completionTokens: completion,
        requests,
        cacheHitTokens: 0,
        cacheMissTokens: prompt,
        legacyRequests: requests,
        legacyPromptTokens: prompt,
        legacyCompletionTokens: completion,
        legacyCostCny: calc.costCny,
        costCny: calc.costCny,
        updatedAt: parsed.updatedAt || null,
      };
      return ensureUsageBuckets(legacyState);
    }
    return ensureUsageBuckets(normalizeUsageState(parsed));
  } catch {
    return defaultUsage();
  }
}

let usageState = readUsage();
let usageWriteChain = Promise.resolve();
if (usageMigrated) void writeUsageState(usageState);

function writeUsageState(state) {
  usageWriteChain = usageWriteChain
    .catch(() => {})
    .then(async () => {
      const tempPath = `${USAGE_PATH}.tmp`;
      await fsp.mkdir(path.dirname(USAGE_PATH), { recursive: true });
      await fsp.writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      await fsp.rename(tempPath, USAGE_PATH);
    })
    .catch((error) => console.warn('[Token 统计] 写入失败：', error.message));
  return usageWriteChain;
}

function updateSpeedStats(previous, { completionTokens, durationMs, tokensPerSecond, at }) {
  const base = normalizeSpeedStats(previous);
  if (!(durationMs > 0)) return base;
  return {
    samples: base.samples + 1,
    completionTokens: base.completionTokens + completionTokens,
    durationMs: base.durationMs + durationMs,
    lastTokensPerSecond: tokensPerSecond,
    lastCompletionTokens: completionTokens,
    lastDurationMs: durationMs,
    lastAt: at,
  };
}

function bumpUsageCounter(base, delta) {
  const next = { ...base };
  next.totalTokens = (Number(base.totalTokens) || 0) + delta.total;
  next.promptTokens = (Number(base.promptTokens) || 0) + delta.calc.promptTokens;
  next.completionTokens = (Number(base.completionTokens) || 0) + delta.calc.completionTokens;
  next.requests = (Number(base.requests) || 0) + 1;
  next.cacheHitTokens = (Number(base.cacheHitTokens) || 0) + delta.calc.cacheHitTokens;
  next.cacheMissTokens = (Number(base.cacheMissTokens) || 0) + delta.calc.cacheMissTokens;
  next.peakRequests = (Number(base.peakRequests) || 0) + (delta.calc.peak ? 1 : 0);
  next.offPeakRequests = (Number(base.offPeakRequests) || 0) + (delta.calc.peak ? 0 : 1);
  next.peakPromptTokens = (Number(base.peakPromptTokens) || 0) + (delta.calc.peak ? delta.calc.promptTokens : 0);
  next.offPeakPromptTokens = (Number(base.offPeakPromptTokens) || 0) + (delta.calc.peak ? 0 : delta.calc.promptTokens);
  next.peakCompletionTokens =
    (Number(base.peakCompletionTokens) || 0) + (delta.calc.peak ? delta.calc.completionTokens : 0);
  next.offPeakCompletionTokens =
    (Number(base.offPeakCompletionTokens) || 0) + (delta.calc.peak ? 0 : delta.calc.completionTokens);
  next.peakCostCny = roundCost((Number(base.peakCostCny) || 0) + (delta.calc.peak ? delta.calc.costCny : 0));
  next.offPeakCostCny = roundCost((Number(base.offPeakCostCny) || 0) + (delta.calc.peak ? 0 : delta.calc.costCny));
  next.costCny = roundCost((Number(base.costCny) || 0) + delta.calc.costCny);
  next.pricingVersion = 2;
  next.updatedAt = delta.atIso;
  next.speed = updateSpeedStats(base.speed, delta);
  return next;
}

/** 记录一次模型调用的 usage；同时更新总账、来源分账、模型分账和最近速度记录。 */
async function recordTokenUsage(usage, meta = {}) {
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = Math.max(0, Number(usage.prompt_tokens) || 0);
  const completionTokens = Math.max(0, Number(usage.completion_tokens) || 0);
  const total = Math.max(0, Number(usage.total_tokens) || promptTokens + completionTokens);
  if (!total && !promptTokens && !completionTokens) return null;
  const at = Number(meta.at) || Date.now();
  const atIso = new Date(at).toISOString();
  const provider = normalizeProviderId(meta.provider || activeProviderId());
  const model = cleanText(
    meta.model || (provider === 'local' ? config.localModel?.model : config.deepseek?.model) || '',
    120,
  ) || (provider === 'local' ? 'local-model' : 'deepseek-chat');
  const rawCalc = calculateUsageCost({
    at,
    model,
    promptTokens,
    completionTokens,
    cacheHitTokens: usage.prompt_cache_hit_tokens,
    cacheMissTokens: usage.prompt_cache_miss_tokens,
  });
  const calc =
    provider === 'local'
      ? {
          ...rawCalc,
          costCny: 0,
          rates: { ...rawCalc.rates, cacheHit: 0, cacheMiss: 0, output: 0 },
        }
      : rawCalc;
  const durationMs = Math.max(0, Math.round(Number(meta.durationMs) || 0));
  const tokensPerSecond = durationMs > 0 ? Math.round((completionTokens / (durationMs / 1000)) * 100) / 100 : 0;
  const delta = { total, calc, durationMs, completionTokens, tokensPerSecond, at, atIso };

  let next = bumpUsageCounter(usageState, delta);
  const previousProvider = normalizeUsageBucket(usageState.byProvider?.[provider]);
  let nextProvider = bumpUsageCounter(previousProvider, delta);
  nextProvider.models = { ...previousProvider.models };
  const previousModel = fillUsageCounter(previousProvider.models[model]);
  nextProvider.models[model] = bumpUsageCounter(previousModel, delta);
  next.byProvider = { ...usageState.byProvider, [provider]: nextProvider };
  const recent = normalizeRecentCall({
    at,
    provider,
    model,
    promptTokens: calc.promptTokens,
    completionTokens: calc.completionTokens,
    totalTokens: total,
    durationMs,
    tokensPerSecond,
    cacheHitTokens: calc.cacheHitTokens,
    cacheMissTokens: calc.cacheMissTokens,
    estimatedUsage: Boolean(meta.estimatedUsage),
  });
  next.recentCalls = [recent, ...(usageState.recentCalls || [])].filter(Boolean).slice(0, 30);
  usageState = {
    ...next,
    usageVersion: USAGE_VERSION,
  };
  await writeUsageState(usageState);
  return {
    provider,
    providerLabel: providerLabel(provider),
    model,
    promptTokens: calc.promptTokens,
    completionTokens: calc.completionTokens,
    totalTokens: total,
    cacheHitTokens: calc.cacheHitTokens,
    cacheMissTokens: calc.cacheMissTokens,
    durationMs,
    tokensPerSecond,
    estimatedUsage: Boolean(meta.estimatedUsage),
    at,
  };
}

async function resetUsage() {
  usageState = defaultUsage();
  await writeUsageState(usageState);
  return usageState;
}

// ---------------------------------------------------------------------------
// 本地用户与学习历史（data/users.json + data/history.json）
// ---------------------------------------------------------------------------
function readJsonFileSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

async function writeJsonFileSafe(filePath, value) {
  const tempPath = `${filePath}.tmp`;
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fsp.rename(tempPath, filePath);
}

function makeUserId() {
  return `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function readUsers() {
  const raw = readJsonFileSafe(USERS_PATH, null);
  if (!raw || !Array.isArray(raw.users) || !raw.users.length) {
    return {
      version: 1,
      updatedAt: nowIso(),
      users: [{ id: 'default', name: '默认用户', avatar: '', createdAt: Date.now() }],
    };
  }
  return {
    version: Number(raw.version) || 1,
    updatedAt: raw.updatedAt || nowIso(),
    users: raw.users
      .filter((user) => user && user.id && user.name)
      .map((user) => ({
        id: cleanText(user.id, 80),
        name: cleanText(user.name, 20),
        avatar:
          typeof user.avatar === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(user.avatar)
            ? user.avatar.slice(0, 400000)
            : '',
        createdAt: Number(user.createdAt) || Date.now(),
      })),
  };
}

async function ensureUsersFile() {
  if (!fs.existsSync(USERS_PATH)) {
    const users = readUsers();
    await writeJsonFileSafe(USERS_PATH, users);
    return users;
  }
  return readUsers();
}

async function createUser(name) {
  const cleanName = cleanText(name, 20);
  if (!cleanName) throw Object.assign(new Error('用户名称不能为空'), { status: 400 });
  const store = await ensureUsersFile();
  if (store.users.some((user) => user.name.toLowerCase() === cleanName.toLowerCase())) {
    throw Object.assign(new Error('这个用户名称已经存在'), { status: 400 });
  }
  const user = { id: makeUserId(), name: cleanName, avatar: '', createdAt: Date.now() };
  store.users.push(user);
  store.updatedAt = nowIso();
  await writeJsonFileSafe(USERS_PATH, store);
  return { user, users: store.users };
}

async function updateUser(id, patch = {}) {
  const userId = cleanText(id, 80);
  if (!userId) throw Object.assign(new Error('缺少用户 id'), { status: 400 });
  const store = await ensureUsersFile();
  const user = store.users.find((item) => item.id === userId);
  if (!user) throw Object.assign(new Error('用户不存在'), { status: 404 });
  if (patch.name !== undefined) {
    const cleanName = cleanText(patch.name, 20);
    if (!cleanName) throw Object.assign(new Error('用户名称不能为空'), { status: 400 });
    if (store.users.some((item) => item.id !== userId && item.name.toLowerCase() === cleanName.toLowerCase())) {
      throw Object.assign(new Error('这个用户名称已经存在'), { status: 400 });
    }
    user.name = cleanName;
  }
  if (patch.avatar !== undefined) {
    const avatar = String(patch.avatar || '');
    if (avatar && (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(avatar) || avatar.length > 400000)) {
      throw Object.assign(new Error('头像文件过大或格式不支持'), { status: 400 });
    }
    user.avatar = avatar;
  }
  store.updatedAt = nowIso();
  await writeJsonFileSafe(USERS_PATH, store);
  return { user, users: store.users };
}

async function deleteUser(id, password) {
  const expected = String(config.users?.deletePassword || '');
  if (!expected) {
    throw Object.assign(new Error('尚未在 config.json 中配置删除用户密码'), { status: 500 });
  }
  if (String(password || '') !== expected) {
    throw Object.assign(new Error('删除密码不正确'), { status: 403 });
  }
  const userId = cleanText(id, 80);
  const store = await ensureUsersFile();
  if (store.users.length <= 1) {
    throw Object.assign(new Error('至少保留一个学习用户'), { status: 400 });
  }
  if (!store.users.some((user) => user.id === userId)) {
    throw Object.assign(new Error('用户不存在'), { status: 404 });
  }
  store.users = store.users.filter((user) => user.id !== userId);
  store.updatedAt = nowIso();
  await writeJsonFileSafe(USERS_PATH, store);
  const history = readHistoryStore();
  if (history.data && Object.prototype.hasOwnProperty.call(history.data, userId)) {
    delete history.data[userId];
    history.updatedAt = nowIso();
    await writeJsonFileSafe(HISTORY_PATH, history);
  }
  return { users: store.users, deletedId: userId };
}

function readHistoryStore() {
  const raw = readJsonFileSafe(HISTORY_PATH, null);
  return {
    version: Number(raw?.version) || 1,
    updatedAt: raw?.updatedAt || nowIso(),
    data: raw?.data && typeof raw.data === 'object' ? raw.data : {},
  };
}

function normalizeGenerationMetrics(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const provider = normalizeProviderId(raw.provider);
  const number = (value) => Math.max(0, Number(value) || 0);
  return {
    provider,
    providerLabel: providerLabel(provider),
    model: cleanText(raw.model, 120),
    promptTokens: number(raw.promptTokens),
    completionTokens: number(raw.completionTokens),
    totalTokens: number(raw.totalTokens),
    durationMs: Math.round(number(raw.durationMs)),
    tokensPerSecond: Math.round(number(raw.tokensPerSecond) * 100) / 100,
    estimatedUsage: Boolean(raw.estimatedUsage),
  };
}

function normalizeHistoryReport(raw, taskType = 'application', mode = 'application') {
  if (!raw || typeof raw !== 'object') return null;
  const rawParagraphs = Array.isArray(raw?.polished?.paragraphs) ? raw.polished.paragraphs : [];
  const expectedParagraphs = Math.max(1, rawParagraphs.length || (taskType === 'continuation' ? 2 : 3));
  return {
    score: Math.max(0, Number(raw.score) || 0),
    scoreMax: Math.max(1, Number(raw.scoreMax) || 15),
    scoreComment: cleanText(raw.scoreComment, 1000),
    scoreBreakdown: normalizeScoreBreakdown(
      raw.scoreBreakdown,
      Number(raw.score) || 0,
      Number(raw.scoreMax) || 15,
      taskType,
      mode,
    ),
    deductionReview: normalizeDeductionReview(raw.deductionReview),
    issues: normalizeIssues(raw.issues),
    polished: normalizePolished(raw.polished, expectedParagraphs),
    diagnosis: normalizeDiagnosis(raw.diagnosis),
    replacements: normalizeReplacements(raw.replacements),
    powerSentences: normalizePowerSentences(raw.powerSentences),
    advice: normalizeAdvice(raw.advice),
    generationMetrics: normalizeGenerationMetrics(raw.generationMetrics),
    demo: Boolean(raw.demo),
    demoNotice: cleanText(raw.demoNotice, 500),
  };
}

function normalizeHistoryEntryFormal(record) {
  const taskType = record?.taskType === 'continuation' ? 'continuation' : 'application';
  const mode = record?.mode === 'continuation' ? 'continuation' : 'application';
  return {
    id: cleanText(record?.id, 100) || `grade-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    date: Number(record?.date) || Date.now(),
    taskType,
    mode,
    prompt: cleanText(record?.prompt, 2000),
    summary: Array.from(cleanText(record?.summary, 60)).slice(0, 10).join(''),
    paragraphs: Array.isArray(record?.paragraphs)
      ? record.paragraphs.map((item) => cleanText(item, 8000)).slice(0, 4)
      : [],
    score: Math.max(0, Number(record?.score) || 0),
    scoreMax: Math.max(1, Number(record?.scoreMax) || 15),
    scoreComment: cleanText(record?.scoreComment, 1000),
    demo: Boolean(record?.demo),
    bestWords: Array.isArray(record?.bestWords)
      ? record.bestWords.map((item) => cleanText(item, 200)).filter(Boolean).slice(0, 5)
      : [],
    report: normalizeHistoryReport(record?.report, taskType, mode),
  };
}

function normalizeHistoryEntryPractice(record) {
  return {
    id: cleanText(record?.id, 100) || `practice-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    date: Number(record?.date) || Date.now(),
    type: record?.type === 'paragraph' ? 'paragraph' : 'sentence',
    mode: record?.mode === 'continuation' ? 'continuation' : 'application',
    score: Math.max(0, Number(record?.score) || 0),
    scoreMax: Math.max(1, Number(record?.scoreMax) || 15),
    demo: Boolean(record?.demo),
    durationSec: Math.max(0, Math.round(Number(record?.durationSec) || 0)),
  };
}

function normalizeUserHistory(body) {
  return {
    formal: Array.isArray(body?.formal)
      ? body.formal.slice(0, 200).map(normalizeHistoryEntryFormal)
      : [],
    practice: Array.isArray(body?.practice)
      ? body.practice.slice(0, 1000).map(normalizeHistoryEntryPractice)
      : [],
  };
}

function getHistoryForUser(userId) {
  const store = readHistoryStore();
  const empty = { formal: [], practice: [] };
  const data = store.data[userId] || empty;
  return {
    formal: Array.isArray(data.formal) ? data.formal : [],
    practice: Array.isArray(data.practice) ? data.practice : [],
  };
}

async function saveHistoryForUser(userId, body) {
  const store = readHistoryStore();
  store.data[userId] = normalizeUserHistory(body);
  store.updatedAt = nowIso();
  await writeJsonFileSafe(HISTORY_PATH, store);
  return store.data[userId];
}

// ---------------------------------------------------------------------------
// AI 整理素材 & 首页内容联网更新
// ---------------------------------------------------------------------------
function makeGroupId() {
  return `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeMaterialId() {
  return `material-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeGroupName(name) {
  return cleanText(name, 20).replace(/^#+/, '').trim();
}

/**
 * 一键加入素材：
 * - organize=true 且配置了 Key 时，由 DeepSeek 生成表达、释义、注释、例句与分组；
 * - organize=false / 无 Key / AI 失败时，放入“未分组”。
 */
async function handleAddMaterial(body) {
  const sourceContent = cleanText(body.content, 600);
  if (!sourceContent) throw Object.assign(new Error('素材内容不能为空'), { status: 400 });
  const meaningHint = cleanText(body.meaning, 600);
  const context = cleanText(body.context, 1200);
  const organize = body.organize !== false;
  const library = readMaterialLibrary();

  const duplicate = library.materials.find(
    (item) => item.content.trim().toLowerCase() === sourceContent.trim().toLowerCase(),
  );
  if (duplicate) {
    return {
      ok: true,
      organized: false,
      alreadyExists: true,
      material: duplicate,
      groupName: library.groups.find((group) => group.id === duplicate.groupId)?.name || '未分组',
      warning: '',
    };
  }

  let organized = false;
  let warning = '';
  let draft = {
    content: sourceContent,
    meaning: meaningHint,
    example: '',
    exampleZh: '',
    note: context ? `来源：${context}` : '',
    groupName: '',
  };

  if (organize && apiKeyConfigured()) {
    try {
      const promptConfig = config.prompts?.materialOrganize || {};
      const existingGroups = library.groups
        .filter((group) => !group.system)
        .map((group) => group.name)
        .slice(0, 40);
      const system =
        promptConfig.system ||
        '你是一位高中英语写作素材整理助手。只输出一个合法 JSON 对象，不要输出 Markdown 或解释。';
      const user = [
        promptConfig.task || '',
        `【待整理内容】\n${sourceContent}`,
        `【已有释义提示】\n${meaningHint || '（无）'}`,
        `【来源/上下文】\n${context || '（无）'}`,
        `【已有分组】\n${existingGroups.length ? existingGroups.join('、') : '（无）'}`,
        '',
        '【输出 JSON 结构】',
        config.outputSchema?.material ||
          '{"content":"整理后的英文表达","meaning":"中文释义","example":"英文例句","exampleZh":"例句翻译","note":"使用场景/搭配/提醒","groupName":"最合适的分组名"}',
        '要求：优先归入已有分组；只有当内容明显不适合任何已有分组时，才创建一个不超过 10 个字的新分组名。不要改动英文表达的核心含义。',
      ].join('\n');
      const raw = await requestDeepSeekJson(system, user, { temperature: 0.35 });
      const aiContent = cleanText(raw.content, 600);
      const aiMeaning = cleanText(raw.meaning, 600);
      draft = {
        content: aiContent || sourceContent,
        meaning: aiMeaning || meaningHint,
        example: cleanText(raw.example, 1600),
        exampleZh: cleanText(raw.exampleZh, 1600),
        note: [cleanText(raw.note, 1600), context ? `来源：${context}` : ''].filter(Boolean).join('\n'),
        groupName: normalizeGroupName(raw.groupName),
      };
      organized = true;
    } catch (error) {
      console.warn('[素材整理] AI 整理失败，回退到未分组：', error.message);
      warning = `AI 整理失败，已放入“未分组”；（${error.message}）`;
    }
  } else if (organize && !apiKeyConfigured()) {
    warning = '尚未配置 DeepSeek API Key，素材已放入“未分组”。';
  }

  let groupId = 'default';
  let groupName = '未分组';
  if (organized && draft.groupName) {
    const targetName = draft.groupName;
    let group = library.groups.find((item) => item.name.toLowerCase() === targetName.toLowerCase());
    if (!group) {
      if (library.groups.length < 40) {
        group = {
          id: makeGroupId(),
          name: targetName,
          system: false,
          createdAt: Date.now(),
        };
        library.groups.push(group);
        groupName = group.name;
      }
    }
    if (group) {
      groupId = group.id;
      groupName = group.name;
    }
  }

  const timestamp = Date.now();
  const material = {
    id: makeMaterialId(),
    groupId,
    content: draft.content,
    meaning: draft.meaning,
    example: draft.example,
    exampleZh: draft.exampleZh,
    note: draft.note,
    score: 0,
    isNew: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  library.materials.unshift(material);
  await saveMaterialLibrary(library);
  return {
    ok: true,
    organized,
    alreadyExists: false,
    material,
    groupName,
    warning,
  };
}

async function writeJsonFile(filePath, value) {
  const tempPath = `${filePath}.tmp`;
  await fsp.writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fsp.rename(tempPath, filePath);
}

function readVocabulary() {
  try {
    const parsed = JSON.parse(fs.readFileSync(VOCAB_PATH, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readQuotes() {
  try {
    const parsed = JSON.parse(fs.readFileSync(QUOTES_PATH, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeGeneratedVocabulary(raw, fallbackExam = 'CET-6') {
  const items = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
  return items
    .map((item) => {
      const word = cleanText(item?.word, 80).toLowerCase();
      const meaning = cleanText(item?.meaning, 500);
      if (!word || !meaning) return null;
      const rawExam = cleanText(item?.exam || item?.level, 20).toUpperCase();
      const exam = ['CET-6', 'IELTS', 'TOEFL'].includes(rawExam) ? rawExam : fallbackExam;
      return {
        word,
        exam: ['CET-6', 'IELTS', 'TOEFL'].includes(exam) ? exam : 'CET-6',
        pos: cleanText(item?.pos, 40),
        meaning,
        example: cleanText(item?.example, 800),
        translation: cleanText(item?.translation, 800),
      };
    })
    .filter(Boolean);
}

function normalizeGeneratedQuotes(raw) {
  const items = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
  return items
    .map((item) => {
      const en = cleanText(item?.en || item?.quote, 1000);
      const zh = cleanText(item?.zh || item?.translation, 1000);
      if (!en) return null;
      return {
        en,
        zh,
        author: cleanText(item?.author, 120) || 'Unknown',
      };
    })
    .filter(Boolean);
}

async function handleContentUpdate(body) {
  if (!apiKeyConfigured()) {
    throw Object.assign(new Error('联网更新需要先在设置中配置 DeepSeek API Key'), {
      status: 400,
    });
  }
  const type = body.type === 'quotes' ? 'quotes' : 'vocabulary';
  const requestedExam = cleanText(body.exam, 20).toUpperCase();
  const exam = ['CET-6', 'IELTS', 'TOEFL', 'MIXED'].includes(requestedExam)
    ? requestedExam
    : 'MIXED';
  const count = Math.max(3, Math.min(20, Number(body.count) || 8));
  const promptConfig = config.prompts?.contentUpdate?.[type];
  if (!promptConfig) {
    throw Object.assign(new Error('配置文件中缺少联网更新提示词'), { status: 500 });
  }
  const existing = type === 'quotes' ? readQuotes() : readVocabulary();
  const existingSample =
    type === 'quotes'
      ? existing.slice(0, 20).map((item) => item.en).join('\n')
      : existing.slice(0, 50).map((item) => item.word).join(', ');
  const system =
    typeof promptConfig === 'string'
      ? promptConfig
      : promptConfig.system || '你是高考英语素材编辑。只输出合法 JSON 对象。';
  const user = [
    `请生成 ${count} 条${
      type === 'quotes'
        ? '英文名言（附中文翻译与作者）'
        : exam === 'MIXED'
          ? 'CET-6 / IELTS / TOEFL 考纲内、适合高考写作的高级词汇（三项都要覆盖，exam 字段分别标出）'
          : `${exam} 考纲内、适合高考写作的高级词汇`
    }`,
    ...(type === 'quotes'
      ? []
      : [
          '每个词只给必要字段，例句保持简短，不要解释、不要额外文本。',
          `exam 字段只能是 CET-6 / IELTS / TOEFL 之一${exam === 'MIXED' ? '，并尽量均匀分布' : `，本题统一使用 ${exam}`}。`,
        ]),
    '避免与下面已有内容重复：',
    existingSample || '（暂无）',
    '只输出 JSON，结构如下：',
    type === 'quotes'
      ? config.outputSchema?.contentUpdateQuotes
      : config.outputSchema?.contentUpdateVocabulary,
  ].join('\n');
  const raw = await requestDeepSeekJson(system, user, {
    temperature: 0.9,
    maxTokens: type === 'quotes' ? 900 : 1400,
  });
  const generated =
    type === 'quotes'
      ? normalizeGeneratedQuotes(raw)
      : normalizeGeneratedVocabulary(raw, exam === 'MIXED' ? 'CET-6' : exam);

  if (type === 'quotes') {
    const existingSet = new Set(existing.map((item) => String(item.en).trim().toLowerCase()));
    const additions = [];
    for (const item of generated) {
      const key = item.en.trim().toLowerCase();
      if (!key || existingSet.has(key)) continue;
      existingSet.add(key);
      additions.push(item);
    }
    const next = [...existing, ...additions];
    await writeJsonFile(QUOTES_PATH, next);
    return { ok: true, type, added: additions.length, total: next.length, items: additions };
  }

  const existingSet = new Set(existing.map((item) => String(item.word).trim().toLowerCase()));
  const additions = [];
  for (const item of generated) {
    if (!item.word || existingSet.has(item.word)) continue;
    existingSet.add(item.word);
    additions.push(item);
  }
  const next = [...existing, ...additions];
  await writeJsonFile(VOCAB_PATH, next);
  vocabulary = next;
  return { ok: true, type, added: additions.length, total: next.length, items: additions };
}

// ---------------------------------------------------------------------------
// 有道词典
// ---------------------------------------------------------------------------
const dictionaryCache = new Map(); // word -> { at, data }

function decodeYoudaoDefinitions(json) {
  const ecWords = json?.ec?.word || [];
  const defs = [];
  for (const entry of ecWords) {
    for (const trs of entry.trs || []) {
      for (const tr of trs.tr || []) {
        const lines = tr?.l?.i;
        const list = Array.isArray(lines) ? lines : lines ? [lines] : [];
        for (const line of list) {
          const text = stripHtml(line);
          if (!text) continue;
          const match = text.match(/^([a-z]+\.)\s*(.*)$/i);
          defs.push({
            pos: match ? match[1] : '',
            meaning: match ? match[2] : text,
          });
        }
      }
    }
  }
  // 有些词条只有 simple / individual 的结构，再兜底一次。
  if (!defs.length) {
    for (const item of json?.individual?.trs || []) {
      if (item.tran) defs.push({ pos: item.pos || '', meaning: stripHtml(item.tran) });
    }
  }
  return uniqBy(defs, (d) => `${d.pos}|${d.meaning}`);
}

function decodeYoudaoExamples(json) {
  const examples = [];
  const push = (en, zh, source) => {
    const english = stripHtml(en);
    const chinese = stripHtml(zh);
    if (english && english.length > 2) {
      examples.push({ en: english, zh: chinese, source: source || '有道例句' });
    }
  };

  for (const pair of json?.blng_sents_part?.['sentence-pair'] || []) {
    push(pair.sentence, pair['sentence-translation'], pair.source || '双语例句');
  }
  for (const word of json?.expand_ec?.word || []) {
    for (const list of word.transList || []) {
      for (const sent of list?.content?.sents || []) {
        push(sent.sentOrig, sent.sentTrans, sent.source || '权威例句');
      }
    }
  }
  for (const entry of json?.collins?.collins_entries || []) {
    const entries = entry.entries?.entry || [];
    for (const item of entries) {
      for (const tran of item.tran_entry || []) {
        for (const sent of tran?.exam_sents?.sent || []) {
          push(sent.eng_sent, sent.chn_sent, '柯林斯例句');
        }
      }
    }
  }
  return uniqBy(examples, (item) => item.en.toLowerCase()).slice(0, 6);
}

function decodeYoudaoPhrases(json) {
  const result = [];
  for (const item of json?.phrs?.phrs || []) {
    const phrase = stripHtml(item?.phr?.headword?.l?.i || '');
    const meaning = stripHtml(item?.phr?.trs?.[0]?.tr?.l?.i || '');
    if (phrase && meaning) result.push({ phrase, meaning });
  }
  return result.slice(0, 6);
}

function containsChinese(text) {
  return /[\u3400-\u9fff]/.test(String(text || ''));
}

function voiceUrl(word, type) {
  return `/api/audio?word=${encodeURIComponent(word)}&type=${type}`;
}

/** 汉英：从有道公开 JSON 中提取英文翻译和双语例句。 */
function parseYoudaoChinese(json, word) {
  const translations = [];
  for (const entry of json?.web_trans?.['web-translation'] || []) {
    for (const item of entry?.trans || []) {
      const value = stripHtml(item?.value || '');
      if (value) translations.push(value);
    }
    if (translations.length) break;
  }
  const definitions = uniqBy(
    translations.slice(0, 8).map((meaning, index) => ({
      pos: index === 0 ? '汉→英' : '',
      meaning,
    })),
    (item) => item.meaning,
  );
  const examples = [];
  for (const pair of json?.blng_sents_part?.['sentence-pair'] || []) {
    const chinese = stripHtml(pair.sentence || '');
    const english = stripHtml(pair['sentence-translation'] || '');
    if (chinese && english) {
      examples.push({ en: english, zh: chinese, source: pair.source || '双语例句' });
    }
  }
  const uniqueExamples = uniqBy(examples, (item) => item.en.toLowerCase()).slice(0, 6);
  if (!definitions.length && !uniqueExamples.length) return null;
  return {
    word: json?.input || word,
    phonetic: { uk: '', us: '' },
    definitions,
    examples: uniqueExamples,
    phrases: [],
    source: '有道词典（汉英）',
    mode: 'bilingual',
    direction: 'zh-en',
    audio: { uk: '', us: '' },
    fetchedAt: nowIso(),
  };
}

/** 英英：优先从有道柯林斯简明词典中提取英文释义。 */
function parseYoudaoEnglish(json, word) {
  const definitions = [];
  for (const gramcat of json?.collins_primary?.gramcat || []) {
    const pos = cleanText(gramcat?.partofspeech, 30);
    for (const sense of gramcat?.senses || []) {
      const meaning = stripHtml(sense?.definition || '');
      if (meaning) definitions.push({ pos, meaning });
    }
  }
  // 部分词条在 collins 主词条里也有英文释义，去掉中文后进行兜底。
  if (!definitions.length) {
    for (const entry of json?.collins?.collins_entries || []) {
      for (const item of entry?.entries?.entry || []) {
        for (const tran of item?.tran_entry || []) {
          const text = stripHtml(tran?.tran || '');
          if (!text) continue;
          const englishOnly = text.replace(/[\u3400-\u9fff][\u3400-\u9fff，。；：、（）\s]*/g, '').trim();
          if (englishOnly.length > 8) definitions.push({ pos: '', meaning: englishOnly });
        }
      }
    }
  }
  const uniqueDefinitions = uniqBy(definitions, (item) => `${item.pos}|${item.meaning}`).slice(0, 8);
  if (!uniqueDefinitions.length) return null;
  const simple = json?.simple?.word?.[0] || {};
  return {
    word: simple['return-phrase']?.l?.i || word,
    phonetic: { uk: simple.ukphone || '', us: simple.usphone || '' },
    definitions: uniqueDefinitions,
    examples: decodeYoudaoExamples(json),
    phrases: decodeYoudaoPhrases(json),
    source: '有道词典（英英）',
    mode: 'english',
    direction: 'en-en',
    audio: {
      uk: voiceUrl(word, 1),
      us: voiceUrl(word, 2),
    },
    fetchedAt: nowIso(),
  };
}

function parseYoudaoPublic(json, word) {
  const simple = json?.simple?.word?.[0] || json?.ec?.word?.[0] || {};
  const definitions = decodeYoudaoDefinitions(json);
  const examples = decodeYoudaoExamples(json);
  const phrases = decodeYoudaoPhrases(json);
  const hasContent = definitions.length || examples.length;
  if (!hasContent) return null;

  return {
    word: pickString(simple['return-phrase']?.l?.i, simple.returnPhrase, json?.input, word),
    phonetic: {
      uk: simple.ukphone || '',
      us: simple.usphone || '',
    },
    definitions,
    examples,
    phrases,
    source: '有道词典',
    mode: 'bilingual',
    direction: 'en-zh',
    audio: {
      uk: voiceUrl(word, 1),
      us: voiceUrl(word, 2),
    },
    fetchedAt: nowIso(),
  };
}

/** 有道智云官方接口（可选）。默认不用，留作有官方账号时启用。 */
async function queryYoudaoOfficial(word) {
  const { appKey, appSecret } = config.youdao || {};
  if (!appKey || !appSecret) return null;
  const salt = String(Date.now());
  const curtime = String(Math.round(Date.now() / 1000));
  const input = word.length > 20 ? `${word.slice(0, 10)}${word.length}${word.slice(-10)}` : word;
  const sign = crypto.createHash('sha256').update(appKey + input + salt + curtime + appSecret).digest('hex');
  const params = new URLSearchParams({
    q: word,
    from: 'en',
    to: 'zh-CHS',
    appKey,
    salt,
    sign,
    signType: 'v3',
    curtime,
  });
  const response = await fetch(`https://openapi.youdao.com/api?${params}`, {
    signal: AbortSignal.timeout(Number(config.youdao?.timeoutMs) || 15000),
  });
  const json = await response.json();
  if (json.errorCode !== '0') throw new Error(`有道官方接口错误码：${json.errorCode}`);

  const definitions = [];
  for (const line of json.basic?.explains || []) {
    const match = String(line).match(/^([a-z]+\.)\s*(.*)$/i);
    definitions.push({ pos: match ? match[1] : '', meaning: match ? match[2] : line });
  }
  const examples = (json.web || []).slice(0, 4).map((item) => ({
    en: item.key,
    zh: (item.value || []).join('；'),
    source: '有道官方例句',
  }));
  return {
    word: json.query || word,
    phonetic: { uk: json.basic?.ukphone || '', us: json.basic?.usphone || '' },
    definitions,
    examples,
    phrases: [],
    source: '有道词典（智云 API）',
    mode: 'bilingual',
    direction: 'en-zh',
    audio: {
      uk: voiceUrl(word, 1),
      us: voiceUrl(word, 2),
    },
    fetchedAt: nowIso(),
  };
}

async function queryYoudao(word, requestedMode = 'bilingual') {
  const normalized = String(word || '').trim().slice(0, 80);
  if (!normalized) {
    throw Object.assign(new Error('请输入要查询的单词'), { status: 400 });
  }
  const mode = requestedMode === 'english' ? 'english' : 'bilingual';
  const chineseQuery = containsChinese(normalized);
  const cacheKey = `${normalized.toLowerCase()}|${chineseQuery ? 'zh-en' : mode}`;
  const cached = dictionaryCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 24 * 3600 * 1000) return cached.data;

  let result = null;
  if (!chineseQuery && mode === 'bilingual' && config.youdao?.useOfficialApi) {
    try {
      result = await queryYoudaoOfficial(normalized);
    } catch (err) {
      console.warn('[有道官方接口] 查询失败，转用公开接口：', err.message);
    }
  }

  if (!result) {
    const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(normalized)}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        Accept: 'application/json,text/plain,*/*',
      },
      signal: AbortSignal.timeout(Number(config.youdao?.timeoutMs) || 15000),
    });
    if (!response.ok) throw new Error(`有道接口返回 HTTP ${response.status}`);
    const json = await response.json();
    if (chineseQuery) {
      result = parseYoudaoChinese(json, normalized);
    } else if (mode === 'english') {
      result = parseYoudaoEnglish(json, normalized);
      if (!result) {
        result = parseYoudaoPublic(json, normalized);
        if (result) {
          result.source = '有道词典（未找到英英释义，显示英汉释义）';
          result.englishFallback = true;
        }
      }
    } else {
      result = parseYoudaoPublic(json, normalized);
    }
  }

  if (!result) throw Object.assign(new Error('有道词典没有找到这个词'), { status: 404 });

  dictionaryCache.set(cacheKey, { at: Date.now(), data: result });
  if (dictionaryCache.size > 300) {
    const oldest = dictionaryCache.keys().next().value;
    dictionaryCache.delete(oldest);
  }
  return result;
}

/** 有道查不到时的免费机器翻译兜底（MyMemory，无需 Key）。 */
async function machineTranslate(word) {
  const normalized = String(word || '').trim().slice(0, 120);
  if (!normalized) return null;
  const chinese = containsChinese(normalized);
  const params = new URLSearchParams({
    q: normalized,
    langpair: chinese ? 'zh-CN|en-GB' : 'en|zh-CN',
  });
  const response = await fetch(`https://api.mymemory.translated.net/get?${params}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`机翻接口返回 HTTP ${response.status}`);
  const json = await response.json();
  const translated = stripHtml(json?.responseData?.translatedText || '');
  if (!translated || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)) return null;
  return {
    word: normalized,
    phonetic: { uk: '', us: '' },
    definitions: [{ pos: chinese ? '汉→英' : '机翻', meaning: translated }],
    examples: [],
    phrases: [],
    source: '机器翻译（有道查询失败）',
    mode: 'bilingual',
    direction: chinese ? 'zh-en' : 'en-zh',
    machineTranslated: true,
    notice: '有道词典查询失败，以下为机器翻译结果，仅供理解参考。',
    audio: {
      uk: /[A-Za-z]/.test(normalized)
        ? voiceUrl(normalized, 1)
        : '',
      us: '',
    },
    fetchedAt: nowIso(),
  };
}

async function queryWithFallback(word, mode) {
  try {
    return await queryYoudao(word, mode);
  } catch (error) {
    try {
      const translated = await machineTranslate(word);
      if (translated) return translated;
    } catch (translationError) {
      console.warn('[机器翻译] 兜底失败：', translationError.message);
    }
    throw error;
  }
}

/** 离线兜底：从本地 CET-6 词库中查词。 */
function queryLocalDictionary(word) {
  const target = String(word || '').trim().toLowerCase();
  const entry = vocabulary.find((item) => item.word.toLowerCase() === target);
  if (!entry) return null;
  return {
    word: entry.word,
    phonetic: { uk: '', us: '' },
    definitions: [{ pos: entry.pos, meaning: entry.meaning }],
    examples: entry.example
      ? [{ en: entry.example, zh: entry.translation || '', source: '本地示例' }]
      : [],
    phrases: [],
    source: '本地 CET-6 词库（离线）',
    audio: {
      uk: voiceUrl(entry.word, 1),
      us: voiceUrl(entry.word, 2),
    },
    fetchedAt: nowIso(),
  };
}

// ---------------------------------------------------------------------------
// DeepSeek
// ---------------------------------------------------------------------------
function modelEndpoint(provider = activeModelProvider()) {
  return buildChatEndpoint(provider.id, provider.baseUrl);
}

/** 本地服务没有返回 usage 时的保守估算：英文约 4 字符/token，中文约 1.5 字符/token。 */
function estimateTokenCount(value = '') {
  const text = String(value || '');
  if (!text) return 0;
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const rest = Math.max(0, text.length - cjk);
  return Math.max(1, Math.ceil(cjk / 1.5 + rest / 4));
}

/** 把 OpenAI-compatible usage 归一化；个别本地服务不返回 usage 时使用估算值并标记。 */
function normalizeModelUsage(rawUsage, { systemPrompt = '', userPrompt = '', content = '' } = {}) {
  const pick = (...values) => {
    for (const value of values) {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) return number;
    }
    return 0;
  };
  let prompt = pick(rawUsage?.prompt_tokens, rawUsage?.promptTokens, rawUsage?.input_tokens, rawUsage?.prompt_eval_count);
  let completion = pick(rawUsage?.completion_tokens, rawUsage?.completionTokens, rawUsage?.output_tokens, rawUsage?.eval_count);
  let estimated = false;
  if (!prompt) {
    prompt = estimateTokenCount(`${systemPrompt}\n${userPrompt}`);
    estimated = true;
  }
  if (!completion) {
    completion = estimateTokenCount(content);
    estimated = true;
  }
  const total = pick(rawUsage?.total_tokens, rawUsage?.totalTokens) || prompt + completion;
  const cacheHit = pick(
    rawUsage?.prompt_cache_hit_tokens,
    rawUsage?.prompt_tokens_details?.cached_tokens,
    rawUsage?.cache_read_input_tokens,
  );
  return {
    estimated,
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: total,
      prompt_cache_hit_tokens: Math.min(cacheHit, prompt),
      prompt_cache_miss_tokens: Math.max(0, prompt - Math.min(cacheHit, prompt)),
    },
  };
}

/** 仅本地模型使用的总体超时错误；保留 TimeoutError 名称，避免上层误重试。 */
function localModelTimeoutError(provider, timeout) {
  return Object.assign(
    new Error(`${provider.label} 响应超时（${Math.round(timeout / 1000)} 秒）。请稍后再试，或在设置中调大推理超时时间。`),
    { status: 504, name: 'TimeoutError' },
  );
}

/** 仅本地模型使用的接口错误。 */
function localModelInterfaceError(provider, status, text) {
  let detail = text;
  try {
    detail = JSON.parse(text)?.error?.message || text;
  } catch {
    /* keep raw */
  }
  return Object.assign(
    new Error(`${provider.label} 接口错误（HTTP ${status}）：${String(detail).slice(0, 500)}`),
    { status: 502 },
  );
}

/**
 * 仅本地模型：用 Node 自带 http/https 发起流式请求。
 * Node 内置 fetch（undici）默认 300 秒收不到响应头就判超时，而 Strata 在排队或生成完成前
 * 可能不会发送响应头；这里不用 fetch，避免这个 300 秒上限影响本地模型。
 * 云端 DeepSeek 仍使用原来的 fetch 逻辑，不受这里影响。
 */
function openLocalModelStream(provider, payload, requestHeaders, timeout) {
  return new Promise((resolve, reject) => {
    let endpoint;
    try {
      endpoint = new URL(modelEndpoint(provider));
    } catch (error) {
      reject(Object.assign(new Error(`无法连接 ${provider.label}：${error?.message || '未知错误'}`), { status: 502 }));
      return;
    }
    const transport = endpoint.protocol === 'https:' ? https : http;
    const body = Buffer.from(JSON.stringify(payload));
    const controller = new AbortController();
    let timer = null;
    let settled = false;

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(error);
    };

    let req;
    try {
      req = transport.request(endpoint, {
        method: 'POST',
        headers: { ...requestHeaders, 'Content-Length': String(body.length) },
        signal: controller.signal,
      });
    } catch (error) {
      reject(Object.assign(new Error(`无法连接 ${provider.label}：${error?.message || '未知错误'}`), { status: 502 }));
      return;
    }

    timer = setTimeout(() => {
      controller.abort();
      fail(localModelTimeoutError(provider, timeout));
    }, timeout);

    req.on('response', (res) => {
      if (settled) {
        res.resume();
        return;
      }
      settled = true;
      resolve({ res, req, controller, clearTimer });
    });
    req.on('error', (error) => {
      if (settled) return;
      if (controller.signal.aborted) {
        fail(localModelTimeoutError(provider, timeout));
        return;
      }
      fail(Object.assign(new Error(`无法连接 ${provider.label}：${error?.message || '未知错误'}`), { status: 502 }));
    });

    req.end(body);
  });
}

/** 读取本地模型的普通响应文本。 */
function readLocalText(res) {
  return new Promise((resolve, reject) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      text += chunk;
    });
    res.on('end', () => resolve(text));
    res.on('error', reject);
    res.on('aborted', () => reject(new Error('连接被中断')));
    res.on('close', () => {
      if (!res.complete) reject(new Error('连接被中断'));
    });
  });
}

/** 解析本地模型（Strata）的 OpenAI 兼容 SSE 流，累积最终回答内容。 */
async function readLocalSse(res) {
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let usage;
  let sawData = false;

  const consumeLine = (line) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    let chunk;
    try {
      chunk = JSON.parse(raw);
    } catch {
      throw new Error('模型流式响应格式错误');
    }
    if (chunk?.error) throw new Error(chunk.error.message || '模型返回错误');
    sawData = true;
    if (chunk.usage) usage = chunk.usage;
    const piece = chunk?.choices?.[0]?.delta?.content;
    if (typeof piece === 'string') content += piece;
  };

  for await (const chunk of res) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      consumeLine(buffer.slice(0, newline).replace(/\r$/, ''));
      buffer = buffer.slice(newline + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer.replace(/\r$/, ''));
  if (!sawData) throw new Error('模型没有返回任何流式数据');
  return { content, usage };
}

/** 仅本地模型的对话请求：流式 SSE，遇到 400/422 时可去掉 response_format 再试一次。 */
async function callLocalModelChat(provider, payload, requestHeaders, timeout) {
  const send = async () => {
    const { res, controller, clearTimer } = await openLocalModelStream(provider, payload, requestHeaders, timeout);
    try {
      const status = res.statusCode || 0;
      if (status === 400 || status === 422) {
        return { retryable: true, status, text: await readLocalText(res) };
      }
      if (status < 200 || status >= 300) {
        throw localModelInterfaceError(provider, status, await readLocalText(res));
      }
      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        const result = await readLocalSse(res);
        return { retryable: false, content: result.content, usage: result.usage };
      }
      let data;
      try {
        data = JSON.parse(await readLocalText(res));
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error('模型返回了无法解析的响应');
        throw error;
      }
      if (data?.error) throw new Error(data.error.message || '模型返回错误');
      return {
        retryable: false,
        content: data?.choices?.[0]?.message?.content,
        usage: data?.usage,
      };
    } catch (error) {
      if (controller.signal.aborted) throw localModelTimeoutError(provider, timeout);
      throw error;
    } finally {
      clearTimer();
    }
  };

  let result;
  try {
    result = await send();
    if (result.retryable) {
      const canRetryWithoutJsonMode =
        Boolean(payload.response_format) && (provider.id === 'local' || /response_format|json_object/i.test(result.text));
      if (!canRetryWithoutJsonMode) {
        throw localModelInterfaceError(provider, result.status, result.text);
      }
      delete payload.response_format;
      result = await send();
      if (result.retryable) {
        throw localModelInterfaceError(provider, result.status, result.text);
      }
    }
    return { content: result.content, usage: result.usage };
  } catch (error) {
    if (error?.status === 504 || error?.status === 502 || error?.name === 'TimeoutError') throw error;
    throw Object.assign(new Error(`${provider.label} 响应读取失败：${error?.message || '未知错误'}`), { status: 502 });
  }
}

/**
 * 调用当前选中的模型来源（DeepSeek 云端或本地 OpenAI-compatible 服务）。
 * 本地服务通常不需要 API Key；如果填写了 apiKey，会作为 Bearer Token 发送。
 */
async function callDeepSeek(systemPrompt, userPrompt, { temperature, maxTokens, metrics } = {}) {
  const provider = activeModelProvider();
  if (!apiKeyConfigured()) {
    throw Object.assign(
      new Error(
        provider.id === 'local'
          ? '尚未完成本地模型配置（请填写服务地址和模型名）'
          : '尚未配置 DeepSeek API Key',
      ),
      { code: 'NO_API_KEY' },
    );
  }
  const startedAt = Date.now();
  const timeout = provider.timeoutMs;
  const payload = {
    model: provider.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature:
      typeof temperature === 'number'
        ? temperature
        : provider.temperature,
    max_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : 4096,
    stream: false,
  };
  if (provider.supportsJsonMode) payload.response_format = { type: 'json_object' };
  if (provider.id === 'local') {
    // 仅本地模型：流式输出 + 较低思考预算；云端 DeepSeek 的请求参数保持原样。
    payload.stream = true;
    payload.reasoning_effort = 'low';
  }
  const requestHeaders = { 'Content-Type': 'application/json' };
  if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;

  let response;
  let localResult = null;
  if (provider.id === 'local') {
    localResult = await callLocalModelChat(provider, payload, requestHeaders, timeout);
  } else {
    try {
      response = await fetch(modelEndpoint(provider), {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      if (err.name === 'TimeoutError') {
        throw Object.assign(new Error(`${provider.label} 响应超时（${Math.round(timeout / 1000)} 秒）。请稍后再试，或在设置中调大推理超时时间。`), {
          status: 504,
        });
      }
      throw Object.assign(new Error(`无法连接 ${provider.label}：${err.message}`), { status: 502 });
    }

    // 个别模型不支持 response_format，去掉后再试一次。
    if (!response.ok && (response.status === 400 || response.status === 422)) {
      const text = await response.text();
      const canRetryWithoutJsonMode =
        Boolean(payload.response_format) && (provider.id === 'local' || /response_format|json_object/i.test(text));
      if (canRetryWithoutJsonMode) {
        delete payload.response_format;
        try {
          response = await fetch(modelEndpoint(provider), {
            method: 'POST',
            headers: requestHeaders,
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeout),
          });
        } catch (err) {
          throw Object.assign(new Error(`无法连接 ${provider.label}：${err.message}`), { status: 502 });
        }
      } else {
        let detail = text;
        try {
          detail = JSON.parse(text)?.error?.message || text;
        } catch {
          /* keep raw */
        }
        throw Object.assign(new Error(`${provider.label} 接口错误：${detail.slice(0, 500)}`), {
          status: 502,
        });
      }
    }

    if (!response.ok) {
      let detail = await response.text();
      try {
        detail = JSON.parse(detail)?.error?.message || detail;
      } catch {
        /* keep raw */
      }
      throw Object.assign(new Error(`${provider.label} 接口错误（HTTP ${response.status}）：${String(detail).slice(0, 500)}`), {
        status: 502,
      });
    }
  }

  const data =
    provider.id === 'local'
      ? {
          choices: [{ message: { content: localResult.content } }],
          usage: localResult.usage,
        }
      : await response.json();
  const content = data?.choices?.[0]?.message?.content;
  const normalizedUsage = normalizeModelUsage(data?.usage, {
    systemPrompt,
    userPrompt,
    content: typeof content === 'string' ? content : '',
  });
  const callMetrics = await recordTokenUsage(normalizedUsage.usage, {
    at: startedAt,
    provider: provider.id,
    model: payload.model,
    durationMs: Date.now() - startedAt,
    estimatedUsage: normalizedUsage.estimated,
  });
  if (metrics && typeof metrics === 'object') Object.assign(metrics, callMetrics);
  if (!content) throw Object.assign(new Error(`${provider.label} 返回了空内容`), { status: 502 });
  return content;
}

/** 用支持视觉的 DeepSeek 模型识别作文图片；失败时前端会回退本地 Tesseract。 */
async function recognizeImageByVision(dataUrl) {
  if (!apiKeyConfigured()) {
    throw Object.assign(new Error('当前模型来源尚未配置，无法进行 AI 识图'), { status: 400 });
  }
  const image = String(dataUrl || '');
  if (!/^data:image\/(?:png|jpe?g|webp);base64,/i.test(image)) {
    throw Object.assign(new Error('图片格式不支持'), { status: 400 });
  }
  if (image.length > 22 * 1024 * 1024) {
    throw Object.assign(new Error('图片太大，请裁剪小一些'), { status: 413 });
  }
  const startedAt = Date.now();
  const provider = activeModelProvider();
  const model = provider.id === 'local' ? provider.visionModel || provider.model : provider.visionModel;
  if (!model) throw Object.assign(new Error(`${provider.label} 未配置视觉模型，请使用本地 OCR`), { status: 400 });
  const timeout = provider.timeoutMs;
  const payload = {
    model,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '你是高考英语试卷文字转录助手。请精确转录图片中的英文内容；如果题目含中文，也一并保留。' +
              '图片可能是旋转的、手写或印刷体。请按正常阅读顺序输出；只保留段落之间的空行，同一段内由于纸张宽度产生的折行请合并为空格，不要逐行硬换行。' +
              '不纠正语法或拼写错误，不添加解释、标题、分数或任何原文没有的内容。' +
              '忽略试卷边框、题号/题型标签、红笔批注、删除线、箭头、页边标记。只输出转录文本。',
          },
          { type: 'image_url', image_url: { url: image } },
        ],
      },
    ],
    temperature: 0,
    max_tokens: 8000,
    stream: false,
  };
  if (provider.id === 'deepseek') payload.reasoning_effort = 'low';
  const requestHeaders = { 'Content-Type': 'application/json' };
  if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  let response;
  try {
    response = await fetch(modelEndpoint(provider), {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw Object.assign(new Error(`无法连接 ${provider.label} 图片识别：${error.message}`), { status: 502 });
  }
  const text = await response.text();
  if (!response.ok) {
    let detail = text;
    try {
      detail = JSON.parse(text)?.error?.message || text;
    } catch {
      /* keep */
    }
    throw Object.assign(new Error(`${provider.label} 图片识别失败：${String(detail).slice(0, 300)}`), {
      status: 502,
    });
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw Object.assign(new Error(`${provider.label} 图片识别返回格式错误`), { status: 502 });
  }
  const content = json?.choices?.[0]?.message?.content;
  const normalized = typeof content === 'string' ? content.trim() : '';
  const normalizedUsage = normalizeModelUsage(json?.usage, {
    systemPrompt: '图片文字识别',
    userPrompt: '图片输入（base64）',
    content: normalized,
  });
  await recordTokenUsage(normalizedUsage.usage, {
    at: startedAt,
    provider: provider.id,
    model,
    durationMs: Date.now() - startedAt,
    estimatedUsage: normalizedUsage.estimated,
  });
  if (!normalized) throw Object.assign(new Error(`${provider.label} 没有识别出文字`), { status: 502 });
  return { text: normalized, model, provider: `${provider.id}-vision` };
}

function parseJsonLoose(text) {
  if (typeof text !== 'string') throw new Error('模型返回内容不是文本');
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
  return JSON.parse(cleaned);
}

async function requestDeepSeekJson(systemPrompt, userPrompt, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const extra =
        attempt === 0
          ? ''
          : '\n\n【重要】上一次输出无法被 JSON.parse 解析。请只输出一个合法 JSON 对象，不要代码围栏和任何解释。';
      const callMetrics = {};
      const content = await callDeepSeek(systemPrompt, userPrompt + extra, { ...options, metrics: callMetrics });
      const parsed = parseJsonLoose(content);
      // 非枚举属性不会进入保存的历史/响应 JSON；handleGrade 会单独读取并写入 generationMetrics。
      Object.defineProperty(parsed, '__modelMetrics', { value: callMetrics, enumerable: false, configurable: true });
      return parsed;
    } catch (err) {
      lastError = err;
      // API/鉴权/网络错误不需要重试解析。
      if (err.code === 'NO_API_KEY' || err.status === 502 || err.name === 'TimeoutError') throw err;
      console.warn(`[${activeModelProvider().label} JSON 解析] 第 ${attempt + 1} 次失败：`, err.message);
    }
  }
  throw Object.assign(new Error(`${activeModelProvider().label} 返回内容解析失败：${lastError?.message || '未知错误'}`), {
    status: 502,
  });
}

// ---------------------------------------------------------------------------
// 演示模式（未配置 API Key 时，保证界面可完整体验）
// ---------------------------------------------------------------------------
const DEMO_REPLACEMENTS = [
  [/very important/gi, 'of vital importance'],
  [/very useful/gi, 'highly beneficial'],
  [/a lot of/gi, 'numerous'],
  [/more and more/gi, 'an increasing number of'],
  [/I think/gi, 'From my perspective,'],
  [/In my opinion/gi, 'From my perspective,'],
  [/very good/gi, 'excellent'],
  [/get better/gi, 'improve steadily'],
];

function firstSentence(text) {
  const match = String(text).match(/^[\s\S]*?[.!?](?=\s|$)/);
  return match ? match[0] : String(text);
}

function demoPolishParagraph(text, { preserveFirstSentence = false } = {}) {
  let result = String(text);
  const highlights = [];
  const locked = preserveFirstSentence ? firstSentence(result) : '';
  let rest = result.slice(locked.length);
  for (const [regex, replacement] of DEMO_REPLACEMENTS) {
    rest = rest.replace(regex, (...args) => {
      const original = args[0];
      const start = args[args.length - 2];
      const prefix = rest.slice(0, start);
      const sentenceStart = Math.max(prefix.lastIndexOf('.'), prefix.lastIndexOf('!'), prefix.lastIndexOf('?')) + 1;
      const isSentenceStart = /^\s*$/.test(prefix.slice(sentenceStart));
      const value = isSentenceStart ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
      highlights.push(value);
      return value;
    });
  }
  result = locked + rest;
  // 给较短的演示作文补一个自然收束，也便于展示“绿色润色”效果。
  if (result.length < 45 && !/[.!?]\s*$/.test(result)) result += '.';
  return { text: result, highlights: uniqBy(highlights, (x) => x.toLowerCase()) };
}

function extractDemoIssues(text, taskType) {
  const issues = [];
  const patterns = [
    { type: 'error', regex: /\b(people is|there have|I am agree|more better|informations?|advices?|discuss about)\b/i, note: '此处存在主谓一致或搭配错误，注意基础语法。' },
    { type: 'nonstandard', regex: /\b(a lot of|very important|very good|I think|more and more|In my opinion)\b/i, note: '表达偏口语或基础，可替换为更符合高考书面语的说法。' },
    { type: 'good', regex: /\b(not only|as a result|with the development of|play an important role|contribute to|From my perspective|Only by)\b/i, note: '衔接或句式有亮点，继续保持。' },
  ];
  for (const rule of patterns) {
    const match = String(text).match(rule.regex);
    if (match) {
      issues.push({
        text: match[0],
        type: rule.type,
        category: rule.type === 'good' ? 'highlight' : rule.type === 'error' ? 'grammar' : 'chinglish',
        paragraph: 1,
        note: rule.note,
      });
    }
  }
  return issues;
}

function demoScore(essay, taskType, scoreMax) {
  const words = essay.trim().split(/\s+/).filter(Boolean).length;
  const target = taskType === 'sentence' ? 20 : taskType === 'continuation' ? 150 : 100;
  const coverage = Math.min(1, words / target);
  const base = scoreMax * (0.58 + coverage * 0.27);
  const adjusted = Math.round(base * 2) / 2;
  return Math.min(scoreMax, Math.max(1, adjusted));
}

const DEMO_REPLACEMENT_SETS = {
  application: [
    {
      original: 'very important',
      replacement: 'of vital importance',
      scene: '强调重要性 / 建议信主体',
      themes: '校园活动、环保、学习习惯',
      example: 'Regular exercise is of vital importance to both physical and mental health.',
    },
    {
      original: 'a lot of',
      replacement: 'numerous',
      scene: '描述数量 / 列举理由',
      themes: '活动、建议、现象',
      example: 'Numerous students have benefited from the reading program.',
    },
    {
      original: 'I think',
      replacement: 'From my perspective,',
      scene: '发表观点 / 建议信开头',
      themes: '建议、评价、观点',
      example: 'From my perspective, the library should extend its opening hours.',
    },
  ],
  continuation: [
    {
      original: 'very scared',
      replacement: 'rooted to the spot with fear',
      scene: '表现恐惧、僵住',
      themes: '冒险、突发事件、悬疑',
      example: 'He was rooted to the spot with fear as the shadow moved closer.',
    },
    {
      original: 'ran quickly',
      replacement: 'dashed',
      scene: '紧急奔跑 / 动作推进',
      themes: '比赛、救援、追逐',
      example: 'Without a moment’s hesitation, she dashed toward the crying child.',
    },
    {
      original: 'happy',
      replacement: 'a wave of relief washed over me',
      scene: '危机解除 / 情绪转折',
      themes: '亲情、友谊、成长',
      example: 'A wave of relief washed over me when I heard the good news.',
    },
  ],
  sentence: [
    {
      original: 'very important',
      replacement: 'of vital importance',
      scene: '强调重要性',
      themes: '建议、活动、校园',
      example: 'Teamwork is of vital importance to the success of the project.',
    },
    {
      original: 'help',
      replacement: 'lend a helping hand',
      scene: '提出帮助 / 呼吁互助',
      themes: '志愿活动、友谊、社区',
      example: 'We should lend a helping hand to those in need.',
    },
    {
      original: 'good',
      replacement: 'beneficial',
      scene: '评价作用 / 说明好处',
      themes: '阅读、运动、科技',
      example: 'Reading aloud is beneficial to language learning.',
    },
  ],
};

const DEMO_POWER_SENTENCES = {
  application: [
    {
      sentence: 'I would appreciate it if you could reply at your earliest convenience.',
      scene: '邀请信 / 申请信结尾',
      explanation: '用 if 从句委婉提出请求，适合正式书信结尾。',
    },
    {
      sentence: 'It would be a great honor if you could join us at the ceremony.',
      scene: '邀请信主体',
      explanation: '虚拟语气表达礼貌邀请，语气比 please come 更得体。',
    },
    {
      sentence: 'Only by working together can we make a real difference.',
      scene: '倡议书 / 建议信结尾',
      explanation: 'only + 状语置于句首引起部分倒装，突出合作的重要性。',
    },
  ],
  continuation: [
    {
      sentence: 'With my heart pounding against my ribs, I inched forward.',
      scene: '紧张、未知场景',
      explanation: 'with 复合结构描写生理反应，配合动作动词增强画面感。',
    },
    {
      sentence: 'Not until the final whistle blew did the stadium fall silent.',
      scene: '比赛 / 揭晓结果',
      explanation: 'Not until 置于句首使用部分倒装，强调时间节点的突然性。',
    },
    {
      sentence: 'A wave of relief washed over me, as if a heavy stone had been lifted from my chest.',
      scene: '危机解除 / 情绪转折',
      explanation: '比喻 + as if 从句，把抽象情绪转化为可感知的身体感受。',
    },
  ],
  sentence: [
    {
      sentence: 'With my heart pounding against my ribs, I inched toward the door.',
      scene: '紧张动作描写',
      explanation: 'with 复合结构作伴随状语，让动作与情绪同时呈现。',
    },
    {
      sentence: 'Not until I heard the news did I realize how much it meant to me.',
      scene: '强调醒悟 / 转折',
      explanation: 'Not until 引起的部分倒装，适合强调某个瞬间的领悟。',
    },
    {
      sentence: 'Seeing the look on her face, I knew exactly what to do.',
      scene: '动作与心理衔接',
      explanation: '现在分词作状语，句子更紧凑，逻辑关系更清楚。',
    },
  ],
};

function demoExtras({ taskType, mode, score, scoreMax }) {
  const kind =
    taskType === 'sentence'
      ? 'sentence'
      : taskType === 'continuation' || (taskType === 'paragraph' && mode === 'continuation')
        ? 'continuation'
        : 'application';
  const breakdown = normalizeScoreBreakdown([], score, scoreMax, taskType, mode).map((item) => ({
    ...item,
    comment:
      item.score >= item.max
        ? `本项表现稳定，继续保持。`
        : `本项还有提升空间，优先修正最明显的一处问题。`,
  }));
  const gap = Math.max(0, scoreMax - score).toFixed(1).replace(/\.0$/, '');
  return {
    scoreBreakdown: breakdown,
    deductionReview: `演示模式只按篇幅和少量常见表达估算分数。当前约扣 ${gap} 分，主要来自内容展开和语言细节；配置真实 API Key 后会给出逐项扣分依据。`,
    replacements: DEMO_REPLACEMENT_SETS[kind],
    powerSentences: DEMO_POWER_SENTENCES[kind],
    advice:
      kind === 'continuation'
        ? '先把每个动作写具体，再考虑高级词汇：让人物“做什么”比直接说“很紧张”更有画面感。'
        : kind === 'sentence'
          ? '先保证句子主干和搭配准确，再给句子增加一处地道表达。'
          : '优先把题目要点逐条落实，再用一处具体细节替代空泛的套话。',
  };
}

function buildDemoGrade({ taskType, mode, prompt, paragraphs, scoreMax }) {
  const texts = paragraphs.length ? paragraphs : [''];
  const essay = texts.join('\n\n');
  const issues = [];
  texts.forEach((text, index) => {
    extractDemoIssues(text, taskType).forEach((issue) => {
      if (text.toLowerCase().includes(issue.text.toLowerCase())) {
        issues.push({ ...issue, paragraph: index + 1 });
      }
    });
  });
  const preserveFirstSentence = taskType === 'continuation';
  const polishedParagraphs = texts.map((text) => demoPolishParagraph(text, { preserveFirstSentence }));
  const score = demoScore(essay, taskType, scoreMax);
  const diagnosis = [];
  if (taskType === 'continuation') {
    diagnosis.push(
      { title: '情节衔接', detail: '续写要紧扣前文人物与冲突，第一段结尾自然过渡到第二段。再次练习时，先用一句话写出两段各自的核心事件。' },
      { title: '细节描写', detail: '尝试加入动作链、心理活动和环境细节，避免只叙述“发生了什么”。可从感官（看到、听到、触到）入手。' },
      { title: '语言表达', detail: '注意时态一致和句间衔接；把基础动词替换为更准确的表达，并控制长句比例。' },
      { title: '结构主题', detail: '每段都要有推进，结尾不必强行升华；让人物通过行动体现变化会更自然。' },
    );
  } else if (taskType === 'paragraph' && mode === 'continuation') {
    diagnosis.push(
      { title: '情节聚焦', detail: '这一段只承担一个情节功能：推进冲突、制造转折或完成和解。先明确本段的核心事件，再展开细节。' },
      { title: '细节描写', detail: '用动作链、心理活动和一处环境描写支撑情绪变化，避免连续使用“he said / she felt”类空泛表达。' },
      { title: '语言表达', detail: '注意时态一致；把基础动词换成更准确的词，并在段内安排 1–2 处高级句式，不需要每句都复杂。' },
      { title: '段落衔接', detail: '段首自然承接前文，段尾为后续发展留出空间；检查代词指代是否清楚。' },
    );
  } else if (taskType === 'sentence') {
    diagnosis.push(
      { title: '要点覆盖', detail: '先圈出场景中的时间、人物、动作和目的，确认句子没有遗漏关键信息。' },
      { title: '语法准确', detail: '检查主谓一致、时态和单复数。写完后用“主语＋谓语＋宾语”快速核对句子主干。' },
      { title: '用词升级', detail: '把 good、very 等基础词替换为更具体的词，但先保证搭配自然，再追求高级。' },
    );
  } else {
    diagnosis.push(
      { title: '内容要点', detail: '对照题目逐项圈出要点，确保每个要点都有明确展开，不遗漏写作目的和必要信息。' },
      { title: '语言表达', detail: '优先消除语法硬错误，再用非谓语、定语从句或倒装等句式制造亮点，每段 1–2 处即可。' },
      { title: '篇章结构', detail: '开头点明写作目的，主体按逻辑分层，结尾表达期待或祝愿。衔接词不要堆砌。' },
      { title: '格式细节', detail: '检查称呼、落款、日期和语体是否符合文体；书写时注意大小写和标点。' },
    );
  }
  const extras = demoExtras({ taskType, mode, score, scoreMax });
  return {
    score,
    scoreMax,
    scoreComment: '演示模式：已根据篇幅与常见表达给出示例反馈。配置 DeepSeek API Key 后可获得真实 AI 精细批改。',
    ...extras,
    issues,
    polished: { paragraphs: polishedParagraphs },
    diagnosis,
    demo: true,
    demoNotice: '当前未配置 DeepSeek API Key，以下为离线演示批改。请到「设置」填写 Key 后重新提交，即可获得真实评分与逐句诊断。',
  };
}

const DEMO_SCENARIOS = {
  sentence: {
    application: [
      {
        title: '邀请外教参加社团活动',
        scenario:
          '学校英语社团将于本周五下午3点在学校礼堂举办“中国传统文化体验日”，活动包括书法体验和剪纸展示，你想邀请外教 Mr. Smith 参加。',
        instruction:
          '请用一句英文向 Mr. Smith 发出邀请，必须说明：1. 活动在周五下午3点；2. 活动地点是学校礼堂；3. 活动内容包括书法和剪纸。',
        requirements: ['说明活动时间是周五下午3点', '说明地点在学校礼堂', '说明活动有书法和剪纸体验'],
        hints: ['extend a sincere invitation to', 'be scheduled to take place'],
        wordLimit: '一句话，约 15–30 词',
      },
      {
        title: '建议图书馆延长开放时间',
        scenario:
          '期末考试临近，图书馆目前晚上9点闭馆，很多同学希望周五至周日延长到晚上10点半。你是学生会主席，需要向图书馆馆长提出建议。',
        instruction:
          '请用一句英文礼貌建议图书馆周五至周日延长开放到晚上10点半，并说明理由：同学们需要更多时间复习。',
        requirements: ['建议周五至周日延长到10点半', '说明理由是同学需要更多复习时间'],
        hints: ['I would like to suggest that', 'at one’s earliest convenience'],
        wordLimit: '一句话，约 15–30 词',
      },
      {
        title: '向交换生推荐机器人社团',
        scenario:
          '你是学校机器人社团成员。社团正在招新，能为成员提供3D打印指导，而这是你的爱好；你想向交换生 Chris 推荐这个社团。',
        instruction:
          '请用一句英文向 Chris 推荐机器人社团，必须说明：1. 社团提供3D打印指导；2. 这是你的爱好；3. 欢迎他加入。',
        requirements: ['说明社团提供3D打印指导', '说明这是你的爱好', '欢迎Chris加入'],
        hints: ['provide guidance in 3D printing', 'be passionate about', 'sign up for'],
        wordLimit: '一句话，约 15–30 词',
      },
    ],
    continuation: [
      {
        title: '雨夜归途',
        scenario: '暴雨突至，你独自走在回家的路上，发现一位老人站在公交站台旁，神情焦急。',
        instruction: '请用一句英文描写你注意到老人时的动作或心理。',
        requirements: ['包含动作或心理描写', '体现紧张或关切的情绪'],
        hints: ['catch sight of', 'a wave of anxiety washed over me'],
        wordLimit: '一句话，约 15–30 词',
      },
      {
        title: '赛场最后一球',
        scenario: '篮球比赛只剩最后十秒，你们队落后一分，球传到了你手中。',
        instruction: '请用一句英文描写你接球瞬间的动作与内心。',
        requirements: ['动作连贯', '有紧张感'],
        hints: ['with my heart pounding', 'without a moment’s hesitation'],
        wordLimit: '一句话，约 15–30 词',
      },
    ],
  },
  paragraph: {
    application: [
      {
        title: '建议信的理由段',
        scenario: '你的英国朋友 Chris 计划来中国学习一年中文，写信向你咨询住宿选择。请写一个主体段落，说明你建议他住在寄宿家庭的两个理由。',
        instruction: '请写一个建议信主体段落，说明寄宿家庭的优势。',
        requirements: ['提出建议', '给出两个理由', '用恰当的衔接词'],
        hints: ['a host family', 'immerse oneself in', 'first and foremost'],
        wordLimit: '60–80 词',
      },
    ],
    continuation: [
      {
        title: '篝火旁的和解',
        scenario: '篝火晚会上，你最好的朋友因为一场误会一直沉默不语。你决定主动走过去，把手中的热可可递给他。',
        instruction: '请写一个续写段落，描写你主动和解的过程以及两人的心理变化。',
        requirements: ['动作与对话', '心理变化', '环境烘托'],
        hints: ['hesitate for a moment', 'break the silence', 'the crackling fire'],
        wordLimit: '80–100 词',
      },
    ],
  },
};

function buildDemoGeneration({ practiceType, mode, avoid }) {
  const pool = DEMO_SCENARIOS[practiceType]?.[mode] || DEMO_SCENARIOS.sentence.application;
  let selected = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1 && avoid && selected.title === avoid) {
    selected = pool[(pool.indexOf(selected) + 1) % pool.length];
  }
  return {
    ...selected,
    demo: true,
    demoNotice: '未配置 API Key，当前使用内置题库演示。配置后可由 DeepSeek 动态出题。',
  };
}

// ---------------------------------------------------------------------------
// 批改与出题
// ---------------------------------------------------------------------------
function normalizeIssues(rawIssues) {
  if (!Array.isArray(rawIssues)) return [];
  const typeMap = {
    error: 'error',
    grammar: 'error',
    spelling: 'error',
    good: 'good',
    highlight: 'good',
    praise: 'good',
    nonstandard: 'nonstandard',
    informal: 'nonstandard',
    chinglish: 'nonstandard',
    warning: 'nonstandard',
  };
  return rawIssues
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .map((item, index) => {
      const type = typeMap[String(item.type || '').toLowerCase()] || 'error';
      return {
        text: item.text.trim().slice(0, 500),
        type,
        category: pickString(item.category, item.tag, '').slice(0, 30),
        paragraph: Number.isInteger(item.paragraph) && item.paragraph > 0 ? item.paragraph : 1,
        note: pickString(item.note, item.comment, item.explanation, index === 0 ? '注意此处表达。' : ''),
        // 结构化的“可直接替换 issues.text 的安全改法”。旧历史记录没有这个字段也能正常读取。
        suggestion: pickString(item.suggestion, item.suggestedFix, item.fix, '').slice(0, 500),
      };
    })
    .slice(0, 30);
}

function normalizePolished(raw, expectedParagraphs, title = '') {
  const paragraphs = [];
  const pushParagraph = (text, highlights) => {
    if (typeof text === 'string' && text.trim()) {
      paragraphs.push({
        text: text.trim(),
        highlights: Array.isArray(highlights)
          ? highlights.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 20)
          : [],
      });
    }
  };

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (Array.isArray(raw.paragraphs)) {
      raw.paragraphs.forEach((item) => {
        if (typeof item === 'string') pushParagraph(item, []);
        else pushParagraph(item?.text, item?.highlights);
      });
    } else {
      pushParagraph(raw.text, raw.highlights);
    }
  } else if (Array.isArray(raw)) {
    raw.forEach((item) => {
      if (typeof item === 'string') pushParagraph(item, []);
      else pushParagraph(item?.text, item?.highlights);
    });
  } else if (typeof raw === 'string') {
    pushParagraph(raw, []);
  }

  if (!paragraphs.length) {
    paragraphs.push({ text: '', highlights: [] });
  }
  if (title && paragraphs[0]?.text) {
    const titleLower = String(title).trim().toLowerCase();
    const firstText = String(paragraphs[0].text || '').trim();
    if (firstText.toLowerCase() === titleLower && paragraphs.length > 1) {
      // 模型把标题单独作为一段返回：合并到正文第一段，避免占用三段正文的名额。
      paragraphs.shift();
      paragraphs[0].text = `${title}\n${paragraphs[0].text}`;
    } else if (!firstText.toLowerCase().startsWith(titleLower)) {
      paragraphs[0].text = `${title}\n${paragraphs[0].text}`;
    }
  }
  // 不再复制段落来“补足结构”：润色内容必须来自模型真实输出，
  // 避免把同一段重复两遍或凭空生成空段误导学生。
  return { paragraphs: paragraphs.slice(0, expectedParagraphs) };
}

function normalizeDiagnosis(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, index) => {
      if (typeof item === 'string') return { title: `要点 ${index + 1}`, detail: item.trim() };
      if (!item || typeof item !== 'object') return null;
      const title = pickString(item.title, item.name, item.point, `要点 ${index + 1}`);
      const detail = pickString(item.detail, item.content, item.comment, item.description);
      return detail ? { title, detail } : null;
    })
    .filter(Boolean)
    .slice(0, 8);
}

/** 分项评分：内容、语言、结构/格式等。 */
function normalizeScoreBreakdown(raw, score, scoreMax, taskType, mode) {
  const defaults =
    taskType === 'continuation' ||
    (taskType === 'paragraph' && mode === 'continuation') ||
    (taskType === 'sentence' && mode === 'continuation')
        ? [
            ['内容', 10],
            ['语言', 10],
            ['结构', 5],
          ]
        : [
            ['内容要点', 5],
            ['语言准确', 5],
            ['格式与得体', 5],
          ];
  const source = Array.isArray(raw) ? raw : [];
  const rows = source
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const name = pickString(item.name, item.title, defaults[index]?.[0] || `维度 ${index + 1}`);
      const max = clamp(item.max, 0, scoreMax * 2, defaults[index]?.[1] || 5);
      const score = clamp(item.score, 0, max, 0);
      const comment = pickString(item.comment, item.detail, item.reason, '');
      return { name, score, max, comment };
    })
    .filter(Boolean)
    .slice(0, 5);
  if (rows.length) return rows;
  // 模型漏给分项时，按默认维度分配学生实际得分，保证界面仍可阅读。
  const totalWeight = defaults.reduce((sum, item) => sum + item[1], 0);
  let remaining = clamp(score, 0, scoreMax, 0);
  const targetTotal = remaining;
  return defaults.map(([name, max], index) => {
    const value =
      index === defaults.length - 1
        ? Math.max(0, Math.min(max, remaining))
        : Math.min(max, Math.round((targetTotal * max) / totalWeight * 2) / 2);
    remaining -= value;
    return { name, score: Math.max(0, value), max, comment: '' };
  });
}

/** 档位复核调整总分后，把分项分数同步到新的总分（0.5 分步进）。 */
function alignScoreBreakdown(rows, targetScore) {
  const target = Math.max(0, Number(targetScore) || 0);
  const result = (Array.isArray(rows) ? rows : []).map((row) => ({ ...row }));
  if (!result.length) return result;
  const sum = () => result.reduce((total, row) => total + (Number(row.score) || 0), 0);
  let diff = target - sum();
  let guard = 0;
  while (Math.abs(diff) > 0.001 && guard < 30) {
    const candidates = result.filter((row) => (diff > 0 ? row.score < row.max : row.score > 0));
    if (!candidates.length) break;
    const row =
      diff < 0
        ? candidates.find((item) => /语言/.test(String(item.name || ''))) || candidates[candidates.length - 1]
        : candidates[candidates.length - 1];
    const step =
      diff > 0
        ? Math.min(0.5, row.max - row.score, diff)
        : Math.max(-0.5, -row.score, diff);
    row.score = Math.round((Number(row.score) + step) * 2) / 2;
    diff = target - sum();
    guard += 1;
  }
  return result;
}

/** 高分替换词。 */
function normalizeReplacements(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const original = pickString(item.original, item.from, item.word);
      const replacement = pickString(item.replacement, item.to, item.upgrade);
      if (!original || !replacement) return null;
      return {
        original,
        replacement,
        scene: pickString(item.scene, item.usage, item.适用场景),
        themes: pickString(item.themes, item.theme, item.主题),
        example: pickString(item.example, item.sentence, item.例句),
      };
    })
    .filter(Boolean)
    .slice(0, 3);
}

/** 万能功能句 / 万能句式。 */
function normalizePowerSentences(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const sentence = pickString(item.sentence, item.text, item.quote);
      if (!sentence) return null;
      return {
        sentence,
        scene: pickString(item.scene, item.usage, item.适用场景),
        explanation: pickString(item.explanation, item.note, item.说明),
      };
    })
    .filter(Boolean)
    .slice(0, 4);
}

function normalizeAdvice(raw) {
  if (Array.isArray(raw)) return raw.map((item) => cleanText(item, 120)).filter(Boolean).join('；');
  return cleanText(typeof raw === 'string' ? raw : '', 200);
}

function normalizeDeductionReview(raw) {
  if (Array.isArray(raw)) return raw.map((item) => cleanText(item, 300)).filter(Boolean).join(' ');
  return cleanText(typeof raw === 'string' ? raw : '', 1200);
}

/** 服务端复核改动总分后，把文字里的旧分数同步改掉，避免“评语写 13.5、总分写 14”。 */
function replaceScoreReferences(text, rawScore, finalScore, scoreMax) {
  const value = String(text || '');
  if (!value || Math.abs(Number(rawScore) - Number(finalScore)) < 1e-9) return value;
  const escape = (input) => String(input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const oldText = String(rawScore);
  const newText = String(finalScore);
  const oldPattern = `${escape(oldText)}(?:\\.0)?`;
  return value
    .replace(new RegExp(`(本次得分\\s*[：:]\\s*)${oldPattern}(\\s*[/／]\\s*(?:\\d+(?:\\.\\d+)?|满分))`, 'g'), `$1${newText}$2`)
    .replace(new RegExp(`${oldPattern}(\\s*[/／]\\s*(?:${escape(scoreMax)}|满分))`, 'g'), `${newText}$1`)
    .replace(new RegExp(`${oldPattern}\\s*分`, 'g'), `${newText} 分`)
    .replace(new RegExp(`→\\s*${oldPattern}`, 'g'), `→ ${newText}`);
}

function compactReviewText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim()
    .toLowerCase();
}

function englishEvidenceInReview(text) {
  const result = new Set();
  for (const match of String(text || '').matchAll(/[“"`]([^”"`]{2,240})[”"`]/g)) {
    const quote = match[1].trim();
    if (/[A-Za-z]{2}/.test(quote)) result.add(quote);
  }
  // 中文评语里也常直接用 'When the ring sounds' 这类单引号，或把例词直接写在括号里。
  for (const match of String(text || '').matchAll(/(?<![A-Za-z])'([^'\n]{2,240})'(?![A-Za-z])/g)) {
    const quote = match[1].trim();
    if (/[A-Za-z]{2}/.test(quote)) result.add(quote);
  }
  for (const match of String(text || '').matchAll(/[A-Za-z][A-Za-z0-9'’\-]*(?:[ \t\/]+[A-Za-z][A-Za-z0-9'’\-]*)+/g)) {
    result.add(match[0]);
  }
  for (const match of String(text || '').matchAll(/[A-Za-z]{4,}/g)) result.add(match[0]);
  return [...result];
}

/** 按句末标点切分评语，但不切开引号内的英文例句（如 “Come and exercise! Everybody!”）。 */
function splitReviewSentences(text) {
  const result = [];
  let buffer = '';
  let closingQuote = '';
  for (const char of String(text || '')) {
    if (!closingQuote) {
      if (char === '“') closingQuote = '”';
      else if (char === '‘') closingQuote = '’';
      else if (char === '"' || char === '`') closingQuote = char;
    } else if (char === closingQuote) {
      closingQuote = '';
    }
    buffer += char;
    if (!closingQuote && /[。！？!?；;\n]/.test(char)) {
      const piece = buffer.trim();
      if (piece) result.push(piece);
      buffer = '';
    }
  }
  const tail = buffer.trim();
  if (tail) result.push(tail);
  return result;
}

/**
 * 定向修订时，模型偶尔一边遵守“已修正处不再标问题”，一边仍在诊断/复盘里批评同一处。
 * 以最终真正保留的 error/nonstandard 为依据，去掉那些引用已认可/已修正词句的评语句子。
 */
function sanitizeRegradeReview(result, protectedPhrases = []) {
  const problems = (result.issues || []).filter(
    (item) => item && (item.type === 'error' || item.type === 'nonstandard'),
  );
  const negativeTexts = problems.map((item) => compactReviewText(item.text)).filter(Boolean);
  const protectedTexts = protectedPhrases
    .map(compactReviewText)
    .filter((text) => text.length >= 8 && text.split(' ').filter(Boolean).length >= 2);

  const sentenceShouldGo = (sentence) => {
    const normalized = compactReviewText(sentence);
    if (protectedTexts.some((text) => normalized.includes(text))) return true;
    const quotes = englishEvidenceInReview(sentence);
    return quotes.some((quote) => {
      const needle = compactReviewText(quote);
      if (needle.length < 3) return false;
      if (protectedTexts.some((text) => text.includes(needle) || needle.includes(text))) return true;
      // 引用的英文片段既不是最终保留的问题标注的一部分、也不包含它：视为已撤销/无依据的批评。
      return !negativeTexts.some((text) => text.includes(needle) || needle.includes(text));
    });
  };
  const cleanText = (text) => {
    if (!text) return '';
    const pieces = splitReviewSentences(text);
    return pieces.filter((piece) => !sentenceShouldGo(piece)).join('').trim();
  };

  result.diagnosis = (result.diagnosis || [])
    .map((item) => ({ ...item, detail: cleanText(item.detail) }))
    .filter((item) => Boolean(item.detail));
  result.deductionReview = cleanText(result.deductionReview);
  result.scoreComment = cleanText(result.scoreComment);
  result.advice = cleanText(result.advice);
  result.scoreBreakdown = (result.scoreBreakdown || []).map((row) => ({
    ...row,
    comment: cleanText(row.comment),
  }));

  if (!result.deductionReview) {
    result.deductionReview = `本次得分：${result.score} / ${result.scoreMax}。已按上轮标注完成定向修订，修改处已按当前文本重新核对。`;
  }
  if (!result.advice) {
    const first = problems[0];
    result.advice = first
      ? `优先处理标注中的“${first.text}”：${String(first.note || '').slice(0, 60)}`
      : '本次已认可上轮修订，继续保持当前表达并积累亮点句式。';
  }
  if (!result.scoreComment) {
    result.scoreComment = `本次得分 ${result.score} / ${result.scoreMax}，已按当前文本完成复核。`;
  }
  return result;
}

function resolveGradeTask(taskType, mode) {
  const gradePrompts = config.prompts.grade || {};
  let base;
  if (taskType === 'sentence') base = gradePrompts.sentence;
  else if (taskType === 'paragraph') base = mode === 'continuation' ? gradePrompts.continuation : gradePrompts.application;
  else if (taskType === 'continuation') base = gradePrompts.continuation;
  else base = gradePrompts.application;

  if (!base) throw Object.assign(new Error('配置文件中缺少对应题型的批改提示词'), { status: 500 });
  let extraFocus = '';
  if (taskType === 'paragraph') {
    const paragraph = gradePrompts.paragraph || {};
    base = {
      ...base,
      focus: [base.focus, paragraph.focus].filter(Boolean).join('\n\n'),
      polish: paragraph.polish || base.polish,
      diagnosis: paragraph.diagnosis || base.diagnosis,
      deductionReview: paragraph.deductionReview || base.deductionReview,
      replacements: paragraph.replacements || base.replacements,
      powerSentences: paragraph.powerSentences || base.powerSentences,
      advice: paragraph.advice || base.advice,
    };
    extraFocus = paragraph.prompt || '';
  }
  return {
    base,
    extraFocus,
    scoreMax:
      taskType === 'sentence'
        ? mode === 'continuation'
          ? 25
          : 15
        : Number(base.scoreMax) || 15,
  };
}

const TITLE_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'on',
  'in',
  'to',
  'for',
  'and',
  'or',
  'but',
  'with',
  'at',
  'by',
  'from',
  'as',
  'is',
  'are',
  'be',
  'my',
  'our',
  'your',
  'their',
  'his',
  'her',
  'its',
  'this',
  'that',
  'these',
  'those',
  'some',
  'any',
  'no',
  'not',
  'up',
  'out',
  'about',
]);

/**
 * 判断应用文第一行是否像学生自拟标题：
 * 短句/词语、实词首字母大写；或标题后紧跟 Dear/Hi/Hello 等称呼。
 */
function isLikelyApplicationTitle(line, nextLine = '') {
  const text = String(line || '').trim();
  if (!text || text.length > 90) return false;
  if (!/[A-Za-z]/.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 12) return false;
  if (/^(?:dear|hi|hello|to|mr|mrs|ms|miss|sir|madam|yours|sincerely|regards|best wishes)\b/i.test(text)) {
    return false;
  }
  if (/\b(?:yours|sincerely|regards|best wishes|looking forward to)\b/i.test(text)) return false;
  if (/[。！？；]/.test(text)) return false;
  const nextIsSalutation = /^(?:dear|hi|hello|to\s+(?:mr|mrs|ms|miss|sir|madam|[A-Z][a-z]+))\b/i.test(
    String(nextLine || '').trim(),
  );
  if (/[.!]$/.test(text) && !nextIsSalutation) return false;
  if (/^[-–—•*#\d]+\s*/.test(text)) return false;
  // 紧接称呼语时，短小的第一行基本可以确定是标题（即使大小写不规范，也不评价标题本身）。
  if (nextIsSalutation) return true;
  const content = words
    .map((word) => word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
    .filter(Boolean)
    .filter((word) => !TITLE_STOP_WORDS.has(word.toLowerCase()));
  if (!content.length) return false;
  const capitalized = content.filter((word) => /^[A-Z]/.test(word));
  const allCaps = content.length >= 2 && content.every((word) => word === word.toUpperCase() && /[A-Z]/.test(word));
  const ratio = capitalized.length / content.length;
  const titleCase =
    allCaps ||
    (capitalized.length >= 2 && ratio >= 0.6) ||
    (content.length === 1 && capitalized.length === 1);
  if (!titleCase) return false;
  return /^[A-Z]/.test(text) || allCaps;
}

/** 把应用文拆成“第一行标题 + 标题后的正文”；标题只用于展示/润色保留，不参与评分。 */
function splitApplicationTitle(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const withoutLeadingBlank = raw.replace(/^\s*\n+/, '');
  const lines = withoutLeadingBlank.split('\n');
  const first = (lines[0] || '').trim();
  const nextLine = lines.slice(1).find((line) => line.trim()) || '';
  if (!first || !isLikelyApplicationTitle(first, nextLine)) {
    return { title: '', body: raw.trim() };
  }
  const body = lines.slice(1).join('\n').trim();
  return { title: first, body };
}

function stripTitleIssues(issues, title, body) {
  if (!title) return issues;
  const titleLower = title.toLowerCase();
  const bodyLower = String(body || '').toLowerCase();
  return (Array.isArray(issues) ? issues : []).filter((item) => {
    const text = String(item?.text || '').trim().toLowerCase();
    if (!text) return false;
    // 只出现在标题里、正文中找不到的标注，直接剔除；正文里也出现的仍保留。
    return !(titleLower.includes(text) && !bodyLower.includes(text));
  });
}

function stripTitleReplacements(replacements, title, body) {
  if (!title) return replacements;
  const titleLower = title.toLowerCase();
  const bodyLower = String(body || '').toLowerCase();
  return (Array.isArray(replacements) ? replacements : []).filter((item) => {
    const original = String(item?.original || '').trim().toLowerCase();
    if (!original) return false;
    return !(titleLower.includes(original) && !bodyLower.includes(original));
  });
}

function buildGradingMessages({
  taskType,
  mode,
  prompt,
  paragraphs,
  applicationTitle = '',
  scoreMax,
  base,
  extraFocus,
  expectedParagraphs,
  previousContext = '',
}) {
  const common = config.prompts.common || '';
  const stability = config.prompts.gradingStability || '';
  const system = [common, stability, base.focus, extraFocus].filter(Boolean).join('\n\n');
  const isContinuation = taskType === 'continuation';
  const isApplication = taskType === 'application';
  const paragraphBlock = paragraphs
    .map((text, index) => {
      const note = isContinuation
        ? '（本段首句为题目所给衔接句，不属于学生写作内容；只批改首句之后的正文，并在润色时原样保留首句）'
        : '';
      return `【第 ${index + 1} 段】${note}\n${text}`;
    })
    .join('\n\n');
  const modeLabel = mode === 'continuation' ? '读后续写' : '应用文';
  const taskLabel =
    taskType === 'sentence'
      ? '单句练习'
      : taskType === 'paragraph'
        ? `分段练习（${modeLabel}）`
        : base.label || modeLabel;

  const section = (title, content) => (content ? [`—— ${title} ——`, content] : []);

  const user = [
    `【本次题型】${taskLabel}`,
    `【满分】${scoreMax} 分`,
    `【题目 / 场景】\n${prompt || '（本次为单句/分段自由练习，无额外题目）'}`,
    applicationTitle
      ? `【学生自拟标题（第一行；不参与评分、不标注、不评价；polished 原样保留）】\n${applicationTitle}`
      : '',
    applicationTitle
      ? `【学生正文（标题之后的内容，只批改这部分）】\n${paragraphBlock}`
      : `【学生原文】\n${paragraphBlock}`,
    previousContext || '',
    isContinuation
      ? '【读后续写特别说明】学生两段的第一句是题目所给的衔接句，只用于理解情节，不参与评分、不得修改、不得标记问题；只批改衔接句之后的学生正文。'
      : '',
    isApplication
      ? applicationTitle
        ? '【应用文特别说明】学生自拟标题（第一行）不属于正文：不参与评分、不计入内容要点、不标注 error/nonstandard/good、不在诊断/扣分复盘/一句话建议中评价标题的措辞、拼写、大小写或格式；标题不因任何问题扣分。只批改标题之后的正文。polished 第一段开头必须原样保留该标题并换行，再写润色后的正文，不得改写标题。如果题目另给首句，该首句不参与评分，但需检查正文与其衔接是否自然。'
        : '【应用文特别说明】如果题目已给首句，该首句不参与评分，但需检查正文与其衔接是否自然。'
      : '',
    '',
    '请按下面的分块要求完成批改，并最终合并为一个 JSON 对象返回；只对真实问题扣分，不要为了显得严格而挑毛病。',
    ...section('评分', base.score),
    ...section('原文标注', base.markup),
    ...section('满分润色', base.polish),
    ...section('要点诊断', base.diagnosis),
    ...section('扣分复盘', base.deductionReview),
    ...section('高分替换词', base.replacements),
    ...section('万能功能句 / 万能句式', base.powerSentences),
    ...section('一句话建议', base.advice),
    '',
    '【输出 JSON 结构】',
    config.outputSchema?.grade || '',
    '',
    `【硬性约束】
1. scoreMax 必须为 ${scoreMax}，score 不得超出 0–${scoreMax}；scoreBreakdown 的分项分数之和应与 score 一致。
2. issues 中每条的 text 必须逐字出现在学生原文对应段落中；不得引用题目、衔接句、学生自拟标题或润色文中的句子。
3. polished.paragraphs 必须包含 ${expectedParagraphs} 段；${isContinuation ? '每段开头的题目所给衔接句必须原样保留，只润色衔接句之后的正文。' : isApplication ? '应用文按开头段、主体段、结尾段三段式组织。' : '练习只返回 1 段。'}${applicationTitle ? ' 若学生有自拟标题，第一段开头必须原样保留该标题并换行再写正文；标题不计入段落数，也不得修改。' : ''}
4. replacements 为 0–3 项：没有真正值得升级的表达就留空，不要硬凑，也不要把正确、自然的表达当作问题；powerSentences 通常 3 项；advice 必须是一句具体中文建议，若已接近满分则指出锦上添花的点。
5. 只批改学生自己写的内容。读后续写的给定衔接句不得作为学生错误，也不得出现在 issues 中；应用文的学生自拟标题同样不得作为评分/标注/评价对象，不得出现在 issues 中。
6. 每个 error / nonstandard 都要给出 suggestion：能直接替换 issues.text、放回原句后整句自然成立的完整英文改法；没有把握时不要新增这条问题标注。good 的 suggestion 为空字符串。
7. 不要输出 JSON 之外的任何文字。`,
  ].join('\n');

  return { system, user };
}

/**
 * 只接收浏览器带回来的上轮结果摘要，用于重批一致性对照。
 * 不接收、也不信任上轮的完整报告或其他任意字段。
 */
function normalizePreviousGrade(raw, { taskType, mode, scoreMax }) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.taskType && raw.taskType !== taskType) return null;
  if (raw.mode && raw.mode !== mode) return null;
  const previousMax = Number(raw.scoreMax);
  if (Number.isFinite(previousMax) && Math.abs(previousMax - scoreMax) > 0.001) return null;
  const score = Number(raw.score);
  if (!Number.isFinite(score) || score < 0 || score > scoreMax) return null;

  let paragraphs = Array.isArray(raw.paragraphs)
    ? raw.paragraphs.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 4)
    : [];
  if (!paragraphs.length) return null;
  paragraphs = paragraphs.map((item) => item.slice(0, 12000));
  let issues = normalizeIssues(raw.issues);

  if (taskType === 'application') {
    let title = '';
    if (paragraphs.length > 1 && isLikelyApplicationTitle(paragraphs[0], paragraphs[1])) {
      title = paragraphs[0].trim();
      paragraphs = paragraphs.slice(1);
    } else {
      const split = splitApplicationTitle(paragraphs[0] || '');
      if (split.title) {
        title = split.title;
        paragraphs = [split.body, ...paragraphs.slice(1)].filter(Boolean);
      }
    }
    if (title) issues = stripTitleIssues(issues, title, paragraphs.join('\n'));
  }
  issues = alignIssuesToSource(issues, paragraphs, taskType);
  return { score, scoreMax, taskType, mode, paragraphs, issues };
}

async function handleGrade(body) {
  const taskType = ['application', 'continuation', 'sentence', 'paragraph'].includes(body.taskType)
    ? body.taskType
    : 'application';
  const mode = body.mode === 'continuation' ? 'continuation' : 'application';

  let paragraphs = Array.isArray(body.paragraphs)
    ? body.paragraphs.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (!paragraphs.length && typeof body.essay === 'string') {
    paragraphs = body.essay
      .split(/\n\s*\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (taskType === 'continuation' && paragraphs.length === 1) {
    // 用户只用了一个段落：按句号尽量均分，保证仍然输出两段批改结果。
    const text = paragraphs[0];
    const sentences = text.match(/[^.!?]+[.!?]+["']?/g) || [text];
    const half = Math.ceil(sentences.length / 2);
    paragraphs = [sentences.slice(0, half).join(' ').trim(), sentences.slice(half).join(' ').trim()].filter(Boolean);
  }
  if (taskType === 'continuation') paragraphs = paragraphs.slice(0, 2);

  let prompt = String(body.prompt || body.question || '').trim().slice(0, 6000);
  let applicationTitle = '';
  let gradingParagraphs = paragraphs;
  if (taskType === 'application') {
    if (paragraphs.length > 1 && isLikelyApplicationTitle(paragraphs[0], paragraphs[1])) {
      applicationTitle = paragraphs[0].trim();
      gradingParagraphs = paragraphs.slice(1);
    } else {
      const split = splitApplicationTitle(paragraphs[0] || '');
      if (split.title) {
        applicationTitle = split.title;
        gradingParagraphs = [split.body, ...paragraphs.slice(1)].filter(Boolean);
      }
    }
  }
  const essay = gradingParagraphs.join('\n\n').slice(0, 12000);
  if (essay.length < 2) {
    throw Object.assign(
      new Error(
        applicationTitle
          ? '已识别到标题，但标题不参与评分、不评价；请补充标题后的正文再提交批改'
          : '请先输入或上传要批改的作文',
      ),
      { status: 400 },
    );
  }
  if (prompt.length > 6000) throw Object.assign(new Error('题目内容过长'), { status: 400 });

  const { base, extraFocus, scoreMax } = resolveGradeTask(taskType, mode);
  if (taskType === 'application' || taskType === 'continuation') {
    const source = await completeSourcePrompt(prompt, taskType);
    if (source.completed) prompt = source.prompt;
  }
  // 应用文范文为三段式；读后续写两段；单句/分段练习只返回一段。
  const expectedParagraphs =
    taskType === 'application' ? 3 : taskType === 'continuation' ? 2 : 1;

  if (!apiKeyConfigured()) {
    const demo = buildDemoGrade({ taskType, mode, prompt, paragraphs: gradingParagraphs, scoreMax });
    if (applicationTitle && demo.polished) {
      demo.polished = normalizePolished(demo.polished, expectedParagraphs, applicationTitle);
    }
    return { ...demo, prompt };
  }

  const baseMessages = buildGradingMessages({
    taskType,
    mode,
    prompt,
    paragraphs: gradingParagraphs,
    applicationTitle,
    scoreMax,
    base,
    extraFocus,
    expectedParagraphs,
  });
  // 完全相同的题目 / 文本 / 提示词直接复用同一份报告，避免模型采样造成同文不同分。
  const cacheKey = gradeRequestCacheKey(baseMessages.system, baseMessages.user);
  const cachedResult = readGradeResultCache(cacheKey);
  if (cachedResult) {
    cachedResult.stabilityInfo = { ...(cachedResult.stabilityInfo || {}), cacheHit: true };
    return cachedResult;
  }

  const previous = normalizePreviousGrade(body.previousGrade, { taskType, mode, scoreMax });
  const revision = previous
    ? analyzeRevision({
        previousParagraphs: previous.paragraphs,
        currentParagraphs: gradingParagraphs,
        previousIssues: previous.issues,
      })
    : null;
  const previousContext = previous
    ? buildPreviousContext({
        previousScore: previous.score,
        previousScoreMax: previous.scoreMax,
        revision,
      })
    : '';
  const messages = previousContext
    ? buildGradingMessages({
        taskType,
        mode,
        prompt,
        paragraphs: gradingParagraphs,
        applicationTitle,
        scoreMax,
        base,
        extraFocus,
        expectedParagraphs,
        previousContext,
      })
    : baseMessages;
  const gradingProvider = activeModelProvider();
  const gradingTemperature = gradingProvider.gradingTemperature;
  const raw = await requestDeepSeekJson(messages.system, messages.user, {
    temperature: gradingTemperature,
  });
  const generationMetrics =
    raw.__modelMetrics && Object.keys(raw.__modelMetrics).length
      ? {
          provider: raw.__modelMetrics.provider,
          providerLabel: raw.__modelMetrics.providerLabel,
          model: raw.__modelMetrics.model,
          promptTokens: raw.__modelMetrics.promptTokens,
          completionTokens: raw.__modelMetrics.completionTokens,
          totalTokens: raw.__modelMetrics.totalTokens,
          durationMs: raw.__modelMetrics.durationMs,
          tokensPerSecond: raw.__modelMetrics.tokensPerSecond,
          estimatedUsage: Boolean(raw.__modelMetrics.estimatedUsage),
        }
      : null;
  const rawScore = clamp(raw.score, 0, scoreMax, Math.round(scoreMax * 0.6 * 2) / 2);
  const bodyForTitleFilter = gradingParagraphs.join('\n');
  let issues = normalizeIssues(raw.issues || raw.markup);
  if (applicationTitle) issues = stripTitleIssues(issues, applicationTitle, bodyForTitleFilter);
  issues = alignIssuesToSource(issues, gradingParagraphs, taskType);
  // 有上轮记录时先做“同一表达不改判”与“已按建议修正处不再挑错”的一致性处理。
  if (previous && revision && !revision.identical) {
    issues = reconcileWithPreviousIssues({
      issues,
      paragraphs: gradingParagraphs,
      taskType,
      previousIssues: previous.issues,
      previousParagraphs: previous.paragraphs,
      revision,
    });
  } else {
    issues = resolveInternalConflicts(issues, gradingParagraphs, taskType);
  }
  issues = issues.slice(0, 30);
  const errorCount = countDistinctErrorSpans(issues, gradingParagraphs, taskType);
  // 浙江高考严格档位复核：硬伤数量与档位边界由服务端兜底，避免模型心软或误抬档。
  let score = rawScore;
  const isContinuationBand = scoreMax >= 25;
  let hardErrorCap = null;
  let boundaryAdjusted = false;
  if (isContinuationBand) {
    if (errorCount >= 3) hardErrorCap = 21;
    else if (errorCount >= 1) hardErrorCap = 23;
    if (hardErrorCap != null) score = Math.min(score, hardErrorCap);
    if (errorCount === 0 && score >= 22.5 && score < 23) {
      score = 23;
      boundaryAdjusted = true;
    }
  } else {
    if (errorCount >= 2) hardErrorCap = 11;
    else if (errorCount === 1) hardErrorCap = 13;
    if (hardErrorCap != null) score = Math.min(score, hardErrorCap);
    if (errorCount === 0 && score >= 13.5 && score < 14) {
      score = 14;
      boundaryAdjusted = true;
    }
  }
  score = Math.round(score * 2) / 2;
  // 定向修订（只改上轮标注附近）且本次没有新写出的硬伤：上轮得分是下限，避免改好一处反而降分。
  let scoreFloorApplied = false;
  if (previous && revision?.targeted && score < previous.score) {
    const newErrorSpans = countNewErrorSpans(
      issues,
      previous.paragraphs,
      gradingParagraphs,
      taskType,
    );
    if (newErrorSpans === 0) {
      const floored = hardErrorCap == null ? previous.score : Math.min(previous.score, hardErrorCap);
      if (floored > score + 1e-9) {
        score = floored;
        scoreFloorApplied = true;
      }
    }
  }
  score = Math.round(score * 2) / 2;
  const scoreAdjusted = Math.abs(score - rawScore) > 1e-9;
  let deductionReview = normalizeDeductionReview(raw.deductionReview || raw.deduction);
  if (scoreAdjusted) {
    deductionReview = replaceScoreReferences(deductionReview, rawScore, score, scoreMax);
    const reasons = [];
    if (scoreFloorApplied) reasons.push('上轮已按标注修订，且本次没有新引入的硬伤，沿用上轮得分下限');
    else if (boundaryAdjusted) reasons.push('零硬伤且处于档位边界，按档位规则对齐');
    else if (hardErrorCap != null) reasons.push('按去重后的硬伤处数复核上限');
    deductionReview = `${deductionReview}（评分一致性复核：${reasons.join('；') || '统一分项与总分'}，最终 ${score} 分。）`.trim();
  }
  const breakdown = alignScoreBreakdown(
    normalizeScoreBreakdown(raw.scoreBreakdown || raw.breakdown, score, scoreMax, taskType, mode),
    score,
  );
  const result = {
    prompt,
    score,
    scoreMax,
    scoreComment: pickString(raw.scoreComment, raw.comment, raw.overall, '完成批改。'),
    scoreBreakdown: breakdown,
    deductionReview,
    issues,
    polished: normalizePolished(raw.polished || raw.polishedParagraphs, expectedParagraphs, applicationTitle),
    diagnosis: normalizeDiagnosis(raw.diagnosis || raw.points),
    replacements: stripTitleReplacements(
      normalizeReplacements(raw.replacements || raw.upgradeWords),
      applicationTitle,
      bodyForTitleFilter,
    ).filter((item) => Boolean(findInParagraphs(gradingParagraphs, item.original))),
    powerSentences: normalizePowerSentences(raw.powerSentences || raw.usefulSentences),
    advice: normalizeAdvice(raw.advice || raw.oneLineAdvice),
    demo: false,
    generationMetrics,
    stabilityInfo: {
      revisionTargeted: Boolean(revision?.targeted),
      appliedPreviousFixes: revision?.appliedCount || 0,
      previousScore: previous?.score ?? null,
      scoreFloorApplied,
      cacheHit: false,
    },
  };
  if (scoreAdjusted) {
    result.scoreComment = replaceScoreReferences(result.scoreComment, rawScore, score, scoreMax);
    result.scoreBreakdown = result.scoreBreakdown.map((row) => ({
      ...row,
      comment: replaceScoreReferences(row.comment, rawScore, score, scoreMax),
    }));
    result.diagnosis = result.diagnosis.map((item) => ({
      ...item,
      detail: replaceScoreReferences(item.detail, rawScore, score, scoreMax),
    }));
    result.advice = replaceScoreReferences(result.advice, rawScore, score, scoreMax);
  }
  // 高分文章收敛：接近满分时，只保留最值得改的 1 处不规范标注，诊断最多 2 条；
  // 避免“复制润色版再批改”仍被堆出一串可改可不改的问题。真实语法硬伤与亮点标注保留。
  if (score / scoreMax >= 0.9) {
    let keptNonstandard = false;
    result.issues = result.issues.filter((item) => {
      if (item.type !== 'nonstandard') return true;
      if (keptNonstandard) return false;
      keptNonstandard = true;
      return true;
    });
    result.diagnosis = result.diagnosis.slice(0, 2);
  }
  if (previous && revision?.targeted) {
    sanitizeRegradeReview(result, [
      ...(revision.resolved || []).filter((item) => item.suggestionUsed).map((item) => item.suggestion),
      ...(revision.previousGoodsPresent || []).map((item) => item.text),
      ...(result.issues || []).filter((item) => item.type === 'good').map((item) => item.text),
    ]);
  }
  writeGradeResultCache(cacheKey, result);
  return result;
}

const GENERATION_SEEDS = {
  application: [
    '校园环保义卖的通知',
    '向社区居民倡议节约粮食',
    '校英文报征集“我的阅读故事”',
    '为学校体育节写一则活动安排',
    '向交换生介绍中国传统节日',
    '在班会上发言谈手机使用',
    '为图书馆设计一项读书活动',
    '向校长建议改善校园饮水设施',
  ],
  continuation: [
    '清晨菜市场里的意外相遇',
    '学校实验室的一次突发状况',
    '社区图书馆里走失的孩子',
    '山区小学的第一次英语课',
    '海边栈道上的一场暴雨',
    '地铁站里遗失的背包',
    '厨房里祖孙俩的默契配合',
    '医院走廊里等待结果的家属',
    '校运会接力赛中的失误与补救',
    '美术教室里一场未完成的展览',
  ],
};

function randomGenerationSeed(mode) {
  const pool = mode === 'continuation' ? GENERATION_SEEDS.continuation : GENERATION_SEEDS.application;
  return pool[Math.floor(Math.random() * pool.length)];
}

function buildGenerationMessages({ practiceType, mode, avoid }) {
  const generation = config.prompts.generation || {};
  const system = [config.prompts.common, generation[practiceType]?.[mode]].filter(Boolean).join('\n\n');
  const seed = randomGenerationSeed(mode);
  const user = [
    `请为「${practiceType === 'sentence' ? '单句练习' : '分段练习'}」出一道新题。`,
    `练习模式：${mode === 'continuation' ? '读后续写' : '应用文'}。`,
    `本轮必须围绕这个创作种子展开：${seed}。请换新的人物、地点、事件和细节，不要把种子写成提示词里的举例。`,
    mode === 'continuation'
      ? '避免默认使用“雨夜、接力棒、老人”等高频元素，也避免照搬提示词中的镜头示例。'
      : '避免默认使用“推荐社团、外教”等高频元素，也避免照搬提示词中的示例题目。',
    avoid ? `请避免与上一题「${avoid}」重复。` : '',
    '要求：贴近中国高考英语真实写作场景，难度适中，提示具体，不要出现答案。',
    '不要直接复用任何示例题目或示例内容；示例只用于理解格式，必须另起一个具体场景。',
    '只输出 JSON，结构如下：',
    config.outputSchema?.generation || '',
  ]
    .filter(Boolean)
    .join('\n');
  return { system, user };
}

function normalizeGeneration(raw, practiceType, mode) {
  const result = {
    title: pickString(raw.title, raw.topic, 'AI 新题'),
    scenario: pickString(raw.scenario, raw.situation, raw.prompt, ''),
    instruction: pickString(raw.instruction, raw.task, ''),
    requirements: Array.isArray(raw.requirements)
      ? raw.requirements.filter((x) => typeof x === 'string').slice(0, 6)
      : [],
    hints: Array.isArray(raw.hints)
      ? raw.hints.filter((x) => typeof x === 'string').slice(0, 6)
      : [],
    wordLimit: pickString(raw.wordLimit, practiceType === 'sentence' ? '一句话' : '60–100 词'),
    practiceType,
    mode,
    demo: false,
  };
  // 有些模型会偷懒把单句应用文的 instruction 写成“请用一句英文……”，
  // 用已经生成的 requirements 补成可直接下笔的内容点列表。
  if (
    practiceType === 'sentence' &&
    result.requirements.length
  ) {
    // 硬性收口：应用文单句最多 2 个内容点；读后续写单句只保留 1 个细节/情节发展点。
    const limit = mode === 'application' ? 2 : 1;
    const cleanRequirement = (value) => {
      const raw = String(value || '').trim();
      let text = raw.replace(/[。.!！；;]+$/, '');
      text = text.replace(/^(?:请)?用一句英文(?:描写|写出|写明|表述|呈现|描述)?[：:，,\s]*/, '');
      if (mode === 'continuation') {
        text = text.replace(/^(?:写出|描写|描述|呈现|写)(?:一个|一处|一下)?[：:，,\s]*/, '');
        text = text.replace(/[，,]?\s*(?:这一个情节发展点|写出画面感|画面感)[。.!！]*$/, '').trim();
      } else {
        text = text.replace(/^(?:明确(?:提到|写出|说明|指出|表达)?|提出)[：:，,\s]*/, '');
      }
      return text.trim() || raw;
    };
    result.requirements = result.requirements.slice(0, limit).map(cleanRequirement);
    result.hints = result.hints.slice(0, 2);
    result.instruction =
      mode === 'application'
        ? `请用一句英文写明：${result.requirements.map((item, index) => `${index + 1}. ${item}`).join('；')}。`
        : `请用一句英文描写：${result.requirements[0]}。`;
  }
  return result;
}

async function handleGenerate(body) {
  const practiceType = body.practiceType === 'paragraph' ? 'paragraph' : 'sentence';
  const mode = body.mode === 'continuation' ? 'continuation' : 'application';
  const avoid = String(body.avoid || '').slice(0, 80);
  if (!apiKeyConfigured()) return buildDemoGeneration({ practiceType, mode, avoid });
  const messages = buildGenerationMessages({ practiceType, mode, avoid });
  const raw = await requestDeepSeekJson(messages.system, messages.user, {
    temperature: 0.95,
    maxTokens: practiceType === 'sentence' ? 700 : 1000,
  });
  const result = normalizeGeneration(raw, practiceType, mode);
  if (!result.scenario) {
    throw Object.assign(new Error('模型没有返回有效的题目场景，请再试一次'), { status: 502 });
  }
  return result;
}

// ---------------------------------------------------------------------------
// API 路由
// ---------------------------------------------------------------------------
function providerPublicInfo(id) {
  const providerId = normalizeProviderId(id);
  if (providerId === 'local') {
    const local = config.localModel || {};
    return {
      id: 'local',
      label: providerLabel('local'),
      configured: localModelConfigured(),
      baseUrl: normalizeBaseUrl(local.baseUrl),
      model: String(local.model || '').trim(),
      visionModel: String(local.visionModel || '').trim(),
      visionConfigured: Boolean(String(local.visionModel || local.model || '').trim()),
      timeoutMs: Math.max(5000, Number(local.timeoutMs) || 300000),
      temperature: Number.isFinite(Number(local.temperature)) ? Number(local.temperature) : 0.35,
      gradingTemperature: Number.isFinite(Number(local.gradingTemperature))
        ? Number(local.gradingTemperature)
        : 0,
      supportsJsonMode: local.supportsJsonMode !== false,
      hasApiKey: Boolean(String(local.apiKey || '').trim()),
    };
  }
  return {
    id: 'deepseek',
    label: providerLabel('deepseek'),
    configured: deepseekKeyConfigured(),
    baseUrl: config.deepseek?.baseUrl || 'https://api.deepseek.com',
    model: config.deepseek?.model || 'deepseek-chat',
    visionModel: config.deepseek?.visionModel || 'deepseek-flash',
    visionConfigured: Boolean(config.deepseek?.visionModel || ''),
    timeoutMs: Number(config.deepseek?.timeoutMs) || 120000,
    temperature: Number(config.deepseek?.temperature ?? 0.35),
    gradingTemperature: Number(config.deepseek?.gradingTemperature ?? 0),
    supportsJsonMode: true,
    hasApiKey: deepseekKeyConfigured(),
  };
}

function publicConfig() {
  const activeId = activeProviderId();
  const providers = {
    deepseek: providerPublicInfo('deepseek'),
    local: providerPublicInfo('local'),
  };
  const active = providers[activeId];
  return {
    app: {
      name: config.app?.name || '凯旋英语',
      lanUrls: localAddresses().map((ip) => `http://${ip}:${PORT}`),
    },
    ai: {
      provider: activeId,
      label: active.label,
      configured: apiKeyConfigured(),
      model: active.model,
      visionConfigured: active.visionConfigured,
      visionModel: active.visionModel,
      providers,
    },
    deepseek: {
      configured: deepseekKeyConfigured(),
      model: config.deepseek?.model || 'deepseek-chat',
      baseUrl: config.deepseek?.baseUrl || 'https://api.deepseek.com',
      pricing: (() => {
        const settings = pricingSettings();
        const billingModel = config.deepseek?.model || 'deepseek-chat';
        const peak = isPeakTime();
        return {
          currency: 'CNY',
          currencySymbol: settings.currencySymbol || '￥',
          timezone: settings.timezone || 'Asia/Shanghai',
          model: pricingModelKey(billingModel),
          current: {
            isPeak: peak,
            label: peak ? '高峰时段' : '空闲时段',
            rates: modelRates(billingModel, peak),
          },
          peakDays:
            Array.isArray(settings.peakDays) && settings.peakDays.length ? settings.peakDays : DEFAULT_PEAK_DAYS,
          peakWindows:
            Array.isArray(settings.peakWindows) && settings.peakWindows.length
              ? settings.peakWindows
              : DEFAULT_PEAK_WINDOWS,
          holidayRanges:
            Array.isArray(settings.holidayRanges) && settings.holidayRanges.length
              ? settings.holidayRanges
              : DEFAULT_HOLIDAY_RANGES,
          models: pricingModels(),
          note:
            settings.note ||
            '按 DeepSeek 官方价格与调用时的北京时间自动判断峰谷估算，实际以 DeepSeek 账单为准',
        };
      })(),
    },
    youdao: {
      mode: config.youdao?.useOfficialApi ? 'official' : 'public',
      officialConfigured: Boolean(config.youdao?.appKey && config.youdao?.appSecret),
    },
    demoMode: !apiKeyConfigured(),
    serverTime: nowIso(),
  };
}

function maskKey(key) {
  const value = String(key || '');
  if (!/^sk-/.test(value) || value.length < 12) return '';
  return `${value.slice(0, 5)}…${value.slice(-4)}`;
}

function shortContinuationSummary(value) {
  return Array.from(String(value || '').replace(/["'“”‘’.,，。!?！？:：;；、\s]/g, ''))
    .slice(0, 10)
    .join('');
}

function fallbackContinuationSummary(prompt) {
  const source = String(prompt || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^.*?(?:读后续写|续写)[^。\n：:]{0,20}[：:。\n]?/i, '')
    .replace(/^(?:阅读下面|根据下面|根据所给|请阅读)[^。\n]*[。\n]/i, '')
    .trim();
  const chinese = (source.match(/[\u4e00-\u9fff]/g) || []).join('');
  if (chinese.length >= 3) return Array.from(chinese).slice(0, 10).join('');
  return Array.from(source.replace(/\s+/g, ' ')).slice(0, 10).join('') || '读后续写';
}

async function summarizeHistoryPrompt(prompt) {
  const source = cleanText(prompt, 5000);
  if (!source) throw Object.assign(new Error('缺少续写题目内容'), { status: 400 });
  if (apiKeyConfigured()) {
    try {
      const system =
        '你是高考英语读后续写题目的概括助手。请用6到9个汉字概括题目中的故事内容，最多不超过10个汉字；必须是一个完整、自然的短语，不要为了凑字数而截断。' +
        '只输出 JSON：{"summary":"..."}。不要标点、引号、解释，不要写成评价或建议；如果题目是英文，请用中文概括。';
      const raw = await requestDeepSeekJson(system, `题目：\n${source}`, { temperature: 0.2, maxTokens: 220 });
      const summary = shortContinuationSummary(raw?.summary || raw?.title || raw?.content);
      if (summary) return { summary, generated: true };
    } catch (error) {
      console.warn('[历史概括] AI 生成失败，使用本地兜底：', error.message);
    }
  }
  return { summary: shortContinuationSummary(fallbackContinuationSummary(source)), generated: false };
}

const KNOWN_SOURCE_PROMPTS = {
  application: [
    {
      match: /2024\s*年?\s*新高考\s*(?:I|Ⅰ|1|一)\s*卷/i,
      body:
        '假定你是李华，上周五你们班在公园上了一堂美术课。请你给英国朋友 Chris 写一封邮件分享这次经历，内容包括：\n' +
        '1. 你完成的作品；\n' +
        '2. 你的感想。\n' +
        '注意：\n' +
        '1. 写作词数应为 80 个左右；\n' +
        '2. 请按如下格式在答题卡的相应位置作答。\n\n' +
        'Dear Chris,\n\n' +
        'Yours,\n' +
        'Li Hua',
    },
  ],
  continuation: [],
};

/** 判断题目是否只写了试卷来源 / 标题，而没有题目正文。 */
function isSourceOnlyPrompt(prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 44) return false;
  if (/[。！？；]/.test(text)) return false;
  if (!/(高考|新高考|全国卷|全国甲|全国乙|新课标|模拟|月考|期中|期末|联考|卷|作文题目?|应用文|读后续写)/.test(text)) {
    return false;
  }
  if (/(假定|假如|请给|请写|写一封|内容包括|阅读下面|注意|续写下面)/.test(text)) return false;
  return true;
}

/**
 * 把「2024年新高考一卷」这类来源标题补全为“原标题 + 完整题目”。
 * 已知真题先走本地题库；未知来源才请 DeepSeek 补全，模型不确定时不编造。
 */
async function completeSourcePrompt(prompt, taskType = 'application') {
  const title = String(prompt || '').trim();
  if (!['application', 'continuation'].includes(taskType) || !isSourceOnlyPrompt(title)) {
    return { prompt: title, completed: false };
  }
  const known = (KNOWN_SOURCE_PROMPTS[taskType] || []).find((item) => item.match.test(title));
  if (known) {
    return { prompt: `${title}\n\n${known.body}`, completed: true, source: 'local' };
  }
  if (apiKeyConfigured()) {
    try {
      const label = taskType === 'continuation' ? '读后续写' : '应用文';
      const system =
        `你是高考英语真题资料助手。用户只给出了试卷来源 / 标题，没有给出题目正文。请根据来源补全对应的${label}题目原文。` +
        '如果无法确认具体真题，必须返回 {"known":false}，不要编造；如果确认，返回 {"known":true,"prompt":"完整题目正文（不要重复用户给的标题）"}。只输出 JSON。';
      const raw = await requestDeepSeekJson(system, `来源 / 标题：${title}`, {
        temperature: 0.15,
        maxTokens: 1400,
      });
      if (raw?.known === false) return { prompt: title, completed: false };
      let body = cleanText(raw?.prompt || raw?.fullPrompt || raw?.question || raw?.body, 5000);
      if (!body) return { prompt: title, completed: false };
      if (body.startsWith(title)) body = body.slice(title.length).trim();
      if (!body) return { prompt: title, completed: false };
      return { prompt: `${title}\n\n${body}`, completed: true, source: 'ai' };
    } catch (error) {
      console.warn('[题目补全] AI 补全失败：', error.message);
    }
  }
  return { prompt: title, completed: false };
}

/** 写入磁盘前移除内联凭据；真正的密钥只通过加密缓存持久化。 */
function configForDisk(source) {
  const next = { ...source };
  if (next.deepseek && typeof next.deepseek === 'object') {
    const { apiKey, ...deepseek } = next.deepseek;
    next.deepseek = deepseek;
  }
  if (next.localModel && typeof next.localModel === 'object') {
    const { apiKey, ...localModel } = next.localModel;
    next.localModel = localModel;
  }
  return next;
}

async function persistAppConfig(nextConfig, secretPatch = null) {
  if (secretPatch && typeof secretPatch === 'object') credentialVault.saveSecrets(secretPatch);
  const tempPath = `${CONFIG_PATH}.tmp`;
  await fsp.writeFile(tempPath, `${JSON.stringify(configForDisk(nextConfig), null, 2)}\n`, 'utf8');
  await fsp.rename(tempPath, CONFIG_PATH);
  config = nextConfig;
  return publicConfig();
}

async function saveSettings(body) {
  const incomingKey = typeof body.deepseekApiKey === 'string' ? body.deepseekApiKey.trim() : '';
  if (!incomingKey) throw Object.assign(new Error('请输入 API Key'), { status: 400 });
  if (!/^sk-[A-Za-z0-9_-]{16,}$/.test(incomingKey)) {
    throw Object.assign(new Error('API Key 格式看起来不正确，应以 sk- 开头'), { status: 400 });
  }
  const nextConfig = { ...config, deepseek: { ...config.deepseek, apiKey: incomingKey } };
  return persistAppConfig(nextConfig, { deepseek: incomingKey });
}

async function clearApiKey() {
  const nextConfig = { ...config, deepseek: { ...config.deepseek, apiKey: '' } };
  return persistAppConfig(nextConfig, { deepseek: '' });
}

function saveLocalModelSettings(body = {}) {
  const existing = config.localModel || {};
  const baseUrl = normalizeBaseUrl(body.baseUrl === undefined ? existing.baseUrl : body.baseUrl);
  if (!baseUrl) {
    throw Object.assign(
      new Error('请填写本地模型服务地址，例如 http://127.0.0.1:11434/v1（需要以 http:// 或 https:// 开头）'),
      { status: 400 },
    );
  }
  const model = cleanText(
    body.model === undefined ? existing.model : body.model,
    120,
  );
  if (!model) {
    throw Object.assign(new Error('请填写本地服务中的模型名称，例如 qwen2.5:7b'), { status: 400 });
  }
  let apiKey = String(existing.apiKey || '').trim();
  let secretPatch = null;
  if (body.clearApiKey === true) {
    apiKey = '';
    secretPatch = { local: '' };
  }
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    apiKey = body.apiKey.trim().slice(0, 500);
    secretPatch = { local: apiKey };
  }
  const timeoutMs = clamp(
    body.timeoutMs === undefined ? existing.timeoutMs : body.timeoutMs,
    5000,
    1800000,
    300000,
  );
  const temperature = clamp(
    body.temperature === undefined ? existing.temperature : body.temperature,
    0,
    2,
    0.35,
  );
  const gradingTemperature = clamp(
    body.gradingTemperature === undefined ? existing.gradingTemperature : body.gradingTemperature,
    0,
    2,
    0,
  );
  const supportsJsonMode =
    body.supportsJsonMode === undefined
      ? existing.supportsJsonMode !== false
      : Boolean(body.supportsJsonMode);
  const visionModel = cleanText(
    body.visionModel === undefined ? existing.visionModel || '' : body.visionModel,
    120,
  );
  const nextLocal = {
    label: '本地部署模型',
    baseUrl,
    model,
    apiKey,
    timeoutMs: Math.round(timeoutMs),
    temperature,
    gradingTemperature,
    supportsJsonMode,
    visionModel,
  };
  return persistAppConfig({ ...config, aiProvider: activeProviderId(), localModel: nextLocal }, secretPatch);
}

async function setActiveProvider(value) {
  if (value !== 'deepseek' && value !== 'local') {
    throw Object.assign(new Error('未知的模型来源'), { status: 400 });
  }
  if (value === 'local' && !localModelConfigured()) {
    throw Object.assign(new Error('请先填写并保存本地模型地址和模型名称，再切换到本地模型'), { status: 400 });
  }
  const info = await persistAppConfig({ ...config, aiProvider: value });
  return { ...info, switchedTo: providerLabel(value) };
}

async function testLocalModelConnection() {
  const baseUrl = normalizeBaseUrl(config.localModel?.baseUrl);
  const model = cleanText(config.localModel?.model, 120);
  if (!baseUrl || !model) {
    throw Object.assign(new Error('请先填写并保存本地模型地址和模型名称'), { status: 400 });
  }
  const url = buildModelsEndpoint('local', baseUrl);
  const headers = {};
  const key = String(config.localModel?.apiKey || '').trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(Math.min(20000, Number(config.localModel?.timeoutMs) || 300000)),
    });
  } catch (error) {
    throw Object.assign(new Error(`无法连接本地模型：${error.message}`), { status: 502 });
  }
  const text = await response.text();
  if (!response.ok) {
    throw Object.assign(new Error(`本地模型服务返回 HTTP ${response.status}：${text.slice(0, 300)}`), { status: 502 });
  }
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error('本地模型的 /models 返回不是合法 JSON'), { status: 502 });
  }
  const list = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  const models = list
    .map((item) => (typeof item === 'string' ? item : item?.id || item?.name || item?.model || ''))
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 120);
  return {
    ok: true,
    latencyMs: Date.now() - startedAt,
    models,
    modelFound: models.includes(model),
    baseUrl,
    model,
  };
}

async function handleApi(req, res, pathname, url) {
  if (pathname === '/api/health' && req.method === 'GET') {
    const provider = activeModelProvider();
    return sendJson(res, 200, {
      ok: true,
      demoMode: !apiKeyConfigured(),
      model: provider.model,
      provider: provider.id,
      providerLabel: provider.label,
      time: nowIso(),
      port: PORT,
      gradingStabilityVersion: GRADING_STABILITY_REVISION,
    });
  }
  if (pathname === '/api/ocr/status' && req.method === 'GET') {
    const localFiles = {
      tesseract: 'vendor/tesseract/tesseract.min.js',
      worker: 'vendor/tesseract/worker.min.js',
      coreSimd: 'vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js',
      core: 'vendor/tesseract/core/tesseract-core-lstm.wasm.js',
      lang: 'vendor/tesseract/lang/eng.traineddata.gz',
    };
    const local = Object.fromEntries(
      Object.entries(localFiles).map(([key, relative]) => [key, fs.existsSync(path.join(ROOT, relative))]),
    );
    return sendJson(res, 200, {
      ok: true,
      aiConfigured: apiKeyConfigured(),
      provider: activeProviderId(),
      providerLabel: providerLabel(activeProviderId()),
      visionConfigured: Boolean(activeModelProvider().visionModel),
      visionModel: activeModelProvider().visionModel || '',
      localOcrReady: Object.values(local).every(Boolean),
      localFiles: local,
      cdnFallback: {
        script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
      },
    });
  }
  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, publicConfig());
  }
  if (pathname === '/api/ocr' && req.method === 'POST') {
    const body = await readBody(req, 24 * 1024 * 1024);
    const result = await recognizeImageByVision(body.image);
    return sendJson(res, 200, result);
  }
  if (pathname === '/api/audio' && req.method === 'GET') {
    const word = cleanText(url?.searchParams?.get('word'), 80);
    const type = url?.searchParams?.get('type') === '2' ? 2 : 1;
    if (!word) return sendJson(res, 400, { error: '缺少单词' });
    try {
      const response = await fetch(
        `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&type=${type}`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'audio/mpeg,audio/*,*/*' },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': response.headers.get('content-type') || 'audio/mpeg',
        'Content-Length': buffer.length,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(buffer);
      return;
    } catch (error) {
      return sendJson(res, 404, { error: `发音获取失败：${error.message}` });
    }
  }
  if (pathname === '/api/dictionary' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const data = await queryWithFallback(body.word, body.mode);
      return sendJson(res, 200, data);
    } catch (err) {
      // 有道不可用时再用本地词库兜底，保证搜索框仍可用。
      const local = queryLocalDictionary(body.word);
      if (local) {
        return sendJson(res, 200, {
          ...local,
          notice: `在线词典暂不可用，已切换到本地词库。${err.message ? `（${err.message}）` : ''}`,
        });
      }
      console.warn('[有道词典] 查询失败：', err.message);
      const status = err.status === 400 ? 400 : 404;
      return sendJson(res, status, {
        error: status === 400 ? err.message : '没有查询到该词，或在线词典暂时不可用。',
        detail: err.message,
      });
    }
  }
  if (pathname === '/api/materials' && req.method === 'GET') {
    const library = readMaterialLibrary();
    return sendJson(res, 200, library);
  }
  if (pathname === '/api/materials' && req.method === 'PUT') {
    const body = await readBody(req, 8 * 1024 * 1024);
    const library = await saveMaterialLibrary(body);
    console.log(
      `[素材库] 已保存 data/materials.json：${library.groups.length} 个分组，${library.materials.length} 条素材`,
    );
    return sendJson(res, 200, { ok: true, library });
  }
  if (pathname === '/api/materials/add' && req.method === 'POST') {
    const body = await readBody(req);
    const result = await handleAddMaterial(body);
    console.log(
      `[素材库] 一键加入：${result.material.content.slice(0, 60)}${result.alreadyExists ? '（已存在）' : ` → ${result.groupName}`}`,
    );
    return sendJson(res, 200, result);
  }
  if (pathname === '/api/usage' && req.method === 'GET') {
    return sendJson(res, 200, usageState);
  }
  if (pathname === '/api/usage' && req.method === 'DELETE') {
    const usage = await resetUsage();
    return sendJson(res, 200, { ok: true, usage });
  }
  if (pathname === '/api/users' && req.method === 'GET') {
    return sendJson(res, 200, await ensureUsersFile());
  }
  if (pathname === '/api/users' && req.method === 'POST') {
    const body = await readBody(req);
    const result = await createUser(body.name);
    return sendJson(res, 200, { ok: true, ...result });
  }
  if (pathname === '/api/users' && req.method === 'PUT') {
    const body = await readBody(req, 4 * 1024 * 1024);
    const result = await updateUser(body.id, { name: body.name, avatar: body.avatar });
    return sendJson(res, 200, { ok: true, ...result });
  }
  if (pathname === '/api/users' && req.method === 'DELETE') {
    const body = await readBody(req);
    const result = await deleteUser(body.id, body.password);
    return sendJson(res, 200, { ok: true, ...result });
  }
  if (pathname === '/api/history' && req.method === 'GET') {
    const userId = cleanText(url?.searchParams?.get('userId'), 80) || 'default';
    const users = await ensureUsersFile();
    if (!users.users.some((user) => user.id === userId)) {
      throw Object.assign(new Error('用户不存在'), { status: 404 });
    }
    return sendJson(res, 200, { ok: true, userId, history: getHistoryForUser(userId) });
  }
  if (pathname === '/api/history' && req.method === 'PUT') {
    const body = await readBody(req, 8 * 1024 * 1024);
    const userId = cleanText(url?.searchParams?.get('userId'), 80) || 'default';
    const users = await ensureUsersFile();
    if (!users.users.some((user) => user.id === userId)) {
      throw Object.assign(new Error('用户不存在'), { status: 404 });
    }
    const history = await saveHistoryForUser(userId, body);
    return sendJson(res, 200, { ok: true, userId, history });
  }
  if (pathname === '/api/history/summary' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, ...(await summarizeHistoryPrompt(body.prompt)) });
  }
  if (pathname === '/api/history/complete-prompt' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, {
      ok: true,
      ...(await completeSourcePrompt(body.prompt, body.taskType)),
    });
  }
  if (pathname === '/api/content/update' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await handleContentUpdate(body));
  }
  if (pathname === '/api/grade' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await handleGrade(body));
  }
  if (pathname === '/api/generate' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await handleGenerate(body));
  }
  if (pathname === '/api/settings' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, config: await saveSettings(body) });
  }
  if (pathname === '/api/settings/provider' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, config: await setActiveProvider(body.provider) });
  }
  if (pathname === '/api/settings/local' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, { ok: true, config: await saveLocalModelSettings(body) });
  }
  if (pathname === '/api/settings/local/test' && req.method === 'POST') {
    return sendJson(res, 200, { ok: true, ...(await testLocalModelConnection()) });
  }
  if (pathname === '/api/settings/key' && req.method === 'GET') {
    // 只返回掩码，绝不向前端发送完整 Key。
    return sendJson(res, 200, { masked: maskKey(config.deepseek?.apiKey) });
  }
  if (pathname === '/api/settings/key' && req.method === 'DELETE') {
    return sendJson(res, 200, { ok: true, config: await clearApiKey() });
  }
  return sendJson(res, 404, { error: '接口不存在' });
}

// ---------------------------------------------------------------------------
// 静态文件服务
// ---------------------------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (decoded === '/') decoded = '/index.html';

  // 安全：绝不允许浏览器直接读取包含 API Key 的配置或后端源码。
  const blockedFiles = new Set([
    '/config.json',
    '/config.json.tmp',
    '/config.example.json',
    '/server.js',
    '/package.json',
    '/pnpm-lock.yaml',
    '/requirements.txt',
    '/data/grade-cache.json',
    '/data/.runtime-cache.json',
  ]);
  const normalizedLower = decoded.toLowerCase();
  const blockedPrefixes = ['/node_modules/', '/.pnpm-store/', '/tests/', '/.git/', '/.env'];
  if (blockedFiles.has(normalizedLower) || blockedPrefixes.some((prefix) => normalizedLower.startsWith(prefix))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const resolved = path.resolve(ROOT, `.${decoded}`);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  // 二次校验解析后的真实相对路径，防止 /data/../config.json 之类的绕过。
  const relativePath = `/${path.relative(ROOT, resolved).split(path.sep).join('/')}`.toLowerCase();
  if (
    blockedFiles.has(relativePath) ||
    relativePath.endsWith('.tmp') ||
    blockedPrefixes.some((prefix) => relativePath.startsWith(prefix))
  ) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(resolved);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  if (stat.isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const noCache =
    ext === '.html' ||
    ext === '.js' ||
    ext === '.css' ||
    ext === '.json' ||
    resolved === CONFIG_PATH;
  const headers = {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400',
  };
  // 注意：.gz 不设置 Content-Encoding，Tesseract.js 需要自己解压训练数据。
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(resolved).pipe(res);
}

// ---------------------------------------------------------------------------
// 主服务
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let pathname = '/';
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    pathname = url.pathname;
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url);
    } else {
      await serveStatic(req, res, pathname);
    }
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(`[${req.method} ${pathname}]`, err);
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status === 500 ? '服务器内部错误' : err.message,
        detail: err.message,
      });
    } else {
      res.end();
    }
  } finally {
    if (pathname.startsWith('/api/')) {
      console.log(`[API] ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。请关闭占用程序，或在 config.json 中修改 app.port。`);
  } else {
    console.error('服务启动失败：', err);
  }
  process.exit(1);
});

function localAddresses() {
  const result = [];
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets || []) {
      if (net.family === 'IPv4' && !net.internal) result.push(net.address);
    }
  }
  return result;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ╭──────────────────────────────────────────────╮');
  console.log('  │  凯旋英语 · 高考英语作文批改与练习            │');
  console.log('  ╰──────────────────────────────────────────────╯');
  console.log(`  本机访问：http://127.0.0.1:${PORT}`);
  if (HOST === '0.0.0.0') {
    const lan = localAddresses();
    if (lan.length) console.log(`  手机访问：http://${lan[0]}:${PORT}（手机与电脑需在同一 Wi-Fi）`);
  }
  const startupProvider = activeModelProvider();
  console.log(
    `  AI 模型：${startupProvider.label}${startupProvider.configured ? `（${startupProvider.model}）` : '未配置，当前为演示模式'}`,
  );
  console.log(`  有道词典：${config.youdao?.useOfficialApi ? '官方智云 API' : '公开查询接口（无需 Key）'}`);
  console.log('  按 Ctrl+C 停止服务。修改 config.json 后请重启。');
  console.log('');
});
