/**
 * 本地设置与练习进度（localStorage）
 * ------------------------------------------------------------
 * - 设置：主题、字号、插件开关、音乐音量
 * - 练习进度：单句 / 分段练习的累计题数与得分
 * - 最近搜索：首页查词历史
 *
 * 素材库不在这里：它保存在网站文件 data/materials.json 中，
 * 由 material-store.js 通过服务端 API 读写，便于整体复制和备份。
 */
import { defaultPluginState } from './plugins.js';
import { userScopedKey } from './user.js';

const KEYS = {
  settings: 'kaixuan.settings.v1',
  searches: 'kaixuan.searches.v1',
};

export const DEFAULT_SETTINGS = {
  theme: 'blue',
  fontSize: 100,
  musicVolume: 45,
  dictionaryMode: 'bilingual',
  gradeStyle: 'tier',
  plugins: defaultPluginState(),
};

const LEGACY_PRACTICE_KEY = 'kaixuan.practice.v1';
function practiceKey() {
  return userScopedKey('kaixuan.practice.v1');
}

function readPracticeData() {
  const scoped = read(practiceKey(), null);
  if (scoped !== null) return scoped || {};
  const legacy = read(LEGACY_PRACTICE_KEY, null);
  if (legacy) {
    write(practiceKey(), legacy);
    try {
      localStorage.removeItem(LEGACY_PRACTICE_KEY);
    } catch {
      /* ignore */
    }
    return legacy;
  }
  return {};
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    console.warn(`[本地数据] 读取 ${key} 失败：`, error);
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`[本地数据] 写入 ${key} 失败：`, error);
    return false;
  }
}

/* ------------------------------- 设置 ------------------------------- */
export function getSettings() {
  const saved = read(KEYS.settings, {});
  const plugins = { ...defaultPluginState(), ...DEFAULT_SETTINGS.plugins, ...(saved.plugins || {}) };
  // 兼容：旧版“续写题目概括”单独保存在 historySummary，现迁入插件开关。
  if (saved.plugins?.historySummary === undefined && typeof saved.historySummary === 'boolean') {
    plugins.historySummary = saved.historySummary;
  }
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    plugins,
    historySummary: plugins.historySummary !== false,
  };
}

export function saveSettings(patch) {
  const current = getSettings();
  const next = { ...current, ...patch };
  if (patch.plugins) next.plugins = { ...current.plugins, ...patch.plugins };
  next.historySummary = next.plugins.historySummary !== false;
  write(KEYS.settings, next);
  applySettings(next);
  return next;
}

export function setPluginEnabled(id, enabled) {
  const settings = getSettings();
  const plugins = { ...settings.plugins, [id]: Boolean(enabled) };
  return saveSettings({ plugins });
}

/** 把主题 / 字号应用到 DOM。 */
export function applySettings(settings = getSettings()) {
  const theme = ['blue', 'parchment', 'nature', 'night'].includes(settings.theme)
    ? settings.theme
    : 'blue';
  const scale = Math.min(125, Math.max(85, Number(settings.fontSize) || 100)) / 100;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.gradeStyle = settings.gradeStyle === 'rank' ? 'rank' : 'tier';
  document.documentElement.style.setProperty('--font-scale', String(scale));
  const themeColor = theme === 'parchment' ? '#9c5f2c' : theme === 'nature' ? '#2f7d4f' : '#2456d9';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeColor);
  window.dispatchEvent(new CustomEvent('kaixuan:settings', { detail: settings }));
}

/* ------------------------------- 练习进度 ------------------------------- */
const DEFAULT_PRACTICE = {
  sentence: { round: 1, graded: 0, totalScore: 0, totalMax: 0 },
  paragraph: { round: 1, graded: 0, totalScore: 0, totalMax: 0 },
};

export function getPracticeStats() {
  const saved = readPracticeData();
  return {
    sentence: { ...DEFAULT_PRACTICE.sentence, ...(saved.sentence || {}) },
    paragraph: { ...DEFAULT_PRACTICE.paragraph, ...(saved.paragraph || {}) },
  };
}

export function updatePracticeStat(type, patch) {
  const stats = getPracticeStats();
  const current = stats[type] || { ...DEFAULT_PRACTICE.sentence };
  const next = {
    ...stats,
    [type]: { ...current, ...patch },
  };
  write(practiceKey(), next);
  return next[type];
}

export function resetPracticeStats(type) {
  const stats = getPracticeStats();
  const next = {
    ...stats,
    [type]: { ...DEFAULT_PRACTICE[type] },
  };
  write(practiceKey(), next);
  return next[type];
}

/* ------------------------------- 搜索历史 ------------------------------- */
export function getRecentSearches() {
  const list = read(KEYS.searches, []);
  return Array.isArray(list) ? list : [];
}

export function addRecentSearch(word) {
  const clean = String(word || '').trim();
  if (!clean) return;
  const list = getRecentSearches().filter((item) => item.toLowerCase() !== clean.toLowerCase());
  list.unshift(clean);
  write(KEYS.searches, list.slice(0, 8));
}
