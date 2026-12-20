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
test("chat follows workspace, overrides later Codex++ widths and releases them", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  const p = await b.newPage({ viewport: { width: 2560, height: 800 } });
  await p.setContent(
    `<style>body{margin:0} section{margin-left:372px}</style><main class="group/thread-scroll-layout"><div class="thread-scroll-container"><div data-thread-user-message-navigation-content style="margin:auto;max-width:900px">chat</div></div><section class="thread-composer-column"><div style="margin:auto;max-width:900px">input</div></section></main>`,
  );
  const measure = () =>
    p
      .locator("[data-thread-user-message-navigation-content],section>div")
      .evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return [r.x + r.width / 2, r.width];
        }),
      );
  assert.deepEqual(await measure(), [
    [1280, 900],
    [1466, 900],
  ]);
  await p.evaluate(`(${read("chat.js")})(1400)`);
  await p.evaluate(() =>
    document
      .querySelectorAll("[data-cskin-chat]")
      .forEach((el) => (el.style.maxWidth = "800px")),
  );
  assert.deepEqual(await measure(), [
    [1466, 1400],
    [1466, 1400],
  ]);
  await p.setViewportSize({ width: 1000, height: 800 });
  await p.waitForFunction(
    () =>
      document
        .querySelector("[data-thread-user-message-navigation-content]")
        .getBoundingClientRect().x === 372,
    null,
    { timeout: 2000 },
  );
  assert.deepEqual(await measure(), [
    [686, 628],
    [686, 628],
  ]);
  await p.evaluate(() => window.__cskinChat.stop());
  assert.deepEqual(await measure(), [
    [500, 800],
    [686, 628],
  ]);
});
test("profile overrides later account labels, menu mounts and restores on stop", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  const p = await b.newPage();
  await p.setContent(
    `<button aria-haspopup="menu" class="has-data-profile-label-with-subtitle" aria-controls="account"><span><svg></svg><span id="old">Original</span></span></button>`,
  );
  const avatar = await p.evaluate(() =>
    document.createElement("canvas").toDataURL(),
  );
  const profile = {
    name: "Example",
    username: "sample",
    email: "sample@example.org",
    avatar,
  };
  assert.equal(
    await p.evaluate(
      `(${read("profile.js").trim().replace(/;$/, "")})(${JSON.stringify(profile)},'v1')`,
    ),
    true,
  );
  await p.evaluate(() => {
    document.querySelector("#old").textContent = "Later";
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="account" role="menu"><div role="menuitem" data-disabled>Original</div></div>',
    );
  });
  await p.waitForSelector('[data-cskin-profile-card="menu"]', {
    timeout: 2500,
  });
  assert.equal(await p.locator("#old").isVisible(), false);
  assert.equal(await p.locator("button").innerText(), "Example");
  assert.equal(await p.locator("#account").innerText(), "Example\nPro · 本地");
  assert.equal(await p.locator("img").count(), 2);
  await p.evaluate(() => window.__cskinProfile.stop());
  assert.equal(await p.locator("button").innerText(), "Later");
  assert.equal(await p.locator("#account").innerText(), "Original");
});

test("profile starts at the left padding and keeps the native plan and menu actions", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  const p = await b.newPage();
  await p.setContent(`<style>button{display:flex;width:360px;padding:8px;justify-content:center;border:0}button>span{display:flex;justify-content:center;width:100%}</style>
    <button aria-haspopup="menu" class="has-data-profile-label-with-subtitle" aria-controls="menu"><span><span id="avatar">A</span><span>Native</span></span></button>
    <div role="menu" id="menu"><div><div role="menuitem" data-disabled>Native<span id="plan">Plan</span></div><div role="menuitem" id="action" onclick="this.textContent='opened'">Settings</div></div></div>`);
  await p.evaluate(
    `(${read("profile.js").trim().replace(/;$/, "")})({name:'Alias'},'v2')`,
  );
  const x = async (sel) => (await p.locator(sel).boundingBox()).x;
  assert.equal(await x("#avatar"), (await x("button[aria-controls=menu]")) + 8);
  assert.ok(
    (await x('[data-cskin-profile-card="sidebar"]')) > (await x("#avatar")),
  );
  assert.equal(await p.locator("#plan").isVisible(), true);
  await p.locator("#action").click({ timeout: 2000 });
  assert.equal(await p.locator("#action").innerText(), "opened");
  await p.evaluate(() => window.__cskinProfile.stop());
  assert.equal(await p.locator("button").textContent(), "ANative");
  assert.equal(await p.locator("[data-cskin-profile-card]").count(), 0);
});

