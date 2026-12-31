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
        id: "live-theme",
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
    // A replaced release keeps its theme ID but must use the new colors.
    args[0].areas.sidebarBg = "#775533";
    args[4] = "v2";
    args[5] = 500;
    assert.equal(await mount(), "applied");
    assert.equal(await bg("aside"), "rgb(119, 85, 51)");
    assert.equal(await page.locator("textarea").inputValue(), "hello");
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

test("first prompt paints one layer during a busy home-to-thread transition", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main class="main-surface"><div role="main"></div></main>');
  const theme = { areas: { promptBg: "#123456", promptText: "#abcdef" } };
  await page.evaluate(`${script}(...${JSON.stringify([theme, img, read("base.css"), "", "first"])})`);
  const frames = await page.evaluate(async () => {
    const main = document.querySelector("main");
    const samples = [];
    for (const state of ["pending", "anchor", "role", "anchor"]) {
      await new Promise(requestAnimationFrame);
      // Force the incremental engine to defer the transcript until after this paint.
      main.innerHTML = '<div data-message-author-role="assistant"></div>'.repeat(120) +
        `<section ${state === "anchor" ? "data-local-conversation-user-anchor" : ""}>
          <div ${state === "role" ? 'data-message-author-role="user"' : ""}>
            <div class="max-w-full rounded-2xl text-start"><span data-user-message-bubble>Hello</span></div>
          </div>
        </section>`;
      await Promise.resolve();
      const nodes = [...main.querySelectorAll("section,section *")];
      samples.push(nodes.map(el => getComputedStyle(el).backgroundColor));
    }
    return samples;
  });
  const clear = "rgba(0, 0, 0, 0)";
  for (const frame of frames) {
    assert.deepEqual(frame, [clear, clear, "rgb(18, 52, 86)", clear]);
  }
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

test("new chat composer body lets the themed surface show through", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <style>
      .ComposerLayoutRoot-native { --composer-layout-surface-fill: #353535; }
      .ComposerSurface-native { background-color: var(--composer-layout-surface-fill); }
    </style>
    <main class="main-surface"><div role="main">
      <div data-testid="home-icon"></div>
      <div data-codex-composer-root data-composer-placement="home">
        <div class="ComposerLayoutRoot-native" data-composer-surface-variant="default" data-composer-radius-variant="default">
          <div class="ComposerLayoutBody-native ComposerSurface-native" data-composer-body>
            <div contenteditable="true" class="ProseMirror"></div>
          </div>
        </div>
      </div>
    </div></main>`);
  const bg = (selector) =>
    page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(await bg("[data-composer-body]"), "rgb(53, 53, 53)");

  const theme = { appearance: "dark", colors: { panel: "#142235" }, transparency: { panel: 25 } };
  const args = [theme, img, read("base.css"), "", "new-chat"];
  assert.equal(await page.evaluate(`${script}(...${JSON.stringify(args)})`), "applied");
  assert.equal(await bg('[data-cskin-ds-part="composer"]'), "rgba(20, 34, 53, 0.75)");
  assert.equal(await bg("[data-composer-body]"), "rgba(0, 0, 0, 0)");

  await page.evaluate(() => window.__skinLease.stop());
  assert.equal(await bg("[data-composer-body]"), "rgb(53, 53, 53)");
});


test("composer suggestions and queued messages share a panel independent of menus", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<main class="main-surface">
    <div role="menu">Menu</div>
    <div data-composer-overlay-floating-ui="true"><ol>Annotations</ol></div>
    <div data-composer-rail-item id="other">Other</div>
  </main>`);
  const theme = {
    areas: {
      menuBg: "#123456", overlayBg: "#224466", overlayBorder: "#884422",
      overlayText: "#112233", overlayMuted: "#667788", overlayRadius: 9, overlayBlur: 6,
      overlayHoverBg: "#112244", overlaySelectedBg: "#334455",
    },
    transparency: { overlayBg: 25, overlayBorder: 50 },
  };
  await page.evaluate(script + "(..." + JSON.stringify([theme, img, read("base.css"), "", "overlay"]) + ")");
  await page.locator("main").evaluate(el => el.insertAdjacentHTML("beforeend", `
    <div data-composer-overlay-floating-ui="true"><div id="picker">
      <div role="listbox" data-mention-list-scroll-area>
        <button role="option" aria-selected="true">File</button>
        <button data-list-navigation-item aria-current="true">Skill</button>
        <div class="text-codex-description">Add</div>
      </div>
    </div></div>
    <div data-composer-rail-item id="queue">
      <div class="vertical-scroll-fade-mask min-h-token-button-composer scrollbar-stable"><div>Queued</div></div>
    </div>`));
  const style = (selector, prop = "backgroundColor") =>
    page.locator(selector).evaluate((el, key) => getComputedStyle(el)[key], prop);
  for (const selector of ["#picker", "#queue"]) {
    assert.equal(await style(selector), "color(srgb 0.133333 0.266667 0.4 / 0.75)", selector);
    assert.equal(await style(selector, "borderColor"), "color(srgb 0.533333 0.266667 0.133333 / 0.5)");
    assert.equal(await style(selector, "borderRadius"), "9px");
    assert.equal(await style(selector, "backdropFilter"), "blur(6px)");
  }
  assert.equal(await style("[role=listbox]"), "rgba(0, 0, 0, 0)");
  assert.equal(await style("[role=option]", "color"), "rgb(17, 34, 51)");
  assert.equal(await style(".text-codex-description", "color"), "rgb(102, 119, 136)");
  assert.equal(await style("[role=option]"), "rgb(51, 68, 85)");
  assert.equal(await style("[aria-current]"), "rgb(51, 68, 85)");
  await page.locator("[role=option]").hover();
  assert.equal(await style("[role=option]"), "rgb(17, 34, 68)");
  assert.equal(await style("[role=menu]"), "rgb(18, 52, 86)");
  assert.equal(await style("ol"), "rgba(0, 0, 0, 0)");
  assert.equal(await style("#other"), "rgba(0, 0, 0, 0)");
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
    .macos-window-backdrop { position: fixed; inset: 0; z-index: -1; background: #eee; opacity: 0 }
  </style><main class="main-surface" style="height:100%"></main><div class="macos-window-backdrop"></div>`);
  const theme = { art: { taskMode: "full" }, userTransparency: 44 };
  await page.evaluate(
    script + "(..." + JSON.stringify([theme, img, read("base.css"), "", "wall"]) + ")",
  );
  await page.waitForSelector('html[data-cskin-art-ready="true"]');
  const backdrop = page.locator(".macos-window-backdrop");
  const focused = await page.screenshot({ animations: "disabled" });
  await backdrop.evaluate((el) => { el.style.opacity = "1"; });
  // The URL can decode correctly even if a solid surface hides every pixel.
  const screenshot = await page.screenshot({ animations: "disabled" });
  assert.ok(focused.equals(screenshot), "the native backdrop must stay beneath the wallpaper when opaque");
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
  await page.evaluate(() => window.__skinLease.stop());
  assert.equal(await backdrop.evaluate((el) => getComputedStyle(el).zIndex), "-1");
});

test("summary colors cover the whole dock and its title without tinting other panels", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>
    .edge { border-left: 1px solid var(--color-border, #777); }
    .section-title, .section-title::before { background: #333; }
  </style><header data-app-shell-titlebar>
    <div id="title" class="end-0 border-s edge"><div><h2 class="pe-24">摘要</h2></div></div>
  </header><main class="main-surface"></main>
  <aside id="summary" data-app-shell-focus-area="right-panel" data-pip-obstacle="thread-summary-panel">
    <div class="edge"><div data-summary-panel-variant="summary">
      <section><header class="section-title"><span>来源</span></header></section>
    </div></div>
  </aside>
  <aside id="other" data-app-shell-focus-area="right-panel"><section><header class="section-title">Diff</header></section></aside>`);
  const theme = {
    areas: { summaryBg: "#123456", summaryText: "#ffeecc", summaryBorder: "#00ff88" },
    transparency: { summaryBg: 25 },
  };
  const args = [theme, img, read("base.css"), "", "summary"];
  assert.equal(await page.evaluate(`${script}(...${JSON.stringify(args)})`), "applied");
  const style = (selector, property) =>
    page.locator(selector).evaluate((el, key) => getComputedStyle(el)[key], property);
  for (const selector of ["#summary", "#title"]) {
    assert.equal(await style(selector, "backgroundColor"), "color(srgb 0.0705882 0.203922 0.337255 / 0.75)");
  }
  assert.equal(await style("#title h2", "color"), "rgb(255, 238, 204)");
  assert.equal(await style("#summary span", "color"), "rgb(255, 238, 204)");
  assert.equal(await style("#summary .edge", "borderLeftColor"), "rgb(0, 255, 136)");
  assert.equal(await style("#summary .section-title", "backgroundColor"), "rgba(0, 0, 0, 0)");
  assert.equal(await style("#other .section-title", "backgroundColor"), "rgb(51, 51, 51)");
  await page.evaluate(() => window.__skinLease.stop());
  assert.equal(await style("#summary .section-title", "backgroundColor"), "rgb(51, 51, 51)");
});

