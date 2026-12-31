/**
 * 作文批改视图
 * ------------------------------------------------------------
 * 应用文：左题目 / 右作文，两侧各支持图片上传（图片与文字互斥）。
 * 读后续写：左侧题目，右侧两个 Para 输入框，
 *          图片上传位于两个输入框下方，上传后两段文字输入均锁定。
 * 批改结果由 components.js 统一渲染。
 */
import { buildPreviousGradeContext, gradeWriting } from '../api.js';
import { recognizeImage } from '../ocr.js';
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
  paraMirrorHtml,
  countWords,
  toast,
  openDialog,
} from '../utils.js';
import { recordFormalGrade } from '../history.js';
import { loadEssayDraft, saveEssayDraft } from '../drafts.js';
import { captureAndCropImage, openCropDialog } from '../image-capture.js';
import { exportReportPdf } from '../report-export.js';

const MAX_IMAGE_MB = 15;

/* ------------------------------- 题型选择 ------------------------------- */
function renderChooser(root) {
  root.innerHTML = `
    <div class="page grade-page">
      <div class="page-head">
        <div>
          <span class="eyebrow">WRITING REVIEW</span>
          <h1>作文批改</h1>
          <p>把作文交给 AI 阅卷老师。支持手打或拍照上传，批改后原文可直接修改并重新提交。</p>
        </div>
      </div>
      <div class="choice-grid">
        <a class="choice-card" href="#/grade/application">
          <span class="choice-index">01</span>
          <h2>应用文</h2>
          <p>书信、通知、邀请、建议、投稿……按高考 15 分制逐项诊断，附满分润色版。</p>
          <div class="choice-meta">
            <span class="pill">满分 15 分</span>
            <span class="pill">格式 / 要点 / 语言</span>
          </div>
          <span class="choice-arrow">${icon('arrowRight')}</span>
        </a>
        <a class="choice-card" href="#/grade/continuation">
          <span class="choice-index">02</span>
          <h2>读后续写</h2>
          <p>两段式续写专项批改。锁定所给首句，重点诊断情节衔接、细节描写与语言质量。</p>
          <div class="choice-meta">
            <span class="pill">满分 25 分</span>
            <span class="pill">情节 / 细节 / 衔接</span>
          </div>
          <span class="choice-arrow">${icon('arrowRight')}</span>
        </a>
      </div>
    </div>
  `;
  hydrateIcons(root);
}

/* ------------------------------- 图片上传组件 ------------------------------- */
function imageUploadHtml({ slot, label, disabled = false }) {
  if (disabled) {
    return `
      <div class="upload-zone" data-image-slot="${slot}">
        <div class="upload-row">
          <span class="upload-help">${icon('info')} 图片识别插件已关闭。你可以在「设置 → 插件管理」中开启，或直接手动输入文字。</span>
        </div>
      </div>`;
  }
  return `
    <div class="upload-zone" data-image-slot="${slot}">
      <div class="upload-row">
        <button type="button" class="upload-btn" data-upload-camera aria-label="${escapeHtml(label)} · 拍照">${icon('image')}拍照</button>
        <button type="button" class="upload-btn" data-upload-gallery aria-label="${escapeHtml(label)} · 上传图片">${icon('upload')}上传图片</button>
      </div>
      <div class="image-preview" hidden>
        <img alt="待识别图片预览" />
        <div class="image-preview-bar">
          <span>已选择图片，上传后会自动识别文字</span>
          <button type="button" class="image-remove" data-remove-image>移除图片 / 改用手打</button>
        </div>
      </div>
      <div class="ocr-status" hidden aria-live="polite"></div>
    </div>
  `;
}

/**
 * 初始化一个图片上传区域。
 * @returns {{ getFile: Function, clear: Function, setStatus: Function }}
 */
