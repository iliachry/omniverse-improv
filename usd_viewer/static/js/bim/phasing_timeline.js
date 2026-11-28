/**
 * 4D construction phasing: month scrubber + playback over bim:constructionMonth.
 */

import { appState } from "../state.js";
import { applyBimFilters } from "./bim_manager.js";
import { toggleClashMode } from "./clash_viewer.js";

export function toggle4DPhasingMode(force) {
  const dlg = document.getElementById("phasing-dialog");
  const open = typeof force === "boolean" ? force : !appState.is4DMode;
  appState.is4DMode = open;
  document.getElementById("btn-bim-4d").setAttribute("aria-pressed", String(open));
  if (open) {
    if (appState.isClashMode) toggleClashMode(false);
    if (!dlg.open) dlg.show();
    set4DMonth(appState.current4DMonth >= 12 ? 0 : appState.current4DMonth);
  } else {
    toggle4DPlayback(false);
    if (dlg.open) dlg.close();
    applyBimFilters();
  }
}

export function set4DMonth(month) {
  appState.current4DMonth = Math.max(0, Math.min(12, parseInt(month, 10) || 0));
  update4DUI();
  applyBimFilters();
}

export function toggle4DPlayback(force) {
  const play = typeof force === "boolean" ? force : !appState.is4DPlaying;
  appState.is4DPlaying = play;
  const btn = document.getElementById("btn-4d-play");
  btn.setAttribute("aria-pressed", String(play));
  btn.textContent = play ? "Pause" : "Play";
  clearInterval(appState.play4DInterval);
  appState.play4DInterval = null;
  if (play) {
    if (appState.current4DMonth >= 12) set4DMonth(0);
    appState.play4DInterval = setInterval(() => set4DMonth(appState.current4DMonth >= 12 ? 0 : appState.current4DMonth + 1), Math.round(1600 / appState.play4DSpeed));
  }
}

export function update4DUI() {
  const month = appState.current4DMonth;
  document.getElementById("phasing-slider").value = month;
  document.getElementById("phasing-month").textContent = `Month ${month}`;

  const phasing = appState.stageData?.constructionPhasing;
  const milestones = phasing?.milestones || [];
  const current = [...milestones].reverse().find((m) => month >= m.targetMonth) || milestones[0];
  const built = current ? current.cumulativeCount : 0;
  const total = phasing ? phasing.totalElements : 0;
  document.getElementById("phasing-milestone").textContent = current ? `${current.name} — ${current.description}` : "";
  document.getElementById("phasing-progress").textContent = `${built} / ${total} elements · ${current ? current.progressPercent : 0}%`;
}
