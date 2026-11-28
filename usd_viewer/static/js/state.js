/**
 * Centralized application state shared by every Studio module.
 */

export const appState = {
  // USD stage data (usd_parser.py JSON) and the scene built from it
  stageData: null,
  currentStagePath: "",
  scene: null,
  camera: null,
  renderer: null,
  rendererBackend: "",
  controls: null,
  scenePrims: new Map(), // prim path -> THREE.Mesh
  initialTransforms: new Map(), // prim path -> { pos, quat }
  selectedPrimPath: null,
  highlightBox: null,
  gridHelper: null,
  dirSunLight: null,
  currentShadingMode: "pbr",

  // FPS readout
  frameCount: 0,
  lastFpsTime: performance.now(),

  // Physics (Rapier, loaded on first use)
  physics: null, // { RAPIER, world, bodies: Map<path, RigidBody>, scale }
  isSimulating: false,
  gravityMagnitude: 9.81,
  physicsPreset: "default",
  physicsSteps: 0,

  // Synthetic data viewer
  sdgData: null,
  currentSdgFrameIdx: 0,

  // BIM filters
  activeStoreyFilter: "ALL",
  activeDiscipline: "ALL",
  isXRayMode: false,
  solarHour: 12.0,

  // Cesium globe (loaded on first use)
  cesiumViewer: null,
  isCesiumMode: false,
  cesiumFacilityEntities: [],

  // Clash detection
  isClashMode: false,
  activeClashes: [],
  activeClashFilter: "ALL",
  selectedClashId: null,
  clashWireframeBox: null,

  // 4D phasing
  is4DMode: false,
  current4DMonth: 0,
  is4DPlaying: false,
  play4DSpeed: 2,
  is4DGhostUnbuilt: false,
  play4DInterval: null,
};

if (typeof window !== "undefined") {
  window.appState = appState; // exposed for debugging and the Playwright walkthrough
}
