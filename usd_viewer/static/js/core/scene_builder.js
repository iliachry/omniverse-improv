/**
 * Three.js r187 scene builder on WebGPURenderer (falls back to WebGL2 automatically;
 * `?renderer=webgl` forces the WebGL2 backend).
 *
 * Every mesh keeps `userData.prim` (the parsed USD prim) and `userData.base` (its
 * editable PBR material). Display-only materials (wireframe, normals, X-ray, clash,
 * 4D ghost) are swapped onto `mesh.material`; `restoreMaterial` puts `base` back,
 * so edits made in the inspector are never lost to a display mode.
 */

import * as THREE from "three";
import { appState } from "../state.js";

export async function initThree() {
  const container = document.getElementById("viewport");
  const canvas = document.getElementById("viewport-canvas");
  if (!container || !canvas) throw new Error("Viewport markup missing (#viewport / #viewport-canvas)");

  appState.scene = new THREE.Scene();
  appState.scene.background = new THREE.Color(0x0b1220);

  appState.camera = new THREE.PerspectiveCamera(45, 1, 1, 50000);
  appState.camera.position.set(600, 500, 800);

  const forceWebGL = new URLSearchParams(window.location.search).get("renderer") === "webgl";
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL, powerPreference: "high-performance" });
  await renderer.init();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap was removed from WebGPURenderer in r187
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  appState.renderer = renderer;
  appState.rendererBackend = renderer.backend?.isWebGPUBackend ? "WebGPU" : "WebGL2";

  appState.controls = new THREE.OrbitControls(appState.camera, canvas);
  appState.controls.enableDamping = true;
  appState.controls.dampingFactor = 0.08;
  appState.controls.screenSpacePanning = true;
  appState.controls.maxPolarAngle = Math.PI / 2 + 0.05;

  appState.gridHelper = new THREE.GridHelper(4000, 80, 0x38bdf8, 0x1e293b);
  appState.gridHelper.position.y = -0.1;
  appState.scene.add(appState.gridHelper);

  const resize = () => {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    appState.camera.aspect = w / h;
    appState.camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  new ResizeObserver(resize).observe(container);
  resize();
}

function disposeMesh(mesh) {
  mesh.geometry?.dispose();
  restoreMaterial(mesh);
  mesh.userData.look?.dispose?.();
  mesh.userData.base?.dispose?.();
}

export function buildScene(data) {
  const { scene } = appState;
  appState.scenePrims.forEach((mesh) => { scene.remove(mesh); disposeMesh(mesh); });
  appState.scenePrims.clear();
  appState.initialTransforms.clear();

  scene.children.filter((o) => o.isLight).forEach((l) => scene.remove(l));
  scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9));

  const sun = new THREE.DirectionalLight(0xfffaed, 2.2);
  sun.position.set(800, 1400, 600);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { near: 10, far: 6000, left: -1600, right: 1600, top: 1600, bottom: -1600 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 1.5; // stage units (cm): removes acne on large flat slabs
  scene.add(sun);
  appState.dirSunLight = sun;

  (data.prims || []).forEach((prim) => {
    const mesh = createMeshForPrim(prim, data.materials || {});
    appState.scenePrims.set(prim.path, mesh);
    appState.initialTransforms.set(prim.path, { pos: mesh.position.clone(), quat: mesh.quaternion.clone() });
    scene.add(mesh);
  });

  applyShadingMode(appState.currentShadingMode);
  frameScene();
}

export function createMaterial(matData) {
  const m = matData || {};
  const d = m.diffuseColor || [0.58, 0.64, 0.72];
  const params = {
    color: new THREE.Color(d[0], d[1], d[2]),
    roughness: m.roughness ?? 0.5,
    metalness: m.metallic ?? 0.0,
  };
  const e = m.emissiveColor;
  if (e && (e[0] > 0 || e[1] > 0 || e[2] > 0)) {
    params.emissive = new THREE.Color(e[0], e[1], e[2]);
    params.emissiveIntensity = 1.0;
  }
  if (m.opacity !== undefined && m.opacity < 0.99) {
    params.transparent = true;
    params.opacity = m.opacity;
    params.depthWrite = false;
  }
  return new THREE.MeshPhysicalMaterial(params);
}

/** Orient a Y-aligned Three.js geometry to the USD `axis` token. */
function orientToAxis(geometry, axis) {
  if (axis === "X") geometry.rotateZ(-Math.PI / 2);
  else if (axis === "Z") geometry.rotateX(Math.PI / 2);
}

