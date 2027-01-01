import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const source = name => readFileSync(new URL('../runtime/' + name, import.meta.url),'utf8').trim().replace(/;$/, '');
const monitor = source('session-monitor.js');
const labels = JSON.parse(source('log-labels.json'));
const install = '(' + source('session-log.js') + ')("test","formal",(' + monitor + '),' +
  JSON.stringify(labels) + ',' + JSON.stringify(source('session-log.css')) + ')';

test('opening and revisiting idle threads cannot start a request from usage snapshots', () => {
  const m = Function('return (' + monitor + ')()')();
  const send = (time, method, turnId, extra = {}) =>
    m.observe({message:{method, params:{threadId:'a',turnId,...extra}}},time);
  send(0,'thread/status/changed',undefined,{status:{type:'idle'}});
  send(1,'thread/tokenUsage/updated','old');
  send(2,'turn/started','old',{turn:{status:'completed'}});
  send(3,'item/started','draft',{item:{type:'userMessage'}});
  send(4,'turn/completed','old');
  m.advance(12000);
  assert.equal(m.sessions.size,0);
  send(12100,'turn/started','live');
  send(12200,'item/started','live',{item:{type:'reasoning'}});
  send(12300,'thread/tokenUsage/updated','old');
  m.advance(13000);
  const session = m.sessions.get('a');
  assert.equal(session.history.at(-1).state,'reason');
  send(13200,'turn/completed','live',{status:'completed'});
  send(13300,'thread/tokenUsage/updated','live');
  send(13400,'thread/tokenUsage/updated','other');
  m.advance(25000);
  assert.equal(session.history.at(-1).state,'done');
  assert.equal(session.active.size,0);
});

test('queue drafts, overlapping tools, delayed requests and closure are isolated by turn', () => {
  const m = Function('return (' + monitor + ')()')();
  const send = (time, method, extra = {}, turnId = 'one') =>
    m.observe({notification:{method,params:{threadId:'a',turnId,...extra}}}, time);
  send(0,'turn/started');
  const history = m.sessions.get('a').history;
  const latest = () => history.at(-1).state;
  const item = id => ({item:{id,type:'commandExecution'}});
  send(50,'item/started', item(1));
  send(60,'item/started', item(2));
  send(65,'item/started', {item:{type:'userMessage'}},'two');
  send(70,'item/completed', item(1));
  assert.equal(latest(),'tool');
  send(100,'item/completed', item(2));
  assert.equal(latest(),'toolEnd');
  send(120,'thread/tokenUsage/updated');
  m.advance(319);
  assert.equal(latest(),'toolEnd');
  m.advance(320);
  assert.equal(latest(),'request');
  assert.equal(history.at(-1).time,120);
  send(400,'thread/status/changed',{status:{type:'active',activeFlags:['waitingOnApproval']}});
  send(440,'thread/tokenUsage/updated');
  m.advance(650);
  assert.equal(latest(),'approval');
  send(700,'error',{willRetry:true});
  assert.equal(latest(),'retry');
  send(720,'thread/tokenUsage/updated');
  send(760,'turn/completed',{status:'interrupted'});
  assert.equal(latest(),'cancel');
  assert.equal(history.at(-1).round.end,760);
  send(765,'turn/started',{},'two');
  send(766,'item/started',item(1));
  assert.equal(latest(),'request');
  assert.equal(history.at(-1).round.start,765);
  send(770,'error',{willRetry:false},'two');
  assert.equal(latest(),'error');
  for(let i=0;i<120;i++) {
    send(800+i*10,'turn/started',{},String(i));
    send(805+i*10,'turn/completed',{},String(i));
  }
  assert.equal(history.length,200);
  for(const values of Object.values(labels)) assert.equal(values.length,4);
});