test("conversation navigation colors retain native marker motion and isolate the hover preview", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>
    #rail {position:absolute;top:50px;right:30px;display:flex;flex-direction:column}
    #rail button {display:flex;align-items:center;width:36px;height:10px;padding:0;border:0;background:none}
    .Marker-native {display:flex;width:30px;height:2px;color:#777;opacity:.4}
    .Marker-native::before {content:"";width:26px;height:100%;background:currentColor;transform:scaleX(.2308);transform-origin:0 center}
    button[aria-current="true"] .Marker-native {opacity:.6;color:#aaa}
    button:hover .Marker-native::before {transform:scaleX(1)}
    #preview {background:#333;color:#eee;border-radius:12px;padding:8px}
    #unrelated {color:#f00}
  </style><main class="main-surface"><nav id="rail" data-thread-user-message-navigation-rail-list data-floating-navigation-rail-list>
    <button id="normal" data-thread-user-message-navigation-item-id="1"><span class="Marker-native"></span></button>
    <button id="active" data-thread-user-message-navigation-item-id="2" aria-current="true"><span class="Marker-native"></span></button>
    <button id="bookmark" data-thread-user-message-navigation-item-id="3"><span class="Marker-native" data-bookmarked></span></button>
  </nav><button id="unrelated"><span>Other</span></button></main>
  <div id="popup" role="dialog"><div id="preview" data-thread-user-message-navigation-tooltip-preview>
    <p id="preview-text">Message preview</p><button id="saved" aria-pressed="true">Bookmark</button>
  </div></div>`);
  const mount = async (theme, rev) => {
    assert.equal(await page.evaluate(`${script}(...${JSON.stringify([theme,img,read("base.css"),"",rev])})`), "applied");
  };
  const css = (selector, prop, pseudo = null) => page.locator(selector).evaluate((el, [key, pseudo]) => getComputedStyle(el, pseudo)[key], [prop, pseudo]);
  for (const appearance of ["light", "dark"]) {
    await mount({ appearance }, appearance);
    assert.equal(await css("#normal span", "opacity"), "1");
    const contrast = await page.locator("#normal span").evaluate(el => {
      const ctx = document.createElement("canvas").getContext("2d");
      const luminance = color => {
        ctx.fillStyle = color;
        ctx.fillRect(0,0,1,1);
        const rgb = [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(x => {
          const v=x/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
        });
        return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
      };
      const a=luminance(getComputedStyle(el).color);
      const b=luminance(getComputedStyle(document.documentElement).getPropertyValue("--cskin-ds-bg").trim());
      return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    assert.ok(contrast >= 3, `${appearance} marker contrast: ${contrast}`);
    assert.notEqual(await css("#normal span", "color"), await css("#active span", "color"));
  }
  const theme = { areas: { railMarker:"#456789", railActive:"#89abcd", railHover:"#eeddcc", railBookmark:"#18a456", railPreviewBg:"#224466", railPreviewText:"#ffeecc", railPreviewBorder:"#887766" }, transparency: { railPreviewBg:25, railPreviewBorder:50 } };
  await mount(theme, "custom-rail");
  assert.equal(await css("#normal span", "color"), "rgb(69, 103, 137)");
  assert.equal(await css("#active span", "color"), "rgb(137, 171, 205)");
  assert.equal(await css("#bookmark span", "color"), "rgb(24, 164, 86)");
  const normalTransform = await css("#normal span", "transform", "::before");
  await page.locator("#normal").hover();
  assert.equal(await css("#normal span", "color"), "rgb(238, 221, 204)");
  assert.notEqual(await css("#normal span", "transform", "::before"), normalTransform);
  assert.equal(await css("#active span", "color"), "rgb(69, 103, 137)");
  await page.mouse.move(1,1);
  await page.locator("#bookmark").evaluate(el => el.setAttribute("data-scrub-target",""));
  assert.equal(await css("#bookmark span", "color"), "rgb(238, 221, 204)");
  await page.locator("#bookmark").evaluate(el => el.removeAttribute("data-scrub-target"));
  assert.equal(await css("#active span", "color"), "rgb(137, 171, 205)");
  assert.equal(await css("#preview", "backgroundColor"), "color(srgb 0.133333 0.266667 0.4 / 0.75)");
  assert.equal(await css("#preview-text", "color"), "rgb(255, 238, 204)");
  assert.equal(await css("#preview", "outlineColor"), "color(srgb 0.533333 0.466667 0.4 / 0.5)");
  assert.equal(await css("#saved", "color"), "rgb(24, 164, 86)");
  assert.equal(await css("#popup", "backgroundColor"), "rgba(0, 0, 0, 0)");
  assert.equal(await css("#unrelated", "color"), "rgb(255, 0, 0)");
  // Reproduce Codex++ shifting a Radix popover across the rail, both before and after a side flip.
  await page.addStyleTag({ content: `
    html[data-codex-plus-activity-overlay-right="true"] [data-radix-popper-content-wrapper]:has([data-thread-user-message-navigation-tooltip-preview]) {
      translate:calc(-100% - 8px) !important;
    }` });
  await page.evaluate(() => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-radix-popper-content-wrapper', '');
    wrapper.style.cssText = 'position:fixed;left:0;top:0;width:320px';
    document.body.append(wrapper);
    wrapper.append(document.querySelector('#popup'));
    document.documentElement.dataset.codexPlusActivityOverlayRight = 'true';
  });
  for (const [side, width, inset] of [['left', 36, 30], ['right', 36, 380], ['right', 42, 420], ['left', 42, 30]]) {
    const gap = await page.evaluate(([side, width, inset]) => {
      const rail = document.querySelector('#rail');
      rail.style.right = `${inset}px`;
      rail.querySelectorAll('button').forEach(el => el.style.width = `${width}px`);
      const rect = rail.getBoundingClientRect();
      const popup = document.querySelector('#popup');
      popup.dataset.side = side;
      const wrapper = popup.parentElement;
      wrapper.style.setProperty('--radix-popper-anchor-width', `${rect.width}px`);
      wrapper.style.transform = `translate(${side === 'right' ? rect.right : rect.left - wrapper.offsetWidth}px, 50px)`;
      return rect.left - document.querySelector('#preview').getBoundingClientRect().right;
    }, [side, width, inset]);
    assert.equal(gap, 8, `preview gap with ${side} placement and ${width}px rail`);
  }
  await page.evaluate(() => delete document.documentElement.dataset.codexPlusActivityOverlayRight);
  assert.equal(await css('[data-radix-popper-content-wrapper]', 'translate'), 'none');
  await page.evaluate(() => window.__skinLease.stop());
  assert.equal(await css("#normal span", "opacity"), "0.4");
  assert.equal(await css("#preview", "backgroundColor"), "rgb(51, 51, 51)");
});

test("wallpaper layouts work on the wide and conversation surfaces", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main class="main-surface" style="min-height:300px">Chat</main>');
  const square = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 40;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#18a456";
    ctx.fillRect(0, 0, 40, 40);
    return canvas.toDataURL();
  });
  const mount = async (layout, source = square) => {
    const theme = { art: { taskMode: "full" }, wall: { layout } };
    const args = [theme, source, read("base.css"), "", layout || "old"];
    assert.equal(await page.evaluate(`${script}(...${JSON.stringify(args)})`), "applied");
    await page.waitForSelector('html[data-cskin-art-ready="true"]', { state: "attached", timeout: 5000 });
  };
  const wallpaper = (selector) => page.locator(selector).evaluate((el) => {
    const css = getComputedStyle(el, "::before");
    const last = (value) => value.split(",").at(-1).trim();
    return [
      css.backgroundImage.includes("url("),
      last(css.backgroundSize),
      last(css.backgroundRepeat),
      last(css.backgroundPosition),
    ];
  });
  for (const [layout, size] of [["stretch", "100% 100%"], ["center", "auto"], ["contain", "contain"]]) {
    await mount(layout);
    assert.deepEqual(await wallpaper("main"), [true, size, "no-repeat", "50% 50%"]);
  }
  await mount("tile");
  assert.equal(await page.locator("main").evaluate(el => getComputedStyle(el, "::after").content), "none");
  assert.deepEqual(await wallpaper("main"), [true, "auto", "repeat", "0% 0%"]);
  await mount("tile", img);
  assert.deepEqual(await wallpaper("body"), [true, "auto", "repeat", "0% 0%"]);
  await mount("contain", img);
  await mount("cover", img);
  assert.equal(await page.locator("body").evaluate(el => getComputedStyle(el, "::after").content), "none");
  await mount();
  assert.deepEqual((await wallpaper("main")).slice(0, 3), [true, "cover", "no-repeat"]);
});

test("fitted wallpaper blurs the exposed bands while keeping the original sharp", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 480, height: 360 } });
  await page.setContent(`<!doctype html><style>body { margin: 0 } main { height: 100vh }</style>
    <main class="main-surface"></main><div class="macos-window-backdrop" style="position:fixed;inset:0;z-index:-1;background:white"></div>`);
  for (const wide of [false, true]) {
    const source = await page.evaluate((wide) => {
      const canvas = document.createElement("canvas");
      canvas.width = wide ? 240 : 120;
      canvas.height = wide ? 120 : 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "blue";
      ctx.fillRect(wide ? 120 : 0, wide ? 0 : 120, 240, 240);
      return canvas.toDataURL();
    }, wide);
    for (const layout of ["contain", "center"]) {
      const theme = { art: { taskMode: "full" }, wall: { layout }, userTransparency: 100 };
      const args = [theme, source, read("base.css"), "", layout];
      await page.evaluate(`${script}(...${JSON.stringify(args)})`);
      await page.waitForSelector('html[data-cskin-art-ready="true"]', { state: "attached", timeout: 5000 });
      const shot = await page.screenshot({ animations: "disabled" });
      const [edge, left, right] = await page.evaluate(async ({ data, wide }) => {
        const image = new Image();
        image.src = data;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
        return wide ? [pixel(240, 4), pixel(236, 180), pixel(244, 180)]
          : [pixel(4, 180), pixel(240, 176), pixel(240, 184)];
      }, { wide, data: "data:image/png;base64," + shot.toString("base64") });
      const label = (wide ? "wide " : "portrait ") + layout;
      assert.ok(Math.min(edge[0], edge[2]) > edge[1] + 45, label + " edge: " + edge);
      assert.ok(left[0] > left[2] + 90 && right[2] > right[0] + 90, label + " center: " + [left, right]);
    }
  }
});

test("thread footer lets wallpaper through below the composer without clearing the editor", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
  await page.setContent(`<!doctype html><style>
    body { margin: 0 } main { height: 100vh }
    .footer { position: absolute; inset: auto 0 0; height: 120px }
    .footer::before, .footer::after { content: ""; position: absolute; inset-inline: 16px; pointer-events: none }
    .footer::before { top: 50%; bottom: 16px; background: linear-gradient(transparent, #131b29 60%) }
    .footer::after { bottom: 0; height: 16px; background: #131b29 }
    [data-composer-body] { position: relative; margin: auto; width: 320px; height: 104px; background: #103033 }
  </style><main data-app-shell-main-surface>
    <div class="footer pointer-events-none absolute"><div data-thread-scroll-footer="true">
      <div class="thread-composer-column"><div data-thread-composer-backdrop><div data-composer-body></div></div></div>
    </div></div></main>`);
  const footer = page.locator(".footer");
  const band = () => page.screenshot({ clip: { x: 20, y: 420, width: 160, height: 60 } });
  const theme = { wall: { layout: "contain" }, art: { taskMode: "ambient" } };
  const args = [theme, img, read("base.css"), "", "footer"];
  await page.evaluate(`${script}(...${JSON.stringify(args)})`);
  await page.waitForSelector('html[data-cskin-art-ready="true"]');
  await page.evaluate(async () => {
    const image = new Image();
    image.src = getComputedStyle(document.body, "::before").backgroundImage.slice(5, -2);
    await image.decode();
  });
  assert.equal(await page.locator("[data-composer-body]").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(16, 48, 51)");
  assert.deepEqual(await footer.evaluate(el => ["::before", "::after"].map(pseudo => {
    const style = getComputedStyle(el, pseudo);
    return [style.backgroundImage, style.backgroundColor];
  })), [["none", "rgba(0, 0, 0, 0)"], ["none", "rgba(0, 0, 0, 0)"]]);
  // @author PubbleUp Edge can alternate two rasterizations even when the footer stays hidden.
  // @author PubbleUp Keep the exact PNG assertion against the original visible frame.
  const actual = await band();
  await footer.evaluate(el => { el.style.visibility = "hidden"; });
  let reference = await band();
  for (let attempt = 0; attempt < 5 && !actual.equals(reference); attempt++) {
    reference = await band();
  }
  assert.ok(actual.equals(reference), "the exposed bottom band must match the unobstructed wallpaper");
  await footer.evaluate(el => { el.style.visibility = ""; });
  await page.evaluate(() => window.__skinLease.stop());
  assert.match(await footer.evaluate(el => getComputedStyle(el, "::before").backgroundImage), /linear-gradient/);
  assert.equal(await footer.evaluate(el => getComputedStyle(el, "::after").backgroundColor), "rgb(19, 27, 41)");
});
