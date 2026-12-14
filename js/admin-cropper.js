/**
 * Reusable interactive Image Cropper modal controller for the SVL Admin Portal.
 * Supports pointer/touch panning, wheel/slider zoom, live thumbnail preview,
 * fixed target aspect ratio, multi-file queue navigation, and deferred local
 * Blob generation without uploading to remote storage until final Save.
 */

const CANVAS_MAX_BOX = 380;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, objectUrl });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Unable to read image "${file.name || "file"}". Please choose a PNG, JPG, or WebP file.`));
    };
    img.src = objectUrl;
  });
}

function renderFrameToCanvas(canvas, img, state, { backgroundColor }) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.save();
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, w, h);

  const scale = state.baseScale * state.zoom;
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const dx = w / 2 + state.offsetX * (w / state.viewW) - drawW / 2;
  const dy = h / 2 + state.offsetY * (h / state.viewH) - drawH / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

function exportCanvasToBlob(canvas, mimeType = "image/webp", quality = 0.9) {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve({ blob, mimeType });
          return;
        }
        canvas.toBlob((jpgBlob) => {
          resolve({ blob: jpgBlob, mimeType: "image/jpeg" });
        }, "image/jpeg", quality);
      },
      mimeType,
      quality
    );
  });
}

export async function openCropQueue(files, options = {}) {
  const fileList = Array.from(files || []).filter(Boolean);
  if (!fileList.length) return [];

  const {
    aspectRatio = 1,
    fitMode = "contain", // "contain" allows framing whole machine nicely on white; "cover" fills portrait frame
    backgroundColor = "#FFFFFF",
    outputWidth = 960,
    outputHeight = 960,
    labelPrefix = "Crop Image"
  } = options;

  const modal = document.getElementById("admin-crop-modal");
  const kickerEl = document.getElementById("crop-modal-kicker");
  const titleEl = document.getElementById("crop-modal-title");
  const aspectHintEl = document.getElementById("crop-aspect-label");
  const viewportEl = document.getElementById("crop-canvas-wrap");
  const mainCanvas = document.getElementById("crop-main-canvas");
  const previewCanvas = document.getElementById("crop-preview-canvas");
  const zoomRange = document.getElementById("crop-zoom-range");
  const zoomValEl = document.getElementById("crop-zoom-value");
  const zoomOutBtn = document.getElementById("crop-zoom-out-btn");
  const zoomInBtn = document.getElementById("crop-zoom-in-btn");
  const resetBtn = document.getElementById("crop-reset-btn");
  const skipBtn = document.getElementById("crop-skip-btn");
  const cancelBtn = document.getElementById("crop-cancel-btn");
  const acceptBtn = document.getElementById("crop-accept-btn");
  const closeBtn = document.getElementById("crop-modal-close");

  if (!modal || !mainCanvas || !previewCanvas) {
    throw new Error("Image cropper controls are unavailable.");
  }

  const maxBox = Math.min(
    CANVAS_MAX_BOX,
    Math.max(230, (window.innerWidth || CANVAS_MAX_BOX) - 76)
  );
  const viewW = aspectRatio >= 1 ? maxBox : Math.round(maxBox * aspectRatio);
  const viewH = aspectRatio >= 1 ? Math.round(maxBox / aspectRatio) : maxBox;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  mainCanvas.width = Math.round(viewW * dpr);
  mainCanvas.height = Math.round(viewH * dpr);
  mainCanvas.style.width = `${viewW}px`;
  mainCanvas.style.height = `${viewH}px`;
  if (viewportEl) {
    viewportEl.style.width = `${viewW}px`;
    viewportEl.style.height = `${viewH}px`;
  }

  previewCanvas.width = 160;
  previewCanvas.height = Math.round(160 / aspectRatio);

  if (aspectHintEl) {
    aspectHintEl.textContent =
      Math.abs(aspectRatio - 1) < 0.02 ? "Square 1:1 Product Frame" : "Portrait 4:3.4 Leadership Frame";
  }

  const results = [];

  for (let idx = 0; idx < fileList.length; idx += 1) {
    const srcFile = fileList[idx];
    const { img, objectUrl } = await loadImageFromFile(srcFile);

    const containScale = Math.min(viewW / img.naturalWidth, viewH / img.naturalHeight);
    const coverScale = Math.max(viewW / img.naturalWidth, viewH / img.naturalHeight);
    const initialZoom = fitMode === "cover" ? Math.max(1, coverScale / containScale) : 1;

    const state = {
      viewW,
      viewH,
      baseScale: containScale,
      zoom: initialZoom,
      minZoom: 0.75,
      maxZoom: Math.max(4, initialZoom * 3.5),
      offsetX: 0,
      offsetY: 0
    };

    const clampPan = () => {
      const scaledW = img.naturalWidth * state.baseScale * state.zoom;
      const scaledH = img.naturalHeight * state.baseScale * state.zoom;
      const maxX = Math.max(viewW * 0.45, scaledW * 0.5 + viewW * 0.25);
      const maxY = Math.max(viewH * 0.45, scaledH * 0.5 + viewH * 0.25);
      state.offsetX = clamp(state.offsetX, -maxX, maxX);
      state.offsetY = clamp(state.offsetY, -maxY, maxY);
    };

    const redraw = () => {
      clampPan();
      renderFrameToCanvas(mainCanvas, img, {
        ...state,
        baseScale: state.baseScale * dpr,
        viewW,
        viewH
      }, { backgroundColor });
      renderFrameToCanvas(previewCanvas, img, {
        ...state,
        baseScale: state.baseScale * (previewCanvas.width / viewW),
        viewW,
        viewH
      }, { backgroundColor });

      if (zoomRange) {
        zoomRange.min = String(state.minZoom);
        zoomRange.max = String(state.maxZoom);
        zoomRange.step = "0.02";
        zoomRange.value = String(state.zoom);
      }
      if (zoomValEl) {
        zoomValEl.textContent = `${Math.round(state.zoom * 100)}%`;
      }
    };

    if (kickerEl) {
      kickerEl.textContent =
        fileList.length > 1
          ? `${labelPrefix} • IMAGE ${idx + 1} OF ${fileList.length}`
          : labelPrefix.toUpperCase();
    }
    if (titleEl) {
      titleEl.textContent = srcFile.name ? `Crop "${srcFile.name}"` : "Crop & Frame Image";
    }
    if (skipBtn) {
      skipBtn.hidden = fileList.length <= 1;
    }
    if (acceptBtn) {
      const span = acceptBtn.querySelector("span");
      if (span) {
        span.textContent = idx < fileList.length - 1 ? "Okay & Next" : "Okay";
      }
    }

    redraw();
    modal.hidden = false;

    const decision = await new Promise((resolve) => {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let startOffX = 0;
      let startOffY = 0;

      const onPointerDown = (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        startOffX = state.offsetX;
        startOffY = state.offsetY;
        mainCanvas.setPointerCapture?.(e.pointerId);
      };

      const onPointerMove = (e) => {
        if (!dragging) return;
        state.offsetX = startOffX + (e.clientX - startX);
        state.offsetY = startOffY + (e.clientY - startY);
        redraw();
      };

      const onPointerUp = (e) => {
        if (!dragging) return;
        dragging = false;
        mainCanvas.releasePointerCapture?.(e.pointerId);
      };

      const onWheel = (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.1 : -0.1;
        state.zoom = clamp(state.zoom + delta, state.minZoom, state.maxZoom);
        redraw();
      };

      const onZoomInput = (e) => {
        state.zoom = clamp(Number(e.target.value) || initialZoom, state.minZoom, state.maxZoom);
        redraw();
      };

      const onZoomStep = (delta) => {
        state.zoom = clamp(state.zoom + delta, state.minZoom, state.maxZoom);
        redraw();
      };

      const onReset = () => {
        state.zoom = initialZoom;
        state.offsetX = 0;
        state.offsetY = 0;
        redraw();
      };

      const onKeyDown = (e) => {
        if (e.key === "Escape") finish("cancel");
        else if (e.key === "ArrowLeft") { state.offsetX -= 6; redraw(); }
        else if (e.key === "ArrowRight") { state.offsetX += 6; redraw(); }
        else if (e.key === "ArrowUp") { state.offsetY -= 6; redraw(); }
        else if (e.key === "ArrowDown") { state.offsetY += 6; redraw(); }
      };

      const onBackdropClick = (e) => {
        if (e.target === modal) finish("cancel");
      };

      const onAccept = () => finish("accept");
      const onSkip = () => finish("skip");
      const onCancel = () => finish("cancel");
      const onZoomOutClick = () => onZoomStep(-0.15);
      const onZoomInClick = () => onZoomStep(0.15);

      const cleanup = () => {
        mainCanvas.removeEventListener("pointerdown", onPointerDown);
        mainCanvas.removeEventListener("pointermove", onPointerMove);
        mainCanvas.removeEventListener("pointerup", onPointerUp);
        mainCanvas.removeEventListener("pointercancel", onPointerUp);
        mainCanvas.removeEventListener("wheel", onWheel);
        zoomRange?.removeEventListener("input", onZoomInput);
        zoomOutBtn?.removeEventListener("click", onZoomOutClick);
        zoomInBtn?.removeEventListener("click", onZoomInClick);
        resetBtn?.removeEventListener("click", onReset);
        acceptBtn?.removeEventListener("click", onAccept);
        skipBtn?.removeEventListener("click", onSkip);
        cancelBtn?.removeEventListener("click", onCancel);
        closeBtn?.removeEventListener("click", onCancel);
        modal.removeEventListener("click", onBackdropClick);
        window.removeEventListener("keydown", onKeyDown);
      };

      const finish = (outcome) => {
        cleanup();
        resolve(outcome);
      };

      mainCanvas.addEventListener("pointerdown", onPointerDown);
      mainCanvas.addEventListener("pointermove", onPointerMove);
      mainCanvas.addEventListener("pointerup", onPointerUp);
      mainCanvas.addEventListener("pointercancel", onPointerUp);
      mainCanvas.addEventListener("wheel", onWheel, { passive: false });
      zoomRange?.addEventListener("input", onZoomInput);
      zoomOutBtn?.addEventListener("click", onZoomOutClick);
      zoomInBtn?.addEventListener("click", onZoomInClick);
      resetBtn?.addEventListener("click", onReset);
      acceptBtn?.addEventListener("click", onAccept);
      skipBtn?.addEventListener("click", onSkip);
      cancelBtn?.addEventListener("click", onCancel);
      closeBtn?.addEventListener("click", onCancel);
      modal.addEventListener("click", onBackdropClick);
      window.addEventListener("keydown", onKeyDown);
    });

    if (decision === "accept") {
      const outCanvas = document.createElement("canvas");
      outCanvas.width = outputWidth;
      outCanvas.height = outputHeight;
      renderFrameToCanvas(
        outCanvas,
        img,
        {
          ...state,
          baseScale: state.baseScale * (outputWidth / viewW),
          viewW,
          viewH
        },
        { backgroundColor }
      );
      const { blob, mimeType } = await exportCanvasToBlob(outCanvas, "image/webp", 0.9);
      const baseName = (srcFile.name || "svl-image").replace(/\.[^.]+$/, "");
      const ext = mimeType === "image/jpeg" ? ".jpg" : ".webp";
      const croppedFile = new File([blob], `${baseName}${ext}`, { type: mimeType });
      const previewUrl = URL.createObjectURL(blob);
      results.push({
        kind: "local",
        file: croppedFile,
        blob,
        previewUrl,
        fileName: croppedFile.name
      });
    }

    URL.revokeObjectURL(objectUrl);

    if (decision === "cancel") {
      modal.hidden = true;
      for (const item of results) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    }
  }

  modal.hidden = true;
  return results;
}
