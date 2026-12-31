/**
 * 素材库数据层（服务端文件版）
 * ------------------------------------------------------------
 * 素材库保存在项目文件 data/materials.json 中，网站内增删改会写回该文件，
 * 因此直接复制整个网站目录就能带走素材库。
 */
import { getMaterialLibrary, saveMaterialLibrary } from './api.js';

export const DEFAULT_GROUP_ID = 'default';

let cache = null;

function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

/** 读取素材库。返回一份可安全修改的副本。 */
export async function loadMaterialLibrary({ force = false } = {}) {
  if (!cache || force) {
    const library = await getMaterialLibrary();
    cache = {
      version: Number(library.version) || 1,
      meta: library.meta || {},
      groups: Array.isArray(library.groups) ? library.groups : [],
      materials: Array.isArray(library.materials) ? library.materials : [],
    };
  }
  return clone(cache);
}

/** 保存整份素材库并更新内存缓存。 */
export async function persistMaterialLibrary(library) {
  const response = await saveMaterialLibrary(library);
  cache = response.library || library;
  return clone(cache);
}

/** 通过“一键加入素材”写入后清空缓存，下次打开素材库会重新读取文件。 */
export function invalidateMaterialCache() {
  cache = null;
}

/** 生成前端新条目的 id。 */
export function makeMaterialId(prefix = 'item') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** 分组名称。 */
export function getGroupName(library, groupId) {
  if (groupId === 'all') return '全部素材';
  return library.groups.find((group) => group.id === groupId)?.name || '未分组';
}

/** 默认排序：有收藏热度的优先（分高在前），其余按最近修改排序。 */
export function sortMaterials(materials, mode = 'default') {
  const list = [...materials];
  const scoreOf = (material) => Number(material.userScore ?? material.score) || 0;
  if (mode === 'time') return list.sort((a, b) => b.updatedAt - a.updatedAt);
  if (mode === 'score') return list.sort((a, b) => scoreOf(b) - scoreOf(a) || b.updatedAt - a.updatedAt);
  return list.sort((a, b) => {
    if (Boolean(a.isNew) !== Boolean(b.isNew)) return b.isNew ? 1 : -1;
    const aScore = scoreOf(a);
    const bScore = scoreOf(b);
    if (aScore > 0 && bScore > 0 && aScore !== bScore) return bScore - aScore;
    if ((aScore > 0) !== (bScore > 0)) return bScore > 0 ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
}

export function materialsInGroup(library, groupId) {
  return groupId === 'all'
    ? library.materials
    : library.materials.filter((material) => material.groupId === groupId);
}

export async function getMaterialCount() {
  try {
    const library = await loadMaterialLibrary();
    return library.materials.length;
  } catch {
    return 0;
  }
}
