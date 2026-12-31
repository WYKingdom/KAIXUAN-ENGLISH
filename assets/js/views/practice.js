/**
 * 作文练习
 * ------------------------------------------------------------
 * - 练习入口：素材积累 / 单句练习 / 分段练习
 * - 单句 / 分段：当前 AI 模型动态出题（未配置模型时使用内置题库演示），
 *   学生作答后批改；支持重新提交与下一题。
 */
import { buildPreviousGradeContext, generatePractice, gradeWriting } from '../api.js';
import {
  gradeResultHtml,
  bindGradeResult,
  extractGradeParagraphs,
  gradeLoadingHtml,
  gradeErrorHtml,
} from '../components.js';
import {
  escapeHtml,
  hydrateIcons,
  icon,
  toast,
  countWords,
  confirmDialog,
} from '../utils.js';
import {
  getPracticeStats,
  updatePracticeStat,
  resetPracticeStats,
} from '../store.js';
import { getMaterialCount } from '../material-store.js';
import { mount as mountMaterials } from './materials.js';
import { recordPracticeGrade } from '../history.js';
import { loadPracticeDraft, savePracticeDraft, clearPracticeDraft } from '../drafts.js';
import { recognizeImage } from '../ocr.js';
import { captureAndCropImage, openCropDialog } from '../image-capture.js';
import { exportReportPdf } from '../report-export.js';

const MODE_KEY = 'kaixuan.practiceMode';

function typeLabel(type) {
  return type === 'sentence' ? '单句练习' : '分段练习';
}

function progressPercent(round) {
  return Math.min(100, (((Math.max(1, round) - 1) % 5) + 1) * 20);
}

/* ------------------------------- 练习入口 ------------------------------- */
async function renderHub(root, ctx) {
  const stats = getPracticeStats();
  const materialCount = await getMaterialCount();
  root.innerHTML = `
    <div class="page practice-page">
      <div class="page-head">
        <div>
          <span class="eyebrow">PRACTICE LAB</span>
          <h1>作文练习</h1>
          <p>把大作文拆成可以每天完成的小动作。先积累素材，再用单句和分段练习把表达练成肌肉记忆。</p>
        </div>
      </div>
      <div class="practice-grid">
        <a class="practice-card" href="#/practice/material">
          <span class="practice-ico warm">${icon('layers')}</span>
          <h2>素材积累</h2>
          <p>收藏好词好句，自定义分组，按修改时间和收藏热度管理。编辑时还能联动有道词典推荐释义。</p>
          <div class="practice-foot"><span>${materialCount} 条素材</span><span>${icon('arrowRight')}</span></div>
        </a>
        <a class="practice-card" href="#/practice/sentence">
          <span class="practice-ico">${icon('sparkles')}</span>
          <h2>单句练习</h2>
          <p>AI 生成应用文或读后续写场景，用一句话完成表达。适合每天 3 分钟的高频热身。</p>
          <div class="practice-foot"><span>已批改 ${stats.sentence.graded} 题</span><span>${icon('arrowRight')}</span></div>
        </a>
        <a class="practice-card" href="#/practice/paragraph">
          <span class="practice-ico green">${icon('pen')}</span>
          <h2>分段练习</h2>
          <p>只写一个主体段或续写段，把开头、细节、衔接和结尾练扎实，再进入整篇写作。</p>
          <div class="practice-foot"><span>已批改 ${stats.paragraph.graded} 题</span><span>${icon('arrowRight')}</span></div>
        </a>
      </div>
    </div>
  `;
  hydrateIcons(root);
  void ctx;
}

/* ------------------------------- 单句 / 分段练习 ------------------------------- */
function getStoredMode() {
  const value = localStorage.getItem(MODE_KEY);
  return value === 'continuation' ? 'continuation' : 'application';
}

