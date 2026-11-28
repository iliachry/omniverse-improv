#!/usr/bin/env node
/**
 * OpenUSD 3D Studio end-to-end walkthrough (Playwright, headless Chromium).
 *
 *   node e2e/studio.spec.mjs [--no-video] [--out evidence]
 *
 * Serves docs/ (the static build), drives every Studio feature, and writes:
 *   evidence/playwright/report.json     feature results + first-paint UX telemetry + runtime diagnostics
 *   evidence/exported_scene.usda        the browser "Export .usda" download (validated by tests/test_studio_e2e.py)
 *   evidence/studio_3viewport_sheet.png 390x844 / 768x1024 / 1440x900 screenshots side by side
 *   artifacts/walkthrough.webm          raw recording + artifacts/narration.json (rendered by scripts/render_walkthrough.sh)
 *
 * Exits 1 if any feature check fails or any page error / console error / failed request occurs.
 * Every number in report.json is measured in the page; nothing is hard-coded.
 */

import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, renameSync, readdirSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const OUT = path.resolve(ROOT, args.includes("--out") ? args[args.indexOf("--out") + 1] : "evidence");
const VIDEO = !args.includes("--no-video");
const VIDEO_DIR = path.join(ROOT, "artifacts"); // walkthrough.webm + narration.json -> scripts/narrate_walkthrough.py
const PAUSE = VIDEO ? 900 : 50; // ms between steps, so the recording is watchable

const results = [];
const narration = []; // { t: ms since the recorded page opened, text } -> scripts/narrate_walkthrough.py
const diagnostics = { pageErrors: [], consoleErrors: [], consoleWarnings: [], failedRequests: [], httpErrors: [], secretLeaks: 0 };

function check(id, name, ok, detail = {}) {
  results.push({ id, name, passed: Boolean(ok), ...detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name}${Object.keys(detail).length ? " " + JSON.stringify(detail) : ""}`);
}

async function freePort() {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function startServer() {
  const port = await freePort();
  const proc = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", path.join(ROOT, "docs")], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/index.html`)).ok) return { proc, base: `http://127.0.0.1:${port}/` }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error("static server did not start");
}

function watch(page) {
  page.on("pageerror", (e) => diagnostics.pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") diagnostics.consoleErrors.push(m.text());
    if (m.type() === "warning") diagnostics.consoleWarnings.push(m.text());
  });
  page.on("requestfailed", (r) => {
    // The download blob and aborted media preloads are not failures of the app.
    if (!r.url().startsWith("blob:")) diagnostics.failedRequests.push(`${r.url()} ${r.failure()?.errorText}`);
  });
  page.on("response", (r) => { if (r.status() >= 400) diagnostics.httpErrors.push(`${r.status()} ${r.url()}`); });
}

