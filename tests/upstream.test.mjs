import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.SKIN_REFERENCE_RENDERER;
const read = (name) =>
  readFileSync(new URL("../runtime/" + name, import.meta.url), "utf8");
test(
  "upstream Dream Skin renderer and Codex Skin",
  { skip: !dir },
  async (t) => {
    const browser = await chromium.launch(
      process.platform === "win32" ? { channel: "msedge" } : {},
    );
    t.after(() => browser.close());
    const original = readFileSync(join(dir, "renderer-inject.js"), "utf8");
    const css = readFileSync(join(dir, "dream-skin.css"), "utf8");
    const image = (name) =>
      "data:image/jpeg;base64," +
      readFileSync(
        new URL("../public/" + name + ".jpg", import.meta.url),
      ).toString("base64");
    const independent = read("install.js")
      .replace("/*ENGINE*/", () => read("engine.js"))
      .replace("/*AREAS*/", () => read("areas.js"))
      .replace("/*VIDEO*/", () => read("video.js"));
    for (const order of ["before", "after", "together"]) {
      const page = await browser.newPage();
      await page.setContent(
        '<aside class="app-shell-left-panel">Test</aside><main class="main-surface"><div data-markdown-text-style="assistant-message">Body</div><textarea></textarea></main>',
      );
      const upstream = (n) =>
        page.evaluate(
          original
            .replaceAll("__DREAM_SKIN_VERSION_JSON__", '"1.5.21"')
            .replaceAll(
              "__DREAM_SKIN_STYLE_REVISION_JSON__",
              JSON.stringify(String(n)),
            )
            .replaceAll(
              "__DREAM_SKIN_PAYLOAD_REVISION_JSON__",
              JSON.stringify(String(n)),
            )
            .replaceAll("__DREAM_SKIN_APPEARANCE_PRESETS_JSON__", () =>
              JSON.stringify(
                JSON.parse(
                  readFileSync(join(dir, "appearance-presets.json"), "utf8"),
                ),
              ),
            )
            .replaceAll("__DREAM_SKIN_CSS_JSON__", () => JSON.stringify(css))
            .replaceAll("__DREAM_SKIN_ART_JSON__", () =>
              JSON.stringify(image("night")),
            )
            .replaceAll("__DREAM_SKIN_THEME_JSON__", () =>
              JSON.stringify({ appearance: "dark", id: "upstream" + n }),
            ),
        );
      const skin = () =>
        page.evaluate(
          `${independent}(...${JSON.stringify([{ id: "independent", appearance: "light", areas: { sidebarBg: "#123456" } }, image("day"), read("base.css"), "", "one"])})`,
        );
      if (order === "before") {
        await upstream(1);
        await skin();
      } else if (order === "after") {
        await skin();
        await upstream(1);
      } else {
        await Promise.all([upstream(1), skin()]);
      }
      const bg = () =>
        page
          .locator("aside")
          .evaluate((e) => getComputedStyle(e).backgroundColor);
      assert.equal(await bg(), "rgb(18, 52, 86)");
      await upstream(2);
      assert.equal(await bg(), "rgb(18, 52, 86)");
      const status = await page.evaluate(() => {
        window.__skinLease.stop();
        return [
          window.__CODEX_DREAM_SKIN_STATE__?.themeId,
          document.documentElement.getAttribute("data-dream-skin"),
          document.documentElement.hasAttribute("data-cskin-skin"),
          document.adoptedStyleSheets.length,
        ];
      });
      assert.deepEqual(status, ["upstream2", "active", false, 1]);
      assert.notEqual(await bg(), "rgb(18, 52, 86)");
      await page.close();
      console.log(order, "passed");
    }
  },
);
