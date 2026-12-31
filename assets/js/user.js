/**
 * 本地学习用户切换
 * ------------------------------------------------------------
 * 用户列表保存在 data/users.json；当前用户 id 保存在浏览器 localStorage。
 * 每位用户的批改历史 / 练习历史在 data/history.json 中按 userId 分开，
 * 练习进度和作文草稿使用 localStorage 的 userId 后缀 key。
 */
import { getUsers, createLocalUser, updateLocalUser, deleteLocalUser } from './api.js';

const ACTIVE_KEY = 'kaixuan.activeUser.v1';
let usersCache = [];
let activeUserId = localStorage.getItem(ACTIVE_KEY) || '';

function fallbackUser() {
  return { id: 'default', name: '默认用户', avatar: '', createdAt: 1 };
}

export async function initializeUsers() {
  try {
    const data = await getUsers();
    usersCache = Array.isArray(data.users) && data.users.length ? data.users : [fallbackUser()];
  } catch (error) {
    console.warn('[用户] 读取失败，使用默认用户：', error);
    usersCache = [fallbackUser()];
  }
  if (!usersCache.some((user) => user.id === activeUserId)) {
    activeUserId = usersCache[0].id;
    localStorage.setItem(ACTIVE_KEY, activeUserId);
  }
  return usersCache;
}

export function getUsersList() {
  return usersCache.length ? [...usersCache] : [fallbackUser()];
}

export function getActiveUserId() {
  if (!activeUserId) {
    const stored = localStorage.getItem(ACTIVE_KEY);
    activeUserId = stored || 'default';
  }
  return activeUserId;
}

export function getActiveUser() {
  return getUsersList().find((user) => user.id === getActiveUserId()) || getUsersList()[0];
}

export async function switchUser(userId) {
  const user = getUsersList().find((item) => item.id === userId);
  if (!user) throw new Error('用户不存在');
  activeUserId = user.id;
  localStorage.setItem(ACTIVE_KEY, user.id);
  window.dispatchEvent(new CustomEvent('kaixuan:user-changed', { detail: user }));
  return user;
}

export async function addLocalUser(name) {
  const result = await createLocalUser(name);
  if (result.user && !usersCache.some((user) => user.id === result.user.id)) {
    usersCache.push(result.user);
  }
  await switchUser(result.user.id);
  return result.user;
}

export async function updateActiveUser(patch) {
  const userId = getActiveUserId();
  const result = await updateLocalUser(userId, patch);
  const index = usersCache.findIndex((user) => user.id === userId);
  if (index >= 0) usersCache[index] = result.user;
  window.dispatchEvent(new CustomEvent('kaixuan:user-updated', { detail: result.user }));
  return result.user;
}

export async function removeLocalUser(id, password) {
  const result = await deleteLocalUser(id, password);
  usersCache = Array.isArray(result.users) ? result.users : usersCache.filter((user) => user.id !== id);
  Object.keys(localStorage)
    .filter((key) => key.endsWith(`:${id}`))
    .forEach((key) => localStorage.removeItem(key));
  if (getActiveUserId() === id) {
    activeUserId = usersCache[0]?.id || 'default';
    localStorage.setItem(ACTIVE_KEY, activeUserId);
  }
  window.dispatchEvent(new CustomEvent('kaixuan:user-changed', { detail: getActiveUser() }));
  return result;
}

/** 把上传图片裁成正方形并压缩为 256px JPEG data URL，供本地用户头像使用。 */
export function prepareAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('请选择图片文件'));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error('头像图片不能超过 8 MB'));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const size = Math.min(image.width, image.height);
        const sourceX = (image.width - size) / 2;
        const sourceY = (image.height - size) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const context = canvas.getContext('2d');
        context.drawImage(image, sourceX, sourceY, size, size, 0, 0, 256, 256);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('头像图片读取失败'));
    };
    image.src = objectUrl;
  });
}

/** 给 localStorage 数据加当前用户维度。 */
export function userScopedKey(baseKey) {
  return `${baseKey}:${getActiveUserId()}`;
}
