/**
 * 顶部导航查词搜索
 * ------------------------------------------------------------
 * 只在作文批改 / 作文练习页面显示。桌面端是紧凑搜索栏，手机端点击放大镜
 * 展开输入框；查询结果悬浮在当前页面上方，不跳转页面。
 */
import { lookupWord } from './api.js';
import {
  dictionaryHtml,
  dictionaryLoadingHtml,
  dictionaryErrorHtml,
  bindDictionaryAudio,
} from './components.js';
import { getSettings } from './store.js';
import { hydrateIcons, toast } from './utils.js';

let root = null;
let form = null;
let input = null;
let panel = null;
let toggle = null;
let closeButton = null;
let modeSelect = null;
let outsideBound = false;

function closePanel() {
  if (!panel) return;
  panel.hidden = true;
  panel.innerHTML = '';
}

function closeSearch({ keepMobileOpen = false } = {}) {
  closePanel();
  if (!keepMobileOpen) {
    if (modeSelect) {
      modeSelect.value = getSettings().dictionaryMode === 'english' ? 'english' : 'bilingual';
    }
    root?.classList.remove('open');
    toggle?.setAttribute('aria-expanded', 'false');
  }
}

async function search(word) {
  const query = String(word || '').trim();
  if (!query) {
    toast('请输入要查询的英文或中文', 'warning');
    input?.focus();
    return;
  }
  if (!panel) return;
  const settings = getSettings();
  panel.hidden = false;
  panel.innerHTML = dictionaryLoadingHtml(query);
  hydrateIcons(panel);
  try {
    const data = await lookupWord(query, {
      mode: modeSelect?.value === 'english' ? 'english' : 'bilingual',
    });
    panel.innerHTML = dictionaryHtml(data, {
      showExamples: Boolean(settings.plugins?.examples),
    });
    bindDictionaryAudio(panel);
    hydrateIcons(panel);
  } catch (error) {
    panel.innerHTML = dictionaryErrorHtml(error.message, query);
    hydrateIcons(panel);
  }
}

export function initializeHeaderSearch() {
  root = document.getElementById('navSearch');
  form = document.getElementById('navSearchForm');
  input = document.getElementById('navSearchInput');
  panel = document.getElementById('navSearchPanel');
  toggle = document.getElementById('navSearchToggle');
  closeButton = document.getElementById('navSearchClose');
  modeSelect = document.getElementById('navSearchMode');
  if (!root || !form || !input || !panel) return;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search(input.value);
  });

  toggle?.addEventListener('click', (event) => {
    event.stopPropagation();
    const willOpen = !root.classList.contains('open');
    root.classList.toggle('open', willOpen);
    toggle.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      if (modeSelect) {
        modeSelect.value = getSettings().dictionaryMode === 'english' ? 'english' : 'bilingual';
      }
      setTimeout(() => input.focus(), 30);
    } else {
      closeSearch();
    }
  });
  closeButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    closeSearch();
  });

  root.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  if (!outsideBound) {
    outsideBound = true;
    document.addEventListener('click', (event) => {
      if (!root || root.hidden) return;
      if (!root.contains(event.target)) closeSearch();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeSearch();
    });
    window.addEventListener('kaixuan:route', () => closeSearch());
  }
}

/** 根据当前页面显示 / 隐藏顶部查词框。 */
export function setHeaderSearchVisible(visible) {
  if (!root) root = document.getElementById('navSearch');
  if (!root) return;
  root.hidden = !visible;
  if (!visible) closeSearch();
  if (!visible) {
    if (!input) input = document.getElementById('navSearchInput');
    if (input) input.value = '';
  }
}

/** 手机端输入框展开时，给面板留出空间。 */
export function refreshHeaderSearchLayout() {
  if (!root) return;
  closePanel();
}
