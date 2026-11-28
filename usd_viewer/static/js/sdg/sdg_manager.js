/**
 * Synthetic-data viewer (modal <dialog>): RGB frame + segmentation mask (adjustable
 * opacity) + 2D boxes drawn from the annotation JSON, not from a baked overlay.
 */

import { appState } from "../state.js";

const imgCache = new Map();
function loadImage(src) {
  if (!imgCache.has(src)) {
    imgCache.set(src, new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`missing ${src}`));
      img.src = src;
    }));
  }
  return imgCache.get(src);
}

async function fetchSdg() {
  const res = await fetch("api/sdg.json").catch(() => null);
  if (res?.ok) return res.json();
  const live = await fetch("/api/sdg");
  return live.ok ? live.json() : null;
}

export async function openSdgDialog() {
  const dlg = document.getElementById("sdg-dialog");
  if (!appState.sdgData) {
    appState.sdgData = await fetchSdg().catch(() => null);
    renderFrameList();
  }
  if (!dlg.open) dlg.showModal();
  await drawFrame(appState.currentSdgFrameIdx);
}

function renderFrameList() {
  const nav = document.getElementById("sdg-frames");
  const data = appState.sdgData;
  if (!data?.frames?.length) {
    nav.replaceChildren(Object.assign(document.createElement("p"), { className: "muted", textContent: "No dataset found. Run replicator/generate_synthetic_dataset_standalone.py." }));
    return;
  }
  document.getElementById("sdg-summary").textContent = `${data.frames.length} frames · ${data.classes?.length ?? 0} classes`;
  nav.replaceChildren(...data.frames.map((f, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-label", `Frame ${i + 1}`);
    btn.setAttribute("aria-current", String(i === appState.currentSdgFrameIdx));
    const img = Object.assign(document.createElement("img"), { src: `sdg_media/${f.rgbImage}`, alt: "", loading: "lazy", width: 140, height: 140 });
    btn.append(img);
    btn.addEventListener("click", () => drawFrame(i));
    return btn;
  }));
}

export async function drawFrame(idx) {
  const data = appState.sdgData;
  const frame = data?.frames?.[idx];
  if (!frame) return;
  appState.currentSdgFrameIdx = idx;
  document.querySelectorAll("#sdg-frames button").forEach((b, i) => b.setAttribute("aria-current", String(i === idx)));

  const canvas = document.getElementById("sdg-canvas");
  const ctx = canvas.getContext("2d");
  const [w, h] = frame.resolution || [512, 512];
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(await loadImage(`sdg_media/${frame.rgbImage}`), 0, 0, w, h);

  if (document.getElementById("sdg-toggle-seg").checked && frame.segmentationMask) {
    ctx.globalAlpha = Number(document.getElementById("sdg-seg-opacity").value) / 100;
    ctx.drawImage(await loadImage(`sdg_media/${frame.segmentationMask}`), 0, 0, w, h);
    ctx.globalAlpha = 1;
  }
  if (document.getElementById("sdg-toggle-bbox").checked) {
    ctx.lineWidth = 2;
    ctx.font = "600 13px system-ui, sans-serif";
    (frame.annotations || []).forEach((a) => {
      const [x0, y0, x1, y1] = a.box2d;
      ctx.strokeStyle = "#38bdf8";
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      const label = `${a.class} #${a.objectId}`;
      ctx.fillStyle = "#04121c";
      ctx.fillRect(x0, y0 - 18, ctx.measureText(label).width + 8, 18);
      ctx.fillStyle = "#e6edf6";
      ctx.fillText(label, x0 + 4, y0 - 5);
    });
  }
  document.getElementById("sdg-meta").textContent = `Frame ${idx + 1} / ${data.frames.length} · ${frame.objectsCount ?? frame.annotations?.length ?? 0} objects · ${w}×${h}`;
  document.getElementById("sdg-json").textContent = JSON.stringify(frame.annotations, null, 2);
}

export function bindSdgControls() {
  const redraw = () => drawFrame(appState.currentSdgFrameIdx);
  document.getElementById("sdg-toggle-bbox").addEventListener("change", redraw);
  document.getElementById("sdg-toggle-seg").addEventListener("change", redraw);
  document.getElementById("sdg-seg-opacity").addEventListener("input", (e) => {
    document.getElementById("sdg-opacity-val").textContent = `${e.target.value}%`;
    redraw();
  });
}
