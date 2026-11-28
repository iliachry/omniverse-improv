/**
 * Prim selection, live PBR material editor, TSL look editor and USDA export.
 */

import * as THREE from "three";
import { appState } from "../state.js";
import { restoreMaterial } from "./scene_builder.js";
import { LOOKS, createLookMaterial } from "./tsl_looks.js";
import { serializeStageToUsda } from "./usda_writer.js";
import { toast } from "./ui.js";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  children.flat().forEach((c) => node.append(c));
  return node;
};
const hex = (c) => `#${c.getHexString()}`;

export function selectPrim(primPath) {
  appState.selectedPrimPath = primPath;
  document.querySelectorAll('#outliner-tree [role="treeitem"]').forEach((item) => {
    item.setAttribute("aria-selected", String(item.dataset.path === primPath));
  });

  if (appState.highlightBox) {
    appState.scene.remove(appState.highlightBox);
    appState.highlightBox.dispose?.();
    appState.highlightBox = null;
  }
  const mesh = appState.scenePrims.get(primPath);
  if (mesh) {
    appState.highlightBox = new THREE.BoxHelper(mesh, 0x38bdf8);
    appState.scene.add(appState.highlightBox);
  }
  document.body.classList.toggle("inspecting", Boolean(primPath));
  renderInspector(mesh);
}

function kvList(pairs) {
  return el("dl", { className: "kv" }, pairs.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]));
}

function slider(id, label, min, max, step, value, onInput) {
  const input = el("input", { id, type: "range", min, max, step, value });
  const out = el("output", { className: "num", htmlFor: id, textContent: Number(value).toFixed(2) });
  input.addEventListener("input", () => {
    out.textContent = Number(input.value).toFixed(2);
    onInput(Number(input.value));
  });
  return el("div", { className: "row" }, el("label", { htmlFor: id, textContent: label }), input, out);
}

function colorRow(id, label, value, onInput) {
  const input = el("input", { id, type: "color", value });
  input.addEventListener("input", () => onInput(input.value));
  return el("div", { className: "row" }, el("label", { htmlFor: id, textContent: label }), input);
}

function markEdited(mesh) {
  mesh.userData.edited = true;
  const look = mesh.userData.look;
  if (look) { // keep the look's PBR inputs in step with the base material
    look.color.copy(mesh.userData.base.color);
    look.roughness = mesh.userData.base.roughness;
    look.metalness = mesh.userData.base.metalness;
    look.opacity = mesh.userData.base.opacity;
    look.transparent = mesh.userData.base.transparent;
  }
}

function materialGroup(mesh) {
  const m = mesh.userData.base;
  return el("section", { className: "group" },
    el("h3", { textContent: "UsdPreviewSurface" }),
    colorRow("insp-color", "Base color", hex(m.color), (v) => { m.color.set(v); markEdited(mesh); }),
    colorRow("insp-emissive", "Emissive", hex(m.emissive), (v) => { m.emissive.set(v); m.emissiveIntensity = 1; markEdited(mesh); }),
    slider("insp-roughness", "Roughness", 0, 1, 0.01, m.roughness, (v) => { m.roughness = v; markEdited(mesh); }),
    slider("insp-metalness", "Metallic", 0, 1, 0.01, m.metalness, (v) => { m.metalness = v; markEdited(mesh); }),
    slider("insp-opacity", "Opacity", 0.05, 1, 0.01, m.opacity, (v) => {
      m.opacity = v;
      m.transparent = v < 0.99;
      m.depthWrite = v >= 0.99;
      m.needsUpdate = true;
      markEdited(mesh);
    }),
  );
}

function lookGroup(mesh) {
  const current = mesh.userData.lookName || "pbr";
  const select = el("select", { id: "insp-look" },
    Object.entries(LOOKS).map(([k, v]) => el("option", { value: k, textContent: v.label, selected: k === current })));
  const params = el("section", { className: "group-params" });

  const build = (look) => {
    mesh.userData.look?.dispose();
    mesh.userData.look = null;
    mesh.userData.lookName = look;
    mesh.userData.lookUniforms = null;
    params.replaceChildren();
    if (look !== "pbr") {
      const tint = mesh.userData.lookTint || "#38bdf8";
      const { material, uniforms } = createLookMaterial(mesh.userData.base, look, tint);
      mesh.userData.look = material;
      mesh.userData.lookUniforms = uniforms;
      params.append(colorRow("look-tint", "Tint", tint, (v) => { uniforms.tint.value.set(v); mesh.userData.lookTint = v; }));
      LOOKS[look].params.forEach(([name, label, lo, hi, val]) => {
        const step = hi - lo > 50 ? 1 : 0.05;
        params.append(slider(`look-${name}`, label, lo, hi, step, val, (v) => { uniforms[name].value = v; }));
      });
    }
    if (appState.currentShadingMode === "pbr") {
      mesh.material = mesh.userData.look || mesh.userData.base;
    }
  };
  select.addEventListener("change", () => build(select.value));
  if (current !== "pbr" && mesh.userData.lookUniforms) {
    // Re-render the controls for an already-applied look without rebuilding its material.
    const u = mesh.userData.lookUniforms;
    params.append(colorRow("look-tint", "Tint", mesh.userData.lookTint || "#38bdf8", (v) => { u.tint.value.set(v); mesh.userData.lookTint = v; }));
    LOOKS[current].params.forEach(([name, label, lo, hi]) => {
      params.append(slider(`look-${name}`, label, lo, hi, hi - lo > 50 ? 1 : 0.05, u[name].value, (v) => { u[name].value = v; }));
    });
  }
  return el("section", { className: "group" },
    el("h3", { textContent: "TSL look (preview)" }),
    el("div", { className: "row" }, el("label", { htmlFor: "insp-look", textContent: "Look" }), select),
    params);
}

