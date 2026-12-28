import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const runtime = readFileSync(new URL("../runtime/session-delete.js", import.meta.url), "utf8");
const browserOptions = process.platform === "win32" ? { channel: "msedge" } : {};
const one = "01910101-1111-7111-8111-111111111111";
const two = "01920202-2222-7222-8222-222222222222";
const entry = `
window.deleted = [];
window.plusClicks = 0;
window.refreshes = 0;
window.projects = [{projectKind:'local',projectId:'a',label:'甲'}, {projectKind:'local',projectId:'b',label:'乙'}];
window.records = ['a','b','a','a',null,'a'].map((project,i)=>({
  project, archived:i===2, id:'01910101-1111-7111-8111-11111111111'+i, updatedAt:1, cwd:'E:/shared',
  status:i===3?{type:'active',activeFlags:['waitingOnApproval']}:{type:'notLoaded'},
}));
window.pending = [records[5].id];
const allowed = {};
window.scope = { scope:{__scopeBrand:'AppScope'}, resolve(){}, get(signal){
  if (signal === 'sidebar') return {hasLoadedWorkspaceRootOptions:true,groups:projects};
  return signal === allowed;
} };
window.manager = {
  getHostId:()=> 'local',
  getWorkInProgress:()=>pending.map(conversationId=>({conversationId})),
  discoverSubagentDescendantSnapshot:()=>({isComplete:true,descendantThreads:[]}),
  sendRequest(method,args){
    if(method==='thread/read')return {thread:records.find(r=>r.id===args.threadId)};
    if(method!=='thread/list')throw Error(method);
    if(args.attachedToThreadId)return {
      data:args.attachedToThreadId===window.parentId && args.archived
        ? [{...records[3], attachedToThreadId:window.parentId}] : [], nextCursor:null
    };
    if(args.archived && window.broken)throw Error('offline');
    const data=records.filter(r=>r.archived===args.archived);
    const offset=Number(args.cursor);
    return {data:data.slice(offset,offset+2), nextCursor:offset+2<data.length?String(offset+2):null};
  },
  deleteConversation(id){if(id===window.fail)throw Error('failure');deleted.push(id)},
  refreshRecentConversations(){refreshes++}
};
export function __webpack_require__(id){const out={}; __webpack_require__.m[id](out);return out}
__webpack_require__.m = {
  grouping(out){
    const signal={u:()=> 'sidebar'};
    const visible=signal.u(null,({get:t})=>{let{pendingRemoteProjectPathHostIds:pending}=t()});
    Object.assign(out,{sidebar:()=>visible});
    out.sidebar = visible;
    out.group = function(get,items){
      const threadProjectAssignments = window.records;
      return {hasLoadedWorkspaceRootOptions:true,pendingRemoteProjectPathHostIds:[],groups:projects.map(p=>({...p,
        threadKeys:items.filter(i=>threadProjectAssignments.find(r=>r.id===i.conversationId)?.project===p.projectId).map(i=>i.key)
      }))};
    };
  },
  bootstrap(out){
    out.initialize = function(scope){
      window.unexpectedRemounts = (window.unexpectedRemounts || 0) + 1;
      throw Error("AppServerManager RPC is unavailable for hostId: local");
    };
  },
  connection(out){
    out.manager = function(scope,id){
      const existing = window.hosts;
      if (existing) return existing.forHost(id);
      const client = {rpc: window.manager};
      if (client.rpc) return client.rpc;
      throw Error("AppServerManager RPC is unavailable for hostId: " + id);
    };
  },
  action(out){
    Object.assign(out,{open(scope,refs){const DeleteThreadDialog={setPending(){},onRetry(){}};return refs.every(r=>scope.get(allowed,r))},canDelete:allowed});
  },
};
window.showNativeContextMenu=window.original=async items=>{
  window.items=items;
  return {id:items.at(-1).id};
};
for(const node of document.querySelectorAll('section,header'))node.__reactFiber$fixture={memoizedProps:{value:scope}};
document.querySelector('header').oncontextmenu = e=>{
  e.preventDefault();
  window.showNativeContextMenu([{id:'sort-sidebar'}, window.allCollapsed
    ? {id:'expand-all-projects',label:'Expand all projects'} : {id:'collapse-all-projects'}]);
};
document.querySelector('section').oncontextmenu = e=>{
  e.preventDefault();
  const menu=document.createElement('div');
  menu.setAttribute('role','menu');
  menu.innerHTML='<div role="menuitem">归档聊天</div><div role="menuitem">移除项目</div>';
  menu.onkeydown=e=>{if(e.key==='Escape')menu.remove()};
  document.body.append(menu);
};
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
`;

