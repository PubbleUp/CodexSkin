// @author PubbleUp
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
const image = (name) =>
  "data:image/jpeg;base64," +
  readFileSync(new URL("../public/" + name + ".jpg", import.meta.url)).toString(
    "base64",
  );
const theme = {
  id: "test",
  areas: {
    replyBg: "#113377",
    commandSuccessText: "#00ff00",
    sidebarBg: "#102030",
  },
};

async function fixture(t) {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  t.after(() => assert.deepEqual(errors, []));
  await page.setContent(`<aside class="app-shell-left-panel"></aside><main class="main-surface">
    <header class="app-header-tint"></header><div data-app-shell-main-content-top-fade></div>
    <section class="thread-scroll-container"><div data-local-conversation-user-anchor id="user">hello</div>
    <div data-local-conversation-final-assistant id="reply"><span id="stream">chunk</span></div></section>
    <div class="composer-surface-chrome"><div contenteditable="true" class="ProseMirror"></div></div></main>`);
  const mount = async (config = theme, rev = "1", art = "night") => {
    const args = [config, image(art), read("base.css"), "", rev, 60000];
    assert.equal(
      await page.evaluate(script + "(..." + JSON.stringify(args) + ")"),
      "applied",
    );
  };
  await mount();
  await page.waitForFunction(() => window.__CODEX_SKIN_ENGINE_STATE__.analysis);
  return { page, mount };
}

test("text, IME, command status, idle leases, opt-in sampling and teardown", async (t) => {
  const { page } = await fixture(t);
  const editor = page.locator(".ProseMirror");
  await editor.focus();
  await page.keyboard.type("abc");
  const session = await page.context().newCDPSession(page);
  for (const text of ["s", "shu", "shuru", "输入"]) {
    await session.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }
  await session.send("Input.insertText", { text: "输入" });
  assert.equal(await editor.textContent(), "abc输入");
  const values = await page.evaluate(async () => {
    const s = window.__CODEX_SKIN_ENGINE_STATE__;
    const m = { ...s.metrics };
    const dev = s.monitor();
    for (let i = 0; i < 100; i++) {
      document.querySelector("#stream").textContent = "message " + i;
      window.__skinLease.beat();
      await Promise.resolve();
    }
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const sample = dev.snapshot();
    dev.stop();
    return {
      frames: sample.frameMs.count,
      changes: [
        "fullScans",
        "ensureCalls",
        "predicateMatches",
        "attributeWrites",
        "styleWrites",
        "cssCompiles",
        "cssInjections",
      ].map((k) => sample[k] - m[k]),
    };
  });
  assert.ok(values.frames > 0);
  assert.deepEqual(values.changes, Array(7).fill(0));
  const card = page.locator("#card");
  await page.evaluate(() =>
    document
      .querySelector("main")
      .insertAdjacentHTML(
        "afterbegin",
        '<div id="card" data-local-conversation-item-target-ids><button>Command completed</button></div>',
      ),
  );
  assert.equal(await card.getAttribute("data-cskin-result"), "Success");
  const writes = () =>
    page.evaluate(
      () => window.__CODEX_SKIN_ENGINE_STATE__.metrics.commandWrites,
    );
  const before = await writes();
  await card.evaluate(
    (el) => (el.firstChild.firstChild.data = "Command succeeded"),
  );
  assert.equal(await writes(), before);
  await card.evaluate(
    (el) => (el.firstChild.firstChild.data = "Command failed"),
  );
  assert.equal(await card.getAttribute("data-cskin-result"), "Failure");
  await card.evaluate((el) =>
    el.removeAttribute("data-local-conversation-item-target-ids"),
  );
  assert.equal(await card.getAttribute("data-cskin-result"), null);
  await page.evaluate(() => {
    window.__CODEX_SKIN_ENGINE_STATE__.monitor();
    window.__skinLease.stop();
  });
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll("*")].some((el) =>
        el.getAttributeNames().some((n) => n.startsWith("data-cskin-")),
      ),
    ),
    false,
  );
});

