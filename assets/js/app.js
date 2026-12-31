/**
 * 凯旋英语 · 前端入口与路由
 * ------------------------------------------------------------
 * 使用 hash 路由（#/home、#/grade、#/practice、#/settings），无需构建工具。
 * 调试：每个视图在 assets/js/views/ 下；路由表在 ROUTES 中。
 */
import { getPublicConfig } from './api.js';
import {
  getSettings,
  applySettings,
} from './store.js';
import { audioManager } from './audio.js';
import {
  escapeHtml,
  hydrateIcons,
  icon,
  toast,
} from './utils.js';
import { initMaterialButtons } from './material-actions.js';
import { installWordHelper } from './word-helper.js';
import { initializeHeaderSearch, setHeaderSearchVisible } from './header-search.js';
import * as homeView from './views/home.js';
import * as gradingView from './views/grading.js';
import * as practiceView from './views/practice.js';
import * as settingsView from './views/settings.js';
import { initializeUsers } from './user.js';
import { loadHistory } from './history.js';

const appRoot = document.getElementById('app');
const header = document.getElementById('siteHeader');
const nav = document.getElementById('siteNav');
const menuToggle = document.getElementById('menuToggle');
const modeBadge = document.getElementById('modeBadge');
const modeBadgeText = document.getElementById('modeBadgeText');
const miniPlayer = document.getElementById('miniPlayer');
const miniPlay = document.getElementById('miniPlay');
const miniMute = document.getElementById('miniMute');
const miniTrack = document.getElementById('miniTrack');
const miniPrev = document.getElementById('miniPrev');
const miniNext = document.getElementById('miniNext');
const miniOrder = document.getElementById('miniOrder');
const miniList = document.getElementById('miniList');
const miniCount = document.getElementById('miniCount');
const miniPlaylist = document.getElementById('miniPlaylist');

const ROUTES = {
  home: homeView,
  grade: gradingView,
  practice: practiceView,
  settings: settingsView,
};

const SECTION_TITLES = {
  home: '主页',
  grade: '作文批改',
  practice: '作文练习',
  settings: '设置',
};

const ORDER_LABELS = {
  sequence: '顺序',
  repeat: '单曲',
  shuffle: '随机',
};

function renderPlaylist(state) {
  if (!miniPlaylist) return;
  if (!state.track || !state.tracks.length) {
    miniPlaylist.hidden = true;
    miniPlaylist.innerHTML = '';
    return;
  }
  miniPlaylist.innerHTML = `
    <div class="mini-playlist-head">
      <strong>歌单 · ${state.tracks.length} 首</strong>
      <button type="button" class="icon-btn" data-playlist-close aria-label="关闭歌单">${icon('x')}</button>
    </div>
    <div class="mini-playlist-list">
      ${state.tracks
        .map(
          (track, index) => `
            <button type="button" class="mini-playlist-item ${index === state.currentIndex ? 'active' : ''}" data-playlist-index="${index}">
              <span class="mini-playlist-index">${index === state.currentIndex && state.playing ? icon('volume') : index + 1}</span>
              <span class="mini-playlist-name">${escapeHtml(track.name.replace(/\.[^.]+$/, ''))}</span>
              ${index === state.currentIndex ? '<span class="mini-playlist-now">播放中</span>' : ''}
            </button>`,
        )
        .join('')}
    </div>
    <p class="mini-playlist-note">播放顺序：${ORDER_LABELS[state.order] || '顺序'} · 音频保存在本机浏览器</p>`;
  hydrateIcons(miniPlaylist);
}

let publicConfig = null;
let routeToken = 0;
let currentAbort = null;
let activeCtx = null;

/* ------------------------------- 路由解析 ------------------------------- */
function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return ['home'];
  return raw
    .split('?')[0]
    .split('/')
    .map((item) => decodeURIComponent(item))
    .filter(Boolean);
}

function activeSection(segments) {
  const section = segments[0] || 'home';
  return ROUTES[section] ? section : 'home';
}

