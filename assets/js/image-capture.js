/**
 * 练习作答图片：拍照 / 相册选择 + 预裁剪。
 * 思路接近 DeepSeek App 的拍照：先用系统相机或相册拿到图片，再在站内拖动裁剪框，
 * 裁剪完成后交给本地 OCR。
 */
import { openDialog, toast } from './utils.js';

function pickFile({ camera = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (camera) input.setAttribute('capture', 'environment');
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);
    let settled = false;
    const finish = (file) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file || null);
    };
    input.addEventListener('change', () => finish(input.files?.[0] || null), { once: true });
    input.addEventListener('cancel', () => finish(null), { once: true });
    input.click();
  });
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 打开裁剪弹窗。返回裁剪后的 File；取消时返回 null。
 */
export function openCropDialog(file, { title = '调整作答图片' } = {}) {
  return new Promise((resolve) => {
    if (!file || !file.type.startsWith('image/')) {
      toast('请选择图片文件', 'error');
      resolve(null);
      return;
    }
    let settled = false;
    let ready = false;
    let objectUrl = '';
    let cleanupDrag = () => {};
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanupDrag();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(result);
    };
    const box = { left: 8, top: 8, width: 84, height: 84 };
    let drag = null;

    const { dialog } = openDialog({
      title,
      subtitle: '拖动画框选择要识别的区域，拖动四角可调整大小。',
      className: 'crop-dialog',
      content: `
        <div class="crop-editor">
          <div class="crop-stage" id="cropStage">
            <img id="cropImage" alt="待裁剪图片" draggable="false" />
            <div class="crop-box" id="cropBox" aria-label="裁剪框">
              <i class="crop-handle nw" data-crop-handle="nw"></i>
              <i class="crop-handle ne" data-crop-handle="ne"></i>
              <i class="crop-handle sw" data-crop-handle="sw"></i>
              <i class="crop-handle se" data-crop-handle="se"></i>
            </div>
          </div>
          <p class="crop-hint">只保留题目 / 作答文字区域，避免桌面边缘、阴影和手指入镜。</p>
        </div>`,
      buttons: [
        { label: '取消', variant: 'btn-ghost', onClick: () => finish(null) },
        {
          label: '直接使用原图',
          variant: 'btn-ghost',
          icon: 'image',
          onClick: () => finish(file),
        },
        {
          label: '裁剪并识别',
          variant: 'btn-primary',
          icon: 'check',
          onClick: async () => {
            if (!ready) {
              toast('图片还在加载，请稍等一下', 'warning');
              return false;
            }
            const image = dialog.querySelector('#cropImage');
            const sourceX = Math.round((image.naturalWidth * box.left) / 100);
            const sourceY = Math.round((image.naturalHeight * box.top) / 100);
            const sourceWidth = Math.max(1, Math.round((image.naturalWidth * box.width) / 100));
            const sourceHeight = Math.max(1, Math.round((image.naturalHeight * box.height) / 100));
            // 上传前压缩：最长边不超过 1600px，JPEG 质量约 0.82；
            // 如果仍超过 2MB，再降一次质量。手写/试卷文字在 1600px 下足够识别。
            const maxSide = 1600;
            const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(sourceWidth * scale));
            canvas.height = Math.max(1, Math.round(sourceHeight * scale));
            const context = canvas.getContext('2d');
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';
            context.drawImage(
              image,
              sourceX,
              sourceY,
              sourceWidth,
              sourceHeight,
              0,
              0,
              canvas.width,
              canvas.height,
            );
            let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
            if (blob && blob.size > 2 * 1024 * 1024) {
              const smaller = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.68));
              if (smaller) blob = smaller;
            }
            if (!blob) {
              toast('图片裁剪失败，请重试', 'error');
              return false;
            }
            finish(new File([blob], `answer-${Date.now()}.jpg`, { type: 'image/jpeg' }));
          },
        },
      ],
    });

    const stage = dialog.querySelector('#cropStage');
    const image = dialog.querySelector('#cropImage');
    const cropBox = dialog.querySelector('#cropBox');
    if (!stage || !image || !cropBox) {
      finish(null);
      return;
    }
    objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      ready = true;
    };
    image.onerror = () => {
      ready = false;
      toast('图片无法在浏览器中预览，请换一张 JPG / PNG；也可以点“直接使用原图”继续', 'error');
    };
    image.src = objectUrl;

    const paint = () => {
      cropBox.style.left = `${box.left}%`;
      cropBox.style.top = `${box.top}%`;
      cropBox.style.width = `${box.width}%`;
      cropBox.style.height = `${box.height}%`;
    };
    paint();

    cropBox.addEventListener('pointerdown', (event) => {
      if (!ready) return;
      const handle = event.target.closest('[data-crop-handle]')?.dataset.cropHandle || 'move';
      drag = {
        handle,
        startX: event.clientX,
        startY: event.clientY,
        box: { ...box },
      };
      try {
        cropBox.setPointerCapture(event.pointerId);
      } catch {
        /* 某些浏览器不支持 pointer capture，下面用 window 监听兜底 */
      }
      event.preventDefault();
    });
    const onPointerMove = (event) => {
      if (!drag) return;
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dx = ((event.clientX - drag.startX) / rect.width) * 100;
      const dy = ((event.clientY - drag.startY) / rect.height) * 100;
      const next = { ...drag.box };
      if (drag.handle === 'move') {
        next.left = clamp(drag.box.left + dx, 0, 100 - drag.box.width);
        next.top = clamp(drag.box.top + dy, 0, 100 - drag.box.height);
      } else {
        if (drag.handle.includes('w')) {
          next.left = clamp(drag.box.left + dx, 0, drag.box.left + drag.box.width - 8);
          next.width = drag.box.width + (drag.box.left - next.left);
        }
        if (drag.handle.includes('e')) {
          next.width = clamp(drag.box.width + dx, 8, 100 - drag.box.left);
        }
        if (drag.handle.includes('n')) {
          next.top = clamp(drag.box.top + dy, 0, drag.box.top + drag.box.height - 8);
          next.height = drag.box.height + (drag.box.top - next.top);
        }
        if (drag.handle.includes('s')) {
          next.height = clamp(drag.box.height + dy, 8, 100 - drag.box.top);
        }
      }
      Object.assign(box, next);
      paint();
    };
    const finishDrag = () => {
      drag = null;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    cleanupDrag = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
    dialog.addEventListener('close', () => finish(null), { once: true });
  });
}

/** 拍照或从相册选择，然后进入裁剪；返回裁剪后的 File。 */
export async function captureAndCropImage({ camera = false } = {}) {
  const file = await pickFile({ camera });
  if (!file) return null;
  try {
    return await openCropDialog(file, { title: camera ? '拍照后调整图片' : '调整作答图片' });
  } catch (error) {
    console.warn('[图片裁剪] 裁剪窗口不可用，直接使用原图：', error);
    toast('裁剪窗口无法打开，已直接使用原图继续识别', 'warning', 3600);
    return file;
  }
}
