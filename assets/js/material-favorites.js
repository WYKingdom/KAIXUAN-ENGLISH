/**
 * 每位学习用户独立的素材收藏热度。
 * 收藏热度不再写进共享的 data/materials.json，而是按用户保存在本机 localStorage；
 * 首次使用时从素材自带的初始热度播种一次，之后各用户互不影响。
 */
import { userScopedKey } from './user.js';

const KEY = 'kaixuan.materialFavorites.v1';

function readMap() {
  try {
    const value = JSON.parse(localStorage.getItem(userScopedKey(KEY)) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeMap(map) {
  try {
    localStorage.setItem(userScopedKey(KEY), JSON.stringify(map));
  } catch (error) {
    console.warn('[素材收藏] 保存失败：', error);
  }
}

/** 第一次进入素材库时把素材自带的 score 作为当前用户的初始收藏数。 */
export function ensureUserFavorites(materials = []) {
  const storageKey = userScopedKey(KEY);
  try {
    if (localStorage.getItem(storageKey) !== null) return readMap();
  } catch {
    return readMap();
  }
  const map = {};
  for (const material of materials) {
    const initial = Number(material.score) || 0;
    if (initial > 0) map[material.id] = initial;
  }
  writeMap(map);
  return map;
}

export function getFavoriteMap() {
  return readMap();
}

export function getFavoriteCount(materialId) {
  return Number(readMap()[materialId]) || 0;
}

export function addFavorite(materialId) {
  const map = readMap();
  map[materialId] = (Number(map[materialId]) || 0) + 1;
  writeMap(map);
  return map[materialId];
}

export function favoriteMapForExport() {
  return readMap();
}
