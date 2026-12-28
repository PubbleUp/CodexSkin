(lease = 22000, revision = '', enabled = false) => {
  if (!document.body || !document.head) return { ready: false };
  const previous = window.__cskinSessionDelete;
  if (previous?.revision === revision) return previous.beat(enabled);
  previous?.stop();

  const idAttr = 'data-app-action-sidebar-thread-id';
  const projectAttr = 'data-app-action-sidebar-project-id';
  const heading = '[data-app-action-sidebar-section-heading="Projects"]';
  const rowSelector = `[${idAttr}]`;
  const plus = '.codex-delete-button, [data-codex-plus-row-action="builtin:session-delete:rowAction:session-delete"]';
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  let native, loading, deadline, noticeTimer, controls, busy = false;
  const menuId = 'cskin-delete-project-sessions';
  const projectsMenuLabel = /(?:折叠|展开)(?:所有|全部)项目|(?:Collapse|Expand) all projects|整理侧边栏|Organize sidebar/i;
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e5484d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';

  // Hide only sidebar delete actions, even when the native delete API is unavailable.
  const group = '.codex-session-actions';
  const onlyDelete = `${group}:has(> :is(${plus}):only-child)`;
  const style = document.createElement('style');
  style.textContent = `@layer codexSkinSessionDelete {
    ${rowSelector} :is(${plus}), ${rowSelector} ${onlyDelete} { display:none!important }
    [data-cskin-session-delete-notice] {
      position:fixed; z-index:51; bottom:20px; left:16px; max-width:calc(100vw - 32px); padding:8px 12px;
      color:var(--color-text-primary, CanvasText); background:var(--color-surface-elevated-secondary, Canvas);
      box-shadow:var(--shadow-dropdown-overlay, 0 2px 10px #0003); border-radius:8px; pointer-events:none;
    }
    [data-cskin-delete-item] {
      display:flex!important; align-items:center!important; justify-content:flex-start!important;
      box-sizing:border-box; align-self:stretch; text-align:start; cursor:pointer;
      padding-inline-start:var(--cskin-delete-inset,6px)!important;
      gap:var(--cskin-delete-gap,6px)!important;
      color:var(--color-text-danger,light-dark(#b4232c,#ff8589))!important;
    }
    [data-cskin-delete-item] > svg {
      flex:none; width:var(--cskin-delete-icon,16px); height:var(--cskin-delete-icon,16px);
      color:inherit!important; stroke:currentColor!important;
    }
    [data-cskin-delete-item] > span { color:inherit!important; flex:0 0 auto; text-align:start }
    [data-cskin-delete-item]:is(:hover,:focus-visible) {
      background:color-mix(in srgb,currentColor 12%,transparent)!important; outline:none;
    }
    [data-cskin-delete-divider] {margin:4px;border-top:1px solid color-mix(in srgb,currentColor 13%,transparent)}
    dialog[data-cskin-delete-confirm] {
      color:var(--color-text-primary, CanvasText); background:var(--cskin-ds-panel-2, Canvas)!important;
      width:min(400px,90vw);margin:auto;padding:22px;border:0;border-radius:16px;box-shadow:0 8px 48px #0004;
      line-height:1.6;font-size:14px;overflow-wrap:anywhere;pointer-events:auto;
    }
    dialog[data-cskin-delete-confirm]::backdrop {background:#0006}
    [data-cskin-delete-confirm] strong {display:block;font-size:17px;margin-bottom:10px}
    [data-cskin-delete-confirm] footer {display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    [data-cskin-delete-confirm] button {padding:6px 14px;border-radius:16px;cursor:pointer;background:color-mix(in srgb,currentColor 9%,transparent)}
    [data-cskin-delete-confirm] button:last-child {background:#be3237;color:white}
  }`;
  const notice = document.createElement('div');
  notice.setAttribute('data-cskin-session-delete-notice', '');
  notice.setAttribute('role', 'status');

  // Reuse the same project resolver, per-host manager and eligibility signal as Codex.
  // Match module contracts instead of version-specific chunk IDs. Fail closed on changes.
  function findNativeAction(require) {
    const api = {};
    for (const [id, factory] of Object.entries(require?.m || {})) {
      const source = String(factory);
      if (source.includes('pendingRemoteProjectPathHostIds') && source.includes('threadProjectAssignments')) {
        const exports = require(id);
        api.group = Object.values(exports).find(fn => typeof fn === 'function' &&
          String(fn).includes('pendingRemoteProjectPathHostIds') && String(fn).includes('threadProjectAssignments'));
        // The sidebar's filtered groups exclude removed and hidden project roots.
        const selector = source.match(/([\w$]+)=[\w$]+\.\w+\([^()]+,\(\{get:\w+\}\)=>\{let\{pendingRemoteProjectPathHostIds:/);
        if (selector) {
          const name = [...source.matchAll(/([\w$]+):\(\)=>\s*([\w$]+)[,}]/g)]
            .find(match => match[2] === selector[1])?.[1];
          if (name) api.sidebar = exports[name];
        }
      } else if (source.includes('AppServerManager RPC is unavailable for hostId:') &&
                 source.includes('.forHost(') && source.includes('return ') && source.includes('.rpc')) {
        // The connection initializer shares the error string. Calling it remounts Codex.
        // Only accept a two-argument accessor that returns an existing host client.
        const accessor = Object.values(require(id)).find(fn => {
          if (typeof fn !== 'function' || fn.length !== 2) return false;
          const code = String(fn);
          return /return\s+[\w$]+\.forHost\([\w$]+\)/.test(code) &&
            /return\s+[\w$]+\.rpc\b/.test(code) &&
            code.includes('AppServerManager RPC is unavailable for hostId:') &&
            !code.includes('appServerManagers');
        });
        if (accessor) api.manager = accessor;
      } else if (source.includes('DeleteThreadDialog') && source.includes('setPending') && source.includes('onRetry')) {
        const binding = source.match(/\.every\(\s*[\w$]+\s*=>\s*[\w$]+\.get\(\s*([\w$]+)\s*,/)?.[1];
        const exported = [...source.matchAll(/([\w$]+)\s*:\s*(?:\(\)\s*=>\s*)?([\w$]+)\s*[,}]/g)]
          .find(match => match[2] === binding)?.[1];
        if (exported) api.available = require(id)[exported];
      }
      if (api.group && api.sidebar && api.manager && api.available) return api;
    }
  }

  async function discover() {
    if (loading || native || document.readyState === 'loading') return;
    loading = true;
    try {
      // These are already declared by the host document. Only reuse same-host modules.
      for (const script of [...document.querySelectorAll('script[type="module"][src]')].reverse().slice(0, 4)) {
        const url = new URL(script.src);
        if (url.protocol !== location.protocol || url.host !== location.host || !/^\/assets\/[\w.-]+\.js$/.test(url.pathname)) continue;
        try { native = findNativeAction((await import(url.href)).__webpack_require__); } catch {}
        if (native) break;
      }
    } finally {
      loading = false;
    }
  }

  function scopeFrom(row) {
    const key = Object.getOwnPropertyNames(row).find(key => key.startsWith('__reactFiber$'));
    const isScope = value => value?.scope?.__scopeBrand === 'AppScope' && typeof value.get === 'function' && typeof value.resolve === 'function';
    for (let fiber = row[key], depth = 0; fiber && depth < 64; fiber = fiber.return, depth++) {
      const value = fiber.memoizedProps?.value;
      if (isScope(value)) return value;
      for (let context = fiber.dependencies?.firstContext, i = 0; context && i < 24; context = context.next, i++) {
        if (isScope(context.memoizedValue)) return context.memoizedValue;
      }
      for (let hook = fiber.memoizedState, i = 0; hook && i < 64; hook = hook.next, i++) {
        const value = hook.memoizedState;
        for (const candidate of [value, value?.[0], value?.current]) if (isScope(candidate)) return candidate;
      }
    }
  }

  // Codex++ also constrains title width on hover/focus via this attribute.
  // Keep its group mounted so it won't keep recreating the missing action.
  const plusRow = 'data-codex-delete-row';
  const suppressed = new Set();
  function restore(row) {
    if (!row.hasAttribute(plusRow) && row.querySelector(group)) row.setAttribute(plusRow, 'true');
    suppressed.delete(row);
  }
  function syncRow(row) {
    if (row.isConnected && row.matches(rowSelector) && row.querySelector(onlyDelete)) {
      if (row.getAttribute(plusRow) === 'true') {
        suppressed.add(row);
        row.removeAttribute(plusRow);
      }
    } else if (suppressed.has(row)) restore(row);
  }
  function refreshGroups() {
    // Existing mixed groups have already measured the now-hidden button.
    if (typeof window.__codexPlusResizeHandler === 'function' && document.querySelector(`${rowSelector} ${group} > :is(${plus})`)) {
      window.__codexPlusResizeHandler();
    }
  }
  function protectSidebar() {
    document.head.append(style);
    document.querySelectorAll(`${rowSelector}:has(${group})`).forEach(syncRow);
    refreshGroups();
  }
  const changes = new MutationObserver(records => {
    const rows = new Set();
    for (const record of records) {
      const row = record.target.closest(rowSelector);
      if (row) rows.add(row);
      for (const node of record.addedNodes) {
        if (!(node instanceof Element) || row) continue;
        if (node.matches(rowSelector)) rows.add(node);
        node.querySelectorAll(rowSelector).forEach(child => rows.add(child));
      }
    }
    for (const row of suppressed) if (!row.isConnected || !row.matches(rowSelector)) restore(row);
    rows.forEach(syncRow);
  });
  changes.observe(document.body, { subtree: true, childList: true, attributes: true,
    attributeFilter: [idAttr, plusRow, 'data-codex-plus-row-action'] });

  function report(message) {
    notice.textContent = message;
    if (!notice.isConnected) document.body.append(notice);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.remove(), 4200);
  }

  const hostOf = project => project.projectKind === 'local' ? 'local' : project.hostId;
  const keyOf = (host, id) => JSON.stringify([host, id]);
  const projectKey = project => keyOf(hostOf(project), project.projectId);
  function groups(scope, items) {
    const result = native.group(scope.get, items);
    if (!result.hasLoadedWorkspaceRootOptions || result.isWorkspaceRootOptionsLoading ||
        result.pendingRemoteProjectPathHostIds?.length || !Array.isArray(result.groups)) throw Error();
    const seen = new Set();
    for (const group of result.groups) {
      if (!group.projectId || !hostOf(group) || !['local', 'remote'].includes(group.projectKind) ||
          !Array.isArray(group.threadKeys) || seen.has(projectKey(group))) throw Error();
      seen.add(projectKey(group));
    }
    return result.groups;
  }

  // Page through both inventories. Never infer ownership from a visible row or a path prefix.
  async function list(manager, archived, signal, attachedToThreadId) {
    const threads = [], cursors = new Set();
    let cursor = null;
    do {
      signal.throwIfAborted();
      if (cursors.has(cursor)) throw Error();
      cursors.add(cursor);
      const page = await manager.sendRequest('thread/list', {
        archived, cursor, limit: 100, useStateDbOnly: true,
        ...(attachedToThreadId ? { attachedToThreadId } : { modelProviders: [], currentAccountOnly: true }),
      });
      if (!Array.isArray(page.data) || (page.nextCursor !== null &&
          (typeof page.nextCursor !== 'string' || !page.nextCursor))) throw Error();
      threads.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return threads;
  }

  function task(hostId, thread) {
    return { key: keyOf(hostId, thread.id), conversationId: thread.id, hostId,
      cwd: thread.cwd, workspaceKind: thread.workspaceKind, summary: thread };
  }
  function assign(scope, items) {
    const owners = new Map();
    for (const group of groups(scope, items)) {
      for (const key of group.threadKeys) {
        if (owners.has(key)) throw Error();
        owners.set(key, projectKey(group));
      }
    }
    return owners;
  }
  function idle(thread) {
    return !thread.ephemeral && Number.isFinite(thread.updatedAt) &&
      ['idle', 'notLoaded', 'systemError'].includes(thread.status?.type) &&
      !thread.status.activeFlags?.length;
  }
  async function pending(manager) {
    return new Set((await manager.getWorkInProgress()).map(item => item.conversationId));
  }
  function allowed(scope, hostId, threadId) {
    return scope.get(native.available, { hostId, threadId }) === true;
  }

  function projectsFor(scope) {
    const projects = groups(scope, []);
    const visible = scope.get(native.sidebar);
    if (!visible?.hasLoadedWorkspaceRootOptions || visible.isWorkspaceRootOptionsLoading) throw Error();
    const ids = new Set(visible.groups.map(projectKey));
    const selected = projects.filter(p => ids.has(projectKey(p)));
    if (selected.length !== ids.size) throw Error();
    return selected;
  }

  async function inventory(scope, projectId, signal) {
    const projects = projectsFor(scope).filter(p => projectId === null || p.projectId === projectId);
    if (projectId !== null && projects.length !== 1) throw Error();
    const targets = new Set(projects.map(projectKey));
    const hosts = new Map(), rows = new Map();
    for (const hostId of new Set(projects.map(hostOf))) {
      const manager = native.manager(scope, hostId);
      if (await manager.getHostId() !== hostId) throw Error();
      for (const archived of [false, true]) {
        for (const thread of await list(manager, archived, signal)) {
          if (!uuid.test(thread.id)) throw Error();
          const item = task(hostId, thread);
          if (rows.has(item.key)) throw Error();
          rows.set(item.key, { item, manager, thread, archived, hostId });
        }
      }
      hosts.set(hostId, await pending(manager));
    }
    const owners = assign(scope, Array.from(rows.values(), row => row.item));
    let skipped = 0;
    const selected = [];
    for (const row of rows.values()) {
      const { item, thread, hostId } = row;
      const owner = owners.get(item.key);
      if (!targets.has(owner)) continue;
      if (thread.attachedToThreadId || thread.listingScope === 'forkSource' || thread.source?.subAgent) continue;
      if (!idle(thread) || hosts.get(hostId).has(thread.id) || !allowed(scope, hostId, thread.id)) {
        skipped++;
        continue;
      }
      selected.push({ ...row, owner });
    }
    const label = projectId === null ? '全部 ' + projects.length + ' 个项目' :
      '项目「' + (projects[0].label || projects[0].path || projectId) + '」';
    return { label, selected, skipped };
  }

  // The native delete also removes side chats and subagents. Protect active descendants.
  async function recheck(scope, row, signal) {
    const { hostId, manager, thread, owner } = row;
    if (await manager.getHostId() !== hostId) return false;
    const family = new Map([[thread.id, thread]]);
    for (const member of family.values()) {
      signal.throwIfAborted();
      const snapshot = await manager.discoverSubagentDescendantSnapshot(member.id, { reconcile: false });
      if (!snapshot.isComplete || !snapshot.descendantThreads.every(idle)) return false;
      for (const archived of [false, true]) {
        for (const child of await list(manager, archived, signal, member.id)) {
          if (!uuid.test(child.id) || family.has(child.id) || !idle(child) ||
              (child.attachedToThreadId ?? child.forkedFromId) !== member.id) return false;
          family.set(child.id, child);
        }
      }
    }
    const active = await pending(manager);
    if ([...family.keys()].some(id => active.has(id))) return false;
    for (const child of family.values()) {
      if (child === thread) continue;
      signal.throwIfAborted();
      const { thread: fresh } = await manager.sendRequest('thread/read', { threadId: child.id, includeTurns: false });
      if (fresh.id !== child.id || !idle(fresh) || fresh.updatedAt !== child.updatedAt) return false;
    }
    const { thread: current } = await manager.sendRequest('thread/read', { threadId: thread.id, includeTurns: false });
    if (current.id !== thread.id || current.updatedAt !== thread.updatedAt || !idle(current)) return false;
    const item = task(hostId, current);
    return projectsFor(scope).some(p => projectKey(p) === owner) &&
      assign(scope, [item]).get(item.key) === owner && allowed(scope, hostId, current.id);
  }

  function confirmBatch({ label, selected, skipped }, signal) {
    const count = selected.length;
    const archived = selected.filter(row => row.archived).length;
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-cskin-delete-confirm', '');
    dialog.setAttribute('aria-label', '删除会话');
    const title = document.createElement('strong');
    title.textContent = '永久删除 ' + count + ' 条会话？';
    const detail = document.createElement('p');
    detail.textContent = label + '，包含已归档 ' + archived + ' 条。已跳过运行中、等待操作或不可删除的会话 ' + skipped + ' 条。';
    const footer = document.createElement('footer');
    const cancel = document.createElement('button'), confirm = document.createElement('button');
    cancel.textContent = '取消';
    cancel.autofocus = true;
    confirm.textContent = '永久删除';
    footer.append(cancel, confirm);
    dialog.append(title, detail, '相关子会话和附属聊天也会删除，此操作无法撤销。项目和文件将保留。', footer);
    document.body.append(dialog);
    return new Promise(resolve => {
      const abort = () => dialog.close();
      signal.addEventListener('abort', abort, { once: true });
      cancel.onclick = abort;
      confirm.onclick = () => dialog.close('delete');
      dialog.onclose = () => {
        signal.removeEventListener('abort', abort);
        dialog.remove();
        resolve(!signal.aborted && dialog.returnValue === 'delete');
      };
      dialog.showModal();
    });
  }

  async function activate({ scope, projectId, signal }) {
    if (busy || signal.aborted) return;
    if (!scope || !native) return report('暂时无法读取项目会话，请稍后重试。');
    busy = true;
    try {
      report('正在统计项目会话…');
      const batch = await inventory(scope, projectId, signal);
      signal.throwIfAborted();
      const { selected } = batch;
      let { skipped } = batch;
      if (!selected.length) return report('没有可删除的会话。已跳过 ' + skipped + ' 条。');
      notice.remove();
      if (!await confirmBatch(batch, signal)) return;
      let deleted = 0, failed = 0;
      const refresh = new Set();
      for (const [index, row] of selected.entries()) {
        if (signal.aborted) break;
        report('正在删除会话 ' + (index + 1) + ' / ' + selected.length);
        try {
          if (!await recheck(scope, row, signal)) { skipped++; continue; }
          signal.throwIfAborted();
          refresh.add(row.manager);
          await row.manager.deleteConversation(row.thread.id);
          deleted++;
        } catch {
          failed++;
        }
      }
      const updated = await Promise.allSettled([...refresh].map(async m => m.refreshRecentConversations({ afterCurrent: true })));
      if (!signal.aborted) report('已删除 ' + deleted + ' 条，跳过 ' + skipped + ' 条，失败 ' + failed + ' 条。' +
        (updated.some(result => result.status === 'rejected') ? '请刷新侧栏。' : ''));
    } catch {
      if (!signal.aborted) report('无法确认完整的项目会话列表，已取消删除。');
    } finally {
      busy = false;
    }
  }

  let context, timer, original, wrapped;
  const additions = new Set();
  const watchMenu = new MutationObserver(() => {
    if (!context) return;
    for (const menu of document.querySelectorAll('[role="menu"]:not([data-state="closed"])')) {
      if (context.existing.has(menu) || menu.querySelector('[data-cskin-delete-item]')) continue;
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const last = items.at(-1);
      if (!last || !items.some(item => context.projectId === null
        ? projectsMenuLabel.test(item.textContent)
        : /移除项目|Remove project/i.test(item.textContent))) continue;
      const target = takeContext();
      const divider = document.createElement('div');
      divider.setAttribute('role', 'separator');
      divider.setAttribute('data-cskin-delete-divider', '');
      const button = document.createElement('div');
      button.setAttribute('role', 'menuitem');
      button.setAttribute('data-cskin-delete-item', '');
      button.tabIndex = 0;
      button.className = last.className;
      button.innerHTML = icon + '<span>删除会话</span>';
      // Match the native icon and text columns even when a skin centers bare menu items.
      const rowBox = last.getBoundingClientRect();
      const zoom = rowBox.width / last.offsetWidth;
      if (zoom > 0 && Number.isFinite(zoom)) {
        const height = rowBox.height / zoom;
        button.style.setProperty('height', height + 'px', 'important');
        button.style.setProperty('min-height', height + 'px', 'important');
        button.style.setProperty('padding-block', '0', 'important');
        const glyph = last.querySelector('svg, img')?.getBoundingClientRect();
        if (glyph?.width) {
          const rtl = getComputedStyle(last).direction === 'rtl';
          const inset = rtl ? rowBox.right - glyph.right : glyph.left - rowBox.left;
          button.style.setProperty('--cskin-delete-inset', inset / zoom + 'px');
          button.style.setProperty('--cskin-delete-icon', glyph.width / zoom + 'px');
          const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.textContent.trim() || node.parentElement.closest('svg')) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const label = range.getBoundingClientRect();
            if (!label.width) continue;
            const gap = (rtl ? glyph.left - label.right : label.left - glyph.right) / zoom;
            if (gap >= 0 && gap < 24) button.style.setProperty('--cskin-delete-gap', gap + 'px');
            button.lastElementChild.style.font = getComputedStyle(node.parentElement).font;
            break;
          }
        }
      }
      button.onpointermove = () => button.focus({ preventScroll: true });
      button.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          button.click();
        }
      };
      button.onclick = event => {
        event.stopPropagation();
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        clearItems();
        void activate(target);
      };
      last.after(divider, button);
      additions.add(button);
      additions.add(divider);
      return;
    }
  });

  function clearItems() {
    for (const node of additions) node.remove();
    additions.clear();
  }
  function takeContext() {
    const target = context;
    clearTimeout(timer);
    watchMenu.disconnect();
    context = null;
    return target;
  }
  function onContext(event) {
    takeContext();
    clearItems();
    const target = event.target;
    if (!(target instanceof Element) || target.closest(rowSelector + ',[role="menu"]')) return;
    const project = target.closest('[' + projectAttr + ']');
    const anchor = project || target.closest(heading);
    if (!anchor || (!project && target.closest('[data-sidebar-project-container-id]'))) return;
    const projectId = project ? project.getAttribute(projectAttr) : null;
    if (project && !projectId) return;
    context = { scope: scopeFrom(anchor), projectId, signal: controls.signal,
      existing: new Set(document.querySelectorAll('[role="menu"]:not([data-state="closed"])')) };
    watchMenu.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
    timer = setTimeout(takeContext, 1800);
  }
  function installNativeMenu() {
    const show = window.showNativeContextMenu;
    if (typeof show !== 'function' || show === wrapped) return;
    original = show;
    wrapped = async function showProjects(items, ...args) {
      const matches = wrapped === showProjects && context && Array.isArray(items) && items.some(item => context.projectId === null
        ? ['collapse-all-projects', 'expand-all-projects', 'projects-filter-by'].includes(item.id)
          || projectsMenuLabel.test(item.label)
        : item.id === 'remove-project');
      if (!matches) return show.call(this, items, ...args);
      const target = takeContext();
      const result = await show.call(this, [...items, { type: 'separator', id: menuId + '-line', label: '' },
        { id: menuId, label: '删除会话', enabled: true, icon: 'data:image/svg+xml,' + encodeURIComponent(icon) }], ...args);
      if (result?.id !== menuId) return result;
      void activate(target);
      return { id: null };
    };
    window.showNativeContextMenu = wrapped;
  }

  function disable() {
    controls?.abort();
    controls = null;
    takeContext();
    clearItems();
    if (wrapped && window.showNativeContextMenu === wrapped) window.showNativeContextMenu = original;
    original = wrapped = null;
    notice.remove();
  }
  function stop() {
    disable();
    clearTimeout(deadline);
    clearTimeout(noticeTimer);
    changes.disconnect();
    suppressed.forEach(restore);
    style.remove();
    refreshGroups();
    delete window.__cskinSessionDelete;
  }

  function beat(next = !!controls) {
    clearTimeout(deadline);
    deadline = setTimeout(stop, lease);
    if (!style.isConnected) protectSidebar();
    if (next !== true) {
      if (controls) disable();
      return { ready: false };
    }
    if (!controls) {
      controls = new AbortController();
      window.addEventListener('contextmenu', onContext, { capture: true, signal: controls.signal });
    }
    installNativeMenu();
    if (!native) void discover();
    return { ready: !!native };
  }
  window.__cskinSessionDelete = { revision, beat, stop };
  return beat(enabled);
}