test("local ownership, cached routes, inactive pages, sibling preview, remount and reuse", async (t) => {
  const { page } = await fixture(t);
  const part = (selector) =>
    page.locator(selector).getAttribute("data-cskin-ds-part");
  assert.equal(await page.locator("[data-cskin-has-11]").count(), 0);
  await page.evaluate(() => {
    document
      .querySelector("[data-app-shell-main-content-top-fade]")
      .append(document.createElement("b"));
    document.querySelector("#user").innerHTML =
      '<div class="max-w-sm rounded-2xl text-start" id="bubble"></div>';
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="codex-dialog-overlay"></div><div role="dialog"><div data-testid="image-preview-dismiss-area"><div><table></table></div></div></div>',
    );
  });
  assert.equal(await part("#user"), null);
  assert.equal(await part("#bubble"), "message");
  assert.equal(await page.locator("[data-cskin-has-11]").count(), 1);
  assert.equal(
    await page.locator(".codex-dialog-overlay[data-cskin-has-14]").count(),
    1,
  );
  await page.evaluate(() => document.querySelector("table").remove());
  assert.equal(
    await page
      .locator("[data-cskin-has-14],[data-cskin-has-15],[data-cskin-has-16]")
      .count(),
    0,
  );
  await page.evaluate(() => {
    document.querySelector("[role=dialog]").remove();
    document.querySelector("section").dataset.appShellActivePage = "false";
    document
      .querySelector("main")
      .insertAdjacentHTML(
        "afterbegin",
        '<div role="main" id="new"><div data-testid="home-icon"></div></div>',
      );
  });
  assert.equal(await part("#reply"), null);
  assert.equal(await part("#new"), "home");
  assert.equal(
    await page.evaluate(() => window.__CODEX_SKIN_ENGINE_STATE__.scope.state),
    "home",
  );
  await page.evaluate(() => {
    const thread = document.querySelector("section");
    for (let i = 0; i < 25; i++)
      thread.dataset.appShellActivePage = String(i % 2 === 0);
    document.querySelector("#new").remove();
    const reply = document.querySelector("#reply");
    reply.remove();
    thread.append(reply);
  });
  assert.equal(await part("#reply"), "message");
  assert.equal(
    await page.evaluate(() => window.__CODEX_SKIN_ENGINE_STATE__.scope.state),
    "thread",
  );
  await page.evaluate(() => {
    window.detached = document.querySelector("#reply");
    window.detached.remove();
  });
  assert.equal(
    await page.evaluate(() =>
      window.detached.hasAttribute("data-cskin-ds-part"),
    ),
    false,
  );
  await page.evaluate(() => {
    window.detached.removeAttribute("data-local-conversation-final-assistant");
    document.body.append(window.detached);
  });
  assert.equal(await part("#reply"), null);
});

test("hot palette, CSS and media updates retain the index and repair only missing sheets", async (t) => {
  const { page, mount } = await fixture(t);
  await page.evaluate(() => {
    window.first = window.__CODEX_SKIN_ENGINE_STATE__;
    window.sheet = window.first.styleSheet;
  });
  await mount();
  await mount({ ...theme, colors: { accent: "#559933" } }, "2");
  assert.equal(
    await page.evaluate(() => window.first.metrics.cssInjections),
    1,
  );
  await mount(
    { ...theme, id: "second", areas: { ...theme.areas, sidebarBg: "#884422" } },
    "3",
    "day",
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.first === window.__CODEX_SKIN_ENGINE_STATE__ &&
        window.sheet === window.first.styleSheet,
    ),
    true,
  );
  assert.equal(
    await page
      .locator("aside")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(136, 68, 34)",
  );
  assert.equal(
    await page.evaluate(() => window.first.metrics.cssInjections),
    2,
  );
  assert.deepEqual(
    await page.evaluate(() => {
      document.adoptedStyleSheets = [];
      window.__skinLease.beat();
      window.__skinLease.beat();
      return [
        document.adoptedStyleSheets.length,
        window.first.metrics.styleRepairs,
        window.first.metrics.fullScans,
      ];
    }),
    [1, 1, 1],
  );
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => window.__skinLease.stop());
    assert.equal(
      await page.evaluate(() => document.adoptedStyleSheets.length),
      0,
    );
    await mount(theme, String(i));
  }
});

test("hidden page defers work, resumes, and discards queued work on stop", async (t) => {
  const { page } = await fixture(t);
  const session = await page.context().newCDPSession(page);
  await session.send("Page.setWebLifecycleState", { state: "frozen" });
  await session.send("Page.setWebLifecycleState", { state: "active" });
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => {
    const main = document.querySelector("main");
    main.insertAdjacentHTML(
      "beforeend",
      '<section id="batch">' +
        '<div data-message-author-role="assistant"><span>More</span></div>'.repeat(
          600,
        ) +
        "</section>",
    );
  });
  assert.equal(await page.locator("#batch [data-cskin-ds-part]").count(), 0);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll("#batch [data-cskin-ds-part=message]")
        .length === 600,
  );
  await page.evaluate(() => {
    document.querySelector("#batch").remove();
    document.querySelector("aside").hidden = true;
    window.__skinLease.stop();
  });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(
    await page.evaluate(
      () => document.querySelectorAll("[data-cskin-ds-part]").length,
    ),
    0,
  );
  assert.equal(
    await page.evaluate(() => document.adoptedStyleSheets.length),
    0,
  );
});
