/**
 * 作文批改草稿缓存
 * ------------------------------------------------------------
 * 正式作文的题目、正文 / 两段续写会自动保存在当前用户本机，
 * 去设置页或其他页面再返回时会恢复当前进度。
 * 图片文件不写入草稿；OCR 后的文字会正常保存。
 */
import { userScopedKey } from './user.js';

const TYPES = {
  application: 'kaixuan.draft.application.v1',
  continuation: 'kaixuan.draft.continuation.v1',
};

const PRACTICE_TYPES = {
  sentence: 'kaixuan.draft.practice.sentence.v1',
  paragraph: 'kaixuan.draft.practice.paragraph.v1',
};

function key(type) {
  return userScopedKey(TYPES[type] || TYPES.application);
}

export function loadEssayDraft(type) {
  try {
    const raw = localStorage.getItem(key(type));
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function saveEssayDraft(type, data) {
  try {
    localStorage.setItem(
      key(type),
      JSON.stringify({
        ...data,
        updatedAt: Date.now(),
      }),
    );
    return true;
  } catch (error) {
    console.warn('[草稿] 保存失败：', error);
    return false;
  }
}

export function clearEssayDraft(type) {
  try {
    localStorage.removeItem(key(type));
  } catch {
    /* ignore */
  }
}

/** 练习草稿：保存当前题目、作答和模式，返回练习页时直接显示编辑界面。 */
export function loadPracticeDraft(practiceType) {
  try {
    const raw = localStorage.getItem(userScopedKey(PRACTICE_TYPES[practiceType] || PRACTICE_TYPES.sentence));
    if (!raw) return null;
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function savePracticeDraft(practiceType, data) {
  try {
    localStorage.setItem(
      userScopedKey(PRACTICE_TYPES[practiceType] || PRACTICE_TYPES.sentence),
      JSON.stringify({ ...data, updatedAt: Date.now() }),
    );
  } catch (error) {
    console.warn('[练习草稿] 保存失败：', error);
  }
}

export function clearPracticeDraft(practiceType) {
  try {
    localStorage.removeItem(userScopedKey(PRACTICE_TYPES[practiceType] || PRACTICE_TYPES.sentence));
  } catch {
    /* ignore */
  }
}
