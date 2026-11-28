/**
 * Rigid-body simulation on Rapier 0.21 (WASM), loaded on the first Simulate.
 *
 * - Bodies come from UsdPhysics: RigidBodyAPI -> dynamic, CollisionAPI only -> fixed.
 * - The world runs in metres (stage units x metersPerUnit) so Rapier's tolerances
 *   apply at their intended scale; meshes are synced back in stage units.
 * - Fixed 1/60 s step per rendered frame: the same stage + preset + step count gives
 *   the same poses (Rapier is deterministic on one platform), which the Playwright
 *   walkthrough asserts.
 */

import { appState } from "../state.js";

export const CONTACT_PRESETS = {
  default: { friction: 0.6, restitution: 0.1 },
  rubber: { friction: 0.9, restitution: 0.8 },
  ice: { friction: 0.02, restitution: 0.05 },
  steel: { friction: 0.4, restitution: 0.3 },
};

let rapierPromise = null;
function loadRapier() {
  rapierPromise ??= import("rapier").then(async (m) => {
    const RAPIER = m.default ?? m;
    await RAPIER.init();
    return RAPIER;
  });
  return rapierPromise;
}

function colliderFor(RAPIER, prim, S) {
  const g = prim.geomProps || {};
  const s = prim.scale || [1, 1, 1];
  const axisRot = (axis) => {
    // Rapier cylinders/capsules are Y-aligned; rotate the collider for X/Z axes.
    const h = Math.SQRT1_2;
    if (axis === "X") return { x: 0, y: 0, z: -h, w: h };
    if (axis === "Z") return { x: h, y: 0, z: 0, w: h };
    return null;
  };
  let desc = null;
  switch (prim.type) {
    case "Cube": {
      const half = ((g.size ?? 2) / 2) * S;
      desc = RAPIER.ColliderDesc.cuboid(half * s[0], half * s[1], half * s[2]);
      break;
    }
    case "Sphere":
      desc = RAPIER.ColliderDesc.ball((g.radius ?? 1) * S * s[0]);
      break;
    case "Cylinder":
    case "Capsule": {
      // Height runs along the USD axis; radius uses the first perpendicular axis (as the mesh does).
      const ax = { X: 0, Y: 1, Z: 2 }[g.axis || "Y"];
      const perp = ax === 0 ? 1 : 0;
      const half = ((g.height ?? (prim.type === "Cylinder" ? 2 : 1)) / 2) * S * s[ax];
      const r = (g.radius ?? (prim.type === "Cylinder" ? 1 : 0.5)) * S * s[perp];
      desc = prim.type === "Cylinder" ? RAPIER.ColliderDesc.cylinder(half, r) : RAPIER.ColliderDesc.capsule(half, r);
      break;
    }
    case "Plane": {
      const thick = 0.05;
      desc = RAPIER.ColliderDesc.cuboid(((g.width ?? 2) / 2) * S * s[0], thick, ((g.length ?? 2) / 2) * S * s[2]);
      desc.setTranslation(0, -thick, 0); // top face at the plane
      break;
    }
    case "Mesh": {
      const pts = new Float32Array((g.points || []).flatMap((p) => [p[0] * S * s[0], p[1] * S * s[1], p[2] * S * s[2]]));
      desc = RAPIER.ColliderDesc.convexHull(pts);
      break;
    }
    default:
      return null;
  }
  const rot = axisRot(g.axis);
  if (desc && rot && (prim.type === "Cylinder" || prim.type === "Capsule")) desc.setRotation(rot);
  return desc;
}

export async function initPhysics() {
  const data = appState.stageData;
  if (!data) return;
  const RAPIER = await loadRapier();
  disposePhysics();

  const S = data.metadata?.metersPerUnit || 0.01;
  const world = new RAPIER.World({ x: 0, y: -appState.gravityMagnitude, z: 0 });
  world.timestep = 1 / 60;
  const preset = CONTACT_PRESETS[appState.physicsPreset] || CONTACT_PRESETS.default;
  const bodies = new Map();

  (data.prims || []).forEach((prim) => {
    const mesh = appState.scenePrims.get(prim.path);
    const phys = prim.physics || {};
    if (!mesh || (!phys.isRigidBody && !phys.isCollisionEnabled)) return;
    const desc = colliderFor(RAPIER, prim, S);
    if (!desc) return;

    const bodyDesc = phys.isRigidBody ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed();
    bodyDesc.setTranslation(mesh.position.x * S, mesh.position.y * S, mesh.position.z * S);
    const q = mesh.quaternion;
    bodyDesc.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    if (phys.isRigidBody) bodyDesc.setCanSleep(true).setCcdEnabled(true);
    const body = world.createRigidBody(bodyDesc);

    desc.setFriction(preset.friction).setRestitution(preset.restitution);
    if (phys.isRigidBody) desc.setMass(phys.mass > 0 ? phys.mass : 1.0);
    world.createCollider(desc, body);
    bodies.set(prim.path, body);
  });

  appState.physics = { RAPIER, world, bodies, S };
  appState.physicsSteps = 0;
}

export function stepPhysics() {
  const p = appState.physics;
  if (!appState.isSimulating || !p) return;
  p.world.step();
  appState.physicsSteps++;
  p.bodies.forEach((body, path) => {
    if (!body.isDynamic()) return;
    const mesh = appState.scenePrims.get(path);
    const t = body.translation();
    const r = body.rotation();
    mesh.position.set(t.x / p.S, t.y / p.S, t.z / p.S);
    mesh.quaternion.set(r.x, r.y, r.z, r.w);
  });
  appState.highlightBox?.update();
}

export function disposePhysics() {
  appState.isSimulating = false;
  updatePlayButton();
  appState.physics?.world.free();
  appState.physics = null;
}

export function resetPhysics() {
  disposePhysics();
  appState.initialTransforms.forEach((t, path) => {
    const mesh = appState.scenePrims.get(path);
    if (mesh) { mesh.position.copy(t.pos); mesh.quaternion.copy(t.quat); }
  });
  appState.highlightBox?.update();
}

export async function togglePhysics(force) {
  const play = typeof force === "boolean" ? force : !appState.isSimulating;
  if (play && !appState.physics) await initPhysics();
  appState.isSimulating = play && Boolean(appState.physics);
  updatePlayButton();
}

/** Kick the first dynamic body: a 4 m/s horizontal velocity change (impulse = m * dv). */
export async function nudgeTrigger() {
  if (!appState.physics) await initPhysics();
  if (!appState.physics) return;
  for (const body of appState.physics.bodies.values()) {
    if (!body.isDynamic()) continue;
    const m = body.mass();
    body.applyImpulse({ x: 0, y: 0, z: -4 * m }, true);
    break;
  }
  await togglePhysics(true);
}

/** Change gravity (m/s^2) live. */
export function setGravity(g) {
  appState.gravityMagnitude = g;
  if (appState.physics) appState.physics.world.gravity = { x: 0, y: -g, z: 0 };
}

/** Switch contact material on every collider live. */
export function setContactPreset(name) {
  appState.physicsPreset = name;
  const p = appState.physics;
  if (!p) return;
  const preset = CONTACT_PRESETS[name] || CONTACT_PRESETS.default;
  p.world.forEachCollider((c) => { c.setFriction(preset.friction); c.setRestitution(preset.restitution); });
}

function updatePlayButton() {
  const btn = document.getElementById("btn-play-physics");
  if (!btn) return;
  btn.setAttribute("aria-pressed", String(appState.isSimulating));
  btn.textContent = appState.isSimulating ? "Pause" : "Simulate";
}
