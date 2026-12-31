/**
 * 设置
 * ------------------------------------------------------------
 * 主题、字体大小、DeepSeek API Key、背景音乐、插件管理。
 * 注意：API Key 通过本地服务端写入 config.json，浏览器不保存完整 Key。
 */
import {
  getSettings,
  saveSettings,
  setPluginEnabled,
} from '../store.js';
import {
  getPublicConfig,
  saveApiKey,
  clearApiKey,
  setAiProvider,
  saveLocalModelSettings,
  testLocalModelConnection,
  getTokenUsage,
  resetTokenUsage,
  updateHomeContent,
} from '../api.js';
import { audioManager } from '../audio.js';
import {
  getAllPlugins,
  getPluginMeta,
  addCustomPlugin,
  removeCustomPlugin,
  buildPluginPrompt,
} from '../plugins.js';
import {
  getUsersList,
  getActiveUser,
  getActiveUserId,
  switchUser,
  addLocalUser,
  removeLocalUser,
  updateActiveUser,
  prepareAvatar,
} from '../user.js';
import {
  getFormalHistory,
  getWeeklyScoreSeries,
  getRecent7Summary,
  summarizePracticeHistory,
  clearFormalHistory,
  clearPracticeHistory,
  deleteFormalRecord,
  fillMissingContinuationSummaries,
  fillMissingSourcePrompts,
  loadHistory,
  flushHistory,
  resetScoreHistory,
} from '../history.js';
import { scoreChartHtml } from '../score-chart.js';
import { gradeResultHtml, bindGradeResult } from '../components.js';
import { exportReportPdf } from '../report-export.js';
import { tokenUsageHtml as renderTokenUsageHtml } from '../usage-view.js';
import {
  GRADE_STYLES,
  gradeBadgeHtml,
  normalizeGradeStyle,
} from '../grade-style.js';
import { getVocabulary } from '../vocabulary.js';
import {
  loadMaterialLibrary,
  persistMaterialLibrary,
  makeMaterialId,
} from '../material-store.js';
import { getFavoriteMap } from '../material-favorites.js';
import { exportMaterialsExcel } from '../material-export.js';
import { parseMaterialImportFile } from '../material-import.js';
import {
  escapeHtml,
  hydrateIcons,
  icon,
  toast,
  confirmDialog,
  debounce,
  openDialog,
  formatDateTime,
  copyText,
  downloadText,
} from '../utils.js';

const THEMES = [
  { id: 'blue', name: '蓝白现代风', description: '清爽、专注', swatchAccent: '#2456d9', swatchPaper: '#f3f6fc' },
  { id: 'parchment', name: '淡黄羊皮纸风', description: '温暖、纸感', swatchAccent: '#9c5f2c', swatchPaper: '#f6efe2' },
  { id: 'nature', name: '浅绿自然风', description: '柔和、护眼', swatchAccent: '#2f7d4f', swatchPaper: '#eef5ed' },
  { id: 'night', name: '夜晚深色风', description: '黑底白字、低光环境', swatchAccent: '#7aa2ff', swatchPaper: '#070b12' },
];

