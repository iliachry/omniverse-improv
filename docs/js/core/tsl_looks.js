/**
 * TSL (Three.js Shading Language) look library for the live shader editor.
 *
 * Each look is a node graph layered on the prim's USD PBR values. The graph's inputs
 * are `uniform()` nodes, so moving a slider only writes `uniform.value`: no shader
 * recompile. The same graph compiles to WGSL (WebGPU) or GLSL (WebGL2 fallback).
 *
 * Looks are a preview layer: "Export .usda" writes the underlying UsdPreviewSurface
 * values, because UsdPreviewSurface has no node-graph equivalent for these effects.
 */

import * as THREE from "three";

const {
  uniform, mix, pow, dot, abs, fract, max, sin, smoothstep, saturate,
  normalView, positionViewDirection, positionWorld, time, float,
} = THREE.TSL;

export const LOOKS = {
  pbr: { label: "USD PBR", params: [] },
  rim: { label: "Fresnel rim", params: [["power", "Rim power", 0.5, 8, 2.5], ["strength", "Glow", 0, 4, 1.5]] },
  grid: { label: "Blueprint grid", params: [["scale", "Cell (cm)", 5, 200, 40], ["strength", "Line glow", 0, 4, 1.0]] },
  pulse: { label: "Emissive pulse", params: [["speed", "Speed", 0.2, 8, 2.0], ["strength", "Glow", 0, 4, 1.5]] },
  ramp: { label: "Height ramp", params: [["low", "Low (cm)", -500, 500, 0], ["high", "High (cm)", 0, 2000, 400]] },
};

/**
 * Build a node material for `look` on top of the editable PBR `base` material.
 * Returns { material, uniforms } where uniforms[name].value is live-editable.
 */
export function createLookMaterial(base, look, tint = "#38bdf8") {
  const material = new THREE.MeshPhysicalNodeMaterial();
  material.color.copy(base.color);
  material.roughness = base.roughness;
  material.metalness = base.metalness;
  material.transparent = base.transparent;
  material.opacity = base.opacity;
  material.emissive.copy(base.emissive);

  const uniforms = { tint: uniform(new THREE.Color(tint)) };
  for (const [name, , , , value] of LOOKS[look].params) uniforms[name] = uniform(value);
  const baseColor = uniform(base.color);

  if (look === "rim") {
    const facing = saturate(dot(normalView, positionViewDirection));
    const fresnel = pow(float(1).sub(facing), uniforms.power);
    material.emissiveNode = uniforms.tint.mul(fresnel).mul(uniforms.strength);
  } else if (look === "grid") {
    const cell = positionWorld.xz.div(uniforms.scale);
    const dist = abs(fract(cell).sub(0.5));
    const line = smoothstep(0.46, 0.5, max(dist.x, dist.y)); // 1 on cell borders, 0 inside
    material.colorNode = mix(baseColor, uniforms.tint, line);
    material.emissiveNode = uniforms.tint.mul(line).mul(uniforms.strength);
  } else if (look === "pulse") {
    const wave = sin(time.mul(uniforms.speed)).mul(0.5).add(0.5);
    material.emissiveNode = uniforms.tint.mul(wave).mul(uniforms.strength);
  } else if (look === "ramp") {
    const t = smoothstep(uniforms.low, uniforms.high, positionWorld.y);
    material.colorNode = mix(baseColor, uniforms.tint, t);
  }
  return { material, uniforms };
}