function updateNav(segments) {
  const section = activeSection(segments);
  document.querySelectorAll('[data-nav]').forEach((link) => {
    const active = link.dataset.nav === section;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  setHeaderSearchVisible(section === 'grade' || section === 'practice');
  requestAnimationFrame(updateNavSlider);
  closeMobileNav();
}

function updateNavSlider() {
  const navEl = document.getElementById('siteNav');
  const slider = document.getElementById('navSlider');
  if (!navEl || !slider) return;
  const active = navEl.querySelector('a.active');
  if (!active || window.matchMedia('(max-width: 820px)').matches) {
    slider.style.opacity = '0';
    return;
  }
  const parent = navEl.getBoundingClientRect();
  const rect = active.getBoundingClientRect();
  slider.style.opacity = '1';
  slider.style.width = `${rect.width}px`;
  slider.style.height = `${rect.height}px`;
  slider.style.transform = `translate(${rect.left - parent.left}px, ${rect.top - parent.top}px)`;
}

function closeMobileNav() {
  nav?.classList.remove('open');
  menuToggle?.setAttribute('aria-expanded', 'false');
  menuToggle?.setAttribute('aria-label', '打开导航菜单');
}

/* ------------------------------- 文件缺失视图 ------------------------------- */
function renderNotFound(page, segments) {
  page.innerHTML = `
    <div class="page">
      <div class="empty-state" style="margin-top:50px;padding:70px 20px">
        <div class="empty-ico">${icon('search')}</div>
        <h3>页面走丢了</h3>
        <p>没有找到「${escapeHtml(segments.join('/') || '这个页面')}」。可能是链接输错了，回到首页重新开始吧。</p>
        <a class="btn btn-primary btn-sm" href="#/home">返回首页</a>
      </div>
    </div>`;
  hydrateIcons(page);
}

function pageLoadingHtml(label = '正在加载') {
  return `
    <div class="page-loading">
      <span class="spinner"></span>
      <p style="margin:0">${label}…</p>
    </div>`;
}

/* ------------------------------- 配置与模式徽标 ------------------------------- */
function updateModeBadge() {
  if (!modeBadge || !modeBadgeText) return;
  const ai = publicConfig?.ai || {};
  const demo = !(ai.configured ?? publicConfig?.deepseek?.configured);
  modeBadge.classList.toggle('is-demo', demo);
  modeBadgeText.textContent = demo ? '演示模式' : ai.provider === 'local' ? '本地模型' : 'AI 已连接';
  modeBadge.title = demo
    ? '当前模型来源尚未配置，点击去设置'
    : `${ai.label || 'AI'} ${ai.model || ''} 已连接 · 点击去设置`;
}

async function refreshConfig() {
  try {
    publicConfig = await getPublicConfig();
  } catch (error) {
    console.warn('[配置] 无法读取服务端配置：', error);
    publicConfig = publicConfig || { ai: { configured: false }, deepseek: { configured: false }, demoMode: true };
  }
  updateModeBadge();
  return publicConfig;
}

/* ------------------------------- 背景音乐迷你播放器 ------------------------------- */
function updateMiniPlayer() {
  if (!miniPlayer) return;
  const settings = getSettings();
  const enabled = Boolean(settings.plugins?.music);
  const state = audioManager.getState();
  if (!enabled || !state.track || !state.tracks.length) {
    miniPlayer.hidden = true;
    if (miniPlaylist) miniPlaylist.hidden = true;
    return;
  }
  miniPlayer.hidden = false;
  miniPlayer.classList.toggle('paused', !state.playing);
  miniTrack.textContent = state.track.name.replace(/\.[^.]+$/, '');
  if (miniCount) miniCount.textContent = `${state.currentIndex + 1}/${state.tracks.length}`;
  if (miniOrder) {
    miniOrder.textContent = ORDER_LABELS[state.order] || '顺序';
    miniOrder.title = `播放顺序：${ORDER_LABELS[state.order] || '顺序'}（点击切换）`;
  }
  miniPlay.innerHTML = icon(state.playing ? 'pause' : 'play');
  miniPlay.setAttribute('aria-label', state.playing ? '暂停背景音乐' : '播放背景音乐');
  if (miniPlaylist && !miniPlaylist.hidden) renderPlaylist(state);
  document.documentElement.classList.toggle('music-playing', state.playing);
}

function bindChrome() {
  menuToggle?.addEventListener('click', () => {
    const open = !nav?.classList.contains('open');
    nav?.classList.toggle('open', open);
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  });

  document.addEventListener('click', (event) => {
    if (!nav?.classList.contains('open')) return;
    if (nav.contains(event.target) || menuToggle?.contains(event.target)) return;
    closeMobileNav();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMobileNav();
  });

  nav?.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMobileNav();
  });

  document.addEventListener('click', (event) => {
    if (!nav?.classList.contains('open')) return;
    if (header?.contains(event.target)) return;
    closeMobileNav();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav?.classList.contains('open')) closeMobileNav();
  });

  miniPlay?.addEventListener('click', async () => {
    try {
      await audioManager.toggle();
    } catch (error) {
      toast(error.message || '播放失败', 'error');
    }
  });

  miniPrev?.addEventListener('click', () => audioManager.previous().catch(() => {}));
  miniNext?.addEventListener('click', () => audioManager.next().catch(() => {}));
  miniOrder?.addEventListener('click', () => {
    const order = audioManager.cycleOrder();
    toast(`播放顺序：${ORDER_LABELS[order] || '顺序'}`, 'info', 1800);
  });
  miniList?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!miniPlaylist) return;
    const willOpen = miniPlaylist.hidden;
    miniPlaylist.hidden = !willOpen;
    if (willOpen) renderPlaylist(audioManager.getState());
  });
  miniPlaylist?.addEventListener('click', async (event) => {
    if (event.target.closest('[data-playlist-close]')) {
      miniPlaylist.hidden = true;
      return;
    }
    const item = event.target.closest('[data-playlist-index]');
    if (item) {
      try {
        await audioManager.playIndex(Number(item.dataset.playlistIndex));
        renderPlaylist(audioManager.getState());
      } catch (error) {
        toast(error.message || '播放失败', 'error');
      }
    }
  });
  document.addEventListener('click', (event) => {
    if (!miniPlaylist || miniPlaylist.hidden) return;
    if (miniPlaylist.contains(event.target) || miniList?.contains(event.target)) return;
    miniPlaylist.hidden = true;
  });

  miniMute?.addEventListener('click', () => {
    audioManager.pause();
  });

  window.addEventListener('kaixuan:settings', () => {
    updateMiniPlayer();
  });
  audioManager.subscribe(() => updateMiniPlayer());
}

