/**
 * BIM storey / discipline filtering, X-ray and the solar study.
 * Filtering and display modes swap display-only materials; scene_builder.restoreMaterial
 * puts the editable base (or TSL look) back.
 */

import * as THREE from "three";
import { appState } from "../state.js";
import { applyDisplay, setDisplayMaterial } from "../core/scene_builder.js";
import { paintClashes } from "./clash_viewer.js";

const xrayMaterial = () => new THREE.MeshBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.12, depthWrite: false });
const ghostMaterial = () => new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true, transparent: true, opacity: 0.18 });
const activeMaterial = () => new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.5 });

export function initBimUI(data) {
  const summary = data?.bimSummary;
  const isBim = Boolean(summary && summary.elementCount > 0);
  document.getElementById("bim-toolbar").hidden = !isBim;
  appState.activeStoreyFilter = "ALL";
  appState.activeDiscipline = "ALL";
  appState.isXRayMode = false;
  if (!isBim) return;

  const storey = document.getElementById("bim-storey");
  storey.replaceChildren(new Option("All storeys", "ALL"), ...(summary.storeys || []).map((s) => new Option(s.replace(/^Storey_\d+_/, ""), s)));
  document.getElementById("bim-discipline").value = "ALL";
  document.getElementById("btn-bim-xray").setAttribute("aria-pressed", "false");
  document.getElementById("btn-mode-cesium").hidden = !data.cesium;
  const count = summary.clashCount ?? data.clashes?.length ?? 0;
  document.getElementById("clash-count").textContent = count ? `(${count})` : "";
}

/** Re-evaluate visibility + display materials for every BIM prim (and Cesium entities). */
export function applyBimFilters() {
  appState.scenePrims.forEach((mesh) => {
    const bim = mesh.userData.prim.bim;
    if (!bim) return;
    const matchStorey = appState.activeStoreyFilter === "ALL" || bim.storey === appState.activeStoreyFilter;
    const matchDisc = appState.activeDiscipline === "ALL" || bim.discipline === appState.activeDiscipline;
    let visible = matchStorey && matchDisc;
    applyDisplay(mesh);

    if (appState.is4DMode && bim.constructionMonth != null) {
      if (bim.constructionMonth > appState.current4DMonth) {
        if (appState.is4DGhostUnbuilt) setDisplayMaterial(mesh, ghostMaterial());
        else visible = false;
      } else if (bim.constructionMonth === appState.current4DMonth && appState.current4DMonth > 0) {
        setDisplayMaterial(mesh, activeMaterial());
      }
    }
    if (visible && appState.isXRayMode && /Wall|Slab/.test(bim.ifcClass) && mesh.material === (mesh.userData.look || mesh.userData.base)) {
      setDisplayMaterial(mesh, xrayMaterial());
    }
    mesh.visible = visible;
  });
  if (appState.isClashMode) paintClashes();

  appState.cesiumFacilityEntities.forEach((ent) => {
    const bim = ent._prim?.bim;
    if (!bim) return;
    const matchStorey = appState.activeStoreyFilter === "ALL" || bim.storey === appState.activeStoreyFilter;
    const matchDisc = appState.activeDiscipline === "ALL" || bim.discipline === appState.activeDiscipline;
    const built = !appState.is4DMode || bim.constructionMonth == null || bim.constructionMonth <= appState.current4DMonth;
    ent.show = matchStorey && matchDisc && (built || appState.is4DGhostUnbuilt);
  });
}

export function setStoreyFilter(storey) {
  appState.activeStoreyFilter = storey;
  applyBimFilters();
}

export function setDisciplineFilter(discipline) {
  appState.activeDiscipline = discipline;
  applyBimFilters();
}

export function toggleXRayMode() {
  appState.isXRayMode = !appState.isXRayMode;
  document.getElementById("btn-bim-xray").setAttribute("aria-pressed", String(appState.isXRayMode));
  applyBimFilters();
}

/** Sun path for a 06:00–20:00 slider: altitude follows a half-sine peaking at 13:00. */
export function updateSolarStudy(hour) {
  appState.solarHour = hour;
  const h = Math.floor(hour);
  const m = Math.round((hour - h) * 60);
  const phi = ((hour - 6) / 14) * Math.PI;
  const altitude = Math.sin(phi) * 62;
  const readout = document.getElementById("bim-solar-readout");
  if (readout) readout.textContent = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} · ${altitude.toFixed(0)}°`;

  if (appState.dirSunLight) {
    const r = 1800;
    appState.dirSunLight.position.set(Math.cos(phi) * r, Math.max(100, Math.sin(phi) * r), 400);
    appState.dirSunLight.intensity = Math.max(0.15, Math.sin(phi) * 2.4);
  }
}