test('log stays above queue, follows the visible thread and preserves scroll and focus', async t => {
  const browser = await chromium.launch(process.platform === 'win32' ? {channel:'msedge'} : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.setContent(`
    <style>body{margin:0} main{position:fixed;bottom:10px;right:0;width:400px;display:flex;flex-direction:column}
      input{height:45px;width:95%}</style>
    <aside data-sidebar-archive-thread-id="A" data-app-action-sidebar-thread-active="true" data-app-action-sidebar-thread-host-id="local"></aside>
    <main data-thread-composer-backdrop><div data-thread-find-composer>
      <div data-codex-composer-root data-composer-placement="thread">
        <div id="queue"></div><input>
      </div>
    </div></main>`);
  await page.evaluate(install);
  await page.evaluate(() => {
    window.send = (method, extra = {}, threadId = 'A') => window.postMessage({
      message:{method,params:{threadId,turnId:'one',...extra}}
    }, '*');
    window.send('turn/started',{model:'vendor/Alpha'});
    for (let i=0;i<7;i++) window.send('item/started',{item:{type:i%2?'agentMessage':'reasoning'}});
    window.send('turn/started',{model:'Beta'},'B');
    document.querySelector('input').focus();
  });
  const pill = page.locator('.pill');
  const list = page.locator('.list');
  await pill.click();
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),'INPUT');
  assert.match(await pill.innerText(),/正在推理/);
  assert.equal(await page.locator('.model').innerText(),'Alpha');
  assert.equal(await list.evaluate(el=>el.clientHeight),130);
  assert.ok(await list.evaluate(el=>el.scrollTop>0));
  await list.evaluate(el=>el.scrollTop=0);
  await page.evaluate(() => {
    document.querySelector('#queue').innerHTML='<button>编辑</button><br><button>删除</button>';
    window.__cskinSessionLog.beat('playful');
  });
  assert.match(await pill.innerText(),/小脑瓜/);
  assert.match(await list.innerText(),/信号发射/);
  const queue = page.locator('#queue');
  assert.ok((await pill.boundingBox()).y+24 <= (await queue.boundingBox()).y);
  await page.evaluate(()=>window.send('item/started',{item:{type:'agentMessage'}}));
  await page.waitForFunction(()=>document.querySelector('[data-cskin-session-log]').shadowRoot.querySelector('.row:last-child').innerText.includes('键盘'));
  assert.equal(await list.evaluate(el=>el.scrollTop),0);
  await page.keyboard.press('Escape');
  assert.equal(await list.isVisible(),false);
  await page.evaluate(()=>{
    document.querySelector('aside').dataset.sidebarArchiveThreadId='B';
    document.querySelector('main').style.width='220px';
    document.documentElement.style.colorScheme='dark';
    document.querySelector('#queue').replaceChildren();
    window.__cskinSessionLog.beat('friendly');
  });
  await pill.click();
  assert.equal(await page.locator('.model').innerText(),'Beta');
  assert.equal(await page.locator('.row').count(),1);
  assert.match(await pill.innerText(),/正在帮你请求/);
  assert.ok((await page.locator('.panel').boundingBox()).width<=220);
  await page.locator('input').click();
  assert.equal(await list.isVisible(),false);
  await page.evaluate(()=>{
    document.querySelector('aside').dataset.sidebarArchiveThreadId='A';
    window.__cskinSessionLog.beat('friendly');
  });
  await pill.click();
  assert.equal(await page.locator('.row').count(),9);
  await page.evaluate(()=>window.__cskinSessionLog.stop());
  assert.equal(await pill.count(),0);
  await page.evaluate(install);
  assert.equal(await pill.count(),0);
});

test('HTTP warnings follow the current wait, and stopping requires one live native stop control', async t => {
  const browser = await chromium.launch(process.platform === 'win32' ? {channel:'msedge'} : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.setContent(`
    <aside data-sidebar-archive-thread-id="a" data-app-action-sidebar-thread-active="true" data-app-action-sidebar-thread-host-id="local"></aside>
    <main data-thread-composer-backdrop><div data-thread-find-composer>
      <div data-codex-composer-root data-composer-placement="thread">
        <button aria-label="停止" onclick="window.stops++">■</button>
      </div>
    </div></main>`);
  await page.evaluate(() => {
    window.stops = 0;
    window.now = Date.now();
    Date.now = () => window.now;
    window.send = (method, extra = {}) => window.dispatchEvent(new MessageEvent('message', {
      data: {message:{method,params:{threadId:'a',turnId:'one',model:'Alpha',...extra}}}
    }));
  });
  await page.evaluate(install);
  const pill = page.locator('.pill');
  await page.evaluate(() => {
    send('turn/started');
    const api = window.__cskinSessionLog;
    window.start = api.beat('formal').since;
    api.fill('b','one',null,start,[2,504]);
    api.fill('a','two',null,start,[2,504]);
    api.fill('a','one',null,start-1,[2,504]);
  });
  await pill.waitFor();
  assert.doesNotMatch(await pill.innerText(),/504/);
  await page.evaluate(() => {
    window.now += 119999;
    window.__cskinSessionLog.fill('a','one',null,start,[2,504]);
  });
  await page.locator('.pill.warning').waitFor();
  assert.match(await pill.innerText(),/HTTP 504 网关超时 · 连续失败 2 次/);
  assert.equal(await page.locator('.keep').isVisible(),false);
  await page.evaluate(() => {
    window.now += 53001;
    send('error',{willRetry:true});
    window.__cskinSessionLog.fill('a','one',null,start,[3,502]);
  });
  await page.locator('.keep').waitFor();
  assert.match(await pill.innerText(),/正在重试 · HTTP 502 网关错误 · 连续失败 3 次/);
  assert.match(await pill.innerText(),/173\.0s/);
  await page.locator('.keep').click();
  assert.equal(await page.locator('.controls').isVisible(),false);
  assert.equal(await page.evaluate(()=>window.stops),0);
  await page.evaluate(() => {
    send('item/started',{item:{type:'reasoning'}});
    send('thread/tokenUsage/updated');
    window.now += 122000;
    window.__cskinSessionLog.fill('a','one',null,start,[4,504]);
  });
  await page.locator('.cancel').waitFor();
  assert.match(await pill.innerText(),/等待过久/);
  await page.evaluate(() => {
    const b = document.querySelector('button');
    b.after(b.cloneNode(true));
  });
  await page.locator('.hint').waitFor();
  assert.equal(await page.locator('.cancel').isVisible(),false);
  await page.evaluate(() => document.querySelector('button').remove());
  await page.locator('.cancel').click();
  assert.equal(await page.evaluate(()=>window.stops),1);
  await page.evaluate(() => send('turn/completed',{status:'interrupted'}));
  await page.locator('.controls').waitFor({state:'hidden'});
  assert.match(await pill.innerText(),/已取消/);
});