test("native profile uses one compact row, live plan and custom avatar", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  const p = await b.newPage();
  await p.setContent(`<style>[data-menu-row-content]{display:flex;align-items:center;gap:6px;font:13px/18.56px sans-serif;padding:5px 8px}[data-leading-icon-slot]{display:flex;justify-content:center;align-items:center;width:16px;height:16px}#labels{display:flex;flex-direction:column}#tier{font:12px/14px sans-serif}</style>
 <button aria-haspopup="menu" class="has-data-profile-label-with-subtitle" aria-controls="account"><span><svg></svg><span>Native</span></span></button>
 <div role="menu" id="account"><div><div role="menuitem" data-disabled><div data-menu-row-content><span data-leading-icon-slot><span>A</span></span><div id="labels"><span>Native</span><span id="tier">Plan</span></div></div></div><div role="menuitem">Settings</div></div></div>`);
  const avatar = await p.evaluate(() =>
    document.createElement("canvas").toDataURL(),
  );
  const profile = {
    name: "Alias",
    avatar,
    username: "private",
    email: "hidden@example.org",
  };
  await p.evaluate(
    `(${read("profile.js").trim().replace(/;$/, "")})(${JSON.stringify(profile)},'v3')`,
  );
  const row = p.locator("[data-menu-row-content]");
  assert.equal(await row.innerText(), "Alias\nPlan");
  assert.equal(Math.round((await row.boundingBox()).height), 43);
  const img = await row.locator("img").boundingBox();
  assert.equal(img.width, 20);
  assert.equal(img.height, 20);
  assert.equal((await p.locator("#labels").boundingBox()).x - img.x, 24);
  await p.locator("#tier").evaluate((el) => (el.textContent = "Updated"));
  assert.equal(await row.innerText(), "Alias\nUpdated");
  await p.evaluate(() => window.__cskinProfile.stop());
  assert.equal(await p.locator("#labels").innerText(), "Native\nUpdated");
});

test("compact account menu fills gaps, yields to native items and restores cleanly", async (t) => {
  const b = await chromium.launch(browserOptions);
  t.after(() => b.close());
  const p = await b.newPage();
  await p.setContent(`<button aria-haspopup="menu" class="has-data-profile-label-with-subtitle" aria-controls="account"><span><span>A</span><span>Native</span></span></button>
 <div role="menu" id="account"><div><div role="menuitem" data-disabled><div data-menu-row-content><span>Default</span></div></div><hr><div role="menuitem">显示智能伙伴</div><div role="menuitem">设置</div><hr><div role="menuitem">帮助</div></div></div>`);
  const before = await p.locator("#account").innerHTML();
  await p.evaluate(
    `(${read("profile.js").trim().replace(/;$/, "")})({name:'Alias',email:'local@example.org'},'v4')`,
  );
  const menu = p.locator("#account");
  assert.equal(await menu.locator("[role=menuitem]").count(), 9);
  assert.match(await menu.innerText(), /Pro · 本地/);
  const click = async (id) =>
    menu.locator(`[data-cskin-local=${id}]`).click({ timeout: 2000 });
  await click("profile");
  assert.match(await menu.innerText(), /local@example.org/);
  await click("usage");
  assert.match(await menu.innerText(), /暂无数据/);
  await menu.evaluate((el) =>
    el.firstElementChild.insertAdjacentHTML(
      "beforeend",
      '<div id="native-usage" role="menuitem">剩余用量</div>',
    ),
  );
  await p.waitForSelector("[data-cskin-local=usage]", {
    state: "detached",
    timeout: 2000,
  });
  await click("exit");
  await p.waitForSelector("[data-cskin-profile-card=sidebar]", {
    state: "detached",
    timeout: 2000,
  });
  await click("exit");
  await p.waitForSelector("[data-cskin-profile-card=sidebar]", {
    timeout: 2000,
  });
  await p.evaluate(() => {
    window.__cskinProfile.stop();
    document.querySelector("#native-usage").remove();
  });
  assert.equal(await menu.innerHTML(), before);
});
