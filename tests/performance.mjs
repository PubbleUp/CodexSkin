// @author PubbleUp
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
const skin = JSON.parse(read("custom-skins/Midnight-Lab/Midnight-Lab.cskin"));
const art = "data:image/gif;base64," + skin.media;
const source = (ref) => {
  const get = (file) =>
    ref === "work"
      ? read("runtime/" + file)
      : execFileSync("git", ["show", ref + ":runtime/" + file], {
          cwd: root,
          encoding: "utf8",
        });
  const script = get("install.js")
    .replace("/*ENGINE*/", () => get("engine.js"))
    .replace("/*AREAS*/", () => get("areas.js"))
    .replace("/*VIDEO*/", () => get("video.js"));
  return { script, base: get("base.css") };
};
// @author PubbleUp A uses the fixture alone. B suppresses painting after install.
// @author PubbleUp C freezes the initial markers. D runs the complete skin. Other modes isolate one effect.
const count = Number(process.env.MESSAGES || 160);
const fixture = `<!doctype html><style>
body{margin:0;display:flex} aside{width:220px} main{flex:1;min-width:0}
.thread-scroll-container{height:640px;overflow:auto} .composer-surface-chrome{height:70px}
</style><aside class="app-shell-left-panel"><button>Thread</button></aside>
<main class="main-surface"><header class="app-header-tint"></header>
<div class="thread-scroll-container"><div data-thread-user-message-navigation-content>
${'<div data-local-conversation-user-anchor><div class="max-w-md rounded-2xl text-start"><span>问题</span></div></div><div data-local-conversation-final-assistant><div data-message-author-role="assistant"><div class="_markdown" data-markdown-text-style="assistant-message"><p>Markdown <strong>bold</strong></p><div><span>answer</span></div><pre><code>const x = 1</code></pre></div></div></div>'.repeat(count)}
<pre><code>${"<span>function example() { return 123; }</span>\n".repeat(1500)}</code></pre>
<div data-local-conversation-item-target-ids><button id="status">Running</button></div>
<div data-response-annotation-conversation data-response-annotation-target><div id="stream"></div></div></div></div>
<div data-codex-composer-root><div class="composer-surface-chrome"><div class="ProseMirror" contenteditable="true"></div></div></div></main>`;
const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
async function run(round, ref, mode, { script, base }) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map((m) => [
        m.name,
        m.value,
      ]),
    );
  await page.setContent(fixture);
  if (mode !== "A") {
    if (mode === "C")
      script =
        "((MutationObserver)=>" +
        script +
        ")(class {observe(){} disconnect(){}})";
    const args = [skin.config, art, base, "", "bench", 120000];
    const result = await page.evaluate(
      script + "(..." + JSON.stringify(args) + ")",
    );
    if (result !== "applied") throw Error(result);
    await page.waitForFunction(
      () => window.__CODEX_SKIN_ENGINE_STATE__.metrics.analysisMs != null,
    );
    await page.evaluate((mode) => {
      const state = window.__CODEX_SKIN_ENGINE_STATE__;
      if (mode === "B") state.styleSheet.disabled = true;
      if (mode === "wall")
        document.documentElement.style.setProperty(
          "--cskin-skin-art",
          "none",
          "important",
        );
      const property = {
        blur: "backdrop-filter",
        shadow: "box-shadow",
        filter: "filter",
      }[mode];
      function disable(rules) {
        for (const rule of rules) {
          if (rule.style?.getPropertyValue(property))
            rule.style.setProperty(property, "none", "important");
          if (rule.cssRules) disable(rule.cssRules);
        }
      }
      if (property) disable(state.styleSheet.cssRules);
    }, mode);
  }
  await page.waitForTimeout(750);
  const trace = process.env.TRACE === "1";
  const timing = new Map();
  if (trace) {
    cdp.on("Tracing.dataCollected", ({ value }) => {
      for (const { name, dur } of value) {
        if (!["Paint", "Layerize", "RasterTask", "DrawFrame"].includes(name))
          continue;
        const sum = timing.get(name) || { count: 0, us: 0 };
        sum.count++;
        sum.us += dur || 0;
        timing.set(name, sum);
      }
    });
    await cdp.send("Tracing.start", { categories: "devtools.timeline,cc" });
  }
  const before = await metrics();
  const sample = await page.evaluate(async (profile) => {
    const profiler = profile
      ? window.__CODEX_SKIN_ENGINE_STATE__?.monitor?.()
      : null;
    const m = window.__CODEX_SKIN_ENGINE_STATE__?.metrics || {};
    const start = { ...m };
    const scroll = document.querySelector(".thread-scroll-container");
    const edit = document.querySelector(".ProseMirror");
    const out = document.querySelector("#stream");
    const status = document.querySelector("#status");
    const frame = () => new Promise(requestAnimationFrame);
    const intervals = [];
    let tasks = 0,
      loaf = 0;
    const observers = ["longtask", "long-animation-frame"].map((type) => {
      const obs = new PerformanceObserver((list) => {
        if (type === "longtask") tasks += list.getEntries().length;
        else loaf += list.getEntries().length;
      });
      obs.observe({ type });
      return obs;
    });
    const height = scroll.scrollHeight;
    let last = await frame();
    for (let i = 0; i < 90; i++) {
      scroll.scrollTop = height * (1 - Math.abs((i % 30) - 15) / 15);
      edit.textContent = "输入" + i;
      const div = document.createElement("div");
      div.innerHTML = "<span>流式输出</span>";
      out.append(div);
      if (i % 10 === 0)
        status.textContent = i % 20 ? "Command completed" : "Running";
      const ts = await frame();
      intervals.push(ts - last);
      last = ts;
    }
    await new Promise((r) => setTimeout(r, 150));
    observers.forEach((o) => o.disconnect());
    intervals.sort((a, b) => a - b);
    const pct = (p) =>
      +intervals[Math.ceil(p * intervals.length) - 1].toFixed(2);
    const delta = (k) => +(m[k] - start[k]).toFixed(2) || 0;
    const profileData = profiler ? profiler.snapshot() : null;
    profiler?.stop();
    return {
      updateMs: profileData?.updateMs,
      nodes: document.querySelectorAll("*").length,
      p50: pct(0.5),
      p95: pct(0.95),
      p99: pct(0.99),
      tasks,
      loaf,
      passes: delta("partPasses"),
      writes: delta("predicateWrites"),
      predicateMs: delta("predicateMs"),
      scans: delta("fullScans"),
    };
  }, process.env.PROFILE === "1");
  const after = await metrics();
  if (trace) {
    const done = new Promise((resolve) =>
      cdp.once("Tracing.tracingComplete", resolve),
    );
    await cdp.send("Tracing.end");
    await done;
    sample.trace = Object.fromEntries(timing);
  }
  for (const key of [
    "Timestamp",
    "RecalcStyleDuration",
    "LayoutDuration",
    "ScriptDuration",
    "ThreadTime",
    "RecalcStyleCount",
  ])
    sample[key] = +(
      (after[key] - before[key]) *
      (key.endsWith("Count") ? 1 : 1000)
    ).toFixed(2);
  console.log(
    JSON.stringify({ round, ref, mode, browser: browser.version(), ...sample }),
  );
  await page.close();
}
try {
  const refs = (process.env.REFS || "work")
    .split(",")
    .map((ref) => [ref, source(ref)]);
  for (let round = 1; round <= Number(process.env.ROUNDS || 3); round++) {
    for (const mode of (
      process.env.MODES || "A,B,C,D,blur,filter,shadow,wall"
    ).split(",")) {
      for (const [ref, src] of refs) await run(round, ref, mode, src);
    }
    refs.reverse();
  }
} finally {
  await browser.close();
}
