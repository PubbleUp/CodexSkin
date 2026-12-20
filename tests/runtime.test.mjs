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

test("background covers padded bubble and actions once, without dimming text or code", async (t) => {
  const b = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => b.close());
  const page = await b.newPage();
  await page.setContent(
    `<style>#md,#body{background:red!important}.bubble{padding:24px;border-radius:16px}</style><main class="main-surface"><div id="anchor" data-local-conversation-user-anchor><div class="bubble max-w-full rounded-2xl text-start" id="user"><span id="body" data-user-message-bubble>hello</span></div></div><div data-local-conversation-final-assistant="true" id="reply" class="bubble"><div data-content-type="agentMessage"><div id="md" data-markdown-text-style="assistant-message">response<pre id="code">code</pre></div></div><button id="actions">copy</button></div></main>`,
  );
  const theme = {
    userTransparency: 42,
    areas: { promptBg: "#123456", replyBg: "#654321", codeBg: "#abcdef" },
    transparency: {
      promptBg: 60,
      replyBg: 20,
      panel: 30,
      background: 75,
      panelAlt: 50,
      codeBg: 100,
    },
  };
  const mount = () =>
    page.evaluate(
      `${script}(...${JSON.stringify([theme, img, read("base.css"), "", "alpha"])})`,
    );
  assert.equal(await mount(), "applied");
  const sample = (id) =>
    page.locator("#" + id).evaluate((el) => {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    });
  assert.equal((await sample("user"))[3], 102);
  assert.equal((await sample("reply"))[3], 204);
  for (const id of ["body", "md", "code", "anchor"])
    assert.equal((await sample(id))[3], 0, id);
  assert.equal(
    await page.locator("#actions").evaluate((e) => getComputedStyle(e).opacity),
    "1",
  );
  assert.deepEqual(
    await page.evaluate(() =>
      ["bg", "panel", "panel-alt"].map((x) =>
        Number(
          document.documentElement.style.getPropertyValue(
            "--cskin-ds-upload-" + x + "-alpha",
          ),
        ),
      ),
    ),
    [0.25, 0.7, 0.5],
  );
  theme.transparency.replyBg = 0;
  delete theme.areas.promptBg;
  assert.equal(await mount(), "applied");
  assert.equal((await sample("reply"))[3], 255);
  assert.equal((await sample("user"))[3], 102);
  await page.evaluate(() => window.__skinLease.stop());
  assert.deepEqual(await sample("md"), [255, 0, 0, 255]);
});

test("streaming and expanded replies paint the entire padded surface exactly once", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<main class="main-surface"><section class="thread-scroll-container"><details open><summary>用时</summary><div id="steps"></div><div data-local-conversation-item-target-ids id="tool">command</div></details><div data-local-conversation-final-assistant="true" id="final">result</div></section></main>',
  );
  const theme = {
    areas: { replyBg: "#063838", replyBorder: "#abcdee", codeBg: "#551234" },
    transparency: { replyBg: 40 },
  };
  assert.equal(
    await page.evaluate(
      script +
        "(..." +
        JSON.stringify([theme, img, read("base.css"), "", "steps"]) +
        ")",
    ),
    "applied",
  );
  const insert = async () =>
    page.locator("#steps").evaluate((el) => {
      el.innerHTML =
        '<div id="outer" data-content-type="agentMessage"><div data-response-annotation-conversation data-response-annotation-target id="card"><div id="body" data-markdown-text-style="assistant-message">progress<pre id="pre">code</pre></div></div></div><div data-response-annotation-conversation data-response-annotation-target id="second"><div id="agent" data-content-type="agentMessage"><div data-markdown-text-style="assistant-message">more</div></div></div>';
    });
  const bg = (id) =>
    page
      .locator("#" + id)
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  const clear = "rgba(0, 0, 0, 0)";
  const finalBg = await bg("final");
  assert.notEqual(finalBg, clear);
  const toolBg = await bg("tool");
  for (let pass = 0; pass < 2; pass++) {
    await insert();
    assert.equal(
      await bg("card"),
      finalBg,
      "process card must match the final bubble",
    );
    assert.equal(await bg("second"), finalBg);
    for (const id of ["body", "outer", "agent"])
      assert.equal(await bg(id), clear, id);
    assert.equal(await bg("pre"), "rgb(85, 18, 52)");
    assert.equal(await bg("tool"), toolBg);
    const card = await page.locator("#card").evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.padding, s.backgroundImage, s.borderTopColor, s.borderRadius];
    });
    assert.deepEqual(card, ["14px 16px", "none", "rgb(171, 205, 238)", "18px"]);
    if (!pass) {
      await page.locator("summary").click();
      assert.equal(await page.locator("#card").isVisible(), false);
      await page.locator("#steps").evaluate((el) => el.replaceChildren());
      await page.locator("summary").click();
    }
  }
  await page.evaluate(() =>
    document.querySelector("#final").append(document.querySelector("#outer")),
  );
  assert.equal(await bg("final"), finalBg);
  for (const id of ["outer", "card", "body"])
    assert.equal(await bg(id), clear, id);
  await page.evaluate(() => window.__skinLease.stop());
  assert.equal(await bg("second"), clear);
});