function buildQuestionPrompt(task) {
  if (!task) return '';
  return [
    task.title ? `【题目】${task.title}` : '',
    `【场景】${task.scenario || ''}`,
    task.instruction ? `【任务】${task.instruction}` : '',
    task.requirements?.length ? `【写作要求】${task.requirements.join('；')}` : '',
    task.wordLimit ? `【词数】${task.wordLimit}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function scenarioHtml(task, type, mode, { demo = false } = {}) {
  return `
    <div class="scenario-card">
      <span class="scenario-tag">${icon('sparkles')}AI 生成场景 · ${type === 'sentence' ? '单句' : '分段'} · ${mode === 'continuation' ? '读后续写' : '应用文'}</span>
      <h2 class="scenario-title">${escapeHtml(task.title || '新题')}</h2>
      <p class="scenario-text">${escapeHtml(task.scenario || '')}</p>
      ${task.instruction ? `<p class="scenario-instruction">${escapeHtml(task.instruction)}</p>` : ''}
      <div class="scenario-meta">
        <span class="pill">${escapeHtml(task.wordLimit || (type === 'sentence' ? '一句话' : '60–100 词'))}</span>
        ${demo || task.demo ? '<span class="pill warm">内置题库演示</span>' : '<span class="pill green">AI 出题</span>'}
      </div>
      ${
        task.requirements?.length
          ? `<div class="scenario-req">${task.requirements.map((item) => `<span class="req-chip">${escapeHtml(item)}</span>`).join('')}</div>`
          : ''
      }
      ${
        task.hints?.length
          ? `<div class="scenario-hints"><strong>表达提示</strong>${task.hints.map((item) => `<code>${escapeHtml(item)}</code>`).join('')}</div>`
          : ''
      }
      <div style="margin-top:20px;display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-sm" data-action="regenerate" data-scenario-action>${icon('refresh')}换一题</button>
      </div>
    </div>
  `;
}

function mountDrill(root, ctx, practiceType) {
  const savedDraft = loadPracticeDraft(practiceType);
  const initialMode =
    savedDraft?.mode === 'continuation' || savedDraft?.mode === 'application'
      ? savedDraft.mode
      : getStoredMode();
  localStorage.setItem(MODE_KEY, initialMode);
  const initialStats = getPracticeStats();
  const state = {
    mode: initialMode,
    task: savedDraft?.task || null,
    generating: false,
    grading: false,
    result: null,
    gradedParagraphs: null,
    answer: savedDraft?.answer || '',
    counted: false,
    round: initialStats[practiceType]?.round || 1,
    stats: initialStats[practiceType],
    generationToken: 0,
  };

  root.innerHTML = `
    <div class="page drill-page">
      <a class="back-link" href="#/practice">${icon('arrowLeft')}返回练习区</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">DAILY DRILL</span>
          <h1>${typeLabel(practiceType)}</h1>
          <p>${practiceType === 'sentence' ? '读场景，用一句准确、地道的英文完成表达。' : '读场景，写一个主题清晰、细节充分、衔接自然的段落。'}${ctx.config?.ai?.configured ? `题目由 ${escapeHtml(ctx.config.ai.label || 'AI')} 在线生成。` : '当前未配置 AI，使用内置演示题。'}</p>
        </div>
      </div>
      <div class="drill-stage">
        <div class="drill-head">
          <div class="segmented" role="tablist" aria-label="练习模式">
            <button type="button" role="tab" data-mode="application" class="${state.mode === 'application' ? 'active' : ''}" aria-selected="${state.mode === 'application'}">应用文</button>
            <button type="button" role="tab" data-mode="continuation" class="${state.mode === 'continuation' ? 'active' : ''}" aria-selected="${state.mode === 'continuation'}">读后续写</button>
          </div>
          <div class="drill-progress">
            <span id="progressText"></span>
            <span class="progress-bar" aria-hidden="true"><i id="progressFill" style="width:20%"></i></span>
            <button type="button" class="icon-btn progress-reset" data-action="reset-progress" title="重置已批改题数（历史数据保留在设置中）" aria-label="重置练习进度">${icon('rotate')}</button>
          </div>
        </div>

        ${
          ctx.isPluginEnabled('practiceTimer')
            ? `<div class="practice-timer" id="practiceTimer">
                <div class="practice-timer-main">
                  <span class="practice-timer-label">${icon('clock')}练习计时</span>
                  <strong id="timerDisplay">00:00</strong>
                  <span class="practice-timer-mode" id="timerModeLabel">正计时</span>
                </div>
                <div class="practice-timer-controls">
                  <button type="button" class="btn btn-primary btn-sm" data-timer-action="toggle" id="timerToggle">${icon('play')}开始</button>
                  <button type="button" class="btn btn-soft btn-sm" data-timer-action="finish" id="timerFinish" hidden>${icon('check')}结束</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-timer-action="reset">${icon('rotate')}重置</button>
                  <select class="select" id="timerModeSelect" aria-label="计时模式">
                    <option value="up">正计时</option>
                    <option value="down">倒计时</option>
                  </select>
                  <select class="select" id="timerLengthSelect" aria-label="倒计时时长">
                    <option value="120">2 分钟</option>
                    <option value="300">5 分钟</option>
                    <option value="600">10 分钟</option>
                    <option value="900">15 分钟</option>
                    <option value="1200">20 分钟</option>
                    <option value="1800">30 分钟</option>
                    <option value="custom">自定义</option>
                  </select>
                  <input class="input timer-custom-input" id="timerCustomMinutes" type="text" inputmode="text" placeholder="分:秒" aria-label="自定义倒计时，单位分:秒" />
                  <span class="timer-unit">分:秒</span>
                  <button type="button" class="btn btn-ghost btn-sm" data-timer-action="apply-custom">应用</button>
                </div>
                <span class="practice-timer-average" id="timerAverage">平均用时 —</span>
              </div>`
            : ''
        }

        <div id="sceneMount">
          <div class="scenario-loading">
            <span class="spinner"></span>
            <p style="margin:0">AI 正在准备今天的场景……</p>
          </div>
        </div>

        <div class="drill-answer">
          <div class="answer-head">
            <h3>${practiceType === 'sentence' ? '写下你的英文句子' : '写下你的英文段落'}</h3>
            <span class="tiny muted" id="sceneMeta">等待出题</span>
            <button type="button" class="text-clear" id="clearPracticeAnswer">${icon('x')}清空</button>
          </div>
          <textarea class="textarea answer-textarea" id="answerInput" spellcheck="false" placeholder="${practiceType === 'sentence' ? '用一句英文完成表达……' : '围绕场景写一个完整段落……'}" disabled aria-label="${practiceType === 'sentence' ? '英文句子作答' : '英文段落作答'}"></textarea>
          ${
            ctx.isPluginEnabled('ocr')
              ? `<div class="practice-image-upload" id="practiceImageUpload">
                  <div class="practice-image-actions">
                    <button type="button" class="btn btn-soft btn-sm" data-practice-image="camera">${icon('image')}拍照</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-practice-image="gallery">${icon('upload')}上传图片</button>
                  </div>
                  <div class="practice-image-preview" id="practiceImagePreview" hidden>
                    <img alt="作答图片预览" />
                    <button type="button" class="icon-btn" id="removePracticeImage" aria-label="移除作答图片">${icon('x')}</button>
                  </div>
                  <div class="ocr-status" id="practiceImageStatus" hidden aria-live="polite"></div>
                </div>`
              : ''
          }
          <div class="answer-foot">
            <span class="word-counter" id="wordCounter">0 词</span>
            <button type="button" class="btn btn-primary" id="drillGrade" disabled>${icon('sparkles')}批改我的${practiceType === 'sentence' ? '句子' : '段落'}</button>
          </div>
        </div>

        <div id="drillResultMount"></div>
      </div>
    </div>
  `;
  hydrateIcons(root);

  const sceneMount = root.querySelector('#sceneMount');
  const answerInput = root.querySelector('#answerInput');
  const answerPanel = root.querySelector('.drill-answer');
  const wordCounter = root.querySelector('#wordCounter');
  const gradeButton = root.querySelector('#drillGrade');
  const resultMount = root.querySelector('#drillResultMount');
  const progressText = root.querySelector('#progressText');
  const progressFill = root.querySelector('#progressFill');
  const practiceImageUpload = root.querySelector('#practiceImageUpload');
  const practiceImagePreview = root.querySelector('#practiceImagePreview');
  const practiceImageStatus = root.querySelector('#practiceImageStatus');
  let practiceImageUrl = '';
  answerInput.value = state.answer || '';
  wordCounter.textContent = `${countWords(answerInput.value)} 词`;

  const setPracticeImageStatus = (message, type = 'info') => {
    if (!practiceImageStatus) return;
    practiceImageStatus.hidden = false;
    practiceImageStatus.classList.toggle('error', type === 'error');
    const prefix =
      type === 'error' ? icon('alert') : type === 'success' ? icon('check') : '<span class="spinner"></span>';
    practiceImageStatus.innerHTML = `${prefix}<span>${escapeHtml(message)}</span>`;
  };
  const resetPracticeImage = () => {
    if (practiceImageUrl) URL.revokeObjectURL(practiceImageUrl);
    practiceImageUrl = '';
    if (practiceImagePreview) {
      practiceImagePreview.hidden = true;
      const img = practiceImagePreview.querySelector('img');
      if (img) img.removeAttribute('src');
    }
    if (practiceImageStatus) {
      practiceImageStatus.hidden = true;
      practiceImageStatus.classList.remove('error');
      practiceImageStatus.textContent = '';
    }
  };
  const processPracticeImage = async (file) => {
    if (!file) return;
    if (practiceImageUrl) URL.revokeObjectURL(practiceImageUrl);
    practiceImageUrl = URL.createObjectURL(file);
    if (practiceImagePreview) {
      practiceImagePreview.hidden = false;
      const img = practiceImagePreview.querySelector('img');
      if (img) img.src = practiceImageUrl;
    }
    setPracticeImageStatus('正在识别裁剪后的图片…');
    const text = await recognizeImage(file, {
      onProgress: (progress) =>
        setPracticeImageStatus(`${progress.label || '识别中'} ${Math.round((progress.progress || 0) * 100)}%`),
    });
    state.answer = String(text || '').trim();
    answerInput.value = state.answer;
    updateAnswerCount();
    persistPracticeDraft();
    setPracticeImageStatus('图片已自动转成文字，请核对后继续作答。', 'success');
    toast('图片已识别并填入作答框', 'success', 2400);
  };
  const handlePracticeImage = async (camera) => {
    if (state.grading || state.generating) return;
    try {
      const file = await captureAndCropImage({ camera });
      if (file) await processPracticeImage(file);
    } catch (error) {
      setPracticeImageStatus(`识别失败：${error.message}`, 'error');
    }
  };
  const handlePracticeDrop = async (file) => {
    if (state.grading || state.generating || !file) return;
    if (!file.type.startsWith('image/')) {
      toast('请拖入 JPG / PNG / WEBP 图片', 'error');
      return;
    }
    try {
      const cropped = await openCropDialog(file, { title: '调整拖入的作答图片' });
      if (cropped) await processPracticeImage(cropped);
    } catch (error) {
      setPracticeImageStatus(`识别失败：${error.message}`, 'error');
    }
  };
  practiceImageUpload?.addEventListener('click', (event) => {
    const source = event.target.closest('[data-practice-image]')?.dataset.practiceImage;
    if (source === 'camera') handlePracticeImage(true);
    if (source === 'gallery') handlePracticeImage(false);
    if (event.target.closest('#removePracticeImage')) {
      resetPracticeImage();
      toast('已移除图片，文字仍保留在作答框内', 'info', 2400);
    }
  });
  // 电脑端把照片拖到练习作答框，等同于点击“选择图片”，先进入预裁剪。
  let practiceDragDepth = 0;
  const isPracticeFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  answerInput.addEventListener('dragenter', (event) => {
    if (!isPracticeFileDrag(event)) return;
    event.preventDefault();
    practiceDragDepth += 1;
    answerInput.classList.add('is-drop-target');
  });
  answerInput.addEventListener('dragover', (event) => {
    if (!isPracticeFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  answerInput.addEventListener('dragleave', () => {
    practiceDragDepth = Math.max(0, practiceDragDepth - 1);
    if (practiceDragDepth === 0) answerInput.classList.remove('is-drop-target');
  });
  answerInput.addEventListener('drop', (event) => {
    if (!isPracticeFileDrag(event)) return;
    event.preventDefault();
    practiceDragDepth = 0;
    answerInput.classList.remove('is-drop-target');
    if (!ctx.isPluginEnabled('ocr')) {
      toast('图片识别插件已关闭，请先在设置中开启', 'warning');
      return;
    }
    const file = event.dataTransfer?.files?.[0];
    if (file) handlePracticeDrop(file);
  });
  ctx.signal?.addEventListener('abort', resetPracticeImage, { once: true });

  /* -------------------------------- 练习计时器 -------------------------------- */
  const timerEl = root.querySelector('#practiceTimer');
  const timerDisplay = root.querySelector('#timerDisplay');
  const timerToggle = root.querySelector('#timerToggle');
  const timerFinish = root.querySelector('#timerFinish');
  const timerModeSelect = root.querySelector('#timerModeSelect');
  const timerLengthSelect = root.querySelector('#timerLengthSelect');
  const timerCustomMinutes = root.querySelector('#timerCustomMinutes');
  const timerModeLabel = root.querySelector('#timerModeLabel');
  const timerAverage = root.querySelector('#timerAverage');
  const timerState = {
    running: false,
    startedAt: 0,
    elapsed: 0,
    mode: localStorage.getItem('kaixuan.practice.timerMode') === 'down' ? 'down' : 'up',
    duration: Number(localStorage.getItem('kaixuan.practice.timerLength')) || 900,
    tick: 0,
    recorded: false,
    finished: false,
  };
  const sessionDurations = [];

  const formatTimer = (seconds) => {
    const safe = Math.max(0, Math.round(seconds));
    const minutes = Math.floor(safe / 60);
    const rest = safe % 60;
    return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  };
  const timerElapsed = () =>
    Math.max(0, timerState.elapsed + (timerState.running ? (Date.now() - timerState.startedAt) / 1000 : 0));
  const timerRemaining = () => Math.max(0, timerState.duration - timerElapsed());
  const updateTimerAverage = () => {
    if (!timerAverage) return;
    if (!sessionDurations.length) {
      timerAverage.textContent = '平均用时 —';
      return;
    }
    const average = Math.round(sessionDurations.reduce((sum, seconds) => sum + seconds, 0) / sessionDurations.length);
    timerAverage.textContent = `平均用时 ${formatTimer(average)}`;
  };
  const paintTimer = () => {
    if (!timerDisplay) return;
    if (timerState.mode === 'down' && !timerState.finished) {
      const remaining = timerRemaining();
      timerDisplay.textContent = formatTimer(remaining);
      timerDisplay.classList.toggle('is-low', remaining <= 60);
    } else {
      timerDisplay.textContent = formatTimer(timerElapsed());
      timerDisplay.classList.remove('is-low');
    }
  };
  const stopTimer = () => {
    if (timerState.running) {
      timerState.elapsed = timerElapsed();
      timerState.running = false;
      timerState.startedAt = 0;
    }
    clearInterval(timerState.tick);
    timerState.tick = 0;
    if (timerToggle) {
      timerToggle.innerHTML = `${icon('play')}开始`;
    }
    paintTimer();
  };
  const startTimer = () => {
    if (!timerEl || timerState.running) return;
    timerState.finished = false;
    timerState.running = true;
    timerState.startedAt = Date.now();
    if (timerFinish) timerFinish.hidden = false;
    if (timerToggle) {
      timerToggle.innerHTML = `${icon('pause')}暂停`;
    }
    clearInterval(timerState.tick);
    timerState.tick = setInterval(() => {
      paintTimer();
      if (timerState.mode === 'down' && timerRemaining() <= 0) {
        finishTimer();
        timerDisplay.classList.add('is-low');
        toast('倒计时结束，先停笔检查一下吧', 'warning', 3600);
      }
    }, 250);
    paintTimer();
  };
  const resetTimer = () => {
    stopTimer();
    timerState.elapsed = 0;
    timerState.recorded = false;
    timerState.finished = false;
    if (timerFinish) timerFinish.hidden = true;
    paintTimer();
  };
  const finishTimer = () => {
    const duration = Math.round(timerElapsed());
    if (duration <= 0) {
      toast('还没有计时，先点“开始”吧', 'warning', 2200);
      return;
    }
    stopTimer();
    timerState.elapsed = duration;
    timerState.finished = true;
    if (timerFinish) timerFinish.hidden = true;
    sessionDurations.push(duration);
    updateTimerAverage();
    paintTimer();
    toast(
      `本次用时 ${formatTimer(duration)}；当前平均 ${timerAverage?.textContent?.replace('平均用时 ', '') || formatTimer(duration)}`,
      'success',
      3600,
    );
  };
  const syncTimerModeUi = () => {
    if (!timerState.tick && timerState.running === false) timerState.elapsed = 0;
    if (timerModeSelect) timerModeSelect.value = timerState.mode;
    const presets = [120, 300, 600, 900, 1200, 1800];
    if (timerLengthSelect) {
      timerLengthSelect.hidden = timerState.mode !== 'down';
      timerLengthSelect.value = presets.includes(timerState.duration)
        ? String(timerState.duration)
        : 'custom';
    }
    if (timerCustomMinutes) {
      timerCustomMinutes.hidden = timerState.mode !== 'down';
      timerCustomMinutes.value = formatTimer(timerState.duration);
    }
    if (timerModeLabel) timerModeLabel.textContent = timerState.mode === 'down' ? '倒计时' : '正计时';
    paintTimer();
  };

  timerEl?.addEventListener('click', (event) => {
    const action = event.target.closest('[data-timer-action]')?.dataset.timerAction;
    if (action === 'toggle') {
      if (timerState.running) stopTimer();
      else startTimer();
    }
    if (action === 'reset') {
      resetTimer();
    }
    if (action === 'finish') {
      finishTimer();
    }
    if (action === 'apply-custom') {
      const raw = String(timerCustomMinutes?.value || '').trim();
      const match = raw.match(/^(\d{1,3}):(\d{1,2})$/);
      const totalSeconds = match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
      if (
        !match ||
        !Number.isFinite(totalSeconds) ||
        totalSeconds < 10 ||
        totalSeconds > 180 * 60 ||
        Number(match[2]) > 59
      ) {
        toast('按“分:秒”输入，例如 02:30；范围 10 秒–180 分钟', 'warning', 3500);
        return;
      }
      timerState.duration = totalSeconds;
      localStorage.setItem('kaixuan.practice.timerLength', String(timerState.duration));
      resetTimer();
      syncTimerModeUi();
      toast(`倒计时已设为 ${formatTimer(timerState.duration)}（分:秒）`, 'info', 2200);
    }
  });
  timerModeSelect?.addEventListener('change', () => {
    timerState.mode = timerModeSelect.value === 'down' ? 'down' : 'up';
    localStorage.setItem('kaixuan.practice.timerMode', timerState.mode);
    resetTimer();
    syncTimerModeUi();
  });
  timerLengthSelect?.addEventListener('change', () => {
    if (timerLengthSelect.value === 'custom') {
      timerCustomMinutes?.focus();
      return;
    }
    timerState.duration = Number(timerLengthSelect.value) || 900;
    localStorage.setItem('kaixuan.practice.timerLength', String(timerState.duration));
    if (timerCustomMinutes) timerCustomMinutes.value = formatTimer(timerState.duration);
    resetTimer();
    syncTimerModeUi();
  });
  syncTimerModeUi();
  updateTimerAverage();

  const persistPracticeDraft = () => {
    if (state.task) {
      savePracticeDraft(practiceType, {
        task: state.task,
        answer: state.answer,
        mode: state.mode,
        round: state.round,
      });
    } else {
      clearPracticeDraft(practiceType);
    }
  };
  ctx.signal?.addEventListener('abort', persistPracticeDraft, { once: true });
  ctx.signal?.addEventListener(
    'abort',
    () => {
      clearInterval(timerState.tick);
      timerState.tick = 0;
      timerState.running = false;
    },
    { once: true },
  );

  const updateProgress = () => {
    const st = getPracticeStats()[practiceType];
    state.stats = st;
    const average = st.graded ? (st.totalScore / st.graded).toFixed(1) : '—';
    progressText.textContent = `第 ${state.round} 题 · 已批改 ${st.graded} 题 · 平均 ${average} 分`;
    progressFill.style.width = `${progressPercent(state.round)}%`;
  };

  const updateAnswerCount = () => {
    wordCounter.textContent = `${countWords(answerInput.value)} 词`;
  };

  const setAnswerEnabled = (enabled) => {
    answerInput.disabled = !enabled;
    gradeButton.disabled = !enabled || state.grading;
  };

  answerInput.addEventListener('input', () => {
    state.answer = answerInput.value;
    updateAnswerCount();
    persistPracticeDraft();
  });
  root.querySelector('#clearPracticeAnswer')?.addEventListener('click', () => {
    answerInput.value = '';
    state.answer = '';
    updateAnswerCount();
    persistPracticeDraft();
    toast('已清空作答框', 'info', 1600);
  });

  const renderScene = (task) => {
    sceneMount.innerHTML = scenarioHtml(task, practiceType, state.mode, { demo: task.demo });
    hydrateIcons(sceneMount);
    const meta = root.querySelector('#sceneMeta');
    if (meta) {
      meta.textContent = `${task.requirements?.length || 0} 个要点 · ${task.wordLimit || ''}`;
    }
    setAnswerEnabled(true);
    answerInput.focus?.({ preventScroll: true });
    persistPracticeDraft();
  };

  const generateNew = async ({ scroll = false } = {}) => {
    if (state.grading) return;
    const token = ++state.generationToken;
    resetTimer();
    resetPracticeImage();
    const previousTitle = state.task?.title || '';
    state.generating = true;
    state.task = null;
    state.result = null;
    state.gradedParagraphs = null;
    state.answer = '';
    state.counted = false;
    answerInput.value = '';
    updateAnswerCount();
    if (answerPanel) answerPanel.hidden = false;
    setAnswerEnabled(false);
    resultMount.innerHTML = '';
    sceneMount.innerHTML = `
      <div class="scenario-loading" aria-live="polite">
        <span class="spinner"></span>
        <p style="margin:0">AI 正在准备今天的场景……</p>
      </div>`;
    const meta = root.querySelector('#sceneMeta');
    if (meta) meta.textContent = '正在出题';
    try {
      const task = await generatePractice({
        practiceType,
        mode: state.mode,
        avoid: previousTitle,
      });
      if (token !== state.generationToken) return;
      state.task = task;
      renderScene(task);
      if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      if (token !== state.generationToken) return;
      console.error('[练习出题]', error);
      sceneMount.innerHTML = `
        <div class="empty-state" style="padding:36px 18px">
          <div class="empty-ico">${icon('alert')}</div>
          <h3>题目生成失败</h3>
          <p>${escapeHtml(error.message || '请稍后再试。')}</p>
          <button type="button" class="btn btn-ghost btn-sm" data-action="regenerate">${icon('refresh')}重新生成</button>
        </div>`;
      hydrateIcons(sceneMount);
    } finally {
      state.generating = false;
      updateProgress();
    }
  };

  const restorePracticeDraft = (draft, { notify = true } = {}) => {
    if (!draft?.task) return false;
    resetPracticeImage();
    state.task = draft.task;
    state.answer = draft.answer || '';
    state.result = null;
    state.gradedParagraphs = null;
    state.counted = false;
    if (Number(draft.round) > 0) state.round = Number(draft.round);
    resultMount.innerHTML = '';
    if (answerPanel) answerPanel.hidden = false;
    answerInput.value = state.answer;
    updateAnswerCount();
    renderScene(draft.task);
    updateProgress();
    resetTimer();
    updateTimerAverage();
    if (notify) toast('已恢复上次练习草稿，直接继续作答即可', 'info', 2800);
    return true;
  };

  const recordGrade = (result) => {
    if (state.counted) return;
    const st = getPracticeStats()[practiceType];
    const score = Number(result.score) || 0;
    const max = Number(result.scoreMax) || 0;
    const next = updatePracticeStat(practiceType, {
      graded: st.graded + 1,
      totalScore: st.totalScore + score,
      totalMax: st.totalMax + max,
      round: state.round,
    });
    state.stats = next;
    state.counted = true;
    const durationSec = timerEl && !timerState.recorded ? Math.round(timerElapsed()) : 0;
    timerState.recorded = true;
    stopTimer();
    recordPracticeGrade({
      type: practiceType,
      mode: state.mode,
      score,
      scoreMax: max,
      demo: result.demo,
      durationSec,
    });
    updateTimerAverage();
    updateProgress();
  };

  const renderResult = (result, paragraphs) => {
    resultMount.innerHTML = gradeResultHtml({
      result,
      taskType: practiceType,
      mode: state.mode,
      paragraphs,
      lockFirstSentence: false,
      exportable: true,
      actionLayout: 'practice',
      extraActionsHtml: `<button type="button" class="btn btn-primary next-btn" data-action="next-question">下一题 ${icon('arrowRight')}</button>`,
      contextLabel: `${typeLabel(practiceType)} · ${state.mode === 'continuation' ? '读后续写' : '应用文'}`,
    });
    hydrateIcons(resultMount);
    bindGradeResult(resultMount, {
      onResubmit: () => resubmit(),
      onExportReport: () => {
        try {
          const task = state.task || {};
          const promptText = [task.title, task.scenario, task.instruction].filter(Boolean).join('\n\n');
          exportReportPdf({
            taskType: practiceType,
            mode: state.mode,
            prompt: promptText,
            paragraphs,
            score: result.score,
            scoreMax: result.scoreMax,
            date: Date.now(),
            report: result,
            demo: Boolean(result.demo),
          });
        } catch (error) {
          toast(error.message || '导出 PDF 失败', 'error');
        }
      },
    });
    hydrateIcons(resultMount);
    // 批改后只隐去作答栏，当前题目和结果保持不变；换题必须由用户手动点击。
    if (answerPanel) answerPanel.hidden = true;
  };

  const submitGrade = async ({ fromResubmit = false } = {}) => {
    if (state.grading || !state.task) return;
    let paragraphs;
    if (fromResubmit) {
      paragraphs = extractGradeParagraphs(resultMount);
      if (!paragraphs.length || !paragraphs[0]?.trim()) {
        toast('原文为空，无法重新提交', 'warning');
        return;
      }
    } else {
      const answer = answerInput.value.trim();
      if (!answer) {
        toast(practiceType === 'sentence' ? '请先写下你的英文句子' : '请先写下你的英文段落', 'warning');
        answerInput.focus();
        return;
      }
      paragraphs = [answer];
    }
    state.grading = true;
    gradeButton.disabled = true;
    const originalGradeHtml = gradeButton.innerHTML;
    gradeButton.innerHTML = `<span class="spinner spinner-light"></span><span>AI 正在批改…</span>`;
    const section = resultMount.querySelector('#gradeResult');
    if (!section) {
      resultMount.innerHTML = gradeLoadingHtml(fromResubmit ? '正在重新批改' : '正在批改你的练习');
      hydrateIcons(resultMount);
    } else {
      const btn = section.querySelector('[data-action="resubmit"]');
      if (btn) {
        btn.disabled = true;
        btn.dataset.originalHtml = btn.innerHTML;
        btn.innerHTML = `<span class="spinner spinner-light"></span><span>正在重新批改…</span>`;
      }
      section.setAttribute('aria-busy', 'true');
    }
    try {
      const previousGrade = fromResubmit
        ? buildPreviousGradeContext({
            result: state.result,
            paragraphs: state.gradedParagraphs,
            taskType: practiceType,
            mode: state.mode,
          })
        : null;
      const result = await gradeWriting({
        taskType: practiceType,
        mode: state.mode,
        prompt: buildQuestionPrompt(state.task),
        paragraphs,
        previousGrade,
      });
      state.result = result;
      state.gradedParagraphs = paragraphs;
      renderResult(result, paragraphs);
      if (!fromResubmit) {
        recordGrade(result);
        toast('批改完成。当前题目不会自动切换；看完后可点结果里的“下一题”或题目卡里的“换一题”。', 'success', 4200);
      } else {
        toast('重新批改完成', 'success');
      }
      requestAnimationFrame(() => resultMount.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (error) {
      console.error('[练习批改]', error);
      if (!section) {
        resultMount.innerHTML = gradeErrorHtml(error.message);
        const retry = resultMount.querySelector('[data-retry]');
        retry?.addEventListener('click', () => submitGrade({ fromResubmit }));
        hydrateIcons(resultMount);
      } else {
        toast(error.message || '批改失败，请稍后再试', 'error');
        section.removeAttribute('aria-busy');
        const btn = section.querySelector('[data-action="resubmit"]');
        if (btn) {
          btn.disabled = false;
          if (btn.dataset.originalHtml) {
            btn.innerHTML = btn.dataset.originalHtml;
            delete btn.dataset.originalHtml;
            hydrateIcons(btn);
          }
        }
      }
    } finally {
      state.grading = false;
      gradeButton.innerHTML = originalGradeHtml;
      hydrateIcons(gradeButton);
      gradeButton.disabled = !state.task;
    }
  };

  const resubmit = () => submitGrade({ fromResubmit: true });

  const nextQuestion = async () => {
    if (state.grading || state.generating) return;
    const st = getPracticeStats()[practiceType];
    const nextRound = Math.max(1, Number(st.round) || 1) + 1;
    state.round = nextRound;
    const next = updatePracticeStat(practiceType, { round: nextRound });
    state.stats = next;
    updateProgress();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    await generateNew();
  };

  const resetProgress = async () => {
    const ok = await confirmDialog({
      title: '重置练习进度',
      message:
        '确定把当前练习的“已批改题数 / 累计得分”归零吗？历史练习数据不会删除，仍可在设置中查看。',
      confirmText: '重置进度',
      danger: false,
    });
    if (!ok) return;
    resetPracticeStats(practiceType);
    state.round = 1;
    state.counted = false;
    updateProgress();
    toast('练习进度已重置，历史数据已在设置中保留', 'success', 3600);
  };

  gradeButton.addEventListener('click', () => submitGrade());

  root.addEventListener('click', (event) => {
    const modeButton = event.target.closest('[data-mode]');
    if (modeButton && !state.grading && !state.generating) {
      const mode = modeButton.dataset.mode === 'continuation' ? 'continuation' : 'application';
      if (mode === state.mode) return;
      persistPracticeDraft();
      state.mode = mode;
      localStorage.setItem(MODE_KEY, mode);
      root.querySelectorAll('[data-mode]').forEach((button) => {
        button.classList.toggle('active', button.dataset.mode === mode);
        button.setAttribute('aria-selected', String(button.dataset.mode === mode));
      });
      generateNew({ scroll: false });
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'regenerate') {
      if (!state.grading && !state.generating) generateNew();
    }
    if (action === 'next-question') {
      nextQuestion();
    }
    if (action === 'reset-progress') {
      resetProgress();
    }
  });

  updateProgress();
  if (!restorePracticeDraft(savedDraft, { notify: false })) generateNew();
}

/* ------------------------------- 入口 ------------------------------- */
export async function mount(root, ctx, segments = []) {
  const sub = segments[0];
  if (sub === 'material') {
    await mountMaterials(root, ctx);
    return;
  }
  if (sub === 'sentence') {
    mountDrill(root, ctx, 'sentence');
    return;
  }
  if (sub === 'paragraph') {
    mountDrill(root, ctx, 'paragraph');
    return;
  }
  await renderHub(root, ctx);
}
