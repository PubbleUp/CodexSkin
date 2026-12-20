import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const runtime = readFileSync(new URL("../runtime/session-delete.js", import.meta.url), "utf8");
const browserOptions = process.platform === "win32" ? { channel: "msedge" } : {};
const one = "01910101-1111-7111-8111-111111111111";
const two = "01920202-2222-7222-8222-222222222222";
const entry = `
window.opened = [];
window.deleted = [];
window.plusClicks = 0;
window.scope = { scope: {__scopeBrand:'AppScope'}, resolve(){}, get(signal, target){
  return signal === allowed && target.hostId === 'local';
}};
window.mount = (key, id, host = 'local', name = '测试会话') => {
  const row = document.createElement('div');
  row.setAttribute('data-app-action-sidebar-thread-id', key);
  row.setAttribute('data-app-action-sidebar-thread-host-id', host);
  row.setAttribute('data-sidebar-archive-thread-id', id);
  row.tabIndex = 0;
  row.innerHTML = '<span>' + name + '</span><input aria-label="重命名"><button class="archive">归档</button>';
  row.__reactFiber$fixture = {dependencies:{firstContext:{memoizedValue:window.scope}}};
  document.querySelector('main').append(row);
  return row;
};
window.addPlus = row => {
  const btn = document.createElement('button');
  btn.className = 'codex-delete-button';
  btn.textContent = 'Codex++';
  btn.addEventListener('click', () => window.plusClicks++);
  row.append(btn);
};
const allowed = {};
const action = (m, out) => {
  async function open(scope, targets, { returnFocusTo } = {}) {
    if (!targets.every(t => scope.get(allowed, t))) return;
    returnFocusTo?.focus();
    const DeleteThreadDialog = document.createElement('dialog');
    const setPending = () => {};
    const onRetry = () => {};
    window.opened.push(targets[0]);
    DeleteThreadDialog.innerHTML = '<button>取消</button><button>确认删除</button>';
    DeleteThreadDialog.firstElementChild.onclick = () => DeleteThreadDialog.remove();
    DeleteThreadDialog.lastElementChild.onclick = () => { window.deleted.push(targets[0]); returnFocusTo.remove(); DeleteThreadDialog.remove(); };
    document.body.append(DeleteThreadDialog);
    DeleteThreadDialog.showModal();
  }
  Object.assign(out,{ launch:open, canDelete:allowed });
};
export const __webpack_require__ = () => { const out = {}; action(null,out); return out; };
__webpack_require__.m = { fixture:action };
`;

test("sidebar deletion gives Codex Skin priority, still uses native confirmation, and releases on stop", async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/assets/app.js", route => route.fulfill({ contentType: "text/javascript", body: entry }));
  await page.route("**/index.html", route => route.fulfill({ contentType: "text/html", body: `
    <style>
      main{width:260px} main>div{position:relative;height:32px} .archive,.codex-delete-button{position:absolute;width:24px;height:24px;top:4px;right:4px}
      .codex-delete-button{right:30px;visibility:visible!important;overflow:hidden}
    </style><main></main><script type="module" src="/assets/app.js"></script>` }));
  await page.goto("http://codex-skin.test/index.html");
  await page.evaluate(([one, two]) => {
    window.addPlus(window.mount(`local:client-new-thread:${two}`, one));
    window.addPlus(window.mount(`other:${two}`, two, 'other', '不支持的主机'));
    window.addPlus(window.mount(`other:${two}`, two, 'local', '主机冲突'));
  }, [one, two]);
  const owned = page.locator("[data-cskin-session-delete-row]");
  const shortcut = page.getByRole("button", { name: "删除会话" });
  await page.evaluate(`(${runtime})()`);
  await owned.waitFor();
  assert.equal(await owned.count(), 1);
  assert.equal(await owned.locator(".codex-delete-button").isVisible(), false);
  assert.equal(await page.locator(".codex-delete-button:visible").count(), 2);

  await owned.hover();
  await shortcut.click();
  await page.getByRole("button", { name: "取消" }).click();
  assert.deepEqual(await page.evaluate(() => window.deleted), []);

  // React may replace the complete row, and Codex++ may install its button later.
  await page.evaluate(two => {
    document.querySelector('[data-cskin-session-delete-row]').remove();
    window.newRow = window.mount(`local:${two}`, two, 'local', '重建的会话');
  }, two);
  await owned.waitFor();
  await page.evaluate(() => window.addPlus(window.newRow));
  assert.equal(await owned.locator(".codex-delete-button").isVisible(), false);
  await owned.locator("input").press("Delete");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await owned.press("Delete");
  await page.getByRole("button", { name: "确认删除" }).click();
  assert.deepEqual(await page.evaluate(() => ({ opened: window.opened, deleted: window.deleted, plus: window.plusClicks })), {
    opened: [{ hostId: "local", threadId: one }, { hostId: "local", threadId: two }],
    deleted: [{ hostId: "local", threadId: two }],
    plus: 0,
  });

  await page.evaluate(one => window.addPlus(window.mount(`local:${one}`, one)), one);
  await owned.waitFor();
  await page.evaluate(() => window.__cskinSessionDelete.stop());
  assert.equal(await owned.count(), 0);
  assert.equal(await page.locator("[data-cskin-session-delete-button]").count(), 0);
  assert.equal(await page.locator(".codex-delete-button:visible").count(), 3);
  await page.evaluate(`(${runtime})(150)`);
  await owned.waitFor();
  await owned.waitFor({ state: "detached" });
  assert.equal(await page.locator(".codex-delete-button:visible").count(), 3);
});