/* ------------------------------- 路由渲染 ------------------------------- */
async function renderRoute() {
  const segments = parseHash();
  const section = segments[0] || 'home';
  const view = ROUTES[section];
  const token = ++routeToken;

  // 清理上一页的弹窗和事件监听。
  document.querySelectorAll('#modalRoot dialog').forEach((dialog) => dialog.close());
  document.getElementById('modalRoot').innerHTML = '';
  if (currentAbort) currentAbort.abort();
  const routeAbort = new AbortController();
  currentAbort = routeAbort;

  updateNav(segments);
  document.title = view
    ? `${SECTION_TITLES[section] || '主页'} · 凯旋英语`
    : '页面未找到 · 凯旋英语';

  // 每次路由使用独立容器：异步视图晚到时不会覆盖新页面。
  const page = document.createElement('div');
  page.className = 'route-view';
  appRoot.replaceChildren(page);
  page.innerHTML = pageLoadingHtml();

  const ctx = {
    get config() {
      return publicConfig;
    },
    get signal() {
      return routeAbort.signal;
    },
    navigate(path) {
      const target = path.startsWith('#') ? path : `#${path.startsWith('/') ? path : `/${path}`}`;
      window.location.hash = target;
    },
    refreshConfig,
    isPluginEnabled(id) {
      return Boolean(getSettings().plugins?.[id]);
    },
    toast,
    audio: audioManager,
  };
  activeCtx = ctx;
  window.dispatchEvent(new CustomEvent('kaixuan:route'));

  try {
    if (!view) {
      renderNotFound(page, segments);
      return;
    }
    await view.mount(page, ctx, segments.slice(1));
    if (token !== routeToken) return;
    hydrateIcons(page);
    // 只滚动到顶部；视图内部的平滑滚动由视图自己处理。
    window.scrollTo({ top: 0, behavior: 'auto' });
  } catch (error) {
    console.error('[路由] 页面加载失败：', error);
    if (token !== routeToken) return;
    page.innerHTML = `
      <div class="page">
        <div class="result-error" style="margin-top:40px">
          <h3>页面加载失败</h3>
          <p>${escapeHtml(error.message || '未知错误')}</p>
          <button type="button" class="btn btn-primary" id="reloadPage">重新加载</button>
        </div>
      </div>`;
    page.querySelector('#reloadPage')?.addEventListener('click', () => renderRoute());
  }
}

/* ------------------------------- 启动 ------------------------------- */
async function init() {
  applySettings(getSettings());
  hydrateIcons(document);
  bindChrome();
  initMaterialButtons();
  installWordHelper(() => activeCtx);
  initializeHeaderSearch();
  window.addEventListener('resize', updateNavSlider);
  updateMiniPlayer();
  await audioManager.ready;
  updateMiniPlayer();
  await refreshConfig();
  await initializeUsers();
  await loadHistory();
  if (!window.location.hash) {
    window.history.replaceState(null, '', '#/home');
  }
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}

init();

// 暴露到 window 便于调试（不会泄露 API Key）。
window.kaixuan = {
  showConfig: () => publicConfig,
  reload: () => renderRoute(),
  audio: audioManager,
};
