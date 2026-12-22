import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import shortcutFromEvent from "../runtime/shortcut.js";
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
  row.dataset.codexDeleteRow = 'true';
  row.style.setProperty('--codex-session-title-max-width', '164px');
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

test("sidebar hides only injected delete actions, uses keyboard focus and releases on stop", async (t) => {
  const browser = await chromium.launch(browserOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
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
      [data-codex-delete-row="true"]:is(:hover,:focus-within) [data-thread-title]{max-width:var(--codex-session-title-max-width)}
      .codex-delete-button{display:block!important;width:24px;height:24px;visibility:visible!important;overflow:hidden}
    </style><main></main><script type="module" src="/assets/app.js"></script>` }));
  await page.goto("http://codex-skin.test/index.html");
  await page.evaluate(([one, two]) => {
    window.addPlus(window.mount(`local:client-new-thread:${two}`, one, 'local', '这是一个需要为侧栏操作按钮留出空间的较长会话标题'));
    window.addPlus(window.mount(`other:${two}`, two, 'other', '不支持的主机'));
    window.addPlus(window.mount(`other:${two}`, two, 'local', '主机冲突'));
  }, [one, two]);
  const install = (binding, revision = "test", lease = 22000) =>
    page.evaluate(`(${runtime})(${lease},${JSON.stringify(revision)},${JSON.stringify(binding)},${shortcutFromEvent})`);
  const rows = page.locator("main:first-of-type > div");
  const first = rows.first();
  const dialog = page.getByRole("dialog");
  const layout = row => row.evaluate(el => ["[data-thread-title]", ".pin", ".archive"].map(selector => {
    const node = el.querySelector(selector);
    return [node.offsetLeft, node.offsetWidth, getComputedStyle(node).opacity];
  }));
  await page.evaluate(two => {
    window.mount(`local:${two}`, two);
    document.body.insertAdjacentHTML('beforeend', '<button class="codex-delete-button">归档页</button>');
    window.legacyStops = 0;
    window.__cskinSessionDelete = { stop() { window.legacyStops++; delete window.__cskinSessionDelete; } };
  }, two);
  const second = rows.nth(3);
  await second.hover();
  const baseline = await layout(second);
  await install(null);
  assert.equal(await page.evaluate(() => window.legacyStops), 1);
  await first.hover();
  assert.deepEqual(await layout(first), baseline);
  assert.equal(await page.locator('main .codex-delete-button:visible, [data-cskin-session-delete-button]').count(), 0);
  assert.equal(await page.locator('body > .codex-delete-button').isVisible(), true);
  assert.equal(await first.locator('.codex-session-actions').isVisible(), false);
  await first.press('Delete');
  assert.equal(await dialog.count(), 0);

  await install('Delete');
  await page.waitForFunction(() => window.__cskinSessionDelete.beat().rows === 2);
  await rows.nth(1).press('Delete');
  await rows.nth(2).press('Delete');
  await first.locator('input').press('Delete');
  await first.locator('.pin').press('Delete');
  await first.press('Shift+Delete');
  await first.evaluate(el => el.insertAdjacentHTML('beforeend', '<div contenteditable data-interactive-row-link>重命名</div>'));
  await first.locator('[contenteditable]').press('Delete');
  assert.equal(await dialog.count(), 0);
  // Real Codex focuses a conversation region and then the composer on navigation.
  await first.evaluate(row => {
    row.querySelector('input').remove();
    row.querySelector('[contenteditable]').remove();
    row.setAttribute('role', 'button');
    document.body.insertAdjacentHTML('beforeend', '<main role="region" tabindex="-1"></main><div role="textbox" contenteditable data-composer-markdown>draft</div>');
    row.addEventListener('click', () => {
      document.querySelector('[role="region"]').focus();
      setTimeout(() => {
        document.querySelector('[data-composer-markdown]').focus();
        window.navigationDone = true;
      }, 60);
    });
  });
  await first.locator('[data-thread-title]').click();
  await page.waitForFunction(() => window.navigationDone);
  await page.waitForSelector('main > div:first-child:focus');
  await page.locator('[data-composer-markdown]').click();
  await page.keyboard.press('Delete');
  assert.equal(await dialog.count(), 0);
  await page.evaluate(() => { window.navigationDone = false; });
  await first.locator('[data-thread-title]').click();
  await page.waitForFunction(() => window.navigationDone);
  await page.waitForSelector('main > div:first-child:focus');
  await second.hover();
  assert.deepEqual(await layout(second), baseline);
  await page.keyboard.down('Delete');
  await page.getByRole('button', { name: '取消' }).click();
  await first.focus();
  await page.keyboard.down('Delete');
  await page.keyboard.up('Delete');
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.opened), [{ hostId: 'local', threadId: one }]);
  assert.deepEqual(await page.evaluate(() => window.deleted), []);

  // Rebuilt rows, late Codex++ injection, and a group shared with another action.
  await second.evaluate((row, two) => {
    row.remove();
    const next = window.mount(`local:${two}`, two);
    window.addPlus(next);
    const button = next.querySelector('.codex-delete-button');
    button.className = '';
    button.dataset.codexPlusRowAction = 'builtin:session-delete:rowAction:session-delete';
  }, two);
  await second.hover();
  assert.deepEqual(await layout(second), baseline);
  assert.equal(await second.locator('[data-codex-plus-row-action]').isVisible(), false);
  await second.locator('.codex-session-actions').evaluate(group => group.insertAdjacentHTML('afterbegin','<button>更多</button>'));
  assert.equal(await second.getByRole('button', {name:'更多'}).isVisible(), true);
  assert.equal(await second.getAttribute('data-codex-delete-row'), 'true');
  await install('Ctrl+Shift+D');
  await second.press('Delete');
  await second.press('Control+d');
  assert.equal(await dialog.count(), 0);
  await second.press('Control+Shift+d');
  await page.getByRole('button', { name: '确认删除' }).click();
  assert.deepEqual(await page.evaluate(() => window.deleted), [{ hostId: 'local', threadId: two }]);
  assert.equal(await page.evaluate(() => window.plusClicks), 0);
  await install(null);
  await first.press('Control+Shift+d');
  await first.press('Delete');
  assert.equal(await dialog.count(), 0);
  assert.equal(await first.locator('.codex-delete-button').isVisible(), false);
  await install('Cmd+D', 'fresh');
  await page.waitForFunction(() => window.__cskinSessionDelete.beat().ready);
  await first.press('Meta+d');
  await page.getByRole('button', { name: '取消' }).click();
  await page.evaluate(() => window.__cskinSessionDelete.stop());
  assert.equal(await first.getAttribute('data-codex-delete-row'), 'true');
  assert.equal(await page.locator('main .codex-delete-button:visible').count(), 3);
  await install(null, 'lease', 250);
  await first.locator('.codex-delete-button').waitFor({ state: 'hidden' });
  await first.locator('.codex-delete-button').waitFor({ state: 'visible' });
  assert.equal(await first.getAttribute('data-codex-delete-row'), 'true');
});