function formatSize(bytes) {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function pluginListHtml(settings) {
  return getAllPlugins().map((plugin) => {
    const enabled = Boolean(settings.plugins?.[plugin.id]);
    return `
      <div class="plugin-item">
        <span class="plugin-ico">${icon(plugin.icon || 'puzzle')}</span>
        <div class="plugin-info">
          <strong>${escapeHtml(plugin.name)}${plugin.custom ? '<span class="plugin-custom-badge">自定义</span>' : ''}</strong>
          <span>${escapeHtml(plugin.description)}</span>
        </div>
        ${plugin.custom ? `<button type="button" class="plugin-delete" data-remove-plugin="${plugin.id}" aria-label="删除插件 ${escapeHtml(plugin.name)}" title="删除自定义插件">${icon('trash')}</button>` : ''}
        <label class="switch" aria-label="启用或关闭 ${escapeHtml(plugin.name)}">
          <input type="checkbox" data-plugin="${plugin.id}" ${enabled ? 'checked' : ''} />
          <span class="switch-track"></span>
        </label>
      </div>`;
  }).join('');
}

function musicHtml(audioState, pluginEnabled) {
  const orderLabels = { sequence: '顺序播放', repeat: '单曲循环', shuffle: '随机播放' };
  if (!pluginEnabled) {
    return `<div class="music-empty">背景音乐插件已关闭。开启下方插件后即可上传本地音频。</div>`;
  }
  if (!audioState.tracks?.length) {
    return `
      <div class="music-empty">
        <p style="margin:0 0 12px">还没有上传背景音乐。支持一次选择多首 MP3 / M4A / WAV，单个最大 40 MB。</p>
        <button type="button" class="btn btn-soft btn-sm" data-music-upload>${icon('upload')}上传音乐</button>
      </div>`;
  }
  const trackList = (audioState.tracks || [])
    .map(
      (track, index) => `
        <button type="button" class="music-track ${index === audioState.currentIndex ? 'active' : ''}" data-music-track-index="${index}">
          <span class="music-track-index">${index === audioState.currentIndex && audioState.playing ? icon('volume') : index + 1}</span>
          <span class="music-track-name">${escapeHtml(track.name.replace(/\.[^.]+$/, ''))}</span>
          <span class="tiny muted">${formatSize(track.size)}</span>
        </button>`,
    )
    .join('');
  return `
    <div class="music-current">
      <span class="music-cover">${icon('music')}</span>
      <div class="music-meta">
        <strong title="${escapeHtml(audioState.track.name)}">${escapeHtml(audioState.track.name)}</strong>
        <span>${formatSize(audioState.track.size)} · 第 ${audioState.currentIndex + 1} / ${audioState.tracks.length} 首 · ${orderLabels[audioState.order] || '顺序播放'}</span>
      </div>
      <button type="button" class="icon-btn" data-music-remove aria-label="移除背景音乐" title="移除音乐">${icon('trash')}</button>
    </div>
    <div class="music-controls">
      <button type="button" class="icon-btn" data-music-prev aria-label="上一首" title="上一首">${icon('chevronLeft')}</button>
      <button type="button" class="btn btn-primary btn-sm" data-music-toggle>${icon(audioState.playing ? 'pause' : 'play')}${audioState.playing ? '暂停' : '播放'}</button>
      <button type="button" class="icon-btn" data-music-next aria-label="下一首" title="下一首">${icon('chevronRight')}</button>
      <button type="button" class="btn btn-ghost btn-sm" data-music-order>${icon('refresh')}${orderLabels[audioState.order] || '顺序播放'}</button>
      <span class="tiny muted">音量</span>
      <input type="range" id="musicVolume" min="0" max="100" value="${audioState.volume}" aria-label="背景音乐音量" />
      <button type="button" class="btn btn-ghost btn-sm" data-music-upload>${icon('upload')}添加音乐</button>
    </div>
    <div class="music-playlist">${trackList}</div>
    <div class="key-actions">
      <span class="tiny muted">${audioState.playing ? '正在播放。切换到其他页面音乐也会继续。' : '音乐已暂停。'}</span>
    </div>`;
}

function keyStatusHtml(config) {
  const configured = Boolean(config?.deepseek?.configured);
  return `
    <div class="status-line ${configured ? '' : 'demo'}">
      <span class="mode-dot"></span>
      <span>${configured ? `已配置 DeepSeek API Key（${escapeHtml(config.deepseek.model || 'deepseek-chat')}）` : '未配置 DeepSeek API Key；选择云端时会使用演示模式'}</span>
    </div>`;
}

function historyGroupKey(record) {
  const prompt = String(record?.prompt || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return `${record?.taskType === 'continuation' ? 'continuation' : 'application'}|${prompt || '（无题目）'}`;
}

function groupFormalHistory(history) {
  const map = new Map();
  for (const record of history) {
    const key = historyGroupKey(record);
    if (!map.has(key)) {
      map.set(key, {
        key,
        taskType: record.taskType === 'continuation' ? 'continuation' : 'application',
        prompt: record.prompt || '',
        records: [],
      });
    }
    map.get(key).records.push(record);
  }
  return [...map.values()]
    .map((group) => {
      const records = [...group.records].sort((a, b) => Number(b.date) - Number(a.date));
      const best = records.reduce(
        (winner, item) => (!winner || Number(item.score) > Number(winner.score) ? item : winner),
        null,
      );
      return {
        ...group,
        records,
        latest: records[0],
        best,
        summary: records.find((item) => item.summary)?.summary || '',
      };
    })
    .sort((a, b) => Number(b.latest.date) - Number(a.latest.date));
}

function formalHistoryRowsHtml(
  history,
  { openKeys = new Set(), summaryEnabled = true, gradeStyle = 'tier' } = {},
) {
  if (!history.length) {
    return `<div class="history-empty">还没有正式作文批改记录。完成一次应用文或读后续写批改后，这里会自动保存题目、分数和原文。</div>`;
  }
  return groupFormalHistory(history)
    .map((group) => {
      const label = group.taskType === 'continuation' ? '读后续写' : '应用文';
      const count = group.records.length;
      const isContinuation = group.taskType === 'continuation';
      const showSummary = isContinuation && summaryEnabled && Boolean(group.summary);
      const summaryPending = isContinuation && summaryEnabled && !group.summary;
      const promptText = showSummary
        ? group.summary
        : summaryPending
          ? '概括生成中…'
          : group.prompt || '（无题目记录）';
      const open = openKeys.has(group.key);
      const searchText = [
        group.prompt,
        group.summary,
        ...group.records.map(
          (record) =>
            `${record.summary || ''} ${formatDateTime(record.date)} ${record.score}/${record.scoreMax} ${record.demo ? '演示' : ''}`,
        ),
      ]
        .join(' ')
        .toLowerCase();
      return `
        <div class="history-group ${open ? 'is-open' : ''}" data-history-search="${escapeHtml(searchText)}" data-record-count="${group.records.length}">
          <button type="button" class="history-row history-group-head" data-history-group="${escapeHtml(group.key)}" aria-expanded="${open}">
            <span class="history-date">${escapeHtml(formatDateTime(group.latest.date))}</span>
            <span class="history-type">${label}${count > 1 ? ` · ${count} 次` : ''}${group.latest.demo ? ' · 演示' : ''}</span>
            <span class="history-prompt">${escapeHtml(promptText)}${showSummary || summaryPending ? '<em class="history-summary-hint">点击看原文</em>' : ''}</span>
            <strong class="history-score"><img class="history-best-label" src="./assets/history-best.png" alt="最高" width="100" height="54" /> ${escapeHtml(String(group.best?.score ?? '—'))}<i>/${escapeHtml(String(group.best?.scoreMax ?? '—'))}</i></strong>
            <span class="history-open">${icon(open ? 'chevronDown' : 'chevronRight')}</span>
          </button>
          <div class="history-group-body" ${open ? '' : 'hidden'}>
            <div class="history-full-prompt">
              <span class="history-full-prompt-label">完整题目</span>
              <p>${escapeHtml(group.prompt || '（无题目记录）')}</p>
            </div>
            <div class="history-attempts">
              ${group.records
                .map(
                  (record) => `
                    <div class="history-attempt">
                      <button type="button" class="history-attempt-main" data-view-history="${escapeHtml(record.id)}">
                        <span class="history-date">${escapeHtml(formatDateTime(record.date))}</span>
                        <span class="history-type">${label}${record.demo ? ' · 演示' : ''}</span>
                        <strong class="history-score">${gradeBadgeHtml(record.score, record.scoreMax, gradeStyle, { compact: true })}${escapeHtml(String(record.score))}<i>/${escapeHtml(String(record.scoreMax))}</i></strong>
                        <span class="history-attempt-view">查看报告 ${icon('chevronRight')}</span>
                      </button>
                      <button type="button" class="btn btn-ghost btn-sm history-delete-btn" data-delete-history="${escapeHtml(record.id)}" title="删除这条历史" aria-label="删除 ${escapeHtml(formatDateTime(record.date))} 的批改记录">${icon('trash')}删除</button>
                    </div>`,
                )
                .join('')}
            </div>
          </div>
        </div>`;
    })
    .join('') +
    `<div class="history-empty history-search-empty" hidden>没有找到匹配的历史记录。试试题目来源、关键词、日期或分数。</div>`;
}

function scoreSummaryHtml(summary) {
  if (!summary.count) {
    return `<div class="history-empty">最近 7 天还没有正式作文批改记录。完成批改后，这里会显示最近的得分概况。</div>`;
  }
  return `
    <div class="score-summary-grid">
      <div><span>最近 7 天批改</span><strong>${summary.count} <i>篇</i></strong></div>
      <div><span>总得分（两科平均分之和）</span><strong>${summary.total}<i>/ 40</i></strong></div>
      <div><span>应用文平均</span><strong>${summary.appAvg}<i>/ 15</i></strong></div>
      <div><span>读后续写平均</span><strong>${summary.contAvg}<i>/ 25</i></strong></div>
    </div>`;
}

function practiceHistoryHtml(summary) {
  const modeLabel = (type) => (type === 'sentence' ? '单句练习' : '分段练习');
  const timeLabel = (seconds) => {
    if (!seconds) return '—';
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return minutes ? `${minutes}分${String(rest).padStart(2, '0')}秒` : `${rest}秒`;
  };
  return `
    <div class="practice-history-grid">
      <div>
        <span>${modeLabel('sentence')} · 历史</span>
        <strong>${summary.sentence.count} <i>题</i></strong>
        <small>平均 ${summary.sentence.count ? `${summary.sentence.average} 分` : '—'} · 得分率 ${summary.sentence.count ? `${summary.sentence.ratio}%` : '—'} · 平均用时 ${timeLabel(summary.sentence.averageDuration)}</small>
      </div>
      <div>
        <span>${modeLabel('paragraph')} · 历史</span>
        <strong>${summary.paragraph.count} <i>题</i></strong>
        <small>平均 ${summary.paragraph.count ? `${summary.paragraph.average} 分` : '—'} · 得分率 ${summary.paragraph.count ? `${summary.paragraph.ratio}%` : '—'} · 平均用时 ${timeLabel(summary.paragraph.averageDuration)}</small>
      </div>
    </div>
    <div class="token-usage-foot">
      <button type="button" class="btn btn-ghost btn-sm" data-action="clear-practice-history">${icon('trash')}清空练习历史</button>
    </div>`;
}

function openFormalRecord(record) {
  if (!record) return;
  const label = record.taskType === 'continuation' ? '读后续写' : '应用文';
  if (record.report) {
    const reportHtml = gradeResultHtml({
      result: record.report,
      taskType: record.taskType,
      mode: record.mode || record.taskType,
      paragraphs: Array.isArray(record.paragraphs) ? record.paragraphs : [],
      lockFirstSentence: record.taskType === 'continuation',
      prompt: record.prompt || '',
      readOnly: true,
      contextLabel: `历史批改报告 · ${label}`,
    });
    const { dialog } = openDialog({
      title: `${label} · ${record.score}/${record.scoreMax}`,
      subtitle: formatDateTime(record.date),
      className: 'history-report-dialog',
      content: `<div class="history-report-shell">${reportHtml}</div>`,
      buttons: [
        { label: '关闭', variant: 'btn-ghost' },
        {
          label: '导出 PDF',
          variant: 'btn-primary',
          icon: 'download',
          onClick: () => {
            try {
              exportReportPdf(record);
            } catch (error) {
              toast(error.message || '导出 PDF 失败', 'error');
            }
            return false;
          },
        },
      ],
    });
    bindGradeResult(dialog, {});
    return;
  }
  const paragraphs = Array.isArray(record.paragraphs) ? record.paragraphs : [];
  const essayHtml = paragraphs.length
    ? paragraphs
        .map(
          (text, index) => `
            <div class="history-essay-block">
              ${record.taskType === 'continuation' ? `<span class="history-para-label">Para ${index + 1}</span>` : ''}
              <p>${escapeHtml(text || '（空）')}</p>
            </div>`,
        )
        .join('')
    : '<p class="muted">没有保存原文。</p>';
  openDialog({
    title: `${label} · ${record.score}/${record.scoreMax}`,
    subtitle: formatDateTime(record.date),
    content: `
      <div class="history-detail">
        <div class="history-detail-note">这条记录保存于旧版本，仅有摘要；新批改会保存完整报告。</div>
        <div class="history-detail-section">
          <h4>题目 / 场景</h4>
          <p>${escapeHtml(record.prompt || '（无题目记录）')}</p>
        </div>
        <div class="history-detail-section">
          <h4>学生原文</h4>
          <div class="history-essay">${essayHtml}</div>
        </div>
        ${record.scoreComment ? `<div class="history-detail-section"><h4>当时的总评</h4><p>${escapeHtml(record.scoreComment)}</p></div>` : ''}
      </div>`,
    buttons: [
      { label: '关闭', variant: 'btn-ghost' },
      {
        label: '导出 PDF',
        variant: 'btn-primary',
        icon: 'download',
        onClick: () => {
          try {
            exportReportPdf(record);
          } catch (error) {
            toast(error.message || '导出 PDF 失败', 'error');
          }
          return false;
        },
      },
    ],
  });
}

export async function mount(root, ctx) {
  await audioManager.ready;
  let settings = getSettings();
  let config = ctx.config || null;
  let tokenUsage = null;
  let tokenUsageError = '';
  let scoreMode = 'total';
  let settingsTab = localStorage.getItem('kaixuan.settings.tab.v1') || 'general';
  let localModelOpen = false;
  const openHistoryKeys = new Set();
  let historyQuery = '';
  try {
    config = await getPublicConfig();
    if (typeof ctx.refreshConfig === 'function') await ctx.refreshConfig();
  } catch (error) {
    console.warn('[设置] 读取服务端配置失败：', error);
  }
  try {
    tokenUsage = await getTokenUsage();
  } catch (error) {
    tokenUsageError = error.message || '读取失败';
  }
  await loadHistory();

  const renderSettingsPage = () => {
    const formalHistory = getFormalHistory();
    const formalGroups = groupFormalHistory(formalHistory);
    const summaryEnabled = getSettings().historySummary !== false;
    const practiceSummary = summarizePracticeHistory();
    const weeklySeries = getWeeklyScoreSeries(formalHistory);
    const recent7 = getRecent7Summary(formalHistory);
    const currentUrl = window.location.origin;
    const users = getUsersList();
    const activeUser = getActiveUser();
    const activeTab = settingsTab;
    const activeGradeStyle = normalizeGradeStyle(settings.gradeStyle);
    const lanUrls = Array.isArray(config?.app?.lanUrls) ? config.app.lanUrls : [];
    root.innerHTML = `
      <div class="page settings-page">
        <div class="page-head">
          <div>
            <span class="eyebrow">PREFERENCES</span>
            <h1>设置</h1>
            <p>调成你喜欢的样子。界面偏好保存在本机浏览器，学习历史与素材保存在本地网页数据文件，API Key 与访问令牌加密保存在服务端。</p>
          </div>
        </div>

        <nav class="settings-tabs" role="tablist" aria-label="设置分类">
          <button type="button" data-settings-tab="general" class="${activeTab === 'general' ? 'active' : ''}" role="tab" aria-selected="${activeTab === 'general'}">${icon('settings')}常规设置</button>
          <button type="button" data-settings-tab="history" class="${activeTab === 'history' ? 'active' : ''}" role="tab" aria-selected="${activeTab === 'history'}">${icon('target')}历史数据</button>
          <button type="button" data-settings-tab="about" class="${activeTab === 'about' ? 'active' : ''}" role="tab" aria-selected="${activeTab === 'about'}">${icon('info')}关于</button>
        </nav>

        <div class="settings-panel" data-settings-panel="general" ${activeTab === 'general' ? '' : 'hidden'}>
        <div class="settings-grid settings-general-grid">
          <details class="settings-card wide user-switch-card mobile-open">
            <summary class="settings-card-head user-card-head">
              <span class="settings-ico">${icon('book')}</span>
              <h2 class="user-card-title">学习档案</h2>
              <span class="user-summary-current">
                <span class="user-quick-avatar ${activeUser?.avatar ? 'has-image' : ''}">
                  ${activeUser?.avatar ? `<img src="${escapeHtml(activeUser.avatar)}" alt="" />` : escapeHtml((activeUser?.name || '默').slice(0, 1))}
                </span>
                <strong>${escapeHtml(activeUser?.name || '默认用户')}</strong>
                <span class="user-summary-toggle">切换用户 ${icon('chevronDown')}</span>
              </span>
            </summary>
            <div class="user-switch-panel">
              <div class="user-quick-list" role="group" aria-label="切换学习用户">
                ${users
                  .map((user) => {
                    const active = user.id === activeUser?.id;
                    return `
                      <button type="button" class="user-quick-item${active ? ' active' : ''}" data-switch-user="${escapeHtml(user.id)}" aria-pressed="${active}">
                        <span class="user-quick-avatar ${user.avatar ? 'has-image' : ''}">
                          ${user.avatar ? `<img src="${escapeHtml(user.avatar)}" alt="" />` : escapeHtml((user.name || '默').slice(0, 1))}
                        </span>
                        <span class="user-quick-name">${escapeHtml(user.name)}</span>
                        ${active ? '<span class="user-quick-current">当前</span>' : ''}
                      </button>`;
                  })
                  .join('')}
                <button type="button" class="user-quick-item user-quick-add" data-action="add-user">${icon('plus')}<span>新建</span></button>
              </div>
              <div class="user-switch-row">
                <button type="button" class="user-avatar ${activeUser?.avatar ? 'has-image' : ''}" data-action="change-avatar" title="更换头像" aria-label="更换头像">
                  ${activeUser?.avatar ? `<img src="${escapeHtml(activeUser.avatar)}" alt="" />` : escapeHtml((activeUser?.name || '默').slice(0, 1))}
                </button>
                <div class="user-switch-info"><strong>${escapeHtml(activeUser?.name || '默认用户')}</strong></div>
                <button type="button" class="btn btn-ghost btn-sm" data-action="change-avatar">${icon('image')}头像</button>
                <button type="button" class="btn btn-ghost btn-sm" data-action="edit-user-name">${icon('edit')}昵称</button>
                <button type="button" class="btn btn-ghost btn-sm user-delete-btn" data-action="delete-user" ${users.length <= 1 ? 'disabled title="至少保留一个用户"' : ''}>${icon('trash')}删除</button>
                <input type="file" id="avatarFile" accept="image/png,image/jpeg,image/webp" hidden />
              </div>
            </div>
          </details>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('palette')}</span>
              <div><h2>界面风格</h2></div>
            </div>
            <div class="theme-options" role="radiogroup" aria-label="界面风格">
              ${THEMES.map(
                (theme) => `
                <button type="button" class="theme-option ${settings.theme === theme.id ? 'active' : ''}" data-theme-choice="${theme.id}" style="--swatch-accent:${theme.swatchAccent};--swatch-paper:${theme.swatchPaper}" role="radio" aria-checked="${settings.theme === theme.id}">
                  <span class="theme-swatch"></span>
                  <span>${escapeHtml(theme.name)}</span>
                  <span class="theme-check">${icon('check')}</span>
                </button>`,
              ).join('')}
            </div>
          </section>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('sparkles')}</span>
              <div><h2>评分档次样式</h2></div>
            </div>
            <div class="grade-style-options" role="radiogroup" aria-label="评分档次样式">
              ${GRADE_STYLES.map((option) => {
                const active = activeGradeStyle === option.id;
                return `
                  <button type="button" class="grade-style-option${active ? ' active' : ''}" data-grade-style="${option.id}" role="radio" aria-checked="${active}">
                    <span class="grade-style-preview">
                      ${gradeBadgeHtml(14, 15, option.id, { compact: true })}
                    </span>
                    <span class="grade-style-copy">
                      <strong>${escapeHtml(option.name)}</strong>
                      <small>${escapeHtml(option.description)}</small>
                    </span>
                    <span class="grade-style-check" aria-hidden="true">${icon('check')}</span>
                  </button>`;
              }).join('')}
            </div>
          </section>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('type')}</span>
              <div><h2>字体大小</h2></div>
            </div>
            <div class="font-range-row">
              <span class="tiny muted">小</span>
              <input type="range" id="fontSizeRange" min="85" max="125" step="5" value="${settings.fontSize}" aria-label="字体大小" />
              <span class="tiny muted">大</span>
              <span class="pill" id="fontSizeValue">${settings.fontSize}%</span>
            </div>
            <div class="font-preview" id="fontPreview">
              The art of writing is the art of discovering what you believe.
              <span class="muted" style="font-family:var(--font-ui)">写作让思想变得清晰。</span>
            </div>
          </section>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('book')}</span>
              <div><h2>词典解释</h2></div>
            </div>
            <div class="segmented dictionary-mode-toggle" role="tablist" aria-label="词典解释模式">
              <button type="button" data-dict-mode="bilingual" class="${settings.dictionaryMode !== 'english' ? 'active' : ''}" role="tab" aria-selected="${settings.dictionaryMode !== 'english'}">英汉（汉英）</button>
              <button type="button" data-dict-mode="english" class="${settings.dictionaryMode === 'english' ? 'active' : ''}" role="tab" aria-selected="${settings.dictionaryMode === 'english'}">英英</button>
            </div>
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('layers')}</span>
              <div><h2>AI 模型来源</h2></div>
            </div>
            <div class="ai-provider-options" role="radiogroup" aria-label="AI 模型来源">
              ${[
                { id: 'deepseek', mark: 'DS', name: 'DeepSeek 云端', hint: '在线 API · 按量计费' },
                { id: 'local', mark: 'L', name: '本地部署模型', hint: 'OpenAI-compatible · 自部署' },
              ]
                .map((provider) => {
                  const info = config.ai?.providers?.[provider.id] || {};
                  const active = config.ai?.provider === provider.id;
                  return `
                    <button type="button" class="ai-provider-option ${provider.id}${active ? ' active' : ''}" data-ai-provider="${provider.id}" role="radio" aria-checked="${active}" ${info.configured ? '' : 'disabled'}>
                      <span class="ai-provider-mark">${provider.mark}</span>
                      <span class="ai-provider-copy">
                        <strong>${escapeHtml(provider.name)}</strong>
                        <small>${info.configured ? `${escapeHtml(provider.hint)} · ${escapeHtml(info.model || '')}` : provider.id === 'local' ? '请先在下方填写并保存本地模型配置' : '请先在下方配置 API Key'}</small>
                      </span>
                      <span class="ai-provider-check">${icon('check')}</span>
                    </button>`;
                })
                .join('')}
            </div>
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('key')}</span>
              <div><h2>模型连接配置</h2></div>
            </div>
            <div class="ai-config-grid">
              <div class="ai-config-panel">
                <div class="ai-config-title"><strong>DeepSeek 云端</strong><span class="pill">${config.deepseek?.configured ? '已配置' : '未配置'}</span></div>
                <div id="keyStatus">${keyStatusHtml(config)}</div>
                <form class="key-row" id="keyForm" autocomplete="off">
                  <label class="sr-only" for="apiKeyInput">DeepSeek API Key</label>
                  <input class="input" id="apiKeyInput" type="password" placeholder="sk-…（已配置时可留空，填写新 Key 会覆盖旧 Key）" autocomplete="off" spellcheck="false" />
                  <button type="button" class="btn btn-primary" id="saveKey">${icon('check')}保存配置</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="clearKey" ${config.deepseek?.configured ? '' : 'hidden'}>${icon('trash')}清除 Key</button>
                  <button type="submit" hidden aria-hidden="true" tabindex="-1">提交</button>
                </form>
                <div class="key-actions">
                  <a class="tiny" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener">前往 DeepSeek 平台获取 Key ${icon('external')}</a>
                </div>
              </div>
              <div class="ai-config-panel local-model-panel">
                <button type="button" class="ai-config-title local-model-summary local-model-toggle" id="localModelToggle" aria-expanded="${localModelOpen ? 'true' : 'false'}" aria-controls="localModelBody">
                  <strong>本地部署模型</strong>
                  <span class="pill">${config.ai?.providers?.local?.configured ? '已保存' : '待配置'}</span>
                  ${icon('chevronDown')}
                </button>
                <div class="local-model-token">
                  <label for="localApiKey">访问令牌（可选）</label>
                  <div class="local-model-token-row">
                    <input class="input" id="localApiKey" type="password" placeholder="${config.ai?.providers?.local?.hasApiKey ? '已保存；留空不修改' : '可留空'}" autocomplete="off" spellcheck="false" />
                    <button type="button" class="btn btn-primary btn-sm" id="saveLocalToken">${icon('check')}保存令牌</button>
                  </div>
                </div>
                <div class="local-model-body" id="localModelBody" ${localModelOpen ? '' : 'hidden'}>
                    <div id="localModelStatus" class="status-line ${config.ai?.providers?.local?.configured ? '' : 'demo'}">
                      <span class="mode-dot"></span>
                      <span>${config.ai?.providers?.local?.configured ? `${escapeHtml(config.ai.providers.local.model)} @ ${escapeHtml(config.ai.providers.local.baseUrl)}` : 'Ollama / LM Studio / vLLM / llama.cpp'}</span>
                    </div>
                    <div class="local-model-form">
                      <label><span>服务地址</span><input class="input" id="localBaseUrl" type="url" value="${escapeHtml(config.ai?.providers?.local?.baseUrl || 'http://127.0.0.1:11434/v1')}" placeholder="http://127.0.0.1:11434/v1" autocomplete="off" spellcheck="false" /></label>
                      <label><span>模型名称</span><input class="input" id="localModel" type="text" value="${escapeHtml(config.ai?.providers?.local?.model || '')}" placeholder="qwen2.5:7b" autocomplete="off" spellcheck="false" /></label>
                      <label><span>视觉模型（可选）</span><input class="input" id="localVisionModel" type="text" value="${escapeHtml(config.ai?.providers?.local?.visionModel || '')}" autocomplete="off" spellcheck="false" /></label>
                      <label><span>推理超时（秒）</span><input class="input" id="localTimeoutSec" type="number" min="5" max="1800" value="${Math.round((config.ai?.providers?.local?.timeoutMs || 300000) / 1000)}" /></label>
                      <label class="local-model-check"><input type="checkbox" id="localSupportsJson" ${config.ai?.providers?.local?.supportsJsonMode === false ? '' : 'checked'} /><span>JSON 模式</span></label>
                      <div class="local-model-actions">
                        <button type="button" class="btn btn-primary btn-sm" id="saveLocalModel">${icon('check')}保存本地配置</button>
                        <button type="button" class="btn btn-soft btn-sm" id="testLocalModel">${icon('refresh')}测试连接</button>
                      </div>
                    </div>
                </div>
              </div>
            </div>
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('clock')}</span>
              <div><h2>Token 用量与生成速度</h2></div>
            </div>
            <div id="tokenUsageBox">${renderTokenUsageHtml(tokenUsage, tokenUsageError, config?.deepseek?.pricing)}</div>
          </section>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('layers')}</span>
              <div><h2>考纲词库</h2></div>
            </div>
            <div class="vocab-manage-row">
              <div>
                <strong>首页词汇库</strong>
                <span class="tiny muted">CET-6 / IELTS / TOEFL 考纲词</span>
              </div>
              <select class="select" id="vocabExamScope" aria-label="词库扩充范围">
                <option value="MIXED">综合考纲</option>
                <option value="CET-6">CET-6</option>
                <option value="IELTS">IELTS</option>
                <option value="TOEFL">TOEFL</option>
              </select>
              <button type="button" class="btn btn-primary btn-sm" data-action="update-vocabulary">${icon('download')}联网扩充</button>
            </div>
          </section>

          <section class="settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('download')}</span>
              <div><h2>素材库数据</h2></div>
            </div>
            <div class="material-data-actions">
              <button type="button" class="btn btn-primary btn-sm" data-action="export-materials-excel">${icon('download')}导出 Excel</button>
              <button type="button" class="btn btn-soft btn-sm" data-action="export-materials-json">${icon('download')}导出 JSON</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="import-materials">${icon('upload')}导入素材库</button>
              <input type="file" id="settingsMaterialImport" accept=".json,.xls,.csv,.html,application/json,text/csv" hidden />
            </div>
          </section>

          <section class="settings-card wide music-settings-card">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('music')}</span>
              <div><h2>背景音乐</h2></div>
            </div>
            <div id="musicBox"></div>
            <input type="file" id="musicFile" accept="audio/*" multiple hidden />
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('puzzle')}</span>
              <div><h2>插件管理</h2></div>
            </div>
            <div class="plugin-list" id="pluginList">${pluginListHtml(settings)}</div>
            <div class="plugin-manage-actions">
              <button type="button" class="btn btn-soft btn-sm" data-action="add-plugin">${icon('plus')}添加插件</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="copy-plugin-prompt">${icon('copy')}复制 AI 插件提示词</button>
            </div>
          </section>
        </div>
        </div>

        <div class="settings-panel" data-settings-panel="history" ${activeTab === 'history' ? '' : 'hidden'}>
        <div class="settings-grid">
          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('clock')}</span>
              <div><h2>练习历史</h2></div>
            </div>
            ${practiceHistoryHtml(practiceSummary)}
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('layers')}</span>
              <div><h2>正式作文批改历史</h2></div>
            </div>
            <div class="history-toolbar">
              <span class="pill" id="historyCountPill">${formalGroups.length} 个题目 · ${formalHistory.length} 次批改</span>
              <label class="history-search" for="historySearchInput">
                <span class="history-search-ico">${icon('search')}</span>
                <input id="historySearchInput" type="search" value="${escapeHtml(historyQuery)}" placeholder="搜索题目、来源、关键词、日期或分数…" autocomplete="off" />
              </label>
              <button type="button" class="btn btn-ghost btn-sm" data-action="clear-grading-history" ${formalHistory.length ? '' : 'disabled'}>${icon('trash')}清空正式批改历史</button>
            </div>
            <div class="history-list">${formalHistoryRowsHtml(formalHistory, { openKeys: openHistoryKeys, summaryEnabled, gradeStyle: activeGradeStyle })}</div>
          </section>

          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('target')}</span>
              <div><h2>得分历史</h2></div>
            </div>
            <div id="scoreSummary">${scoreSummaryHtml(recent7)}</div>
            <div class="score-chart-head">
              <div class="segmented score-mode-toggle" role="tablist" aria-label="得分图表模式">
                <button type="button" class="${scoreMode === 'total' ? 'active' : ''}" data-history-mode="total" role="tab" aria-selected="${scoreMode === 'total'}">总分</button>
                <button type="button" class="${scoreMode === 'application' ? 'active' : ''}" data-history-mode="application" role="tab" aria-selected="${scoreMode === 'application'}">应用文平均</button>
                <button type="button" class="${scoreMode === 'continuation' ? 'active' : ''}" data-history-mode="continuation" role="tab" aria-selected="${scoreMode === 'continuation'}">读后续写平均</button>
              </div>
              <span class="tiny muted">最近 7 天在折线图最右侧</span>
              <button type="button" class="btn btn-ghost btn-sm" data-action="reset-score-history">${icon('rotate')}重置得分历史</button>
            </div>
            <div id="scoreChartBox">${scoreChartHtml(weeklySeries, scoreMode)}</div>
          </section>

        </div>
        </div>

        <div class="settings-panel" data-settings-panel="about" ${activeTab === 'about' ? '' : 'hidden'}>
        <div class="settings-grid">
          <section class="settings-card wide">
            <div class="settings-card-head">
              <span class="settings-ico">${icon('info')}</span>
              <div><h2>关于凯旋英语 <span class="about-version">Version 1.0</span></h2><p>本地运行的高考英语写作练习工具。</p></div>
            </div>
            <p class="muted" style="font-size:.84rem;line-height:1.8;margin:0">
        作文批改、练习出题与图片识别使用当前选中的 AI 模型（DeepSeek 云端或本地部署模型）；视觉识别不可用时回退本地 Tesseract.js。查词与例句来自有道词典公开查询接口。
              素材库、首页词库、金句、用户历史与 Token 统计保存在 <code>data/</code> 下的本地网页数据文件；主题、设置、当前练习进度和草稿保存在浏览器 localStorage；背景音乐保存在 IndexedDB。API Key 与访问令牌经 AES-256-GCM 加密后保存在服务端运行时缓存。
            </p>
            <p class="about-url about-repo">开源仓库：<a href="https://github.com/WYKingdom/KAIXUAN-ENGLISH?tab=readme-ov-file" target="_blank" rel="noopener noreferrer">WYKingdom/KAIXUAN-ENGLISH ${icon('external')}</a></p>
            <div class="about-links">
              <span class="pill">提示词配置：config.json</span>
              <span class="pill">素材库：data/materials.json</span>
              <span class="pill">历史：data/history.json</span>
              <span class="pill">用户：data/users.json</span>
              <span class="pill">Token：data/usage.json</span>
              <span class="pill">服务端：server.js</span>
              <span class="pill">使用说明：README.md</span>
            </div>
            <div class="about-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-action="ocr-self-check">${icon('image')}识图环境自检</button>
              <span class="tiny muted">换电脑后识图失败时，点这里检查本地 OCR、API Key 和浏览器支持。</span>
            </div>
            <p class="about-url">访问网址：<a href="${escapeHtml(currentUrl)}" target="_blank" rel="noopener">${escapeHtml(currentUrl)}</a></p>
            <div class="mobile-access-guide">
              <h4>${icon('phone')}手机访问指南</h4>
              <p>让手机和电脑连接同一个 Wi-Fi，然后在手机浏览器输入下面的地址：</p>
              ${
                lanUrls.length
                  ? `<div class="lan-urls">${lanUrls.map((url) => `<code>${escapeHtml(url)}</code>`).join('')}</div>`
                  : '<p class="tiny muted">暂未检测到局域网地址，请在电脑上确认已连接 Wi-Fi 后刷新设置页。</p>'
              }
              <p class="tiny muted">如果手机打不开：检查电脑防火墙是否允许 Node.js 访问局域网；手机热点也可作为同一 Wi-Fi 使用。</p>
            </div>
          </section>
        </div>
        </div>
      </div>
    `;
    hydrateIcons(root);
    paintMusic(true);
    bindSettingsEvents();
    applyHistorySearch();
  };

  function applyHistorySearch() {
    const groups = [...root.querySelectorAll('.history-group')];
    const terms = String(historyQuery || '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    let visible = 0;
    let records = 0;
    groups.forEach((group) => {
      const haystack = String(group.dataset.historySearch || '').toLowerCase();
      const matched = !terms.length || terms.every((term) => haystack.includes(term));
      group.hidden = !matched;
      if (!matched) return;
      visible += 1;
      records += Number(group.dataset.recordCount) || 0;
    });
    const empty = root.querySelector('.history-search-empty');
    if (empty) empty.hidden = !terms.length || visible > 0;
    const pill = root.querySelector('#historyCountPill');
    if (pill) {
      pill.textContent = terms.length
        ? `搜索到 ${visible} 个题目 · ${records} 次记录`
        : `${visible} 个题目 · ${records} 次批改`;
    }
  }

  /* ----------------------- 背景音乐局部渲染 ----------------------- */
  let lastMusicKey = '';
  const musicBox = () => root.querySelector('#musicBox');
  const paintMusic = (force = false) => {
    const box = musicBox();
    if (!box) return;
    const audioState = audioManager.getState();
    const musicEnabled = Boolean(getSettings().plugins?.music);
    const key = `${audioState.track?.savedAt || 'none'}|${audioState.tracks?.length || 0}|${audioState.currentIndex}|${audioState.order}|${audioState.playing}|${musicEnabled}`;
    if (!force && key === lastMusicKey) return;
    lastMusicKey = key;
    box.innerHTML = musicHtml(audioState, musicEnabled);
    hydrateIcons(box);
    bindMusicEvents();
  };

  const bindMusicEvents = () => {
    const box = musicBox();
    if (!box) return;
    box.querySelector('[data-music-upload]')?.addEventListener('click', () => root.querySelector('#musicFile')?.click());
    box.querySelector('[data-music-toggle]')?.addEventListener('click', async () => {
      try {
        await audioManager.toggle();
      } catch (error) {
        toast(error.message || '播放失败', 'error');
      }
    });
    box.querySelector('[data-music-remove]')?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '移除背景音乐',
        message: '确定从本机浏览器删除这首背景音乐吗？',
        confirmText: '移除',
        danger: true,
      });
      if (!ok) return;
      try {
        await audioManager.removeCurrentTrack();
        lastMusicKey = '';
        paintMusic(true);
        toast('背景音乐已移除', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
    box.querySelector('[data-music-prev]')?.addEventListener('click', () => audioManager.previous().catch(() => {}));
    box.querySelector('[data-music-next]')?.addEventListener('click', () => audioManager.next().catch(() => {}));
    box.querySelector('[data-music-order]')?.addEventListener('click', () => {
      audioManager.cycleOrder();
      lastMusicKey = '';
      paintMusic(true);
    });
    box.querySelectorAll('[data-music-track-index]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await audioManager.playIndex(Number(button.dataset.musicTrackIndex));
        } catch (error) {
          toast(error.message || '播放失败', 'error');
        }
      });
    });
    const volume = box.querySelector('#musicVolume');
    if (volume) {
      volume.addEventListener('input', () => {
        const value = Number(volume.value);
        audioManager.setVolume(value);
        const updated = saveSettings({ musicVolume: value });
        settings = updated;
      });
    }
  };

  // 文件 input 会被局部重绘，因此用事件委托而不是直接绑定。
  root.addEventListener('change', async (event) => {
    if (event.target.id !== 'musicFile') return;
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length) return;
    try {
      await audioManager.addTracks(files);
      lastMusicKey = '';
      paintMusic(true);
      toast(`已添加 ${files.length} 首背景音乐`, 'success');
    } catch (error) {
      toast(error.message || '音乐保存失败', 'error');
    }
  });

  const unsubscribeAudio = audioManager.subscribe(() => {
    if (root.isConnected) paintMusic();
  });
  // 离开设置页时取消订阅（当浏览器支持 AbortSignal 时）。
  ctx.signal?.addEventListener('abort', unsubscribeAudio, { once: true });

  /* ----------------------- 事件绑定 ----------------------- */
  function bindSettingsEvents() {
    if (window.matchMedia('(max-width: 820px)').matches) {
      root.querySelectorAll('.settings-panel[data-settings-panel="general"] .settings-card:not(.user-switch-card)').forEach((card) => {
        const head = card.querySelector('.settings-card-head');
        if (!head) return;
        head.addEventListener('click', (event) => {
          if (event.target.closest('button, a, input, select, label')) return;
          card.classList.toggle('mobile-open');
        });
      });
    }

    root.querySelector('#historySearchInput')?.addEventListener('input', (event) => {
      historyQuery = event.target.value;
      applyHistorySearch();
    });

    root.querySelectorAll('[data-settings-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        const tab = button.dataset.settingsTab;
        settingsTab = tab;
        localStorage.setItem('kaixuan.settings.tab.v1', tab);
        root.querySelectorAll('[data-settings-tab]').forEach((item) => {
          const active = item.dataset.settingsTab === tab;
          item.classList.toggle('active', active);
          item.setAttribute('aria-selected', String(active));
        });
        root.querySelectorAll('[data-settings-panel]').forEach((panel) => {
          panel.hidden = panel.dataset.settingsPanel !== tab;
        });
      });
    });

    root.querySelectorAll('[data-dict-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        const mode = button.dataset.dictMode === 'english' ? 'english' : 'bilingual';
        settings = saveSettings({ dictionaryMode: mode });
        root.querySelectorAll('[data-dict-mode]').forEach((item) => {
          const active = item.dataset.dictMode === mode;
          item.classList.toggle('active', active);
          item.setAttribute('aria-selected', String(active));
        });
        toast(mode === 'english' ? '词典已切换为英英释义' : '词典已切换为英汉 / 汉英释义', 'success', 2200);
      });
    });

    root.querySelectorAll('[data-switch-user]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (button.disabled || button.classList.contains('active')) return;
        button.disabled = true;
        try {
          await flushHistory();
          const user = await switchUser(button.dataset.switchUser);
          await loadHistory({ force: true });
          renderSettingsPage();
          toast(`已切换到「${user.name}」的学习档案`, 'success', 2600);
        } catch (error) {
          button.disabled = false;
          toast(error.message || '切换用户失败', 'error');
        }
      });
    });

    root.querySelector('#avatarFile')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const avatar = await prepareAvatar(file);
        await updateActiveUser({ avatar });
        renderSettingsPage();
        toast('头像已更新', 'success');
      } catch (error) {
        toast(error.message || '头像上传失败', 'error');
      } finally {
        event.target.value = '';
      }
    });

    root.querySelector('#settingsMaterialImport')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        const imported = await parseMaterialImportFile(file);
        if (!imported.materials.length) {
          toast('文件中没有可导入的素材', 'warning');
          return;
        }
        const ok = await confirmDialog({
          title: '导入素材库',
          message: `将导入 ${imported.materials.length} 条素材并合并到现有素材库，重复内容会自动跳过。继续吗？`,
          confirmText: '开始导入',
          danger: false,
        });
        if (!ok) return;
        const library = await loadMaterialLibrary({ force: true });
        // 导入素材统一放进同一个分组，不按源文件的分组拆开。
        const IMPORT_GROUP_NAME = '导入素材';
        let importGroup = library.groups.find((group) => group.name === IMPORT_GROUP_NAME);
        const existing = new Set(library.materials.map((item) => item.content.trim().toLowerCase()));
        const timestamp = Date.now();
        let added = 0;
        let skipped = 0;
        for (const item of imported.materials) {
          const key = item.content.trim().toLowerCase();
          if (!key || existing.has(key)) {
            skipped += 1;
            continue;
          }
          existing.add(key);
          if (!importGroup) {
            importGroup = {
              id: makeMaterialId('group'),
              name: IMPORT_GROUP_NAME,
              system: false,
              createdAt: timestamp,
            };
            library.groups.push(importGroup);
          }
          library.materials.push({
            id: makeMaterialId('mat'),
            groupId: importGroup.id,
            content: item.content,
            meaning: item.meaning,
            example: item.example,
            exampleZh: item.exampleZh,
            note: item.note,
            score: 0,
            isNew: false,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
          added += 1;
        }
        await persistMaterialLibrary(library);
        toast(`已导入 ${added} 条素材${skipped ? `，跳过 ${skipped} 条重复内容` : ''}`, 'success', 4200);
      } catch (error) {
        toast(error.message || '素材导入失败', 'error', 5000);
      }
    });

    root.querySelectorAll('[data-theme-choice]').forEach((button) => {
      button.addEventListener('click', () => {
        const theme = button.dataset.themeChoice;
        settings = saveSettings({ theme });
        root.querySelectorAll('[data-theme-choice]').forEach((item) => {
          const active = item.dataset.themeChoice === theme;
          item.classList.toggle('active', active);
          item.setAttribute('aria-checked', String(active));
        });
        toast('界面风格已切换', 'success', 1600);
      });
    });

    root.querySelectorAll('[data-grade-style]').forEach((button) => {
      button.addEventListener('click', () => {
        const gradeStyle = normalizeGradeStyle(button.dataset.gradeStyle);
        settings = saveSettings({ gradeStyle });
        renderSettingsPage();
        toast(
          gradeStyle === 'rank' ? '评分档次已切换为王者段位贴图' : '评分档次已切换为第X档（无贴图）',
          'success',
          1800,
        );
      });
    });

    root.querySelectorAll('[data-ai-provider]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (button.disabled || button.classList.contains('active')) return;
        button.disabled = true;
        try {
          const provider = button.dataset.aiProvider;
          config = await setAiProvider(provider);
          if (typeof ctx.refreshConfig === 'function') config = (await ctx.refreshConfig()) || config;
          renderSettingsPage();
          toast(`已切换到 ${config.ai?.label || '所选模型'}（${config.ai?.model || ''}）`, 'success', 3000);
        } catch (error) {
          button.disabled = false;
          toast(error.message || '切换模型来源失败', 'error', 5000);
        }
      });
    });

    root.querySelector('#saveLocalModel')?.addEventListener('click', async () => {
      const button = root.querySelector('#saveLocalModel');
      const baseUrl = root.querySelector('#localBaseUrl')?.value.trim() || '';
      const model = root.querySelector('#localModel')?.value.trim() || '';
      if (!baseUrl || !model) {
        toast('请先填写本地模型服务地址和模型名称', 'warning');
        return;
      }
      button.disabled = true;
      const original = button.innerHTML;
      button.innerHTML = `<span class="spinner"></span><span>保存中…</span>`;
      try {
        const payload = {
          baseUrl,
          model,
          visionModel: root.querySelector('#localVisionModel')?.value.trim() || '',
          timeoutMs: Math.max(5, Number(root.querySelector('#localTimeoutSec')?.value) || 300) * 1000,
          supportsJsonMode: Boolean(root.querySelector('#localSupportsJson')?.checked),
        };
        const localKey = root.querySelector('#localApiKey')?.value.trim() || '';
        if (localKey) payload.apiKey = localKey;
        config = await saveLocalModelSettings(payload);
        if (typeof ctx.refreshConfig === 'function') config = (await ctx.refreshConfig()) || config;
        localModelOpen = true;
        renderSettingsPage();
        toast('本地模型配置已保存，可点击「测试连接」或切换到本地模型', 'success', 3600);
      } catch (error) {
        button.disabled = false;
        button.innerHTML = original;
        hydrateIcons(button);
        toast(error.message || '本地模型配置保存失败', 'error', 5000);
      }
    });

    root.querySelector('#saveLocalToken')?.addEventListener('click', async () => {
      const button = root.querySelector('#saveLocalToken');
      const localKey = root.querySelector('#localApiKey')?.value.trim() || '';
      if (!localKey) {
        toast('请先输入访问令牌', 'warning');
        return;
      }
      button.disabled = true;
      const original = button.innerHTML;
      button.innerHTML = `<span class="spinner"></span><span>保存中…</span>`;
      try {
        // 只提交 apiKey，服务端会保留已有的地址、模型名和其他本地模型配置。
        config = await saveLocalModelSettings({ apiKey: localKey });
        if (typeof ctx.refreshConfig === 'function') config = (await ctx.refreshConfig()) || config;
        renderSettingsPage();
        toast('本地模型访问令牌已保存', 'success', 2800);
      } catch (error) {
        button.disabled = false;
        button.innerHTML = original;
        hydrateIcons(button);
        toast(error.message || '访问令牌保存失败', 'error', 5000);
      }
    });

    const localModelToggle = root.querySelector('#localModelToggle');
    localModelToggle?.addEventListener('click', () => {
      localModelOpen = !localModelOpen;
      localModelToggle.setAttribute('aria-expanded', String(localModelOpen));
      const body = root.querySelector('#localModelBody');
      if (body) body.hidden = !localModelOpen;
      localModelToggle.closest('.local-model-panel')?.classList.toggle('open', localModelOpen);
    });

    root.querySelector('#testLocalModel')?.addEventListener('click', async () => {
      const button = root.querySelector('#testLocalModel');
      const status = root.querySelector('#localModelStatus');
      button.disabled = true;
      const original = button.innerHTML;
      button.innerHTML = `<span class="spinner"></span><span>连接中…</span>`;
      try {
        const result = await testLocalModelConnection();
        const found = result.modelFound
          ? `已找到模型 ${result.model}`
          : `服务可连接，但 /models 中没有找到 ${result.model}`;
        if (status) {
          status.classList.remove('demo');
          status.innerHTML = `<span class="mode-dot"></span><span>连接成功 · ${escapeHtml(found)} · ${result.latencyMs}ms</span>`;
        }
        toast(`本地模型连接成功（${result.latencyMs}ms），发现 ${result.models.length} 个模型`, 'success', 4200);
      } catch (error) {
        if (status) {
          status.classList.add('demo');
          status.innerHTML = `<span class="mode-dot"></span><span>${escapeHtml(error.message || '连接失败')}</span>`;
        }
        toast(error.message || '本地模型连接失败', 'error', 5000);
      } finally {
        button.disabled = false;
        button.innerHTML = original;
        hydrateIcons(button);
      }
    });

    const range = root.querySelector('#fontSizeRange');
    const valueLabel = root.querySelector('#fontSizeValue');
    const persistFont = debounce((value) => {
      settings = saveSettings({ fontSize: value });
    }, 200);
    range?.addEventListener('input', () => {
      const value = Number(range.value);
      valueLabel.textContent = `${value}%`;
      document.documentElement.style.setProperty('--font-scale', String(value / 100));
      persistFont(value);
    });

    const keyInput = root.querySelector('#apiKeyInput');

    const saveKeyButton = root.querySelector('#saveKey');
    root.querySelector('#keyForm')?.addEventListener('submit', (event) => {
      event.preventDefault();
      saveKeyButton?.click();
    });
    saveKeyButton?.addEventListener('click', async () => {
      const value = keyInput?.value.trim() || '';
      if (!value) {
        toast('请输入新的 API Key（留空不会修改已保存的 Key）', 'warning');
        keyInput?.focus();
        return;
      }
      saveKeyButton.disabled = true;
      const original = saveKeyButton.innerHTML;
      saveKeyButton.innerHTML = `<span class="spinner spinner-light"></span><span>保存中…</span>`;
      try {
        config = await saveApiKey(value);
        if (typeof ctx.refreshConfig === 'function') config = (await ctx.refreshConfig()) || config;
        keyInput.value = '';
        const status = root.querySelector('#keyStatus');
        if (status) {
          status.innerHTML = keyStatusHtml(config);
          hydrateIcons(status);
        }
        const clearButton = root.querySelector('#clearKey');
        if (clearButton) clearButton.hidden = !config.deepseek?.configured;
        toast('DeepSeek API Key 已保存，可切换到 DeepSeek 云端使用', 'success', 4200);
      } catch (error) {
        toast(error.message || 'Key 保存失败，请检查服务端配置是否可写', 'error', 5000);
      } finally {
        saveKeyButton.disabled = false;
        saveKeyButton.innerHTML = original;
        hydrateIcons(saveKeyButton);
      }
    });
    const clearKeyButton = root.querySelector('#clearKey');
    clearKeyButton?.addEventListener('click', async () => {
      const cloudIsActive = config.ai?.provider === 'deepseek';
      const ok = await confirmDialog({
        title: '清除 DeepSeek API Key',
        message: cloudIsActive
          ? '当前正在使用 DeepSeek 云端。清除 Key 后网站会回到演示模式，图片将改用本地 OCR。确定清除吗？'
          : '当前正在使用本地模型，清除 DeepSeek API Key 不会影响本地模型调用，只会移除云端配置。确定清除吗？',
        confirmText: '清除 Key',
        danger: true,
      });
      if (!ok) return;
      clearKeyButton.disabled = true;
      try {
        config = await clearApiKey();
        if (typeof ctx.refreshConfig === 'function') config = (await ctx.refreshConfig()) || config;
        const status = root.querySelector('#keyStatus');
        if (status) {
          status.innerHTML = keyStatusHtml(config);
          hydrateIcons(status);
        }
        clearKeyButton.hidden = true;
        keyInput.value = '';
        toast(
          cloudIsActive ? 'API Key 已清除，当前回到演示模式' : 'DeepSeek API Key 已清除，本地模型仍可使用',
          'success',
          3600,
        );
      } catch (error) {
        toast(error.message || '清除失败，请确认 config.json 可写', 'error', 5000);
      } finally {
        clearKeyButton.disabled = false;
      }
    });

    root.querySelectorAll('[data-plugin]').forEach((checkbox) => {
      checkbox.addEventListener('change', async () => {
        const id = checkbox.dataset.plugin;
        settings = setPluginEnabled(id, checkbox.checked);
        if (id === 'music' && !checkbox.checked) {
          audioManager.pause();
          lastMusicKey = '';
          paintMusic(true);
        }
        if (id === 'music' && checkbox.checked) {
          lastMusicKey = '';
          paintMusic(true);
        }
        if (id === 'historySummary') {
          if (checkbox.checked) {
            toast('正在生成续写题目概括…', 'info', 2200);
            await fillMissingContinuationSummaries();
          }
          renderSettingsPage();
          toast(`续写题目概括已${checkbox.checked ? '开启' : '关闭'}`, 'success', 1800);
          return;
        }
        const meta = getPluginMeta(id);
        toast(`${meta?.name || '插件'}已${checkbox.checked ? '开启' : '关闭'}`, 'success', 1800);
      });
    });
  }

  root.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const removePluginButton = event.target.closest('[data-remove-plugin]');
    if (removePluginButton) {
      const plugin = getPluginMeta(removePluginButton.dataset.removePlugin);
      if (!plugin?.custom) return;
      const ok = await confirmDialog({
        title: '删除自定义插件',
        message: `确定删除插件「${plugin.name}」吗？这只移除本机插件开关，不会删除已保存的其他数据。`,
        confirmText: '删除插件',
        danger: true,
      });
      if (!ok) return;
      removeCustomPlugin(plugin.id);
      settings = getSettings();
      renderSettingsPage();
      toast('自定义插件已删除', 'success');
      return;
    }
    if (action === 'add-plugin') {
      openDialog({
        title: '添加自定义插件',
        content: `
          <div class="field">
            <label for="newPluginName">插件名称</label>
            <input class="input" id="newPluginName" maxlength="30" />
          </div>
          <div class="field">
            <label for="newPluginDesc">插件说明</label>
            <input class="input" id="newPluginDesc" maxlength="160" placeholder="一句话说明这个插件要做什么" />
          </div>`,
        buttons: [
          { label: '取消', variant: 'btn-ghost' },
          {
            label: '添加插件',
            variant: 'btn-primary',
            icon: 'plus',
            onClick: (dialog) => {
              try {
                addCustomPlugin({
                  name: dialog.querySelector('#newPluginName')?.value || '',
                  description: dialog.querySelector('#newPluginDesc')?.value || '',
                });
                settings = getSettings();
                renderSettingsPage();
                toast('插件已添加', 'success');
                return true;
              } catch (error) {
                toast(error.message || '添加插件失败', 'error');
                return false;
              }
            },
          },
        ],
        onOpen: (dialog) => dialog.querySelector('#newPluginName')?.focus(),
      });
      return;
    }
    if (action === 'copy-plugin-prompt') {
      copyText(buildPluginPrompt());
      toast('AI 插件开发提示词已复制，可直接粘贴给 AI', 'success', 3500);
      return;
    }
    if (action === 'ocr-self-check') {
      const row = (label, value, ok = true) =>
        `<div class="ocr-check-row"><span>${escapeHtml(label)}</span><strong class="${ok ? 'ok' : 'warn'}">${escapeHtml(value)}</strong></div>`;
      let data = null;
      try {
        const response = await fetch('/api/ocr/status', { cache: 'no-store' });
        if (response.ok) data = await response.json();
      } catch {
        data = null;
      }
      const protocolOk = location.protocol === 'http:' || location.protocol === 'https:';
      const dialogOk = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
      const pointerOk = 'PointerEvent' in window;
      const workerOk = 'Worker' in window;
      const wasmOk = typeof WebAssembly === 'object';
      const fileOk = typeof File !== 'undefined' && typeof URL.createObjectURL === 'function';
      const missing = data?.localFiles
        ? Object.entries(data.localFiles)
            .filter(([, exists]) => !exists)
            .map(([key]) => key)
        : [];
      const rows = [
        row('AI 视觉识图', data ? (data.aiConfigured ? `${data.providerLabel || '当前模型'} · ${data.visionModel || '未配置视觉模型'}` : '当前模型来源未配置') : '无法连接服务端', Boolean(data?.aiConfigured)),
        row(
          '本地 OCR 资源',
          data ? (data.localOcrReady ? '完整（vendor/tesseract）' : `缺失：${missing.join('、') || '未知'}`) : '无法检查',
          Boolean(data?.localOcrReady),
        ),
        row('页面访问方式', protocolOk ? location.origin : 'file:// 直接打开文件', protocolOk),
        row('弹窗 / 裁剪', dialogOk ? '原生 dialog 可用' : '旧浏览器：已启用兼容弹层', true),
        row('拖拽裁剪指针', pointerOk ? 'PointerEvent 可用' : '缺少 PointerEvent', pointerOk),
        row('本地识别 Worker', workerOk && wasmOk ? `可用${wasmOk ? '（WebAssembly）' : ''}` : '浏览器不支持 Worker / WebAssembly', workerOk && wasmOk),
        row('文件预览 API', fileOk ? 'File / Blob 可用' : '缺少 File / Blob', fileOk),
      ].join('');
      const tips = [];
      if (!protocolOk) {
      tips.push('不要直接双击 index.html：请运行「启动网站.bat」或 node server.js，再访问 http://127.0.0.1:5174。');
      }
      if (data && !data.aiConfigured) {
        tips.push('当前模型来源未配置：AI 识图不可用；仍可使用本地 OCR / CDN 备用 OCR，或直接在文本框手打。');
      }
      if (data && !data.localOcrReady) {
        tips.push('本地 OCR 不完整：联网时会自动尝试 CDN 备用引擎；离线请从原电脑补拷 vendor/tesseract 整个目录。');
      }
      if (!dialogOk || !pointerOk) {
        tips.push('浏览器较旧：已启用兼容弹窗和“直接使用原图”，建议安装新版 Edge / Chrome。');
      }
      openDialog({
        title: '识图环境自检',
        subtitle: '换电脑后图片无法识别或无法裁剪时，先检查下面几项。',
        content: `
          <div class="ocr-check-grid">${rows}</div>
          ${
            tips.length
              ? `<div class="ocr-check-tips">${tips.map((tip) => `<p>${icon('alert')}<span>${escapeHtml(tip)}</span></p>`).join('')}</div>`
              : `<p class="ocr-check-ok">${icon('check')}当前环境可以识图；若仍失败，请把图片裁剪得更清晰后重试。</p>`
          }
          <p class="tiny muted" style="margin:12px 0 0">提示：识别失败时文本框会自动解锁，可直接手打后提交；裁剪弹窗里也有“直接使用原图”。</p>`,
        buttons: [{ label: '关闭', variant: 'btn-primary' }],
      });
      return;
    }
    if (action === 'change-avatar') {
      root.querySelector('#avatarFile')?.click();
      return;
    }
    if (action === 'edit-user-name') {
      const active = getActiveUser();
      openDialog({
        title: '修改昵称',
        content: `
          <div class="field">
            <label for="editUserName">新昵称</label>
            <input class="input" id="editUserName" maxlength="20" value="${escapeHtml(active?.name || '')}" />
          </div>`,
        buttons: [
          { label: '取消', variant: 'btn-ghost' },
          {
            label: '保存昵称',
            variant: 'btn-primary',
            icon: 'check',
            onClick: async (dialog) => {
              const name = dialog.querySelector('#editUserName')?.value.trim() || '';
              if (!name) {
                toast('昵称不能为空', 'warning');
                return false;
              }
              try {
                await updateActiveUser({ name });
                renderSettingsPage();
                toast('昵称已更新', 'success');
                return true;
              } catch (error) {
                toast(error.message || '昵称修改失败', 'error');
                return false;
              }
            },
          },
        ],
        onOpen: (dialog) => dialog.querySelector('#editUserName')?.focus(),
      });
      return;
    }
    if (action === 'add-user') {
      openDialog({
        title: '新建学习用户',
        content: `
          <div class="field">
            <label for="newUserName">用户名称</label>
            <input class="input" id="newUserName" maxlength="20" />
          </div>`,
        buttons: [
          { label: '取消', variant: 'btn-ghost' },
          {
            label: '创建并切换',
            variant: 'btn-primary',
            icon: 'plus',
            onClick: async (dialog) => {
              const name = dialog.querySelector('#newUserName')?.value.trim() || '';
              if (!name) {
                toast('请输入用户名称', 'warning');
                return false;
              }
              try {
                await flushHistory();
                const user = await addLocalUser(name);
                await loadHistory({ force: true });
                renderSettingsPage();
                toast(`已创建并切换到「${user.name}」`, 'success', 2800);
                return true;
              } catch (error) {
                toast(error.message || '创建用户失败', 'error');
                return false;
              }
            },
          },
        ],
        onOpen: (dialog) => dialog.querySelector('#newUserName')?.focus(),
      });
      return;
    }
    if (action === 'delete-user') {
      const target = getActiveUser();
      if (!target) return;
      if (getUsersList().length <= 1) {
        toast('至少保留一个学习用户', 'warning');
        return;
      }
      openDialog({
        title: '删除学习用户',
        subtitle: `将删除「${target.name}」的历史、草稿和练习进度。此操作不可恢复，请输入删除密码。`,
        content: `
          <div class="field">
            <label for="deleteUserPassword">删除密码（保存在 config.json，网页内不显示）</label>
            <input class="input" id="deleteUserPassword" type="password" autocomplete="off" placeholder="输入删除密码" />
          </div>`,
        buttons: [
          { label: '取消', variant: 'btn-ghost' },
          {
            label: '确认删除',
            variant: 'btn-danger',
            icon: 'trash',
            onClick: async (dialog) => {
              const password = dialog.querySelector('#deleteUserPassword')?.value || '';
              if (!password) {
                toast('请输入删除密码', 'warning');
                return false;
              }
              try {
                await flushHistory();
                await removeLocalUser(target.id, password);
                await loadHistory({ force: true });
                renderSettingsPage();
                toast(`已删除学习用户「${target.name}」`, 'success', 3000);
                return true;
              } catch (error) {
                toast(error.message || '删除用户失败', 'error', 4500);
                return false;
              }
            },
          },
        ],
        onOpen: (dialog) => dialog.querySelector('#deleteUserPassword')?.focus(),
      });
      return;
    }
    if (action === 'update-vocabulary') {
      const button = event.target.closest('[data-action="update-vocabulary"]');
      if (button?.disabled) return;
      const original = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span><span>扩充中…</span>`;
      try {
        const scope = root.querySelector('#vocabExamScope')?.value || 'MIXED';
        const result = await updateHomeContent('vocabulary', 8, { exam: scope });
        await getVocabulary({ force: true });
        const scopeLabel = { MIXED: '综合考纲', 'CET-6': 'CET-6', IELTS: 'IELTS', TOEFL: 'TOEFL' }[scope] || '综合考纲';
        toast(`${scopeLabel}词库已新增 ${result.added} 个词，共 ${result.total} 个`, 'success', 4200);
        tokenUsage = await getTokenUsage();
        const box = root.querySelector('#tokenUsageBox');
        if (box) {
          box.innerHTML = renderTokenUsageHtml(tokenUsage, '', config?.deepseek?.pricing);
          hydrateIcons(box);
        }
      } catch (error) {
        toast(error.message || '词库扩充失败', 'error', 5000);
      } finally {
        button.disabled = false;
        button.innerHTML = original;
        hydrateIcons(button);
      }
      return;
    }
    if (action === 'export-materials-excel') {
      const button = event.target.closest('[data-action="export-materials-excel"]');
      if (button?.disabled) return;
      const original = button.innerHTML;
      if (button) {
        button.disabled = true;
        button.innerHTML = `<span class="spinner"></span><span>正在准备…</span>`;
      }
      try {
        const library = await loadMaterialLibrary({ force: true });
        exportMaterialsExcel(library.materials, library.groups, getFavoriteMap(), {
          userName: getActiveUser()?.name || '',
        });
        toast(`已导出 ${library.materials.length} 条素材到 Excel`, 'success', 3500);
      } catch (error) {
        toast(error.message || '素材库导出失败', 'error');
      } finally {
        if (button) {
          button.disabled = false;
          button.innerHTML = original;
          hydrateIcons(button);
        }
      }
      return;
    }
    if (action === 'export-materials-json') {
      const button = event.target.closest('[data-action="export-materials-json"]');
      if (button?.disabled) return;
      const original = button.innerHTML;
      if (button) {
        button.disabled = true;
        button.innerHTML = `<span class="spinner"></span><span>正在准备…</span>`;
      }
      try {
        const library = await loadMaterialLibrary({ force: true });
        downloadText('kaixuan-materials.json', `${JSON.stringify(library, null, 2)}\n`);
        toast('素材库 JSON 已导出，可随网站目录一起备份', 'success', 3500);
      } catch (error) {
        toast(error.message || '素材库导出失败', 'error');
      } finally {
        if (button) {
          button.disabled = false;
          button.innerHTML = original;
          hydrateIcons(button);
        }
      }
      return;
    }
    if (action === 'import-materials') {
      root.querySelector('#settingsMaterialImport')?.click();
      return;
    }
    if (action === 'reset-usage') {
      const ok = await confirmDialog({
        title: '重置 Token 统计',
        message: '确定把本机记录的 DeepSeek 与本地模型 Token 用量、速度记录全部归零吗？该操作只清空 data/usage.json，不影响批改历史。',
        confirmText: '重置统计',
        danger: false,
      });
      if (!ok) return;
      try {
        const result = await resetTokenUsage();
        tokenUsage = result.usage;
        const box = root.querySelector('#tokenUsageBox');
        if (box) {
          box.innerHTML = renderTokenUsageHtml(tokenUsage, '', config?.deepseek?.pricing);
          hydrateIcons(box);
        }
        toast('Token 统计已重置', 'success');
      } catch (error) {
        toast(error.message || 'Token 统计重置失败', 'error');
      }
      return;
    }
    if (action === 'reset-score-history') {
      const ok = await confirmDialog({
        title: '重置得分历史',
        message: '确定重置得分历史吗？折线图和最近 7 天平均分会从今天重新开始统计，正式批改记录仍保留。',
        confirmText: '重置得分',
        danger: false,
      });
      if (!ok) return;
      resetScoreHistory();
      renderSettingsPage();
      toast('得分历史已重置，正式批改记录仍保留', 'success', 3200);
      return;
    }
    if (action === 'clear-grading-history') {
      const ok = await confirmDialog({
        title: '清空正式批改历史',
        message: '确定清空历次正式作文批改记录吗？这会同时清空得分历史折线图的数据，且不可恢复。',
        confirmText: '清空历史',
        danger: true,
      });
      if (!ok) return;
      clearFormalHistory();
      openHistoryKeys.clear();
      renderSettingsPage();
      toast('正式批改历史已清空', 'success');
      return;
    }
    if (action === 'clear-practice-history') {
      const ok = await confirmDialog({
        title: '清空练习历史',
        message: '确定清空单句 / 分段练习的历史统计数据吗？练习页当前计数不受影响。',
        confirmText: '清空历史',
        danger: true,
      });
      if (!ok) return;
      clearPracticeHistory();
      renderSettingsPage();
      toast('练习历史已清空', 'success');
      return;
    }

    const groupHead = event.target.closest('[data-history-group]');
    if (groupHead) {
      const key = groupHead.dataset.historyGroup || '';
      if (openHistoryKeys.has(key)) {
        openHistoryKeys.delete(key);
      } else {
        openHistoryKeys.clear();
        openHistoryKeys.add(key);
      }
      renderSettingsPage();
      return;
    }
    const viewHistory = event.target.closest('[data-view-history]');
    if (viewHistory) {
      const record = getFormalHistory().find((item) => item.id === viewHistory.dataset.viewHistory);
      if (record) openFormalRecord(record);
      return;
    }
    const deleteHistory = event.target.closest('[data-delete-history]');
    if (deleteHistory) {
      const record = getFormalHistory().find((item) => item.id === deleteHistory.dataset.deleteHistory);
      if (!record) return;
      const ok = await confirmDialog({
        title: '删除这条批改历史',
        message: `确定删除 ${formatDateTime(record.date)} 的「${record.taskType === 'continuation' ? '读后续写' : '应用文'}」记录吗？删除后不可恢复。`,
        confirmText: '删除记录',
        danger: true,
      });
      if (!ok) return;
      if (deleteFormalRecord(record.id)) {
        openHistoryKeys.delete(historyGroupKey(record));
        renderSettingsPage();
        toast('已删除这条批改历史', 'success', 2600);
      }
      return;
    }

    const modeButton = event.target.closest('[data-history-mode]');
    if (modeButton) {
      scoreMode = modeButton.dataset.historyMode;
      root.querySelectorAll('[data-history-mode]').forEach((button) => {
        const active = button.dataset.historyMode === scoreMode;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
      });
      const chartBox = root.querySelector('#scoreChartBox');
      if (chartBox) chartBox.innerHTML = scoreChartHtml(getWeeklyScoreSeries(), scoreMode);
      return;
    }

  });

  renderSettingsPage();
  if (getSettings().historySummary !== false) {
    void fillMissingContinuationSummaries().then((changed) => {
      if (changed && settingsTab === 'history') renderSettingsPage();
    });
  }
  void fillMissingSourcePrompts().then((changed) => {
    if (changed) renderSettingsPage();
  });
  lastMusicKey = '';
  paintMusic(true);
}
