/**
 * Lossless(-for-what-the-parser-reads) USDA writer.
 *
 * Pure ES module: no DOM, no Three.js, so it runs in the browser and under Node
 * (tests/test_usd_roundtrip.py drives it through `node`). Input is the stage JSON
 * produced by usd_viewer/usd_parser.py; output is a .usda layer that the same
 * parser reads back to the same prims, materials, physics, BIM and Cesium data.
 *
 * Known limits: JSON has one number type, so a whole-number double BIM pset (25.0) is
 * written back as `int`; and gprims nested under other gprims are not supported (each
 * gprim gets world-space ops). No generator in this repo produces either case.
 *
 * Transforms: the parser reports world-space translate / rotation (degrees, the
 * angles of Gf.Rotation.Decompose(X, Y, Z) == USD rotateZYX == three.js Euler "XYZ")
 * / scale per gprim. Ancestors are written without ops,
 * so each gprim's ops reproduce its world matrix exactly.
 */

const GPRIM_TYPES = new Set(["Cube", "Sphere", "Cylinder", "Capsule", "Plane", "Mesh"]);
const GROUP_TYPES = new Set(["Xform", "Scope"]);
const DECIMALS = 6;

export function fmt(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`non-finite value in stage: ${v}`);
  const r = Math.round(n * 10 ** DECIMALS) / 10 ** DECIMALS;
  return Object.is(r, -0) || r === 0 ? "0" : String(r);
}

const vec = (a) => `(${a.map(fmt).join(", ")})`;
const str = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const leaf = (path) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";

function collectTypes(node, out) {
  if (!node) return out;
  out.set(node.path, { type: node.type, order: out.size });
  (node.children || []).forEach((c) => collectTypes(c, out));
  return out;
}

function typedValue(v) {
  if (typeof v === "boolean") return ["bool", v ? "1" : "0"];
  if (typeof v === "number") return Number.isInteger(v) ? ["int", String(v)] : ["double", fmt(v)];
  return ["string", str(v)];
}

function xformLines(position, rotation, scale) {
  const lines = [];
  const order = [];
  if (position) { lines.push(`double3 xformOp:translate = ${vec(position)}`); order.push('"xformOp:translate"'); }
  // Parser angles come from Gf.Rotation.Decompose(X, Y, Z), which equals USD rotateZYX
  // and three.js Euler order "XYZ" (verified numerically in tests/test_usd_roundtrip.py).
  if (rotation) { lines.push(`double3 xformOp:rotateZYX = ${vec(rotation)}`); order.push('"xformOp:rotateZYX"'); }
  if (scale) { lines.push(`double3 xformOp:scale = ${vec(scale)}`); order.push('"xformOp:scale"'); }
  if (order.length) lines.push(`uniform token[] xformOpOrder = [${order.join(", ")}]`);
  return lines;
}

function geomLines(prim) {
  const g = prim.geomProps || {};
  const L = [];
  const num = (k, t = "double") => g[k] !== undefined && L.push(`${t} ${k} = ${fmt(g[k])}`);
  switch (prim.type) {
    case "Cube": num("size"); break;
    case "Sphere": num("radius"); break;
    case "Cylinder":
    case "Capsule": num("radius"); num("height"); if (g.axis) L.push(`uniform token axis = ${str(g.axis)}`); break;
    case "Plane": num("width"); num("length"); if (g.axis) L.push(`uniform token axis = ${str(g.axis)}`); break;
    case "Mesh":
      L.push(`point3f[] points = [${(g.points || []).map(vec).join(", ")}]`);
      L.push(`int[] faceVertexIndices = [${(g.indices || []).join(", ")}]`);
      L.push(`int[] faceVertexCounts = [${(g.counts || []).join(", ")}]`);
      break;
  }
  return L;
}

function gprimSpec(prim) {
  const api = [];
  const body = [];
  const phys = prim.physics || {};
  if (prim.materialPath) {
    api.push('"MaterialBindingAPI"');
    body.push(`rel material:binding = <${prim.materialPath}>`);
  }
  if (phys.isRigidBody) { api.push('"PhysicsRigidBodyAPI"'); body.push("bool physics:rigidBodyEnabled = 1"); }
  if (phys.isCollisionEnabled) { api.push('"PhysicsCollisionAPI"'); body.push("bool physics:collisionEnabled = 1"); }
  if (phys.mass != null || phys.density != null) {
    api.push('"PhysicsMassAPI"');
    if (phys.mass != null) body.push(`float physics:mass = ${fmt(phys.mass)}`);
    if (phys.density != null) body.push(`float physics:density = ${fmt(phys.density)}`);
  }
  if (phys.approximation && phys.approximation !== "none") {
    api.push('"PhysicsMeshCollisionAPI"');
    body.push(`uniform token physics:approximation = ${str(phys.approximation)}`);
  }
  body.push(...geomLines(prim));
  body.push(...xformLines(prim.position || [0, 0, 0], prim.rotation || [0, 0, 0], prim.scale || [1, 1, 1]));

  const bim = prim.bim;
  if (bim) {
    body.push(`custom string bim:ifcClass = ${str(bim.ifcClass || "")}`);
    body.push(`custom string bim:discipline = ${str(bim.discipline || "")}`);
    body.push(`custom string bim:storey = ${str(bim.storey || "")}`);
    if (bim.phase != null) body.push(`custom string bim:phase = ${str(bim.phase)}`);
    if (bim.constructionMonth != null) body.push(`custom int bim:constructionMonth = ${bim.constructionMonth}`);
    Object.keys(bim.psets || {}).sort().forEach((k) => {
      const [t, v] = typedValue(bim.psets[k]);
      body.push(`custom ${t} ${("bim:pset:" + k)} = ${v}`);
    });
  }
  const a = prim.cesiumAnchor;
  if (a) {
    body.push(`custom double cesium:anchor:latitude = ${fmt(a.latitude)}`);
    body.push(`custom double cesium:anchor:longitude = ${fmt(a.longitude)}`);
    body.push(`custom double cesium:anchor:height = ${fmt(a.height)}`);
  }
  return { type: prim.type, meta: api.length ? [`prepend apiSchemas = [${api.join(", ")}]`] : [], body };
}

