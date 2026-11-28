/**
 * BIM clash review drawer (non-modal <dialog>) and BCF-style JSON export.
 * Clashes come pre-computed from usd_parser (core/bim/spatial_clash.py).
 */

import * as THREE from "three";
import { appState } from "../state.js";
import { setDisplayMaterial } from "../core/scene_builder.js";
import { applyBimFilters } from "./bim_manager.js";
import { toggle4DPhasingMode } from "./phasing_timeline.js";
import { toast } from "../core/ui.js";

const SEV_COLOR = { CRITICAL: 0xef4444, MAJOR: 0xf97316, WARNING: 0xeab308 };

export function toggleClashMode(force) {
  const dlg = document.getElementById("clash-dialog");
  const open = typeof force === "boolean" ? force : !appState.isClashMode;
  appState.isClashMode = open;
  document.getElementById("btn-bim-clash").setAttribute("aria-pressed", String(open));
  if (open) {
    if (appState.is4DMode) toggle4DPhasingMode(false);
    appState.activeClashes = appState.stageData?.clashes || [];
    renderClashCards();
    if (!dlg.open) dlg.show();
  } else {
    if (dlg.open) dlg.close();
    clearClashBox();
  }
  applyBimFilters(); // repaints (and, when open, calls paintClashes)
}

export function renderClashCards() {
  const list = document.getElementById("clash-list");
  const filtered = appState.activeClashes.filter((c) => appState.activeClashFilter === "ALL" || c.severity === appState.activeClashFilter);
  document.getElementById("clash-summary").textContent = `${filtered.length} of ${appState.activeClashes.length}`;
  list.replaceChildren(...filtered.map((c) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-current", String(c.id === appState.selectedClashId));
    const sev = document.createElement("span");
    sev.className = `sev sev-${c.severity.toLowerCase()}`;
    sev.textContent = c.severity;
    btn.append(sev, ` ${c.id} · ${c.penetrationDepthCm} cm`, document.createElement("br"),
      `${c.elementA.name} ↔ ${c.elementB.name}`, document.createElement("br"), c.mitigation);
    btn.addEventListener("click", () => selectClash(c.id));
    const li = document.createElement("li");
    li.append(btn);
    return li;
  }));
}

export function filterClashes(severity) {
  appState.activeClashFilter = severity;
  renderClashCards();
}

function clearClashBox() {
  if (appState.clashWireframeBox) {
    appState.scene.remove(appState.clashWireframeBox);
    appState.clashWireframeBox.geometry.dispose();
    appState.clashWireframeBox.material.dispose();
    appState.clashWireframeBox = null;
  }
}

export function selectClash(id) {
  appState.selectedClashId = id;
  renderClashCards();
  const c = appState.activeClashes.find((x) => x.id === id);
  if (!c) return;
  const [cx, cy, cz] = c.centroid;
  appState.controls.target.set(cx, cy, cz);
  appState.camera.position.set(cx + 300, cy + 200, cz + 300);
  appState.controls.update();

  clearClashBox();
  const size = Math.max(30, c.penetrationDepthCm * 2);
  appState.clashWireframeBox = new THREE.Mesh(
    new THREE.BoxGeometry(size, size, size),
    new THREE.MeshBasicMaterial({ color: SEV_COLOR[c.severity] ?? 0xeab308, wireframe: true }),
  );
  appState.clashWireframeBox.position.set(cx, cy, cz);
  appState.scene.add(appState.clashWireframeBox);
}

/** Highlight clashing prims; fade everything else. Called from applyBimFilters. */
export function paintClashes() {
  const involved = new Set(appState.activeClashes.flatMap((c) => [c.elementA?.path, c.elementB?.path]));
  appState.scenePrims.forEach((mesh, path) => {
    if (!mesh.visible) return;
    if (involved.has(path)) {
      setDisplayMaterial(mesh, new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.4, roughness: 0.4 }));
    } else if (mesh.userData.prim.bim) {
      setDisplayMaterial(mesh, new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.12, depthWrite: false }));
    }
  });
}

export function exportBcfReport() {
  const clashes = appState.activeClashes;
  if (!clashes.length) {
    toast("No clashes to export.");
    return;
  }
  const now = new Date().toISOString();
  const report = {
    project: { name: appState.stageData?.filename || "stage" },
    version: "BCF-API 2.1 JSON",
    topicCount: clashes.length,
    topics: clashes.map((c) => ({
      guid: c.id,
      topicType: "Clash",
      topicStatus: c.status || "Open",
      title: c.title,
      priority: c.severity,
      creationDate: now,
      description: `Penetration of ${c.penetrationDepthCm} cm between ${c.elementA.name} and ${c.elementB.name}.`,
      viewpoint: { cameraViewPoint: c.centroid, cameraDirection: [0, -0.707, -0.707], cameraUpVector: [0, 1, 0] },
      components: [c.elementA.path, c.elementB.path],
      comments: [{ comment: c.mitigation, date: now }],
    })),
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  a.download = "bim_coordination_report.bcf.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Exported ${clashes.length} clash topics.`);
}