function setupImagePicker({ zone, state, key, textareas, card, lockShells = [], onFileSelected }) {
  const cameraTrigger = zone.querySelector('[data-upload-camera]');
  const galleryTrigger = zone.querySelector('[data-upload-gallery]');
  const triggers = [cameraTrigger, galleryTrigger].filter(Boolean);
  const preview = zone.querySelector('.image-preview');
  const previewImg = zone.querySelector('.image-preview img');
  const status = zone.querySelector('.ocr-status');
  let objectUrl = '';
  let processed = false;
  let processingPromise = null;
  let pickerApi = null;

  const setInputLock = (locked) => {
    textareas.forEach((textarea) => {
      textarea.disabled = locked;
    });
    lockShells.forEach((shell) => shell.classList.toggle('locked', locked));
    card?.classList.toggle('has-image', locked);
  };

  const updateUploadAvailability = () => {
    const hasText = textareas.some((textarea) => String(textarea.value || '').trim() && !textarea.disabled);
    const blocked = hasText && !state[key];
    zone.classList.toggle('disabled-by-text', blocked);
    triggers.forEach((button) => {
      button.disabled = blocked;
      button.setAttribute('aria-disabled', String(blocked));
      button.title = blocked ? '请先清空文字' : '';
    });
  };

  const clear = ({ silent = true } = {}) => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = '';
    state[key] = null;
    processed = false;
    if (preview) preview.hidden = true;
    if (previewImg) previewImg.removeAttribute('src');
    setInputLock(false);
    if (status) {
      status.hidden = true;
      status.classList.remove('error');
      status.textContent = '';
    }
    updateUploadAvailability();
    if (!silent) toast('已移除图片，可以继续手打输入', 'info');
  };

  const acceptFile = (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('请选择 JPG / PNG / WEBP 图片', 'error');
      return;
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      toast(`图片不能超过 ${MAX_IMAGE_MB} MB`, 'error');
      return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    state[key] = file;
    processed = false;
    if (previewImg) previewImg.src = objectUrl;
    if (preview) preview.hidden = false;
    setInputLock(true);
    if (status) {
      status.hidden = true;
      status.classList.remove('error');
      status.textContent = '';
    }
    updateUploadAvailability();
    toast('已选择图片，正在自动识别文字…', 'info');
    if (typeof onFileSelected === 'function' && pickerApi) {
      processingPromise = Promise.resolve(onFileSelected(file, pickerApi)).finally(() => {
        processingPromise = null;
        updateUploadAvailability();
      });
    }
  };
  const choose = async (camera) => {
    updateUploadAvailability();
    if (triggers.some((button) => button.disabled)) {
      toast('这个文本框已经有内容，请先清空文字再上传图片', 'warning');
      return;
    }
    try {
      const file = await captureAndCropImage({ camera });
      if (file) acceptFile(file);
    } catch (error) {
      toast(error.message || '图片选择失败', 'error');
    }
  };
  cameraTrigger?.addEventListener('click', () => choose(true));
  galleryTrigger?.addEventListener('click', () => choose(false));

  const isFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  const importDroppedFile = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('请拖入 JPG / PNG / WEBP 图片', 'error');
      return;
    }
    updateUploadAvailability();
    if (triggers.some((button) => button.disabled)) {
      toast('这个文本框已经有内容，请先清空文字再拖入图片', 'warning');
      return;
    }
    try {
      const cropped = await openCropDialog(file, { title: '调整拖入的图片' });
      if (cropped) acceptFile(cropped);
    } catch (error) {
      console.warn('[拖入图片] 裁剪窗口不可用，直接使用原图：', error);
      toast('裁剪窗口无法打开，已直接使用原图继续识别', 'warning', 3600);
      acceptFile(file);
    }
  };
  // 电脑端：把照片直接拖到题目 / 作文 / 续写文本框里，等同于点击“选择图片”，
  // 先进入站内预裁剪，再走原来的自动识别流程。
  textareas.forEach((textarea) => {
    let dragDepth = 0;
    textarea.addEventListener('dragenter', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepth += 1;
      textarea.classList.add('is-drop-target');
    });
    textarea.addEventListener('dragover', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    textarea.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) textarea.classList.remove('is-drop-target');
    });
    textarea.addEventListener('drop', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepth = 0;
      textarea.classList.remove('is-drop-target');
      if (!triggers.length) {
        toast('图片识别插件已关闭，请先在设置中开启', 'warning');
        return;
      }
      const file = event.dataTransfer?.files?.[0];
      if (file) importDroppedFile(file);
    });
  });
  zone.querySelector('[data-remove-image]')?.addEventListener('click', () => clear({ silent: false }));

  const setStatus = (message, type = 'info') => {
    if (!status) return;
    status.hidden = false;
    status.classList.toggle('error', type === 'error');
    const prefix =
      type === 'error' ? icon('alert') : type === 'success' ? icon('check') : '<span class="spinner"></span>';
    status.innerHTML = `${prefix}<span>${escapeHtml(message)}</span>`;
  };

  pickerApi = {
    getFile: () => state[key],
    clear,
    setStatus,
    updateUploadAvailability,
    unlockInput: () => {
      setInputLock(false);
      updateUploadAvailability();
    },
    isProcessed: () => processed,
    markProcessed: () => {
      processed = true;
    },
    isProcessing: () => Boolean(processingPromise),
    waitForProcessing: () => processingPromise || Promise.resolve(),
    get path() {
      return zone;
    },
  };
  textareas.forEach((textarea) => textarea.addEventListener('input', updateUploadAvailability));
  updateUploadAvailability();
  return pickerApi;
}