test("composer focus and blur use separate fills, borders and fallback settings", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<main class="main-surface"><button id="outside">other</button><div id="box" class="_ComposerLayoutRoot_x"><div class="_ComposerLayoutBody_x"><div contenteditable="true" class="ProseMirror">hello</div></div></div><div class="composer-surface-chrome" style="min-height:88px;padding:12px"><textarea></textarea></div></main>',
  );
  const areas = {
    composerBg: "#123456",
    composerBorder: "#456789",
    composerFocusBg: "#00ff00",
    composerFocusBorder: "#ff0000",
    composerBlurBg: "#0000ff",
    composerBlurBorder: "#ffff00",
  };
  const theme = {
    areas,
    transparency: { composerFocusBg: 60, composerBlurBg: 20 },
  };
  const mount = async (rev) =>
    assert.equal(
      await page.evaluate(
        script +
          "(..." +
          JSON.stringify([
            theme,
            img,
            read("base.css"),
            rev === "legacy"
              ? ""
              : ".composer-surface-chrome, #box {--cskin-ds-community-composer-border-color:#333;--cskin-ds-community-composer-border-width:0px;--cskin-ds-community-composer-border-style:none;}",
            rev,
          ]) +
          ")",
      ),
      "applied",
    );
  const check = async (selector, rgba, border) => {
    const result = await page.locator(selector).evaluate((el) => {
      const css = getComputedStyle(el);
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.fillStyle = css.backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return [[...ctx.getImageData(0, 0, 1, 1).data], css.borderTopColor];
    });
    assert.deepEqual(result, [rgba, border]);
  };
  await mount("focus");
  const blurred = [[0, 0, 255, 204], "rgb(255, 255, 0)"];
  const focused = [[0, 255, 0, 102], "rgb(255, 0, 0)"];
  const edgePixel = async (expected) => {
    const screenshot = await page
      .locator(".composer-surface-chrome")
      .screenshot({ animations: "disabled" });
    const pixel = await page.evaluate(
      async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(image, 0, 0);
        return [
          ...ctx.getImageData(0, Math.floor(image.height / 2), 1, 1).data,
        ];
      },
      "data:image/png;base64," + screenshot.toString("base64"),
    );
    assert.ok(
      pixel.every((v, i) => Math.abs(v - expected[i]) <= 3),
      "Rendered border: " + pixel + ", expected " + expected,
    );
  };
  await edgePixel([255, 255, 0, 255]);
  await check("#box", ...blurred);
  await page.locator(".ProseMirror").focus();
  await check("#box", ...focused);
  await check(".composer-surface-chrome", ...blurred);
  await page.locator("textarea").fill("draft");
  await check("#box", ...blurred);
  await check(".composer-surface-chrome", ...focused);
  await edgePixel([255, 0, 0, 255]);
  await page.locator("#outside").focus();
  await check(".composer-surface-chrome", ...blurred);
  await edgePixel([255, 255, 0, 255]);
  theme.areas = { composerBg: "#123456", composerBorder: "#456789" };
  theme.transparency = { composerFocusBg: 0 };
  await mount("legacy");
  for (const sel of ["textarea", "#outside"]) {
    await page.locator(sel).focus();
    await check(
      ".composer-surface-chrome",
      [18, 52, 86, 255],
      "rgb(69, 103, 137)",
    );
  }
  assert.equal(await page.locator("textarea").inputValue(), "draft");
  assert.equal(
    await page
      .locator(".composer-surface-chrome")
      .evaluate((el) => el.style.borderColor),
    "",
  );
  await page.evaluate(() => window.__skinLease.stop());
});


test("progress and command colors follow card lifecycle independently", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<main class="main-surface"><section class="thread-scroll-container">
    <div id="step" data-response-annotation-conversation data-response-annotation-target>进行中</div>
    <div id="tool" data-local-conversation-item-target-ids><button><span>命令已在 1s 内运行完成</span></button></div>
    <div id="final" data-local-conversation-final-assistant="true">结果</div>
  </section></main>`);
  const theme = {
    areas: {
      replyBg: "#112233", progressBg: "#445566", progressRadius: 7,
      commandSuccessText: "#00ff00", commandFailureText: "#ff0000", commandText: "#0000ff",
    },
  };
  await page.evaluate(script + "(..." + JSON.stringify([theme, img, read("base.css"), "", "cards"]) + ")");
  const style = (selector, prop) => page.locator(selector).evaluate((el, key) => getComputedStyle(el)[key], prop);
  assert.equal(await style("#step", "backgroundColor"), "rgb(68, 85, 102)");
  assert.equal(await style("#step", "borderRadius"), "7px");
  assert.equal(await style("#tool span", "color"), "rgb(0, 255, 0)");
  await page.locator("#tool span").evaluate(el => el.textContent = "命令执行未成功");
  assert.equal(await style("#tool span", "color"), "rgb(255, 0, 0)");
  await page.evaluate(() => document.querySelector("#final").append(document.querySelector("#step")));
  assert.equal(await style("#step", "backgroundColor"), "rgba(0, 0, 0, 0)");
  assert.equal(await style("#final", "backgroundColor"), "rgb(17, 34, 51)");
});

test("wide wallpaper stays visible above an opaque desktop window background", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.setContent(`<!doctype html><style>
    html { background: #eee } body { margin: 0; height: 100vh }
  </style><main class="main-surface" style="height:100%"></main>`);
  const theme = { art: { taskMode: "full" }, userTransparency: 44 };
  await page.evaluate(
    script + "(..." + JSON.stringify([theme, img, read("base.css"), "", "wall"]) + ")",
  );
  await page.waitForSelector('html[data-cskin-art-ready="true"]');
  // The URL can decode correctly even if a solid surface hides every pixel.
  const screenshot = await page.screenshot({ animations: "disabled" });
  const contrast = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, 0, 0, 96, 54);
    const pixels = ctx.getImageData(48, 2, 1, 50).data;
    const red = pixels.filter((_, index) => index % 4 === 0);
    return Math.max(...red) - Math.min(...red);
  }, "data:image/png;base64," + screenshot.toString("base64"));
  assert.ok(contrast > 20, `wallpaper contrast: ${contrast}`);
});
