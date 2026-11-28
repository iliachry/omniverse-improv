/**
 * OpenUSD 3D Studio entry point: renderer bootstrap, event wiring, render loop.
 */

import * as THREE from "three";
import { appState } from "./state.js";
import { initThree, frameScene, applyShadingMode } from "./core/scene_builder.js";
import { fetchStageList, loadStage } from "./core/stage_loader.js";
import { filterOutliner, revealInOutliner } from "./core/outliner.js";
import { exportUsda, selectPrim } from "./core/inspector.js";
import { toast, wireDialogs } from "./core/ui.js";
import { togglePhysics, resetPhysics, nudgeTrigger, stepPhysics, setGravity, setContactPreset } from "./engines/physics_engine.js";
import { switchViewMode } from "./engines/cesium_engine.js";
import { setStoreyFilter, setDisciplineFilter, toggleXRayMode, updateSolarStudy } from "./bim/bim_manager.js";
import { toggleClashMode, filterClashes, exportBcfReport } from "./bim/clash_viewer.js";
import { toggle4DPhasingMode, set4DMonth, toggle4DPlayback } from "./bim/phasing_timeline.js";
import { openSdgDialog, bindSdgControls } from "./sdg/sdg_manager.js";

const $ = (id) => document.getElementById(id);
const on = (id, ev, fn) => $(id).addEventListener(ev, fn);

function bindUi() {
  on("stage-select", "change", (e) => loadStage(e.target.value));
  on("shading-select", "change", (e) => applyShadingMode(e.target.value));
  on("btn-frame", "click", frameScene);
  on("btn-export-usda", "click", exportUsda);
  on("btn-open-sdg", "click", openSdgDialog);
  on("outliner-search", "input", (e) => filterOutliner(e.target.value));

  on("btn-play-physics", "click", () => togglePhysics());
  on("btn-reset-physics", "click", resetPhysics);
  on("btn-nudge", "click", nudgeTrigger);
  on("gravity-select", "change", (e) => setGravity(Number(e.target.value)));
  on("physics-preset", "change", (e) => setContactPreset(e.target.value));

  on("bim-storey", "change", (e) => setStoreyFilter(e.target.value));
  on("bim-discipline", "change", (e) => setDisciplineFilter(e.target.value));
  on("btn-bim-xray", "click", toggleXRayMode);
  on("btn-bim-clash", "click", () => toggleClashMode());
  on("btn-bim-4d", "click", () => toggle4DPhasingMode());
  on("btn-mode-cesium", "click", () => switchViewMode(appState.isCesiumMode ? "three" : "cesium"));
  on("bim-solar-slider", "input", (e) => updateSolarStudy(Number(e.target.value)));

  on("clash-filter", "change", (e) => filterClashes(e.target.value));
  on("btn-export-bcf", "click", exportBcfReport);
  on("btn-4d-play", "click", () => toggle4DPlayback());
  on("phasing-slider", "input", (e) => set4DMonth(e.target.value));
  on("select-4d-speed", "change", (e) => {
    appState.play4DSpeed = Number(e.target.value);
    if (appState.is4DPlaying) toggle4DPlayback(true);
  });
  on("check-4d-ghost", "change", (e) => {
    appState.is4DGhostUnbuilt = e.target.checked;
    set4DMonth(appState.current4DMonth);
  });
  bindSdgControls();

  // Closing a drawer (✕ or Escape) turns its mode off.
  wireDialogs((id) => {
    if (id === "clash-dialog" && appState.isClashMode) toggleClashMode(false);
    if (id === "phasing-dialog" && appState.is4DMode) toggle4DPhasingMode(false);
  });

  window.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, select, textarea, [role=tree], dialog[open]")) return;
    if (e.code === "Space") {
      e.preventDefault();
      if (appState.is4DMode) toggle4DPlayback();
      else if (appState.stageData?.metadata?.rigidBodyCount) togglePhysics();
    } else if (e.code === "KeyF") frameScene();
  });
}

function bindPicking() {
  const canvas = $("viewport-canvas");
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  canvas.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", (e) => {
    // A drag is an orbit, not a pick.
    if (e.button !== 0 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    const rect = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, appState.camera);
    const hit = raycaster.intersectObjects([...appState.scenePrims.values()].filter((m) => m.visible), false)[0];
    const path = hit?.object.userData.path ?? null;
    selectPrim(path);
    if (path) revealInOutliner(path);
  });
}

function renderLoop() {
  appState.frameCount++;
  const now = performance.now();
  if (now - appState.lastFpsTime >= 1000) {
    $("stat-fps").textContent = Math.round((appState.frameCount * 1000) / (now - appState.lastFpsTime));
    appState.frameCount = 0;
    appState.lastFpsTime = now;
  }
  appState.controls.update();
  stepPhysics();
  if (!appState.isCesiumMode) appState.renderer.render(appState.scene, appState.camera);
}

async function boot() {
  try {
    await initThree();
  } catch (err) {
    console.warn("Renderer init failed:", err);
    toast("This browser could not start WebGPU or WebGL2.", { label: "Retry", run: () => location.reload() });
    return;
  }
  $("renderer-badge").textContent = appState.rendererBackend;
  bindUi();
  bindPicking();
  appState.renderer.setAnimationLoop(renderLoop);
  await fetchStageList();
  window.studioReady = true; // signal for the Playwright walkthrough
}

boot();
