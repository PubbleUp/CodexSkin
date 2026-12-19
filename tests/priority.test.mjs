import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
export const browserOptions =
  process.platform === "win32" ? { channel: "msedge" } : {};
const read = (name) =>
  readFileSync(new URL("../runtime/" + name, import.meta.url), "utf8");
const art =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII=";
test("independent engine vs earlier, concurrent and later !important styles", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  for (const order of ["before", "same", "after", "native"]) {
    const p = await b.newPage();
    await p.setContent(
      '<aside class="app-shell-left-panel"><button>Test</button></aside><main class="main-surface"></main>',
    );
    const plus = () =>
      p.addStyleTag({
        content:
          "html:not(#x):not(#y) aside.app-shell-left-panel { background:red!important }",
      });
    const skin = () =>
      p.evaluate(`(()=>{${read("areas.js")}
 return ${read("engine.js")}('@layer skin,base;@layer skin{'+codexPlusSkinAreaCss({sidebarBg:"#123456"})+'}@layer base{'+${JSON.stringify(read("base.css"))}+'}', '${art}',{revision:'1'})})()`);
    if (order === "before") await plus();
    if (order === "same") await Promise.all([skin(), plus()]);
    else await skin();
    if (order === "after") await plus();
    const color = () =>
      p.locator("aside").evaluate((e) => getComputedStyle(e).backgroundColor);
    assert.equal(await color(), "rgb(18, 52, 86)", order);
    await p.evaluate(() => window.__CODEX_SKIN_ENGINE_STATE__.cleanup());
    assert.equal(
      await color(),
      order === "native" ? "rgba(0, 0, 0, 0)" : "rgb(255, 0, 0)",
      order,
    );
    await p.close();
  }
});
