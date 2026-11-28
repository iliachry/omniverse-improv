/**
 * CesiumJS globe view of georeferenced BIM stages. CesiumJS (~4 MB) is fetched from
 * the CDN only when the user presses "Globe", so the Studio's first paint never waits
 * on it. Imagery is keyless OpenStreetMap.
 */

import { appState } from "../state.js";
import { selectPrim } from "../core/inspector.js";
import { applyBimFilters } from "../bim/bim_manager.js";
import { toast } from "../core/ui.js";

const CESIUM_VERSION = "1.115.0";
const CESIUM_BASE = `https://cdnjs.cloudflare.com/ajax/libs/cesium/${CESIUM_VERSION}/`;
let cesiumPromise = null;

function loadCesium() {
  cesiumPromise ??= new Promise((resolve, reject) => {
    window.CESIUM_BASE_URL = CESIUM_BASE;
    const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${CESIUM_BASE}Widgets/widgets.css` });
    const js = Object.assign(document.createElement("script"), { src: `${CESIUM_BASE}Cesium.js` });
    js.onload = () => resolve(window.Cesium);
    js.onerror = () => { cesiumPromise = null; reject(new Error("CesiumJS failed to load")); };
    document.head.append(css, js);
  });
  return cesiumPromise;
}

function initViewer(Cesium) {
  if (appState.cesiumViewer) return;
  Cesium.Ion.defaultAccessToken = "";
  appState.cesiumViewer = new Cesium.Viewer("cesium-container", {
    baseLayer: new Cesium.ImageryLayer(new Cesium.OpenStreetMapImageryProvider({ url: "https://tile.openstreetmap.org/" })),
    baseLayerPicker: false, geocoder: false, homeButton: false, timeline: false, animation: false,
    navigationHelpButton: false, sceneModePicker: false, infoBox: false,
  });
  appState.cesiumViewer.screenSpaceEventHandler.setInputAction((move) => {
    const picked = appState.cesiumViewer.scene.pick(move.position);
    if (picked?.id?._bimPath) selectPrim(picked.id._bimPath);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
}

function populate(Cesium) {
  const v = appState.cesiumViewer;
  const data = appState.stageData;
  appState.cesiumFacilityEntities.forEach((e) => v.entities.remove(e));
  appState.cesiumFacilityEntities = [];
  const { latitude: lat, longitude: lon, height: alt } = data.cesium;
  const mpu = data.metadata?.metersPerUnit || 0.01;
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat, alt));

  data.prims.forEach((prim) => {
    if (prim.type === "Plane" || !prim.bim) return;
    const [px, py, pz] = prim.position.map((c) => c * mpu);
    // USD is Y-up (x east, y up, z south-ish); ENU wants (east, north, up).
    const world = Cesium.Matrix4.multiplyByPoint(enu, new Cesium.Cartesian3(px, -pz, py), new Cesium.Cartesian3());
    const orientation = Cesium.Transforms.headingPitchRollQuaternion(world, new Cesium.HeadingPitchRoll(0, 0, 0));
    const g = prim.geomProps || {};
    const s = prim.scale || [1, 1, 1];
    const mat = data.materials?.[prim.materialPath];
    const color = mat ? new Cesium.Color(...mat.diffuseColor, mat.opacity ?? 1) : Cesium.Color.LIGHTGRAY;
    const shape = prim.type === "Cylinder"
      ? { cylinder: { length: (g.height ?? 2) * mpu * s[1], topRadius: (g.radius ?? 1) * mpu * s[0], bottomRadius: (g.radius ?? 1) * mpu * s[0], material: color } }
      : { box: { dimensions: new Cesium.Cartesian3((g.size ?? 2) * mpu * s[0], (g.size ?? 2) * mpu * s[2], (g.size ?? 2) * mpu * s[1]), material: color } };
    const ent = v.entities.add({ name: prim.name, position: world, orientation, ...shape });
    ent._bimPath = prim.path;
    ent._prim = prim;
    appState.cesiumFacilityEntities.push(ent);
  });
}

export async function switchViewMode(mode) {
  const toGlobe = mode === "cesium";
  const btn = document.getElementById("btn-mode-cesium");
  if (toGlobe) {
    if (!appState.stageData?.cesium) return;
    try {
      btn.textContent = "Loading…";
      const Cesium = await loadCesium();
      initViewer(Cesium);
      populate(Cesium);
      const { latitude, longitude, height } = appState.stageData.cesium;
      appState.cesiumViewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(longitude + 0.0004, latitude - 0.0006, height + 32),
        orientation: { heading: Cesium.Math.toRadians(-28), pitch: Cesium.Math.toRadians(-22), roll: 0 },
        duration: 2,
      });
    } catch (err) {
      console.warn(err);
      toast("CesiumJS could not be loaded (offline?).");
      btn.textContent = "Globe";
      return;
    }
  }
  appState.isCesiumMode = toGlobe;
  btn.textContent = "Globe";
  btn.setAttribute("aria-pressed", String(toGlobe));
  document.getElementById("viewport-canvas").hidden = toGlobe;
  document.getElementById("cesium-container").hidden = !toGlobe;
  applyBimFilters();
}
