/**
 * 图片英文 OCR（Tesseract.js 本地资源 + CDN 备用）
 * ------------------------------------------------------------
 * 训练数据与 worker 已放在 vendor/tesseract，离线也可使用（首次约 10 MB）；
 * 换电脑漏拷该目录时，联网状态下会自动回退到 Tesseract.js CDN。
 * 识别质量说明：印刷体效果较好，手写体受光线、字迹影响较大；
 * 若识别结果不理想，可在设置中关闭 OCR，或批改后直接修改原文文本框。
 */
import { loadScript } from './utils.js';
import { recognizeImageText } from './api.js';

const TESSERACT_LOCAL = {
  script: '/vendor/tesseract/tesseract.min.js',
  worker: '/vendor/tesseract/worker.min.js',
  core: '/vendor/tesseract/core',
  lang: '/vendor/tesseract/lang',
};
// 换电脑 / 拷贝项目时如果漏掉 vendor/tesseract，自动回退到公共 CDN。
const TESSERACT_REMOTE = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
  core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0',
  lang: 'https://tessdata.projectnaptha.com/4.0.0',
};
let workerPromise = null;
let queue = Promise.resolve();
let activeProgressHandler = null;

/**
 * OCR 只保留段落换行：同一段内的纸张书写换行合并为空格，
 * 空行（连续两个换行）才视为段落边界。
 */
export function normalizeOcrParagraphs(text) {
  const source = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return '';
  return source
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean);
      if (!lines.length) return '';
      let merged = '';
      for (const line of lines) {
        if (merged && merged.endsWith('-') && /^[a-z]/.test(line)) {
          merged = `${merged.slice(0, -1)}${line}`;
        } else {
          merged += `${merged ? ' ' : ''}${line}`;
        }
      }
      return merged;
    })
    .filter(Boolean)
    .join('\n\n');
}

/** 加载并复用 OCR Worker。 */
async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (location.protocol === 'file:') {
        throw new Error(
    '当前是直接双击 index.html 打开的文件模式，识图和 AI 接口无法加载。请运行 start.bat（或 node server.js）后访问 http://127.0.0.1:5174',
        );
      }
      const logger = (message) => {
        if (typeof activeProgressHandler === 'function') {
          activeProgressHandler({
            status: message.status,
            progress: Number(message.progress) || 0,
            label: translateStatus(message.status),
          });
        }
      };
      const create = (paths, { cdn = false } = {}) =>
        window.Tesseract.createWorker('eng', 1, {
          ...(cdn
            ? {}
            : {
                workerPath: paths.worker,
                corePath: paths.core,
                langPath: paths.lang,
              }),
          // 本地 worker 同源，直接加载；CDN worker 为跨域脚本，需要 blob 包装 importScripts。
          workerBlobURL: cdn,
          gzip: true,
          logger,
        });
      const loadEngine = async () => {
        if (window.Tesseract) return;
        try {
          await loadScript(TESSERACT_LOCAL.script);
        } catch {
          /* local script missing, try CDN below */
        }
        if (window.Tesseract) return;
        try {
          await loadScript(TESSERACT_REMOTE.script);
        } catch {
          throw new Error('OCR 引擎加载失败：本地 vendor/tesseract 缺失，备用 CDN 也无法连接');
        }
        if (!window.Tesseract) throw new Error('OCR 引擎加载失败：Tesseract.js 未初始化');
      };
      await loadEngine();
      const localReady = await checkOcrAssets();
      if (localReady) {
        try {
          return await create(TESSERACT_LOCAL);
        } catch (error) {
          console.warn('[OCR] 本地引擎启动失败，尝试 CDN 备用引擎：', error);
        }
      } else {
        console.warn('[OCR] 本地 vendor/tesseract 资源不完整，使用 CDN 备用引擎');
      }
      try {
        return await create(TESSERACT_REMOTE, { cdn: true });
      } catch (error) {
        throw new Error(
          `图片识别引擎加载失败：本地 vendor/tesseract 资源不可用，CDN 备用引擎也无法启动（${error.message}）`,
        );
      }
    })().catch((error) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

function translateStatus(status = '') {
  const map = {
    'loading tesseract core': '加载识别引擎',
    'initializing tesseract': '初始化识别引擎',
    'loading language traineddata': '加载英文识别模型',
    'initializing api': '准备识别环境',
    'recognizing text': '识别图片文字',
  };
  return map[status] || status || '正在识别';
}

/** 对图片做轻度预处理：放大过小的图、灰度化、提高对比度。 */
async function preprocessImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1800;
    let scale = 1;
    if (Math.max(bitmap.width, bitmap.height) > maxSide) {
      scale = maxSide / Math.max(bitmap.width, bitmap.height);
    } else if (Math.min(bitmap.width, bitmap.height) < 700) {
      scale = Math.min(2, 1400 / Math.max(bitmap.width, 1));
    }
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    // 灰度 + 对比度增强，对手机拍的纸张更友好。
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const contrast = 1.18;
    const intercept = 128 * (1 - contrast);
    for (let i = 0; i < data.length; i += 4) {
      const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const adjusted = Math.max(0, Math.min(255, gray * contrast + intercept));
      data[i] = adjusted;
      data[i + 1] = adjusted;
      data[i + 2] = adjusted;
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  } catch (error) {
    console.warn('[OCR] 图片预处理失败，直接使用原图：', error);
    return file;
  }
}