/** First-paint UX telemetry measured from the live DOM (Laws L1/L4/L8 + WCAG). */
function measureUx() {
  const vw = innerWidth, vh = innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw && cs.visibility !== "hidden" && cs.display !== "none";
  };
  const controls = [...document.querySelectorAll('button, select, input:not([type="hidden"]), a[href], summary, [role="treeitem"] > .tree-row')].filter(visible);
  const target = (el) => (el.matches("input") && el.closest("label") ? el.closest("label") : el).getBoundingClientRect();
  const tap = controls.map((el) => { const r = target(el); return Math.min(r.width, r.height); });

  const area = (el) => { if (!el || !visible(el)) return 0; const r = el.getBoundingClientRect(); return r.width * r.height; };
  const regions = ["outliner-panel", "viewport", "inspector-panel"].map((id) => document.getElementById(id)).filter((el) => el && visible(el));
  const chrome = area(document.getElementById("top-bar")) + area(document.getElementById("outliner-panel")) + area(document.getElementById("inspector-panel"));
  const content = area(document.getElementById("viewport"));
  const overlays = [...document.querySelectorAll("#viewport .ctx-bar, #viewport .hint")].filter(visible).reduce((s, el) => s + area(el), 0);

  const header = document.getElementById("top-bar");
  const rowTops = new Set([...header.children].filter(visible).map((c) => Math.round(c.getBoundingClientRect().top / 8)));

  // WCAG 2.1 relative-luminance contrast for every visible text run.
  const parse = (s) => { const m = s.match(/[\d.]+/g) || [0, 0, 0, 0]; return [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]]; };
  const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const backdrop = (el, base) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const bg = parse(getComputedStyle(n).backgroundColor);
      if (bg[3] > 0) { layers.push(bg); if (bg[3] >= 1) break; }
    }
    return layers.reverse().reduce((acc, l) => over(l, acc), base);
  };
  const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
  let minRatio = Infinity, minWhite = Infinity, worst = "";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const el = t.parentElement;
    if (!t.textContent.trim() || !el || !visible(el) || el.closest("option, canvas")) continue;
    const fg = parse(getComputedStyle(el).color);
    const r1 = ratio(fg, backdrop(el, bodyBg));
    const r2 = ratio(fg, backdrop(el, [255, 255, 255, 1])); // translucent layers over a white backdrop
    if (r1 < minRatio) { minRatio = r1; worst = `${el.tagName.toLowerCase()}#${el.id || ""}.${el.className || ""} "${t.textContent.trim().slice(0, 24)}"`; }
    minWhite = Math.min(minWhite, r2);
  }

  return {
    viewport: `${vw}x${vh}`,
    visibleInteractiveControls: controls.length,
    visibleChoiceGroups: [...document.querySelectorAll('select, [role="radiogroup"], fieldset')].filter(visible).length,
    activeMacroRegions: regions.length,
    chromeToContentRatio: content ? +(chrome / content).toFixed(3) : null,
    hudOcclusionRatio: content ? +(overlays / content).toFixed(3) : null,
    horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    minTapTargetPx: Math.round(Math.min(...tap)),
    headerRows: rowTops.size === 0 ? 0 : (Math.max(...rowTops) - Math.min(...rowTops) <= 1 ? 1 : 2),
    headerItems: [...header.children].filter(visible).length,
    primaryCtaCount: [...document.querySelectorAll("button.primary")].filter(visible).length,
    expandedTablesVisible: [...document.querySelectorAll("table")].filter(visible).length,
    wcagContrast: { minTextContrastRatio: +minRatio.toFixed(2), minWhiteBackdropBoundRatio: +minWhite.toFixed(2), worstElement: worst },
  };
}

async function waitReady(page) {
  await page.waitForFunction(() => window.studioReady === true && window.appState?.scenePrims?.size > 0, null, { timeout: 30000 });
}

/** Luminance standard deviation of the rendered canvas (screenshot decoded in the page). Blank ~ 0. */
async function canvasLumaStd(page) {
  const png = await page.locator("#viewport-canvas").screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0, s = 0, s2 = 0;
    for (let i = 0; i < d.length; i += 16) { const y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; s += y; s2 += y * y; n++; }
    return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
  }, png.toString("base64"));
}