function materialSpec(path, m) {
  const sh = `${path}/PreviewSurface`;
  return {
    type: "Material",
    meta: [],
    body: [`token outputs:surface.connect = <${sh}.outputs:surface>`],
    children: [{
      name: "PreviewSurface",
      spec: {
        type: "Shader",
        meta: [],
        body: [
          'uniform token info:id = "UsdPreviewSurface"',
          `color3f inputs:diffuseColor = ${vec(m.diffuseColor || [0.7, 0.7, 0.7])}`,
          `color3f inputs:emissiveColor = ${vec(m.emissiveColor || [0, 0, 0])}`,
          `float inputs:roughness = ${fmt(m.roughness ?? 0.5)}`,
          `float inputs:metallic = ${fmt(m.metallic ?? 0)}`,
          `float inputs:opacity = ${fmt(m.opacity ?? 1)}`,
          `float inputs:ior = ${fmt(m.ior ?? 1.5)}`,
          "token outputs:surface",
        ],
      },
    }],
  };
}

function lightSpec(l) {
  const body = [
    `color3f inputs:color = ${vec(l.color || [1, 1, 1])}`,
    `float inputs:intensity = ${fmt(l.intensity ?? 1000)}`,
  ];
  if (l.type === "SphereLight" && l.radius != null) body.push(`float inputs:radius = ${fmt(l.radius)}`);
  body.push(...xformLines(l.position || null, l.rotation || null, null));
  return { type: l.type, meta: [], body };
}

function cameraSpec(c) {
  return {
    type: "Camera",
    meta: [],
    body: [`float focalLength = ${fmt(c.focalLength ?? 50)}`, ...xformLines(c.position, c.rotation, null)],
  };
}

/**
 * @param {object} stage  Stage JSON (usd_parser.parse_usd_stage output, optionally with live edits).
 * @returns {string} USDA text.
 */
export function serializeStageToUsda(stage) {
  const meta = stage.metadata || {};
  const types = collectTypes(stage.hierarchy, new Map());
  const specs = new Map(); // path -> spec

  Object.entries(stage.materials || {}).forEach(([p, m]) => specs.set(p, materialSpec(p, m)));
  (stage.prims || []).forEach((p) => { if (GPRIM_TYPES.has(p.type)) specs.set(p.path, gprimSpec(p)); });
  (stage.lights || []).forEach((l) => specs.set(l.path, lightSpec(l)));
  (stage.cameras || []).forEach((c) => specs.set(c.path, cameraSpec(c)));
  if (stage.cesium) {
    const g = stage.cesium;
    specs.set("/World/CesiumGeoreference", {
      type: "CesiumGeoreference",
      meta: [],
      body: [
        `custom double cesium:latitude = ${fmt(g.latitude)}`,
        `custom double cesium:longitude = ${fmt(g.longitude)}`,
        `custom double cesium:height = ${fmt(g.height)}`,
        `custom string cesium:georeferenceBinding = ${str(g.binding || "WGS84")}`,
      ],
    });
  }

  // Build the tree, adding op-less group ancestors for every authored path.
  const children = new Map([["/", new Set()]]);
  const ensure = (path) => {
    if (children.has(path)) return;
    children.set(path, new Set());
    const parent = parentOf(path);
    ensure(parent);
    children.get(parent).add(path);
  };
  [...specs.keys()].forEach(ensure);

  // Keep the source stage's prim order (hierarchy DFS); unknown paths follow in insertion order.
  const rank = (p) => (types.has(p) ? types.get(p).order : Number.MAX_SAFE_INTEGER);
  const ordered = (set) => [...set].map((p, i) => [p, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
  const roots = ordered(children.get("/"));
  const defaultPrim = roots.includes("/World") ? "World" : roots.length ? leaf(roots[0]) : null;

  const out = ["#usda 1.0", "("];
  if (defaultPrim) out.push(`    defaultPrim = ${str(defaultPrim)}`);
  out.push(`    metersPerUnit = ${fmt(meta.metersPerUnit ?? 0.01)}`);
  out.push(`    upAxis = ${str(meta.upAxis || "Y")}`);
  out.push(")", "");

  const emit = (path, depth) => {
    const pad = "    ".repeat(depth);
    let spec = specs.get(path);
    if (!spec) {
      const t = types.get(path)?.type;
      spec = { type: GROUP_TYPES.has(t) ? t : "Xform", meta: [], body: [] };
    }
    out.push(`${pad}def ${spec.type} ${str(leaf(path))}${spec.meta.length ? " (" : ""}`);
    if (spec.meta.length) {
      spec.meta.forEach((m) => out.push(`${pad}    ${m}`));
      out.push(`${pad})`);
    }
    out.push(`${pad}{`);
    spec.body.forEach((line) => out.push(`${pad}    ${line}`));
    (spec.children || []).forEach((c) => {
      const cp = `${path}/${c.name}`;
      specs.set(cp, c.spec);
      children.get(path)?.add(cp) ?? children.set(path, new Set([cp]));
    });
    ordered(children.get(path) || []).forEach((c) => emit(c, depth + 1));
    out.push(`${pad}}`);
  };
  roots.forEach((r) => { emit(r, 0); out.push(""); });
  return out.join("\n");
}