test("project cleanup includes archives, protects active threads, handles cancellation and restores menus", async (t) => {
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
    </style><header data-app-action-sidebar-section-heading="Projects">项目</header>
    <section data-app-action-sidebar-project-id="a">甲</section><main></main><script type="module" src="/assets/app.js"></script>` }));
  await page.goto("http://codex-skin.test/index.html");
  await page.evaluate(([one, two]) => {
    window.addPlus(window.mount(`local:client-new-thread:${two}`, one, 'local', '这是一个需要为侧栏操作按钮留出空间的较长会话标题'));
    window.addPlus(window.mount(`other:${two}`, two, 'other', '不支持的主机'));
    window.addPlus(window.mount(`other:${two}`, two, 'local', '主机冲突'));
  }, [one, two]);
  const install = (enabled, revision = "test", lease = 22000) =>
    page.evaluate(`(${runtime})(${lease},${JSON.stringify(revision)},${enabled})`);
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

  const project = async () => {
    await page.locator('section').click({button:'right'});
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['归档聊天','移除项目','删除会话']);
    await page.getByRole('menuitem', {name:'删除会话'}).click();
  };
  const all = () => page.locator('header').click({button:'right'});
  const confirm = () => page.getByRole('button', {name:'永久删除'}).click();
  const status = page.getByRole('status');
  await install(true);
  await page.waitForFunction(() => window.__cskinSessionDelete.beat().ready);
  await install(true);
  await first.press('Delete');
  assert.equal(await dialog.count(), 0);
  await project();
  assert.match(await dialog.innerText(), /永久删除 2 条会话.*项目「甲」.*已归档 1 条.*跳过.*2 条/s);
  await page.getByRole('button', {name:'取消'}).click();
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>deleted), []);
  await project();
  await dialog.waitFor();
  await page.evaluate(()=>{records[0].status={type:'active'}});
  await confirm();
  await page.getByText('已删除 1 条，跳过 3 条，失败 0 条。').waitFor();
  assert.deepEqual(await page.evaluate(()=>deleted), [await page.evaluate(()=>records[2].id)]);

  await page.evaluate(()=>{records[0].status={type:'idle'};window.fail=records[2].id;deleted.length=0});
  await page.evaluate(()=>{window.allCollapsed=true});
  await all();
  assert.deepEqual(await page.evaluate(()=>items.map(i=>i.label||i.type||i.id)),
    ['sort-sidebar','Expand all projects','separator','删除会话']);
  assert.match(await dialog.innerText(), /永久删除 3 条会话.*全部 2 个项目/s);
  await page.getByRole('button', {name:'取消'}).click();
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>deleted), []);
  await page.evaluate(()=>{window.allCollapsed=false});
  await all();
  assert.match(await dialog.innerText(), /永久删除 3 条会话.*全部 2 个项目/s);
  assert.deepEqual(await page.evaluate(()=>items.map(i=>i.label||i.type||i.id)),
    ['sort-sidebar','collapse-all-projects','separator','删除会话']);
  await confirm();
  await page.getByText('已删除 2 条，跳过 2 条，失败 1 条。').waitFor();
  assert.deepEqual(await page.evaluate(()=>deleted), await page.evaluate(()=>records.slice(0,2).map(r=>r.id)));
  assert.equal(await page.evaluate(()=>refreshes), 2);
  await page.evaluate(()=>{window.fail=null;deleted.length=0;window.parentId=records[2].id});
  await project();
  await dialog.waitFor();
  await page.evaluate(()=>{records[0].project='b'});
  await confirm();
  await page.getByText('已删除 0 条，跳过 4 条，失败 0 条。').waitFor();
  assert.deepEqual(await page.evaluate(()=>deleted), []);
  await page.evaluate(()=>{window.broken=true;deleted.length=0});
  await project();
  await status.filter({hasText:'已取消删除'}).waitFor();
  await page.evaluate(()=>{window.broken=false;window.pending=records.map(r=>r.id)});
  await all();
  await status.filter({hasText:'没有可删除'}).waitFor();
  assert.equal(await dialog.count(), 0);
  await page.evaluate(()=>{window.pending=[]});
  await project();
  await dialog.waitFor();
  await install(false);
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>deleted), []);
  assert.equal(await page.evaluate(()=>window.showNativeContextMenu===window.original), true);
  await all();
  assert.equal(await page.evaluate(()=>items.length), 2);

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
  await page.evaluate(() => window.__cskinSessionDelete.stop());
  assert.equal(await page.evaluate(() => window.unexpectedRemounts || 0), 0);
  assert.equal(await first.getAttribute('data-codex-delete-row'), 'true');
  assert.equal(await page.locator('main .codex-delete-button:visible').count(), 3);
  await install(null, 'lease', 250);
  await first.locator('.codex-delete-button').waitFor({ state: 'hidden' });
  await first.locator('.codex-delete-button').waitFor({ state: 'visible' });
  assert.equal(await first.getAttribute('data-codex-delete-row'), 'true');
});
