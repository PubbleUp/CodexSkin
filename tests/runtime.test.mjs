import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const read = (name) =>
  readFileSync(new URL("../runtime/" + name, import.meta.url), "utf8");
const script = read("install.js")
  .replace("/*ENGINE*/", () => read("engine.js"))
  .replace("/*AREAS*/", () => read("areas.js"))
  .replace("/*VIDEO*/", () => read("video.js"));
const img =
  "data:image/jpeg;base64," +
  readFileSync(new URL("../public/day.jpg", import.meta.url)).toString(
    "base64",
  );
test("lease, refresh, two windows, table, menu, theme switch", async (t) => {
  const b = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => b.close());
  const pages = await Promise.all([b.newPage(), b.newPage()]);
  for (const page of pages) {
    await page.setContent(
      `<aside class="app-shell-left-panel"><button aria-selected="true">A</button><button>B</button></aside><main class="main-surface"><div data-markdown-text-style="assistant-message"><div data-markdown-table="true" data-wide-block><table><tr><td>Table</td></tr></table></div><pre>copy()</pre></div><textarea></textarea></main>`,
    );
    const args = [
      {
        areas: {
          sidebarBg: "#334455",
          sidebarSelectedBg: "#112233",
          sidebarHoverBg: "#445566",
        },
      },
      img,
      read("base.css"),
      "",
      "v1",
      10000,
    ];
    const mount = () => page.evaluate(`${script}(...${JSON.stringify(args)})`);
    assert.equal(await mount(), "applied");
    await page.addStyleTag({
      content: "html:not(#plus) aside{background:red!important}",
    });
    const bg = (s) =>
      page.locator(s).evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(await bg("aside"), "rgb(51, 68, 85)");
    assert.equal(await bg("button:first-child"), "rgb(17, 34, 51)");
    await page.locator("button:last-child").hover();
    assert.equal(await bg("button:last-child"), "rgb(68, 85, 102)");
    for (const width of [430, 1450]) {
      await page.setViewportSize({ width, height: 720 });
      assert.equal(
        await page
          .locator("[data-markdown-table]")
          .evaluate((el) =>
            getComputedStyle(el)
              .getPropertyValue("--markdown-table-gutter")
              .trim(),
          ),
        "0px",
      );
    }
    await page.locator("textarea").fill("hello");
    assert.equal(await page.locator("pre").textContent(), "copy()");
    args[4] = "v2";
    args[5] = 500;
    assert.equal(await mount(), "applied");
    assert.equal(
      await page.evaluate(() => document.adoptedStyleSheets.length),
      1,
    );
    await page.waitForFunction(() => !window.__skinLease);
    assert.equal(await bg("aside"), "rgb(255, 0, 0)");
    await page.reload();
    assert.equal(await mount(), "applied");
  }
});
