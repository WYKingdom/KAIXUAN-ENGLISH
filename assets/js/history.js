/**
 * 正式作文批改历史、得分历史与练习历史
 * ------------------------------------------------------------
 * 数据保存在网站文件 data/history.json 中，并按本地学习用户分开。
 * 浏览器只缓存当前用户数据，读写通过 server 的 /api/history 完成。
 */
import {
  getUserHistory,
  saveUserHistory,
  summarizeContinuationPrompt,
  completePromptSource,
} from './api.js';
import { getSettings } from './store.js';
import { getActiveUserId, userScopedKey } from './user.js';

const LEGACY_FORMAL_KEY = 'kaixuan.grading.history.v1';
const LEGACY_PRACTICE_KEY = 'kaixuan.practice.history.v1';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SCORE_RESET_KEY = 'kaixuan.scoreReset.v1';

let cache = { formal: [], practice: [] };
let loadedUserId = '';
let saveChain = Promise.resolve();
const summaryInFlight = new Map();
let promptBackfillPromise = null;

function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function readLegacy(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function sortFormal(list) {
  return [...list]
    .filter((item) => item && Number.isFinite(Number(item.score)))
    .sort((a, b) => Number(b.date) - Number(a.date));
}

function sortPractice(list) {
  return [...list]
    .filter((item) => item && Number.isFinite(Number(item.score)))
    .sort((a, b) => Number(b.date) - Number(a.date));
}

function promptKey(prompt) {
  return String(prompt || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function cleanSummary(value) {
  return Array.from(String(value || '').replace(/["'“”‘’.,，。!?！？:：;；、\s]/g, ''))
    .slice(0, 10)
    .join('');
}

function looksLikeSourceOnlyPrompt(prompt) {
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
 * 旧历史里只写了「2024年新高考一卷」这类来源的题目，自动补成
 * 「原标题 + 完整题目」；已补全或普通题目不会请求。
 */
export async function fillMissingSourcePrompts() {
  if (promptBackfillPromise) return promptBackfillPromise;
  promptBackfillPromise = (async () => {
    const targets = cache.formal.filter(
      (item) =>
        ['application', 'continuation'].includes(item.taskType) &&
        item.prompt &&
        looksLikeSourceOnlyPrompt(item.prompt),
    );
    if (!targets.length) return false;
    let changed = false;
    const cacheBySource = new Map();
    for (const record of targets) {
      const key = `${record.taskType}|${record.prompt}`;
      try {
        let result = cacheBySource.get(key);
        if (!result) {
          result = await completePromptSource(record.prompt, record.taskType);
          cacheBySource.set(key, result);
        }
        if (result?.completed && result.prompt && result.prompt !== record.prompt) {
          record.prompt = String(result.prompt).slice(0, 2000);
          changed = true;
        }
      } catch (error) {
        console.warn('[历史题目补全] 失败：', error.message);
      }
    }
    if (changed) await persist();
    return changed;
  })().finally(() => {
    promptBackfillPromise = null;
  });
  return promptBackfillPromise;
}

async function generateRecordSummary(record) {
  if (!record || record.taskType !== 'continuation' || !record.prompt || record.summary) return false;
  if (getSettings().historySummary === false) return false;
  const key = promptKey(record.prompt);
  const shared = cache.formal.find(
    (item) =>
      item.id !== record.id &&
      item.taskType === 'continuation' &&
      item.summary &&
      promptKey(item.prompt) === key,
  );
  if (shared?.summary) {
    record.summary = shared.summary;
    await persist();
    return true;
  }
  if (summaryInFlight.has(record.id)) return summaryInFlight.get(record.id);
  const task = (async () => {
    try {
      const result = await summarizeContinuationPrompt(record.prompt);
      const summary = cleanSummary(result?.summary);
      if (summary && summary !== record.summary) {
        record.summary = summary;
        await persist();
        return true;
      }
    } catch (error) {
      console.warn('[历史概括] 生成失败：', error.message);
    } finally {
      summaryInFlight.delete(record.id);
    }
    return false;
  })();
  summaryInFlight.set(record.id, task);
  return task;
}

/** 补齐历史记录中缺失的续写题目概括；只在设置开启时运行。 */
export async function fillMissingContinuationSummaries() {
  if (getSettings().historySummary === false) return false;
  let changed = false;
  const rows = cache.formal.filter(
    (item) => item.taskType === 'continuation' && item.prompt && !item.summary,
  );
  for (const record of rows) {
    if (await generateRecordSummary(record)) changed = true;
  }
  return changed;
}

function persist() {
  const userId = getActiveUserId();
  const snapshot = {
    formal: sortFormal(cache.formal),
    practice: sortPractice(cache.practice),
  };
  saveChain = saveChain
    .catch(() => {})
    .then(() => saveUserHistory(userId, snapshot))
    .catch((error) => console.warn('[历史数据] 保存失败：', error));
  return saveChain;
}

/** 等待当前用户的挂起写入完成（切换用户 / 新建用户前使用）。 */
export function flushHistory() {
  return saveChain.catch(() => {});
}

/**
 * 加载当前用户的历史。旧版本存在 localStorage 中的历史会在首次加载时自动迁移。
 */
export async function loadHistory({ force = false } = {}) {
  const userId = getActiveUserId();
  if (!force && loadedUserId === userId) return cache;
  let formal = [];
  let practice = [];
  try {
    const data = await getUserHistory(userId);
    formal = Array.isArray(data?.history?.formal) ? data.history.formal : [];
    practice = Array.isArray(data?.history?.practice) ? data.history.practice : [];
  } catch (error) {
    console.warn('[历史数据] 读取失败：', error);
  }

  if (!formal.length) {
    const legacyFormal = readLegacy(LEGACY_FORMAL_KEY);
    if (legacyFormal.length) {
      formal = legacyFormal;
      localStorage.removeItem(LEGACY_FORMAL_KEY);
    }
  }
  if (!practice.length) {
    const legacyPractice = readLegacy(LEGACY_PRACTICE_KEY);
    if (legacyPractice.length) {
      practice = legacyPractice;
      localStorage.removeItem(LEGACY_PRACTICE_KEY);
    }
  }

  cache = { formal: sortFormal(formal), practice: sortPractice(practice) };
  loadedUserId = userId;
  if (formal.length || practice.length) void persist();
  return cache;
}

/** 记录一次正式作文批改（应用文 / 读后续写），并保存到本地网页数据。 */
export function recordFormalGrade({ taskType, mode, prompt, paragraphs, result }) {
  if (!['application', 'continuation'].includes(taskType)) return null;
  if (!result || !Number.isFinite(Number(result.score))) return null;
  const record = {
    id: uid('grade'),
    date: Date.now(),
    taskType,
    mode,
    prompt: String(prompt || '').slice(0, 2000),
    summary: '',
    paragraphs: (paragraphs || []).map((item) => String(item || '').slice(0, 8000)),
    score: Number(result.score),
    scoreMax: Number(result.scoreMax) || (taskType === 'continuation' ? 25 : 15),
    scoreComment: String(result.scoreComment || '').slice(0, 1000),
    demo: Boolean(result.demo),
    bestWords: Array.isArray(result.replacements)
      ? result.replacements.map((item) => item.replacement).filter(Boolean).slice(0, 3)
      : [],
    report: result,
  };
  cache.formal = sortFormal([record, ...cache.formal]).slice(0, 200);
  void persist();
  if (taskType === 'continuation' && getSettings().historySummary !== false) {
    void generateRecordSummary(record);
  }
  return record;
}

export function getFormalHistory() {
  return sortFormal(cache.formal);
}

export function clearFormalHistory() {
  cache.formal = [];
  void persist();
}

export function deleteFormalRecord(id) {
  const target = String(id || '');
  const before = cache.formal.length;
  cache.formal = cache.formal.filter((item) => item.id !== target);
  if (cache.formal.length === before) return false;
  void persist();
  return true;
}

/** 按得分率找最高的一次上传作文，避免 15 分制和 25 分制直接比较。 */
export function getBestFormalRecord(history = getFormalHistory()) {
  if (!history.length) return null;
  return history.reduce((best, item) => {
    const itemRatio = Number(item.score) / (Number(item.scoreMax) || 1);
    const bestRatio = best ? Number(best.score) / (Number(best.scoreMax) || 1) : -1;
    return itemRatio > bestRatio ? item : best;
  }, null);
}

function shortDate(timestamp) {
  const date = new Date(timestamp);
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * 最近 N 个 7 天窗口的得分数据（窗口按“截至今天”的滚动 7 天计算）。
 * 返回从旧到新排列，最后一个是最近 7 天。
 */
export function getWeeklyScoreSeries(history = getFormalHistory(), weeks = 8) {
  const now = Date.now();
  const resetAt = getScoreResetAt();
  const source = history.filter((item) => Number(item.date) > resetAt);
  const buckets = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const end = now - i * WEEK_MS;
    const start = end - WEEK_MS;
    const rows = source.filter((item) => item.date > start && item.date <= end);
    const app = rows.filter((item) => item.taskType === 'application');
    const cont = rows.filter((item) => item.taskType === 'continuation');
    const avg = (items) =>
      items.length
        ? Math.round((items.reduce((sum, item) => sum + Number(item.score), 0) / items.length) * 10) / 10
        : 0;
    buckets.push({
      start,
      end,
      label: shortDate(start),
      rangeLabel: `${shortDate(start)}–${shortDate(end)}`,
      appAvg: avg(app),
      contAvg: avg(cont),
      total: Math.round((avg(app) + avg(cont)) * 10) / 10,
      appCount: app.length,
      contCount: cont.length,
      count: rows.length,
    });
  }
  return buckets;
}

/** 最近 7 天的简要统计。 */
export function getRecent7Summary(history = getFormalHistory()) {
  const now = Date.now();
  const start = now - WEEK_MS;
  const resetAt = getScoreResetAt();
  const rows = history.filter((item) => item.date > start && item.date <= now && item.date > resetAt);
  const app = rows.filter((item) => item.taskType === 'application');
  const cont = rows.filter((item) => item.taskType === 'continuation');
  const avg = (items) =>
    items.length
      ? Math.round((items.reduce((sum, item) => sum + Number(item.score), 0) / items.length) * 10) / 10
      : 0;
  return {
    count: rows.length,
    appCount: app.length,
    contCount: cont.length,
    appAvg: avg(app),
    contAvg: avg(cont),
    total: Math.round((avg(app) + avg(cont)) * 10) / 10,
  };
}

/** 得分历史的重置时间：只影响图表，不删除正式批改历史。 */
export function getScoreResetAt() {
  try {
    return Number(localStorage.getItem(userScopedKey(SCORE_RESET_KEY))) || 0;
  } catch {
    return 0;
  }
}

export function resetScoreHistory() {
  try {
    localStorage.setItem(userScopedKey(SCORE_RESET_KEY), String(Date.now()));
  } catch {
    /* ignore */
  }
}

/** 练习（单句 / 分段）历史，与可重置的当前练习计数相互独立。 */
export function recordPracticeGrade({ type, mode, score, scoreMax, demo = false, durationSec = 0 }) {
  if (!['sentence', 'paragraph'].includes(type)) return null;
  const record = {
    id: uid('practice'),
    date: Date.now(),
    type,
    mode: mode === 'continuation' ? 'continuation' : 'application',
    score: Number(score) || 0,
    scoreMax: Number(scoreMax) || 0,
    demo: Boolean(demo),
    durationSec: Math.max(0, Math.round(Number(durationSec) || 0)),
  };
  cache.practice = sortPractice([record, ...cache.practice]).slice(0, 1000);
  void persist();
  return record;
}

export function getPracticeHistory() {
  return sortPractice(cache.practice);
}

export function clearPracticeHistory() {
  cache.practice = [];
  void persist();
}

export function summarizePracticeHistory(history = getPracticeHistory()) {
  const summarize = (type) => {
    const rows = history.filter((item) => item.type === type);
    const average = rows.length
      ? Math.round((rows.reduce((sum, item) => sum + Number(item.score), 0) / rows.length) * 10) / 10
      : 0;
    const ratio = rows.length
      ? Math.round(
          (rows.reduce((sum, item) => sum + Number(item.score) / (Number(item.scoreMax) || 1), 0) /
            rows.length) *
            100,
        )
      : 0;
    const durations = rows.map((item) => Number(item.durationSec) || 0).filter((seconds) => seconds > 0);
    const averageDuration = durations.length
      ? Math.round(durations.reduce((sum, seconds) => sum + seconds, 0) / durations.length)
      : 0;
    return { count: rows.length, average, ratio, averageDuration };
  };
  return {
    sentence: summarize('sentence'),
    paragraph: summarize('paragraph'),
    total: history.length,
  };
}

export { shortDate as formatShortDate };