function physicsGroup(prim) {
  const p = prim.physics || {};
  if (!p.isRigidBody && !p.isCollisionEnabled) return null;
  return el("section", { className: "group" }, el("h3", { textContent: "UsdPhysics" }), kvList([
    ["Body", p.isRigidBody ? "Dynamic" : "Static collider"],
    ["Mass", p.mass != null ? `${p.mass} kg` : "from density"],
  ]));
}

function bimGroup(prim) {
  const b = prim.bim;
  if (!b) return null;
  const rows = [["IFC class", b.ifcClass], ["Discipline", b.discipline], ["Storey", b.storey]];
  if (b.constructionMonth != null) rows.push(["4D phase", `Month ${b.constructionMonth}${b.phase ? ` · ${b.phase}` : ""}`]);
  Object.entries(b.psets || {}).forEach(([k, v]) => rows.push([k.split(":").pop(), String(v)]));
  return el("section", { className: "group" }, el("h3", { textContent: "BIM / IFC" }), kvList(rows));
}

export function renderInspector(mesh) {
  const panel = document.getElementById("inspector-content");
  if (!panel) return;
  if (!mesh) {
    panel.replaceChildren(el("p", { className: "muted", textContent: "Select a prim in the viewport or the outliner to edit its material, preview a TSL look, and read its USD, physics and BIM data." }));
    return;
  }
  const prim = mesh.userData.prim;
  const fmt = (a) => a.map((n) => Number(n).toFixed(1)).join(", ");
  panel.replaceChildren(
    kvList([
      ["Path", prim.path],
      ["Type", prim.type],
      ["Position", fmt(mesh.position.toArray())],
      ["Material", prim.materialPath || "—"],
    ]),
    materialGroup(mesh),
    lookGroup(mesh),
    ...[physicsGroup(prim), bimGroup(prim)].filter(Boolean),
  );
}

/** Snapshot the live scene (simulated poses, edited materials) as usd_parser-shaped JSON. */
export function collectLiveStage() {
  const src = appState.stageData;
  const stage = structuredClone({ ...src, prims: [], materials: src.materials || {} });
  const euler = new THREE.Euler();

  appState.scenePrims.forEach((mesh) => {
    const prim = structuredClone(mesh.userData.prim);
    prim.position = mesh.position.toArray();
    euler.setFromQuaternion(mesh.quaternion, "XYZ"); // == USD rotateZYX angles
    prim.rotation = [euler.x, euler.y, euler.z].map(THREE.MathUtils.radToDeg);

    if (mesh.userData.edited) {
      const m = mesh.userData.base;
      // Unique per prim: derived from the full prim path, so same-named prims never collide.
      const matPath = `${prim.materialPath || "/World/Looks/Studio"}_${prim.path.slice(1).replace(/\//g, "_")}`;
      stage.materials[matPath] = {
        path: matPath,
        name: matPath.split("/").pop(),
        diffuseColor: m.color.toArray(),
        emissiveColor: m.emissive.clone().multiplyScalar(m.emissiveIntensity).toArray(),
        roughness: m.roughness,
        metallic: m.metalness,
        opacity: m.opacity,
        ior: src.materials?.[prim.materialPath]?.ior ?? 1.5,
      };
      prim.materialPath = matPath;
    }
    stage.prims.push(prim);
  });
  return stage;
}

export function exportUsda() {
  if (!appState.stageData) {
    toast("Load a stage before exporting.");
    return;
  }
  const usda = serializeStageToUsda(collectLiveStage());
  const blob = new Blob([usda], { type: "text/plain;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `${(appState.stageData.filename || "scene").replace(/\.usd[acz]?$/, "")}_edited.usda` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Exported ${appState.scenePrims.size} prims to ${a.download}`);
}

export { restoreMaterial };