function meshGeometry(prim) {
  const g = prim.geomProps || {};
  const pts = g.points || [];
  const positions = new Float32Array(pts.flat());
  const index = [];
  let cursor = 0;
  (g.counts || []).forEach((n) => {
    for (let k = 1; k < n - 1; k++) index.push(g.indices[cursor], g.indices[cursor + k], g.indices[cursor + k + 1]);
    cursor += n;
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

export function createMeshForPrim(prim, materials) {
  const g = prim.geomProps || {};
  const s = prim.scale || [1, 1, 1];
  let geometry;

  switch (prim.type) {
    case "Cube": {
      const size = g.size ?? 2.0;
      geometry = new THREE.BoxGeometry(size, size, size);
      break;
    }
    case "Sphere":
      geometry = new THREE.SphereGeometry(g.radius ?? 1.0, 32, 24);
      break;
    case "Cylinder":
      geometry = new THREE.CylinderGeometry(g.radius ?? 1.0, g.radius ?? 1.0, g.height ?? 2.0, 32);
      orientToAxis(geometry, g.axis);
      break;
    case "Capsule":
      // USD capsule height excludes the caps, exactly like THREE.CapsuleGeometry's length.
      geometry = new THREE.CapsuleGeometry(g.radius ?? 0.5, g.height ?? 1.0, 8, 24);
      orientToAxis(geometry, g.axis);
      break;
    case "Plane":
      geometry = new THREE.PlaneGeometry(g.width ?? 2.0, g.length ?? 2.0);
      if ((g.axis || "Y") === "Y") geometry.rotateX(-Math.PI / 2);
      else if (g.axis === "X") geometry.rotateY(Math.PI / 2);
      break;
    case "Mesh":
      geometry = meshGeometry(prim);
      break;
    default:
      geometry = new THREE.BoxGeometry(1, 1, 1);
  }
  geometry.scale(s[0], s[1], s[2]); // world scale is baked; mesh.scale stays 1

  const base = createMaterial(materials[prim.materialPath]);
  const mesh = new THREE.Mesh(geometry, base);
  mesh.name = prim.name;
  mesh.userData = { prim, path: prim.path, base, edited: false };

  const p = prim.position || [0, 0, 0];
  const r = prim.rotation || [0, 0, 0];
  mesh.position.set(p[0], p[1], p[2]);
  // usd_parser angles (Gf.Rotation.Decompose X,Y,Z) == three.js Euler order "XYZ" == USD rotateZYX.
  mesh.rotation.set(THREE.MathUtils.degToRad(r[0]), THREE.MathUtils.degToRad(r[1]), THREE.MathUtils.degToRad(r[2]), "XYZ");
  mesh.castShadow = prim.type !== "Plane";
  mesh.receiveShadow = true;
  return mesh;
}

const displayMaterials = {
  wireframe: () => new THREE.MeshBasicMaterial({ color: 0x7dd3fc, wireframe: true }),
  normal: () => new THREE.MeshNormalMaterial(),
};

export function restoreMaterial(mesh) {
  const keep = mesh.userData.look || mesh.userData.base;
  if (mesh.material !== keep) {
    // Display-only materials are throwaway; the base and the TSL look are owned by userData.
    if (mesh.material !== mesh.userData.base && mesh.material !== mesh.userData.look) mesh.material.dispose?.();
    mesh.material = keep;
  }
}

/** Swap in a display-only material, disposing the previous throwaway one. */
export function setDisplayMaterial(mesh, material) {
  if (mesh.material !== mesh.userData.base && mesh.material !== mesh.userData.look) mesh.material.dispose?.();
  mesh.material = material;
}

/** Put the mesh back to its current shading-mode material (base/look, wireframe or normals). */
export function applyDisplay(mesh) {
  restoreMaterial(mesh);
  const make = displayMaterials[appState.currentShadingMode];
  if (make) mesh.material = make();
}

export function applyShadingMode(mode) {
  appState.currentShadingMode = mode;
  appState.scenePrims.forEach(applyDisplay);
}

export function frameScene() {
  if (appState.scenePrims.size === 0) return;
  const box = new THREE.Box3();
  appState.scenePrims.forEach((mesh) => { if (mesh.visible && mesh.userData.prim.type !== "Plane") box.expandByObject(mesh); });
  if (box.isEmpty()) appState.scenePrims.forEach((mesh) => box.expandByObject(mesh));
  if (box.isEmpty()) return;

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const fov = THREE.MathUtils.degToRad(appState.camera.fov);
  const dist = Math.max(200, (Math.max(size.x, size.y, size.z) / 2 / Math.tan(fov / 2)) * 1.4);
  appState.camera.position.set(center.x + dist * 0.7, center.y + dist * 0.5, center.z + dist * 0.7);
  appState.controls.target.copy(center);
  appState.controls.update();
}