/* ------------------------------- 通用批改辅助 ------------------------------- */
function makeGradeController({ root, ctx, taskType, mode, getPrompt, getParagraphs, applyParagraphs }) {
  const resultRoot = root.querySelector('#resultMount');
  const gradeButton = root.querySelector('#gradeButton');
  const originalButtonHtml = gradeButton?.innerHTML || '';
  const state = { busy: false, result: null, paragraphs: null, prompt: '' };

  const setGradeButton = (loading, label = 'AI 正在批改…') => {
    if (!gradeButton) return;
    if (loading) {
      gradeButton.disabled = true;
      gradeButton.innerHTML = `<span class="spinner spinner-light"></span><span>${escapeHtml(label)}</span>`;
    } else {
      gradeButton.disabled = false;
      gradeButton.innerHTML = originalButtonHtml;
      hydrateIcons(gradeButton);
    }
  };

  const setResultBusy = (busy, label = '正在重新批改…') => {
    const section = resultRoot.querySelector('#gradeResult');
    if (!section) return;
    const btn = section.querySelector('[data-action="resubmit"]');
    const status = section.querySelector('[data-resubmit-status]');
    if (busy) {
      section.setAttribute('aria-busy', 'true');
      if (btn) {
        btn.disabled = true;
        btn.dataset.originalHtml = btn.innerHTML;
        btn.innerHTML = `<span class="spinner spinner-light"></span><span>${escapeHtml(label)}</span>`;
      }
      if (status) {
        status.innerHTML = `<div class="ocr-status" style="margin-top:12px"><span class="spinner"></span><span>${escapeHtml(label)} 正在重新分析……</span></div>`;
      }
      section.querySelectorAll('[data-original-editor]').forEach((editor) => {
        editor.setAttribute('contenteditable', 'false');
      });
    } else {
      section.removeAttribute('aria-busy');
      if (btn) {
        btn.disabled = false;
        if (btn.dataset.originalHtml) {
          btn.innerHTML = btn.dataset.originalHtml;
          delete btn.dataset.originalHtml;
          hydrateIcons(btn);
        }
      }
      if (status) status.innerHTML = '';
      section.querySelectorAll('[data-original-editor]').forEach((editor) => {
        editor.setAttribute('contenteditable', 'true');
      });
    }
  };

  const showResult = (result, paragraphs, { scroll = true } = {}) => {
    state.result = result;
    state.paragraphs = paragraphs;
    state.prompt = String(result.prompt || getPrompt()).trim();
    resultRoot.innerHTML = gradeResultHtml({
      result,
      taskType,
      mode,
      paragraphs,
      lockFirstSentence: taskType === 'continuation',
      prompt: state.prompt,
      exportable: true,
      contextLabel: taskType === 'continuation' ? '读后续写 · 两段批改' : '应用文 · 15 分制',
    });
    hydrateIcons(resultRoot);
    bindGradeResult(resultRoot, {
      onResubmit: () => submit({ fromResubmit: true }),
      onExportReport: () => {
        try {
          exportReportPdf({
            taskType,
            mode,
            prompt: state.prompt,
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
    // 批改完成之后隐藏上方作答区，把注意力留给结果；重新批改按钮在“我的作文”卡片底部。
    root.querySelector('.grade-workspace')?.setAttribute('hidden', '');
    root.querySelector('.grade-action-bar')?.setAttribute('hidden', '');
    if (taskType === 'application' || taskType === 'continuation') {
      recordFormalGrade({
        taskType,
        mode,
        prompt: state.prompt,
        paragraphs,
        result,
      });
    }
    if (scroll) {
      requestAnimationFrame(() => {
        resultRoot.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const showError = (message, retryPayload) => {
    resultRoot.innerHTML = gradeErrorHtml(message);
    const retry = resultRoot.querySelector('[data-retry]');
    retry?.addEventListener('click', () => {
      if (retryPayload) {
        requestGrade(retryPayload, { initial: true, alreadyValidated: true });
      } else {
        submit();
      }
    });
    hydrateIcons(resultRoot);
  };

  const requestGrade = async (paragraphs, { initial = false, alreadyValidated = false } = {}) => {
    if (state.busy) return;
    if (!alreadyValidated) {
      const prompt = getPrompt().trim();
      if (!prompt) {
        toast('请先输入或上传题目材料', 'warning');
        return;
      }
      if (!paragraphs.some((item) => item.trim())) {
        toast('请先写好作文再提交批改', 'warning');
        return;
      }
    }
    state.busy = true;
    const payload = {
      taskType,
      mode,
      prompt: getPrompt().trim(),
      paragraphs: paragraphs.map((item) => item.trim()),
    };
    state.prompt = payload.prompt;
    setGradeButton(true, 'AI 正在逐句批改…');
    if (initial) {
      resultRoot.innerHTML = gradeLoadingHtml(taskType === 'continuation' ? '正在批改两段续写' : '正在批改应用文');
      requestAnimationFrame(() => resultRoot.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } else {
      setResultBusy(true);
    }
    try {
      const result = await gradeWriting(payload);
      showResult(result, paragraphs);
      toast('批改完成，原文可直接修改后重新提交', 'success');
    } catch (error) {
      console.error('[作文批改]', error);
      if (initial || !state.result) {
        showError(error.message, paragraphs);
      } else {
        toast(error.message || '重新批改失败，请稍后再试', 'error');
        setResultBusy(false);
      }
    } finally {
      state.busy = false;
      setGradeButton(false);
    }
  };

  const submit = async ({ fromResubmit = false } = {}) => {
    if (state.busy) return;
    let paragraphs;
    let prompt;
    if (fromResubmit) {
      paragraphs = extractGradeParagraphs(resultRoot);
      prompt = getPrompt();
      if (!paragraphs.length || paragraphs.every((item) => !item.trim())) {
        toast('原文为空，无法重新提交', 'warning');
        return;
      }
      // 重新提交时把用户修改后的原文回写到输入状态，避免再次点“开始批改”时丢失。
      if (typeof applyParagraphs === 'function') applyParagraphs(paragraphs);
      state.busy = true;
      setResultBusy(true);
      try {
        const previousGrade = buildPreviousGradeContext({
          result: state.result,
          paragraphs: state.paragraphs,
          taskType,
          mode,
        });
        const payload = {
          taskType,
          mode,
          prompt: prompt.trim(),
          paragraphs: paragraphs.map((item) => item.trim()),
          previousGrade,
        };
        const result = await gradeWriting(payload);
        showResult(result, paragraphs);
        toast('重新批改完成', 'success');
      } catch (error) {
        console.error('[重新批改]', error);
        toast(error.message || '重新批改失败，请稍后再试', 'error');
        setResultBusy(false);
      } finally {
        state.busy = false;
      }
      return;
    }
    paragraphs = getParagraphs();
    await requestGrade(paragraphs, { initial: !state.result });
  };

  return {
    state,
    submit,
    requestGrade,
    showResult,
    setGradeButton,
    get gradeButton() {
      return gradeButton;
    },
    get resultRoot() {
      return resultRoot;
    },
    setPromptFromOcr(value) {
      state.prompt = value;
    },
  };
}

/** 依次识别尚未自动识别过的图片，并更新控件。 */
async function runOcrIfNeeded({ ctx, items, onProgressText }) {
  if (!ctx.isPluginEnabled('ocr')) return;
  for (const item of items) {
    const picker = item.picker;
    if (!picker?.getFile()) continue;
    if (picker.isProcessing()) await picker.waitForProcessing();
    if (picker.isProcessed()) continue;
    picker.setStatus(`正在识别${item.label}图片…`);
    onProgressText?.(`正在识别${item.label}图片`);
    try {
      const text = await recognizeImage(picker.getFile(), {
        onProgress: (progress) =>
          picker.setStatus(`${progress.label || '识别中'} ${Math.round((progress.progress || 0) * 100)}%`),
      });
      picker.markProcessed();
      picker.setStatus(`${item.label}图片识别完成，转录文字已填入。请核对划掉/补写内容是否准确。`, 'success');
      item.onText(text);
    } catch (error) {
      picker.unlockInput?.();
      picker.setStatus(`识别失败：${error.message}`, 'error');
      throw error;
    }
  }
}

/** 用户一选图就自动识别，不必等到点击批改。 */
async function autoRecognizePicker(picker, { label, apply }) {
  if (!picker?.getFile() || picker.isProcessed()) return;
  picker.setStatus(`正在自动识别${label}文字…`);
  try {
    const text = await recognizeImage(picker.getFile(), {
      onProgress: (progress) =>
        picker.setStatus(`${progress.label || '识别中'} ${Math.round((progress.progress || 0) * 100)}%`),
    });
    apply(text);
    picker.markProcessed();
    picker.setStatus(`${label}图片已自动转成文字，请核对后提交。`, 'success');
    picker.updateUploadAvailability();
  } catch (error) {
    picker.unlockInput?.();
    const message = String(error.message || '未知错误').replace(/[。.；;\s]+$/, '');
    picker.setStatus(`自动识别失败：${message}。已解锁文本框，可直接手打后提交；点击批改时会再试一次。`, 'error');
    toast(`${label}图片识别失败，可直接在文本框手打，或点“直接使用原图/重新上传”`, 'error', 4200);
  }
}

/** 图片 OCR 后发送批改前的确认弹窗。 */
function confirmExtractedContent({ promptText, paragraphs, taskType }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const answerHtml =
      taskType === 'continuation'
        ? paragraphs
            .map(
              (text, index) => `
                <div class="ocr-confirm-block">
                  <span class="ocr-confirm-label">Para ${index + 1}</span>
                  <textarea class="input ocr-confirm-input" id="ocrAnswer${index}" rows="4" spellcheck="false" aria-label="Para ${index + 1} 识别文本，可修改">${escapeHtml(text || '')}</textarea>
                </div>`,
            )
            .join('')
        : `<div class="ocr-confirm-block"><span class="ocr-confirm-label">作答原文</span><textarea class="input ocr-confirm-input" id="ocrAnswer0" rows="6" spellcheck="false" aria-label="作文识别文本，可修改">${escapeHtml(paragraphs[0] || '')}</textarea></div>`;
    const { dialog } = openDialog({
      title: '发送前请确认识别内容',
      subtitle: '图片识别结果可以直接在下方修改；确认后会以修改后的文字批改。',
      className: 'ocr-confirm-dialog',
      content: `
        <div class="ocr-confirm">
          <div class="ocr-confirm-block">
            <span class="ocr-confirm-label">题目 / 场景</span>
            <textarea class="input ocr-confirm-input" id="ocrPromptText" rows="3" spellcheck="false" aria-label="题目识别文本，可修改">${escapeHtml(promptText || '')}</textarea>
          </div>
          ${answerHtml}
        </div>`,
      buttons: [
        {
          label: '返回修改',
          variant: 'btn-ghost',
          onClick: () => finish(false),
        },
          {
            label: '确认无误，开始批改',
            variant: 'btn-primary',
            icon: 'check',
            onClick: () => {
              const editedPrompt = dialog.querySelector('#ocrPromptText')?.value.trim() || '';
              const editedParagraphs = paragraphs.map(
                (_, index) => dialog.querySelector(`#ocrAnswer${index}`)?.value.trim() || '',
              );
              if (!editedPrompt) {
                toast('题目不能为空，请补充后再开始批改', 'warning');
                return false;
              }
              if (editedParagraphs.some((text) => !text)) {
                toast('作答内容不能为空，请补充后再开始批改', 'warning');
                return false;
              }
              finish({ promptText: editedPrompt, paragraphs: editedParagraphs });
            },
          },
        ],
        onOpen: (dialogNode) => dialogNode.querySelector('#ocrPromptText')?.focus(),
      });
    dialog.addEventListener('close', () => finish(false), { once: true });
  });
}

/* ------------------------------- 应用文 ------------------------------- */
function mountApplication(root, ctx, mode = 'application') {
  const ocrEnabled = ctx.isPluginEnabled('ocr');
  const savedDraft = loadEssayDraft('application');
  const state = {
    promptText: savedDraft?.promptText || '',
    essayText: savedDraft?.essayText || '',
    promptImage: null,
    essayImage: null,
  };

  root.innerHTML = `
    <div class="page grade-editor-page">
      <a class="back-link" href="#/grade">${icon('arrowLeft')}返回题型选择</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">APPLICATION WRITING · 15 POINTS</span>
          <h1>应用文批改</h1>
        </div>
        <span class="pill">${icon('target')}高考 15 分制</span>
      </div>

      <div class="grade-workspace">
        <section class="editor-card" id="promptCard">
          <div class="editor-card-head">
            <h2><span class="editor-step">01</span>题目材料</h2>
            <button type="button" class="text-clear" data-clear-text="promptText">${icon('x')}清空</button>
          </div>
          <textarea class="editor-textarea" id="promptText" spellcheck="false" aria-label="题目材料"></textarea>
          <div class="essay-foot single"><span id="promptCount">0 词</span></div>
          ${imageUploadHtml({ slot: 'prompt', label: '上传题目图片', disabled: !ocrEnabled })}
        </section>

        <section class="editor-card" id="essayCard">
          <div class="editor-card-head">
            <h2><span class="editor-step">02</span>作文正文</h2>
            <button type="button" class="text-clear" data-clear-text="essayText">${icon('x')}清空</button>
          </div>
          <textarea class="editor-textarea" id="essayText" spellcheck="false" aria-label="作文正文"></textarea>
          <div class="essay-foot single"><span id="essayCount">0 词</span></div>
          ${imageUploadHtml({ slot: 'essay', label: '上传作文图片', disabled: !ocrEnabled })}
        </section>
      </div>

      <div class="grade-action-bar">
        <button type="button" class="btn btn-primary btn-lg grade-submit" id="gradeButton">${icon('sparkles')}开始 AI 批改</button>
      </div>
      <div id="resultMount"></div>
    </div>
  `;
  hydrateIcons(root);

  const promptText = root.querySelector('#promptText');
  const essayText = root.querySelector('#essayText');
  const promptCount = root.querySelector('#promptCount');
  const essayCount = root.querySelector('#essayCount');
  const promptCard = root.querySelector('#promptCard');
  const essayCard = root.querySelector('#essayCard');
  promptText.value = state.promptText;
  essayText.value = state.essayText;

  const persistDraft = () => {
    saveEssayDraft('application', {
      promptText: state.promptText,
      essayText: state.essayText,
    });
  };
  ctx.signal?.addEventListener('abort', persistDraft, { once: true });

  const updateCounts = () => {
    promptCount.textContent = `${countWords(promptText.value)} 词`;
    essayCount.textContent = `${countWords(essayText.value)} 词`;
  };
  promptText.addEventListener('input', () => {
    state.promptText = promptText.value;
    updateCounts();
    persistDraft();
  });
  essayText.addEventListener('input', () => {
    state.essayText = essayText.value;
    updateCounts();
    persistDraft();
  });
  root.querySelectorAll('[data-clear-text]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.clearText;
      const textarea = root.querySelector(`#${id}`);
      if (!textarea) return;
      textarea.value = '';
      if (id === 'promptText') state.promptText = '';
      if (id === 'essayText') state.essayText = '';
      updateCounts();
      persistDraft();
      // 文本框清空后立即恢复拍照 / 上传按钮，无需再次输入或刷新界面。
      pickers[id === 'promptText' ? 'prompt' : 'essay']?.updateUploadAvailability();
      toast('已清空文本框', 'info', 1600);
    });
  });
  updateCounts();
  if (state.promptText || state.essayText) {
    toast('已恢复上次自动保存的作文草稿', 'info', 2400);
  }

  const pickers = {
    prompt: setupImagePicker({
      zone: root.querySelector('[data-image-slot="prompt"]'),
      state,
      key: 'promptImage',
      textareas: [promptText],
      card: promptCard,
      onFileSelected: (file, picker) =>
        autoRecognizePicker(picker, {
          label: '题目',
          apply: (text) => {
            state.promptText = text;
            promptText.value = text;
            updateCounts();
            persistDraft();
          },
        }),
    }),
    essay: setupImagePicker({
      zone: root.querySelector('[data-image-slot="essay"]'),
      state,
      key: 'essayImage',
      textareas: [essayText],
      card: essayCard,
      onFileSelected: (file, picker) =>
        autoRecognizePicker(picker, {
          label: '作文',
          apply: (text) => {
            state.essayText = text;
            essayText.value = text;
            updateCounts();
            persistDraft();
          },
        }),
    }),
  };

  const controller = makeGradeController({
    root,
    ctx,
    taskType: 'application',
    mode,
    getPrompt: () => {
      // 图片转录结果会回写到 textarea.value；文字输入则从 state 读取。
      return state.promptText || promptText.value;
    },
    getParagraphs: () => [state.essayText || essayText.value || ''],
    applyParagraphs: (paragraphs) => {
      state.essayText = paragraphs[0] || '';
      if (!essayText.disabled) essayText.value = state.essayText;
      updateCounts();
      persistDraft();
    },
  });

  const gradeButton = controller.gradeButton;
  const originalGradeHtml = gradeButton.innerHTML;
  const restoreGradeButton = () => {
    gradeButton.innerHTML = originalGradeHtml;
    hydrateIcons(gradeButton);
    gradeButton.disabled = false;
  };
  gradeButton.addEventListener('click', async () => {
    if (controller.state.busy) return;
    gradeButton.disabled = true;
    gradeButton.innerHTML = `<span class="spinner spinner-light"></span><span>正在批改…</span>`;
    try {
      try {
        await runOcrIfNeeded({
          ctx,
          items: [
          {
            picker: pickers.prompt,
            label: '题目',
            onText: (text) => {
              state.promptText = text;
              promptText.value = text;
              updateCounts();
              persistDraft();
            },
          },
          {
            picker: pickers.essay,
            label: '作文',
            onText: (text) => {
              state.essayText = text;
              essayText.value = text;
              updateCounts();
              persistDraft();
            },
          },
          ],
        });
      } catch (error) {
        console.error('[应用文 OCR]', error);
        pickers.prompt.unlockInput?.();
        pickers.essay.unlockInput?.();
        toast('图片识别失败；已解锁文本框，可直接手打后再次提交', 'error', 4200);
        if (!state.promptText.trim() || !state.essayText.trim()) {
          restoreGradeButton();
          return;
        }
      }
      // OCR 之后再校验内容。
      if (!state.promptText.trim()) {
        toast('请先输入或上传题目材料', 'warning');
        restoreGradeButton();
        return;
      }
      if (!state.essayText.trim()) {
        toast('请先写好作文或上传作文图片', 'warning');
        restoreGradeButton();
        return;
      }
      restoreGradeButton();
      if (pickers.prompt.getFile() || pickers.essay.getFile()) {
        const extracted = await confirmExtractedContent({
          promptText: state.promptText,
          paragraphs: [state.essayText],
          taskType: 'application',
        });
        if (!extracted) return;
        state.promptText = extracted.promptText;
        promptText.value = state.promptText;
        state.essayText = extracted.paragraphs[0] || '';
        essayText.value = state.essayText;
        updateCounts();
        persistDraft();
      }
      await controller.submit();
    } catch (error) {
      console.error('[应用文 OCR]', error);
      toast(error.message || '图片识别失败，请改用手打输入', 'error');
      restoreGradeButton();
    }
  });

  void mode;
}

/* ------------------------------- 读后续写 ------------------------------- */
function mountContinuation(root, ctx, mode = 'continuation') {
  const ocrEnabled = ctx.isPluginEnabled('ocr');
  const savedDraft = loadEssayDraft('continuation');
  const state = {
    promptText: savedDraft?.promptText || '',
    paragraphs: [
      savedDraft?.paragraphs?.[0] || '',
      savedDraft?.paragraphs?.[1] || '',
    ],
    promptImage: null,
    paraImage1: null,
    paraImage2: null,
  };

  root.innerHTML = `
    <div class="page grade-editor-page">
      <a class="back-link" href="#/grade">${icon('arrowLeft')}返回题型选择</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">CONTINUATION WRITING · 25 POINTS</span>
          <h1>读后续写批改</h1>
        </div>
        <span class="pill">${icon('target')}高考 25 分制</span>
      </div>

      <div class="grade-workspace">
        <section class="editor-card" id="promptCard">
          <div class="editor-card-head">
            <h2><span class="editor-step">01</span>原文 / 题目材料</h2>
            <button type="button" class="text-clear" data-clear-text="promptText">${icon('x')}清空</button>
          </div>
          <textarea class="editor-textarea" id="promptText" spellcheck="false" aria-label="读后续写原文与题目"></textarea>
          <div class="essay-foot">
            <span>原文 / 前情</span>
            <span id="promptCount">0 词</span>
          </div>
          ${imageUploadHtml({ slot: 'prompt', label: '上传原文图片', disabled: !ocrEnabled })}
        </section>

        <section class="editor-card" id="essayCard">
          <div class="editor-card-head continuation-card-head">
            <h2><span class="editor-step">02</span>两段续写</h2>
            <div class="continuation-clear-row">
              <button type="button" class="text-clear para-clear" data-clear-para="0" aria-label="清空第1段">${icon('x')}清空第1段</button>
              <button type="button" class="text-clear para-clear" data-clear-para="1" aria-label="清空第2段">${icon('x')}清空第2段</button>
            </div>
          </div>
          <div class="continuation-stack">
            <div class="para-shell" data-para-index="0">
              <div class="para-box">
                <div class="para-input-wrap">
                  <span class="para-prefix para-fancy" aria-hidden="true">Para 1:</span>
                  <div class="para-editor">
                    <div class="para-mirror" aria-hidden="true"></div>
                    <textarea class="para-input" spellcheck="false" aria-label="第一段续写"></textarea>
                  </div>
                </div>
              </div>
              ${imageUploadHtml({ slot: 'para-1', label: '上传 Para 1 图片', disabled: !ocrEnabled })}
            </div>
            <div class="para-shell" data-para-index="1">
              <div class="para-box">
                <div class="para-input-wrap">
                  <span class="para-prefix para-fancy" aria-hidden="true">Para 2:</span>
                  <div class="para-editor">
                    <div class="para-mirror" aria-hidden="true"></div>
                    <textarea class="para-input" spellcheck="false" aria-label="第二段续写"></textarea>
                  </div>
                </div>
              </div>
              ${imageUploadHtml({ slot: 'para-2', label: '上传 Para 2 图片', disabled: !ocrEnabled })}
            </div>
          </div>
          <div class="essay-foot">
            <span>两段合计</span>
            <span id="essayCount">0 词</span>
          </div>
        </section>
      </div>

      <div class="grade-action-bar">
        <button type="button" class="btn btn-primary btn-lg grade-submit" id="gradeButton">${icon('sparkles')}开始 AI 批改</button>
      </div>
      <div id="resultMount"></div>
    </div>
  `;
  hydrateIcons(root);

  const promptText = root.querySelector('#promptText');
  const promptCount = root.querySelector('#promptCount');
  const essayCount = root.querySelector('#essayCount');
  const promptCard = root.querySelector('#promptCard');
  const essayCard = root.querySelector('#essayCard');
  const shells = [...root.querySelectorAll('.para-shell')];
  promptText.value = state.promptText;

  const updatePromptCount = () => {
    promptCount.textContent = `${countWords(promptText.value)} 词`;
  };
  const persistDraft = () => {
    saveEssayDraft('continuation', {
      promptText: state.promptText,
      paragraphs: [...state.paragraphs],
    });
  };
  ctx.signal?.addEventListener('abort', persistDraft, { once: true });
  promptText.addEventListener('input', () => {
    state.promptText = promptText.value;
    updatePromptCount();
    persistDraft();
  });

  const updateTotalCount = () => {
    const total = state.paragraphs.reduce((sum, text) => sum + countWords(text), 0);
    essayCount.textContent = `${total} 词`;
  };

  const paraControls = shells.map((shell, index) => {
    const textarea = shell.querySelector('textarea');
    const mirror = shell.querySelector('.para-mirror');
    const prefix = shell.querySelector('.para-prefix');
    textarea.value = state.paragraphs[index] || '';
    const syncMirror = () => {
      mirror.innerHTML = paraMirrorHtml(textarea.value);
    };
    textarea.addEventListener('input', () => {
      state.paragraphs[index] = textarea.value;
      syncMirror();
      updateTotalCount();
      persistDraft();
    });
    textarea.addEventListener('scroll', () => {
      mirror.scrollTop = textarea.scrollTop;
    });
    prefix?.addEventListener('click', () => textarea.focus());
    syncMirror();
    return {
      textarea,
      setValue(value) {
        textarea.value = value;
        state.paragraphs[index] = value;
        syncMirror();
        updateTotalCount();
      },
    };
  });
  updatePromptCount();
  updateTotalCount();
  if (state.promptText || state.paragraphs.some(Boolean)) {
    toast('已恢复上次自动保存的读后续写草稿', 'info', 2400);
  }
  root.querySelectorAll('[data-clear-text]').forEach((button) => {
    button.addEventListener('click', () => {
      const textarea = root.querySelector(`#${button.dataset.clearText}`);
      if (!textarea) return;
      textarea.value = '';
      state.promptText = '';
      updatePromptCount();
      persistDraft();
      // 清空后立即解除上传按钮的灰显与禁用。
      pickers.prompt?.updateUploadAvailability();
      toast('已清空原文材料', 'info', 1600);
    });
  });
  root.querySelectorAll('[data-clear-para]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.clearPara);
      paraControls[index]?.setValue('');
      persistDraft();
      pickers[`para${index + 1}`]?.updateUploadAvailability();
      toast(`已清空第${index + 1}段`, 'info', 1600);
    });
  });

  const pickers = {
    prompt: setupImagePicker({
      zone: root.querySelector('[data-image-slot="prompt"]'),
      state,
      key: 'promptImage',
      textareas: [promptText],
      card: promptCard,
      onFileSelected: (file, picker) =>
        autoRecognizePicker(picker, {
          label: '原文',
          apply: (text) => {
            state.promptText = text;
            promptText.value = text;
            updatePromptCount();
            persistDraft();
          },
        }),
    }),
    para1: setupImagePicker({
      zone: root.querySelector('[data-image-slot="para-1"]'),
      state,
      key: 'paraImage1',
      textareas: [paraControls[0].textarea],
      card: essayCard,
      lockShells: [shells[0]],
      onFileSelected: (file, picker) =>
        autoRecognizePicker(picker, {
          label: 'Para 1',
          apply: (text) => {
            paraControls[0].setValue(text);
            updateTotalCount();
            persistDraft();
          },
        }),
    }),
    para2: setupImagePicker({
      zone: root.querySelector('[data-image-slot="para-2"]'),
      state,
      key: 'paraImage2',
      textareas: [paraControls[1].textarea],
      card: essayCard,
      lockShells: [shells[1]],
      onFileSelected: (file, picker) =>
        autoRecognizePicker(picker, {
          label: 'Para 2',
          apply: (text) => {
            paraControls[1].setValue(text);
            updateTotalCount();
            persistDraft();
          },
        }),
    }),
  };

  const controller = makeGradeController({
    root,
    ctx,
    taskType: 'continuation',
    mode,
    getPrompt: () => state.promptText || promptText.value,
    getParagraphs: () => [...state.paragraphs],
    applyParagraphs: (paragraphs) => {
      paragraphs.slice(0, 2).forEach((text, index) => {
        state.paragraphs[index] = text;
        if (!paraControls[index].textarea.disabled) paraControls[index].setValue(text);
      });
      updateTotalCount();
      persistDraft();
    },
  });

  const gradeButton = controller.gradeButton;
  const originalGradeHtml = gradeButton.innerHTML;
  const restoreGradeButton = () => {
    gradeButton.innerHTML = originalGradeHtml;
    hydrateIcons(gradeButton);
    gradeButton.disabled = false;
  };
  gradeButton.addEventListener('click', async () => {
    if (controller.state.busy) return;
    gradeButton.disabled = true;
    gradeButton.innerHTML = `<span class="spinner spinner-light"></span><span>正在批改…</span>`;
    try {
      try {
        await runOcrIfNeeded({
          ctx,
          items: [
          {
            picker: pickers.prompt,
            label: '原文',
            onText: (text) => {
              state.promptText = text;
              promptText.value = text;
              updatePromptCount();
              persistDraft();
            },
          },
          {
            picker: pickers.para1,
            label: 'Para 1',
            onText: (text) => {
              paraControls[0].setValue(text);
              updateTotalCount();
              persistDraft();
            },
          },
          {
            picker: pickers.para2,
            label: 'Para 2',
            onText: (text) => {
              paraControls[1].setValue(text);
              updateTotalCount();
              persistDraft();
            },
          },
          ],
        });
      } catch (error) {
        console.error('[读后续写 OCR]', error);
        pickers.prompt.unlockInput?.();
        pickers.para1.unlockInput?.();
        pickers.para2.unlockInput?.();
        toast('图片识别失败；已解锁文本框，可直接手打后再次提交', 'error', 4200);
        if (!state.promptText.trim() || !state.paragraphs[0].trim() || !state.paragraphs[1].trim()) {
          restoreGradeButton();
          return;
        }
      }
      if (!state.promptText.trim()) {
        toast('请先输入或上传原文材料', 'warning');
        restoreGradeButton();
        return;
      }
      if (!state.paragraphs[0].trim() || !state.paragraphs[1].trim()) {
        toast('请把 Para 1 和 Para 2 都写完再批改', 'warning');
        restoreGradeButton();
        return;
      }
      restoreGradeButton();
      if (pickers.prompt.getFile() || pickers.para1.getFile() || pickers.para2.getFile()) {
        const extracted = await confirmExtractedContent({
          promptText: state.promptText,
          paragraphs: state.paragraphs,
          taskType: 'continuation',
        });
        if (!extracted) return;
        state.promptText = extracted.promptText;
        promptText.value = state.promptText;
        promptText.dispatchEvent(new Event('input', { bubbles: true }));
        extracted.paragraphs.forEach((text, index) => paraControls[index]?.setValue(text));
        updatePromptCount();
        updateTotalCount();
        persistDraft();
      }
      await controller.submit();
    } catch (error) {
      console.error('[读后续写 OCR]', error);
      toast(error.message || '图片识别失败，请改用手打输入', 'error');
      restoreGradeButton();
    }
  });

  void mode;
}

/* ------------------------------- 入口 ------------------------------- */
export async function mount(root, ctx, segments = []) {
  const sub = segments[0];
  if (sub === 'application') {
    mountApplication(root, ctx);
    return;
  }
  if (sub === 'continuation') {
    mountContinuation(root, ctx);
    return;
  }
  renderChooser(root);
}
