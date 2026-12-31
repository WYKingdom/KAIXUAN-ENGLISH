/**
 * 一键加入素材的全局行为
 * ------------------------------------------------------------
 * 页面中任何带以下属性的按钮都会被自动接管：
 *   data-material-content  英文表达（必填）
 *   data-material-meaning  可选释义
 *   data-material-context  可选来源上下文（满分润色版 / 万能句 / 首页查词……）
 *
 * 默认调用 AI 整理（插件 materialAI）；关闭插件后直接放入“未分组”。
 */
import { addMaterialItem } from './api.js';
import { getSettings } from './store.js';
import { invalidateMaterialCache } from './material-store.js';
import { escapeHtml, icon, toast } from './utils.js';

const pendingButtons = new WeakSet();

function setButtonBusy(button, busy) {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = `<span class="spinner"></span><span>整理中…</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

/**
 * 把一段英文内容加入素材库。
 * @param {string} content
 * @param {{meaning?: string, context?: string, button?: HTMLElement}} options
 */
export async function addMaterialFromContent(content, { meaning = '', context = '', button = null } = {}) {
  const clean = String(content || '').trim();
  if (!clean) {
    toast('没有可加入的英文内容', 'warning');
    return null;
  }
  if (button && pendingButtons.has(button)) return null;
  if (button) pendingButtons.add(button);
  setButtonBusy(button, true);

  const settings = getSettings();
  const organize = settings.plugins?.materialAI !== false;
  try {
    const result = await addMaterialItem({
      content: clean,
      meaning,
      context,
      organize,
    });
    invalidateMaterialCache();
    window.dispatchEvent(new CustomEvent('kaixuan:materials-changed', { detail: result }));

    if (result.alreadyExists) {
      toast(`「${clean}」已在素材库「${result.groupName}」中`, 'info', 3500);
    } else if (result.organized) {
      toast(`已加入「${result.groupName}」${result.warning ? ` · ${result.warning}` : ''}`, result.warning ? 'warning' : 'success', 4500);
    } else {
      toast(
        `已加入「${result.groupName}」${result.warning ? ` · ${result.warning}` : '（AI 整理已关闭）'}`,
        result.warning ? 'warning' : 'success',
        4500,
      );
    }
    if (button && !result.alreadyExists) {
      setButtonBusy(button, false);
      button.classList.add('is-added');
      button.innerHTML = `${icon('check')}<span>已加入</span>`;
      setTimeout(() => {
        if (!button.isConnected) return;
        button.classList.remove('is-added');
        if (button.dataset.originalHtml) {
          button.innerHTML = button.dataset.originalHtml;
          delete button.dataset.originalHtml;
        }
      }, 2600);
      return result;
    }
    setButtonBusy(button, false);
    return result;
  } catch (error) {
    setButtonBusy(button, false);
    toast(error.message || '加入素材库失败', 'error', 5000);
    return null;
  } finally {
    if (button) pendingButtons.delete(button);
  }
}

/** 在 document 上委托所有 [data-material-content] 按钮。 */
export function initMaterialButtons() {
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-material-content]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    addMaterialFromContent(button.dataset.materialContent || '', {
      meaning: button.dataset.materialMeaning || '',
      context: button.dataset.materialContext || '',
      button,
    });
  });
}

/** 生成一个统一风格的“加入素材”小按钮 HTML。 */
export function addMaterialButtonHtml(content, { meaning = '', context = '', label = '加入素材', className = 'btn btn-ghost btn-sm' } = {}) {
  return `<button type="button" class="${escapeHtml(className)} add-material-btn"
    data-material-content="${escapeHtml(content)}"
    data-material-meaning="${escapeHtml(meaning)}"
    data-material-context="${escapeHtml(context)}"
    title="加入素材库（AI 自动整理）">${icon('plus')}<span>${escapeHtml(label)}</span></button>`;
}