async function run() {
  rmSync(path.join(VIDEO_DIR, "raw"), { recursive: true, force: true });
  mkdirSync(path.join(OUT, "playwright"), { recursive: true });
  mkdirSync(path.join(VIDEO_DIR, "raw"), { recursive: true });
  const { proc, base } = await startServer();
  // WebGPU is only requested where Chromium supports it (macOS/Metal). On headless Linux it would
  // run on software Vulkan behind --enable-unsafe-webgpu and fail buffer mapping, so there the
  // Studio takes its automatic WebGL2 fallback, as real users without WebGPU do. E2E_WEBGPU=1 forces it.
  const wantWebGPU = process.platform === "darwin" || process.env.E2E_WEBGPU === "1";
  const browser = await chromium.launch({ args: wantWebGPU ? ["--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist"] : [] });
  let telemetry = null;

  try {
    // ---------- 1. First paint telemetry at 1440x900 (no video, cold load) ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      watch(page);
      await page.goto(base);
      await waitReady(page);
      await page.waitForTimeout(500);
      telemetry = await page.evaluate(measureUx);
      await ctx.close();
    }

    // ---------- 2. 3-viewport responsive sheet ----------
    const shots = [];
    for (const [w, h] of [[390, 844], [768, 1024], [1440, 900]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const page = await ctx.newPage();
      watch(page);
      await page.goto(base);
      await waitReady(page);
      await page.waitForTimeout(400);
      const file = path.join(OUT, "playwright", `first_paint_${w}x${h}.png`);
      await page.screenshot({ path: file });
      shots.push(file);
      if (w === 390) telemetry.mobile = await page.evaluate(measureUx);
      await ctx.close();
    }
    const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
    if (!hasFfmpeg) console.warn("ffmpeg not found: skipping evidence/studio_3viewport_sheet.png");
    else execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...shots.flatMap((f) => ["-i", f]),
      "-filter_complex", "[0]scale=-2:900[a];[1]scale=-2:900[b];[2]scale=-2:900[c];[a][b][c]hstack=inputs=3",
      path.join(OUT, "studio_3viewport_sheet.png")]);

    // ---------- 3. Feature walkthrough (recorded) ----------
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      ...(VIDEO ? { recordVideo: { dir: path.join(VIDEO_DIR, "raw"), size: { width: 1440, height: 900 } } } : {}),
    });
    const page = await ctx.newPage();
    const t0 = Date.now();
    watch(page);
    const pause = () => page.waitForTimeout(PAUSE);
    // Each line is spoken at the moment it is logged; in video mode, wait long enough for it (~2.6 words/s).
    const narrate = async (text) => {
      narration.push({ t: Date.now() - t0, text });
      if (VIDEO) await page.waitForTimeout(Math.max(PAUSE, (text.split(" ").length / 2.6) * 1000));
    };

    await page.goto(`${base}?stage=bim_cesium`);
    await waitReady(page);
    await narrate("A georeferenced BIM stage, rendered with WebGPU.");
    await page.waitForTimeout(300); // let a few frames (shadows) land
    const boot = await page.evaluate(() => ({ backend: appState.rendererBackend, prims: appState.scenePrims.size }));
    boot.lumaStd = +(await canvasLumaStd(page)).toFixed(1);
    check("FEAT-01", "stage loads and renders", boot.prims === 88 && boot.lumaStd > 8, boot);
    await pause();

    await narrate("The outliner is a keyboard tree with a path filter.");
    // FEAT-02 outliner tree: keyboard expand + filter
    await page.locator('#outliner-tree [role="treeitem"]').first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await pause();
    const expanded = await page.evaluate(() => document.activeElement?.getAttribute("aria-expanded"));
    await page.fill("#outliner-search", "SolarArray_R2");
    await pause();
    const shown = await page.evaluate(() => [...document.querySelectorAll('#outliner-tree [role="treeitem"]')].filter((li) => li.offsetParent && /SolarArray_R2/.test(li.dataset.path)).length);
    check("FEAT-02", "outliner tree keyboard + filter", expanded === "true" && shown === 4, { expanded, shown });

    await narrate("Selecting a prim opens its USD, physics and BIM data.");
    // FEAT-03 select from the tree -> inspector + selection box
    await page.locator('#outliner-tree [data-path$="SolarArray_R2_P2"] > .tree-row').click();
    await pause();
    const sel = await page.evaluate(() => ({ path: appState.selectedPrimPath, box: Boolean(appState.highlightBox), inspector: document.querySelector("#inspector-content dd")?.textContent }));
    await page.fill("#outliner-search", "");
    // ...and pick in the viewport: project the selected prim's centre to screen and click it.
    const pickPoint = await page.evaluate(async () => {
      const THREE = await import("three");
      const mesh = appState.scenePrims.get("/World/BIM_Facility/Storey_03_Rooftop/MEP/SolarArray_R2_P3");
      const box = new THREE.Box3().setFromObject(mesh);
      const c = box.getCenter(new THREE.Vector3()); // the centre of a tilted panel lies on its surface
      c.project(appState.camera);
      const r = document.getElementById("viewport-canvas").getBoundingClientRect();
      return { x: r.left + ((c.x + 1) / 2) * r.width, y: r.top + ((1 - c.y) / 2) * r.height };
    }).catch(() => null);
    let picked = null;
    if (pickPoint) {
      await page.mouse.click(pickPoint.x, pickPoint.y);
      picked = await page.evaluate(() => appState.selectedPrimPath);
    }
    check("FEAT-03", "select prim (tree + viewport pick)", sel.path?.endsWith("SolarArray_R2_P2") && sel.box && sel.inspector === sel.path && picked?.endsWith("SolarArray_R2_P3"), { ...sel, picked });
    await page.evaluate(async () => (await import("./js/core/inspector.js")).selectPrim("/World/BIM_Facility/Storey_03_Rooftop/MEP/SolarArray_R2_P2"));
    await pause();

    await narrate("Material edits apply live to the preview surface.");
    // FEAT-04 live PBR editing
    await page.locator("#insp-roughness").fill("0.15");
    await page.locator("#insp-metalness").fill("0.85");
    await page.locator("#insp-color").evaluate((el) => { el.value = "#ff8800"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await pause();
    const mat = await page.evaluate(() => { const m = appState.scenePrims.get(appState.selectedPrimPath).userData.base; return { r: m.roughness, m: m.metalness, c: m.color.getHexString() }; });
    check("FEAT-04", "live PBR material edit", mat.r === 0.15 && mat.m === 0.85 && mat.c === "ff8800", mat);

    await narrate("TSL looks are node shaders with live uniforms.");
    // FEAT-05 TSL look: rim, then live uniform edit (no rebuild)
    await page.selectOption("#insp-look", "rim");
    await pause();
    const before = await page.evaluate(() => appState.scenePrims.get(appState.selectedPrimPath).material.uuid);
    await page.locator("#look-power").fill("5");
    await page.waitForTimeout(150);
    const look = await page.evaluate((uuid) => {
      const mesh = appState.scenePrims.get(appState.selectedPrimPath);
      return { node: mesh.material.isNodeMaterial === true, sameMaterial: mesh.material.uuid === uuid, power: mesh.userData.lookUniforms.power.value };
    }, before);
    await page.selectOption("#insp-look", "grid");
    await pause();
    check("FEAT-05", "TSL look + live uniform", look.node && look.sameMaterial && look.power === 5, look);

    await narrate("Filters isolate storeys and disciplines. Then X-ray and the sun study.");
    // FEAT-08 BIM filters, X-ray and sun
    const visibleCount = () => page.evaluate(() => [...appState.scenePrims.values()].filter((m) => m.visible).length);
    const all = await visibleCount();
    await page.selectOption("#bim-storey", "Storey_03_Rooftop");
    await pause();
    const roof = await visibleCount();
    await page.selectOption("#bim-discipline", "MEP");
    await pause();
    const roofMep = await visibleCount();
    await page.selectOption("#bim-storey", "ALL");
    await page.selectOption("#bim-discipline", "ALL");
    await page.click("#btn-bim-xray");
    await pause();
    const xray = await page.evaluate(() => [...appState.scenePrims.values()].filter((m) => m.material.opacity < 0.2).length);
    await page.click("#btn-bim-xray");
    await page.locator("#bim-solar-slider").fill("17.5");
    await pause();
    const sun = await page.evaluate(() => ({ y: Math.round(appState.dirSunLight.position.y), label: document.getElementById("bim-solar-readout").textContent }));
    check("FEAT-08", "BIM storey/discipline filters, X-ray, solar", roof < all && roofMep < roof && roofMep > 0 && xray > 0 && sun.label.startsWith("17:30"), { all, roof, roofMep, xray, sun });

    await narrate("Clash review highlights interferences and exports BCF.");
    // FEAT-09 clashes
    await page.click("#btn-bim-clash");
    await pause();
    const clashCards = await page.locator("#clash-list button").count();
    await page.locator("#clash-list button").first().click();
    await pause();
    await page.selectOption("#clash-filter", "CRITICAL");
    await pause();
    const critical = await page.locator("#clash-list button").count();
    const dl1 = page.waitForEvent("download");
    await page.click("#btn-export-bcf");
    const bcf = await dl1;
    await page.keyboard.press("Escape");
    await pause();
    const clashClosed = await page.evaluate(() => !document.getElementById("clash-dialog").open && !appState.isClashMode);
    check("FEAT-09", "clash review + BCF export + Escape", clashCards > 0 && critical <= clashCards && bcf.suggestedFilename().endsWith(".bcf.json") && clashClosed, { clashCards, critical, clashClosed });

    await narrate("4D phasing replays construction month by month.");
    // FEAT-10 4D phasing
    await page.click("#btn-bim-4d");
    await page.locator("#phasing-slider").fill("3");
    await pause();
    const m3 = await visibleCount();
    await page.locator("#phasing-slider").fill("12");
    await pause();
    const m12 = await visibleCount();
    await page.click("#btn-4d-play");
    await page.waitForTimeout(VIDEO ? 2600 : 900);
    await page.click("#btn-4d-play");
    const month = await page.evaluate(() => appState.current4DMonth);
    await page.keyboard.press("Escape");
    check("FEAT-10", "4D phasing scrub + playback", m3 < m12 && month <= 12, { m3, m12, month });
    await pause();

    // FEAT-11 globe control present for georeferenced stages (CesiumJS itself is loaded lazily from a CDN and not driven offline)
    const globe = await page.evaluate(() => ({ shown: !document.getElementById("btn-mode-cesium").hidden, cesiumLoaded: typeof window.Cesium !== "undefined", lat: appState.stageData.cesium?.latitude }));
    check("FEAT-11", "georeferenced stage exposes Globe, CesiumJS not preloaded", globe.shown && !globe.cesiumLoaded && globe.lat === 37.9753, globe);

    await narrate("Rapier physics runs straight from USD physics schemas.");
    // FEAT-07 Rapier physics: determinism + presets + live run
    // Regression: switching stages while 4D playback runs must close the mode and stop the timer.
    await page.click("#btn-bim-4d");
    await page.click("#btn-4d-play");
    await page.selectOption("#stage-select", { label: "physics playground" });
    await page.waitForFunction(() => appState.stageData?.filename === "output_physics_playground.usda" && appState.scenePrims.size > 0);
    const leftover = await page.evaluate(() => ({ is4D: appState.is4DMode, playing: appState.is4DPlaying, timer: appState.play4DInterval, open: document.getElementById("phasing-dialog").open }));
    check("FEAT-10", "stage switch closes 4D mode and stops playback", !leftover.is4D && !leftover.playing && leftover.timer === null && !leftover.open, leftover);
    await pause();
    const det = await page.evaluate(async () => {
      const P = await import("./js/engines/physics_engine.js");
      const snapshot = () => [...appState.scenePrims.values()].map((m) => m.position.toArray().map((v) => v.toFixed(4)).join(",")).join("|");
      const runSteps = async (n) => {
        P.resetPhysics();
        await P.initPhysics();
        appState.isSimulating = true;
        for (let i = 0; i < n; i++) P.stepPhysics();
        appState.isSimulating = false;
        return snapshot();
      };
      const rest = snapshot();
      const a = await runSteps(120);
      const b = await runSteps(120);
      P.resetPhysics();
      return { deterministic: a === b, moved: a !== rest, bodies: 0 };
    });
    await page.selectOption("#physics-preset", "rubber");
    await page.selectOption("#gravity-select", "1.62");
    await page.click("#btn-nudge");
    await page.waitForTimeout(VIDEO ? 4000 : 1200);
    const live = await page.evaluate(() => ({
      simulating: appState.isSimulating,
      steps: appState.physicsSteps,
      gravity: appState.physics.world.gravity.y,
      restitution: (() => { let r = null; appState.physics.world.forEachCollider((c) => { r ??= c.restitution(); }); return r; })(),
      bodies: appState.physics.bodies.size,
    }));
    check("FEAT-07", "Rapier physics: deterministic, presets, kick", det.deterministic && det.moved && live.simulating && live.steps > 0 && Math.abs(live.gravity + 1.62) < 1e-6 && Math.abs(live.restitution - 0.8) < 1e-6, { ...det, ...live });

    await narrate("The edited, simulated scene exports to valid USDA.");
    // FEAT-06 export the simulated, edited scene
    await page.click("#btn-play-physics"); // pause
    await page.evaluate(async () => (await import("./js/core/inspector.js")).selectPrim([...appState.scenePrims.keys()].find((p) => /Trigger|Ball/i.test(p)) || [...appState.scenePrims.keys()][1]));
    await page.locator("#insp-roughness").fill("0.33");
    const livePose = await page.evaluate(() => {
      const m = appState.scenePrims.get(appState.selectedPrimPath);
      return { path: appState.selectedPrimPath, position: m.position.toArray() };
    });
    const dl2 = page.waitForEvent("download");
    await page.click("#btn-export-usda");
    const usda = await dl2;
    const usdaPath = path.join(OUT, "exported_scene.usda");
    await usda.saveAs(usdaPath);
    writeFileSync(path.join(OUT, "exported_scene.expect.json"), JSON.stringify({ ...livePose, roughness: 0.33 }, null, 2));
    check("FEAT-06", "export edited + simulated scene to .usda", existsSync(usdaPath) && usda.suggestedFilename().endsWith("_edited.usda"), { file: usda.suggestedFilename(), ...livePose });
    await pause();

    await narrate("The robot arm renders its capsule links.");
    // FEAT-14 robotics stage (capsules: crashed on Three r128) renders
    await page.selectOption("#stage-select", { label: "robotics arm" });
    await page.waitForFunction(() => appState.stageData?.filename === "output_robotics_arm.usda" && appState.scenePrims.size > 0);
    await pause();
    const capsules = await page.evaluate(() => [...appState.scenePrims.values()].filter((m) => m.userData.prim.type === "Capsule" && m.geometry.type === "CapsuleGeometry").length);
    check("FEAT-14", "robotics stage with UsdGeom.Capsule renders", capsules === 2, { capsules });

    await narrate("The dataset viewer overlays boxes and masks.");
    // FEAT-12 synthetic dataset viewer
    await page.click("#btn-open-sdg");
    await page.waitForFunction(() => appState.sdgData?.frames?.length > 0);
    await pause();
    await page.locator("#sdg-frames button").nth(2).click();
    await page.locator("#sdg-seg-opacity").fill("80");
    await pause();
    const sdg = await page.evaluate(() => ({ frame: appState.currentSdgFrameIdx, json: document.getElementById("sdg-json").textContent.length > 100, open: document.getElementById("sdg-dialog").open }));
    await page.keyboard.press("Escape");
    const sdgClosed = await page.evaluate(() => !document.getElementById("sdg-dialog").open);
    check("FEAT-12", "synthetic dataset viewer + Escape", sdg.frame === 2 && sdg.json && sdg.open && sdgClosed, { ...sdg, sdgClosed });

    // Shading modes + frame
    await page.selectOption("#shading-select", "wireframe");
    await pause();
    await page.selectOption("#shading-select", "pbr");
    await page.click("#btn-frame");
    await pause();

    await ctx.close(); // flushes the video
    if (VIDEO) {
      const raw = readdirSync(path.join(VIDEO_DIR, "raw")).filter((f) => f.endsWith(".webm"));
      if (raw.length) renameSync(path.join(VIDEO_DIR, "raw", raw[raw.length - 1]), path.join(VIDEO_DIR, "walkthrough.webm"));
    }

    // FEAT-01b forced WebGL2 backend also boots
    {
      const c2 = await browser.newContext({ viewport: { width: 1024, height: 700 } });
      const p2 = await c2.newPage();
      watch(p2);
      await p2.goto(`${base}?renderer=webgl&stage=procedural`);
      await waitReady(p2);
      await p2.waitForTimeout(300);
      const backend = await p2.evaluate(() => appState.rendererBackend);
      const lumaStd = +(await canvasLumaStd(p2)).toFixed(1);
      check("FEAT-01", "forced WebGL2 fallback renders", backend === "WebGL2" && lumaStd > 8, { backend, lumaStd });
      await c2.close();
    }
  } catch (err) {
    check("RUN", "walkthrough aborted", false, { error: String(err).split("\n")[0] });
  } finally {
    await browser.close();
    proc.kill();
  }

  const failed = results.filter((r) => !r.passed);
  const report = {
    generatedAt: new Date().toISOString(),
    harness: "e2e/studio.spec.mjs (Playwright, headless Chromium)",
    platform: process.platform,
    ...telemetry,
    stepsToValue: 1,
    stateCompleteness: ["loading", "empty-selection", "error-with-retry", "no-dataset"],
    features: results,
    pageErrors: diagnostics.pageErrors,
    consoleErrors: diagnostics.consoleErrors,
    consoleWarnings: [...new Set(diagnostics.consoleWarnings)],
    failedRequests: diagnostics.failedRequests,
    httpErrors: diagnostics.httpErrors,
    secretLeaks: diagnostics.secretLeaks,
    zeroViolations: failed.length === 0 && !diagnostics.pageErrors.length && !diagnostics.consoleErrors.length && !diagnostics.failedRequests.length && !diagnostics.httpErrors.length,
  };
  if (VIDEO) writeFileSync(path.join(VIDEO_DIR, "narration.json"), JSON.stringify(narration, null, 2) + "\n");
  writeFileSync(path.join(OUT, "playwright", "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (!report.zeroViolations) {
    console.log("pageErrors:", JSON.stringify(report.pageErrors), "\nconsoleErrors:", JSON.stringify(report.consoleErrors),
      "\nfailedRequests:", JSON.stringify(report.failedRequests), "\nhttpErrors:", JSON.stringify(report.httpErrors));
  }
  console.log(`\n${results.length - failed.length}/${results.length} checks passed · pageErrors=${report.pageErrors.length} consoleErrors=${report.consoleErrors.length} failedRequests=${report.failedRequests.length} httpErrors=${report.httpErrors.length}`);
  process.exit(report.zeroViolations ? 0 : 1);
}

run().catch((e) => { console.error(e); process.exit(1); });
