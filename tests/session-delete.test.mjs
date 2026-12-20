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
  row.innerHTML = '<span data-thread-title>' + name + '</span><input aria-label="重命名"><button class="pin">置顶</button><button class="archive">归档</button>';
  row.__reactFiber$fixture = {dependencies:{firstContext:{memoizedValue:window.scope}}};
  document.querySelector('main').append(row);
  return row;
};
window.addPlus = row => {
  const group = document.createElement('div');
  group.className = 'codex-session-actions';
  const btn = document.createElement('button');
  btn.className = 'codex-delete-button';
  btn.textContent = 'Codex++';
  btn.addEventListener('click', () => window.plusClicks++);
  group.append(btn);
  row.append(group);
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
      main{width:260px} main>div{position:relative;height:32px}
      [data-thread-title]{display:block;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      main>div:hover [data-thread-title]{width:calc(100% - 56px)}
      .pin,.archive,.codex-session-actions{position:absolute;width:24px;height:24px;top:4px;right:4px}
      .pin,.archive{opacity:0} .pin{right:30px}
      main>div:hover :is(.pin,.archive){opacity:1}
      .codex-session-actions{right:56px;opacity:0}
      main>div:hover .codex-session-actions{opacity:1}
      .codex-delete-button{width:24px;height:24px;visibility:visible!important;overflow:hidden}
    </style><main></main><script type="module" src="/assets/app.js"></script>` }));
  await page.goto("http://codex-skin.test/index.html");
  await page.evaluate(([one, two]) => {
    window.addPlus(window.mount(`local:client-new-thread:${two}`, one, 'local', '这是一个需要为侧栏操作按钮留出空间的较长会话标题'));
    window.addPlus(window.mount(`other:${two}`, two, 'other', '不支持的主机'));
    window.addPlus(window.mount(`other:${two}`, two, 'local', '主机冲突'));
  }, [one, two]);
  const owned = page.locator("[data-cskin-session-delete-row]");
  const shortcut = page.getByRole("button", { name: "删除会话" });
  // An update can reconnect to a Codex renderer that still has the old runtime.
  await page.evaluate(() => {
    window.legacyStops = 0;
    window.__cskinSessionDelete = {
      beat: () => ({ ready: true, rows: 0 }),
      stop() { window.legacyStops++; delete window.__cskinSessionDelete; },
    };
  });
  await page.evaluate(`(${runtime})(undefined, 'first-instance')`);
  await owned.waitFor();
  assert.equal(await page.evaluate(() => window.legacyStops), 1);
  assert.equal(await page.evaluate(`(() => {
    const previous = window.__cskinSessionDelete;
    (${runtime})(undefined, 'first-instance');
    return previous === window.__cskinSessionDelete;
  })()`), true);
  assert.equal(await owned.count(), 1);
  assert.equal(await owned.locator(".codex-delete-button").isVisible(), false);
  assert.equal(await page.locator(".codex-delete-button:visible").count(), 2);

  await owned.hover();
  const layout = () => owned.evaluate(row => ({
    titleRight: row.querySelector('[data-thread-title]').getBoundingClientRect().right,
    pinOpacity: getComputedStyle(row.querySelector('.pin')).opacity,
    archiveOpacity: getComputedStyle(row.querySelector('.archive')).opacity,
    deleteLeft: document.querySelector('[data-cskin-session-delete-button]').getBoundingClientRect().left,
  }));
  const before = await layout();
  await shortcut.hover();
  assert.deepEqual(await layout(), before);
  assert.equal(await owned.locator('.codex-session-actions > [data-cskin-session-delete-button]').count(), 1);
  assert.equal(before.pinOpacity, '1');
  assert.equal(before.archiveOpacity, '1');
  assert.ok(before.titleRight < before.deleteLeft, 'title must leave room for delete');
  await owned.locator('.pin').hover();
  await shortcut.hover();
  assert.deepEqual(await layout(), before);
  await page.locator('[data-app-action-sidebar-thread-host-id="other"]').hover();
  assert.equal(await shortcut.count(), 0);
  assert.ok(await owned.locator('[data-thread-title]').evaluate(el => el.getBoundingClientRect().right) > before.titleRight);
  await owned.hover();
  assert.deepEqual(await layout(), before);
  assert.equal(await page.evaluate(`(() => {
    const previous = window.__cskinSessionDelete;
    (${runtime})(undefined, 'new-instance');
    return previous !== window.__cskinSessionDelete;
  })()`), true);
  await owned.waitFor();
  // The new runtime must acquire the row and show only one shortcut.
  await owned.locator('[data-thread-title]').hover();
  await shortcut.hover();
  assert.deepEqual(await layout(), before);
  assert.equal(await shortcut.count(), 1);
  await shortcut.click();
  await page.getByRole("button", { name: "取消" }).click();
  assert.deepEqual(await page.evaluate(() => window.deleted), []);

  // React may replace the complete row, and Codex++ may install its button later.
  await page.evaluate(two => {
    document.querySelector('[data-cskin-session-delete-row]').remove();
    window.newRow = window.mount(`local:${two}`, two, 'local', '重建的会话');
  }, two);
  await owned.waitFor();
  await owned.hover();
  await shortcut.hover();
  const standalone = await layout();
  assert.equal(standalone.pinOpacity, '1');
  assert.equal(standalone.archiveOpacity, '1');
  assert.ok(standalone.titleRight < standalone.deleteLeft, 'title must also leave room without Codex++');
  await page.evaluate(() => window.addPlus(window.newRow));
  assert.equal(await owned.locator(".codex-delete-button").isVisible(), false);
  await owned.locator('.codex-session-actions > [data-cskin-session-delete-button]').waitFor();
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
