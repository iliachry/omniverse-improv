/**
 * Stage list + stage loading. Dual-mode: the static build reads pre-parsed
 * api/*.json; `python usd_viewer/server.py` serves the same shapes live.
 */

import { appState } from "../state.js";
import { buildScene } from "./scene_builder.js";
import { populateOutliner } from "./outliner.js";
import { selectPrim } from "./inspector.js";
import { initBimUI } from "../bim/bim_manager.js";
import { toggleClashMode } from "../bim/clash_viewer.js";
import { toggle4DPhasingMode } from "../bim/phasing_timeline.js";
import { disposePhysics } from "../engines/physics_engine.js";
import { switchViewMode } from "../engines/cesium_engine.js";
import { toast } from "./ui.js";

async function fetchLive(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchJson(staticUrl, liveUrl) {
  const res = await fetch(staticUrl).catch(() => null);
  return res?.ok ? res.json() : fetchLive(liveUrl);
}

let stageCache = null;

export async function fetchStageList() {
  const select = document.getElementById("stage-select");
  try {
    const stages = await fetchJson("api/stages.json", "/api/stages");
    select.replaceChildren(...stages.map((stg) => {
      const opt = document.createElement("option");
      opt.value = stg.relPath || stg.fullPath;
      opt.textContent = stg.name.replace(/^output_/, "").replace(/\.usd[acz]?$/, "").replace(/_/g, " ");
      return opt;
    }));
    const wanted = new URLSearchParams(window.location.search).get("stage");
    const match = wanted && [...select.options].find((o) => o.value.includes(wanted));
    if (match) select.value = match.value;
    if (select.value) await loadStage(select.value);
  } catch (err) {
    console.warn("Stage list unavailable:", err);
    toast("Could not load the stage list.", { label: "Retry", run: fetchStageList });
  }
}

export async function loadStage(stagePath) {
  const loading = document.getElementById("loading");
  loading.textContent = `Loading ${stagePath.split("/").pop()}…`;
  loading.hidden = false;
  appState.currentStagePath = stagePath;

  try {
    let data = null;
    if (stageCache === null) {
      const res = await fetch("api/stage_data.json").catch(() => null);
      stageCache = res?.ok ? await res.json() : {};
    }
    const norm = stagePath.replace(/\\/g, "/");
    const key = Object.keys(stageCache).find((k) => k === norm || k.endsWith(norm) || norm.endsWith(k));
    data = key ? stageCache[key] : await fetchLive(`/api/stage?path=${encodeURIComponent(stagePath)}`);

    if (appState.isCesiumMode) switchViewMode("three");
    if (appState.isClashMode) toggleClashMode(false);
    if (appState.is4DMode) toggle4DPhasingMode(false);
    appState.selectedClashId = null;
    disposePhysics();
    appState.stageData = data;
    selectPrim(null);
    buildScene(data);
    populateOutliner(data.hierarchy);
    initBimUI(data);

    const m = data.metadata || {};
    document.getElementById("physics-toolbar").hidden = !(m.rigidBodyCount > 0);
  } catch (err) {
    console.error("Failed to load stage:", err);
    toast(`Could not load ${stagePath.split("/").pop()}.`, { label: "Retry", run: () => loadStage(stagePath) });
  } finally {
    loading.hidden = true;
  }
}