/** 清理 Tesseract 输出中常见的格式噪声。 */
export function cleanOcrText(text = '') {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[|]/g, 'I')
    .replace(/^\s+|\s+$/g, '');
}

/**
 * 识别一张图片。
 * @param {File} file
 * @param {{onProgress?: Function}} options
 * @returns {Promise<string>}
 */
export function recognizeImage(file, { onProgress, preferAI = true } = {}) {
  const run = async () => {
    if (!file) throw new Error('没有选择图片');
    if (!file.type.startsWith('image/')) throw new Error('请选择图片文件（JPG / PNG / WEBP）');
    if (file.size > 15 * 1024 * 1024) throw new Error('图片不能超过 15 MB');
    let aiError = '';
    if (preferAI) {
      try {
        if (onProgress) onProgress({ label: 'AI 正在识别图片', progress: 0 });
        const result = await recognizeImageText(file);
        const aiText = String(result?.text || '').trim();
        if (aiText) {
          if (onProgress) onProgress({ label: 'AI 识别完成', progress: 1 });
          return normalizeOcrParagraphs(aiText);
        }
      } catch (error) {
        aiError = error.message || '未知错误';
        console.warn('[AI 识图] 失败，回退本地 OCR：', error.message);
        if (onProgress) onProgress({ label: 'AI 识图不可用，改用本地识别', progress: 0 });
      }
    }
    if (onProgress) onProgress({ label: '正在准备图片', progress: 0 });
    // 预热 Worker；logger 会持续回调进度。
    let worker;
    try {
      worker = await getWorker(onProgress);
    } catch (error) {
      const clean = (value) => String(value || '').replace(/[。.；;\s]+$/, '');
      throw new Error(
        `${clean(error.message)}${aiError ? `；AI 识图也未成功：${clean(aiError)}` : ''}。请确认 config.json 已配置 API Key，且 vendor/tesseract 目录完整；联网时本地缺失会自动尝试 CDN。`,
      );
    }
    const prepared = await preprocessImage(file);
    if (onProgress) onProgress({ label: '识别图片文字', progress: 0.05 });
    activeProgressHandler = onProgress || null;
    let result;
    try {
      result = await worker.recognize(prepared);
    } finally {
      activeProgressHandler = null;
    }
    const text = cleanOcrText(result?.data?.text || '');
    if (!text.trim()) throw new Error('没有识别到英文文字，请换一张更清晰、光线更均匀的图片');
    return normalizeOcrParagraphs(text);
  };

  // 串行执行，避免多个图片同时占用一个 Worker。
  const task = queue.then(run, run);
  queue = task.catch(() => {});
  return task;
}

/**
 * 将 OCR 全文拆分为指定段数（读后续写需要两段）。
 * 优先识别 Para 2 / Paragraph 2 标记，其次按空行，最后按句子数均分。
 */
export function splitOcrParagraphs(text, count = 2) {
  const source = String(text || '').trim();
  if (!source) return Array.from({ length: count }, () => '');
  if (count <= 1) return [source];

  const markerRegex = /(?:^|\n)\s*(?:para(?:graph)?\s*2|第二段|paragraph two)\s*[:：.]?\s*/i;
  const marker = source.match(markerRegex);
  if (marker && marker.index != null) {
    const first = source.slice(0, marker.index).replace(/^\s*(?:para(?:graph)?\s*1|第一段)\s*[:：.]?\s*/i, '').trim();
    const second = source.slice(marker.index + marker[0].length).trim();
    if (first && second) return [first, second];
  }

  const blocks = source
    .split(/\n\s*\n/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (blocks.length === count) return blocks;
  if (blocks.length > count) {
    const per = Math.ceil(blocks.length / count);
    return Array.from({ length: count }, (_, index) => blocks.slice(index * per, (index + 1) * per).join('\n\n')).filter(Boolean);
  }

  // 按句子均分。
  const sentences = source.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g) || [source];
  const half = Math.ceil(sentences.length / count);
  return [
    sentences.slice(0, half).join(' ').trim(),
    sentences.slice(half).join(' ').trim(),
  ].slice(0, count);
}

/** 便于诊断：检查本地 OCR 资源是否存在。 */
export async function checkOcrAssets() {
  try {
    const urls = [
      TESSERACT_LOCAL.worker,
      `${TESSERACT_LOCAL.core}/tesseract-core-simd-lstm.wasm.js`,
      `${TESSERACT_LOCAL.core}/tesseract-core-lstm.wasm.js`,
      `${TESSERACT_LOCAL.lang}/eng.traineddata.gz`,
    ];
    const results = await Promise.all(
      urls.map(async (url) => {
        try {
          const response = await fetch(url, { method: 'HEAD' });
          return response.ok;
        } catch {
          return false;
        }
      }),
    );
    return results.every(Boolean);
  } catch {
    return false;
  }
}
