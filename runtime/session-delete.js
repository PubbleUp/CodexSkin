(lease = 22000, revision = '') => {
  if (!document.body || !document.head) return { ready: false, rows: 0 };
  const previous = window.__cskinSessionDelete;
  if (previous?.revision === revision) return previous.beat();
  previous?.stop();

  const idAttr = 'data-app-action-sidebar-thread-id';
  const hostAttr = 'data-app-action-sidebar-thread-host-id';
  const archiveAttr = 'data-sidebar-archive-thread-id';
  const disabledAttr = 'data-sidebar-thread-actions-disabled';
  const rowSelector = `[${idAttr}]`;
  const owned = 'data-cskin-session-delete-row';
  const titleWidth = '--cskin-session-delete-title-width';
  const plus = '.codex-delete-button, [data-codex-plus-row-action="builtin:session-delete:rowAction:session-delete"]';
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const controls = new AbortController();
  const tracked = new Set();
  let native, loading, deadline, frame, hover, focus, current, opening, noticeTimer;

  const style = document.createElement('style');
  style.textContent = `@layer codexSkinSessionDelete {
    [${owned}] { position:relative }
    [${owned}] :is(${plus}) { visibility:hidden!important; opacity:0!important; pointer-events:none!important }
    [${owned}]:has([data-cskin-session-delete-button]:not([hidden])) [data-thread-title] {
      max-width:var(${titleWidth}, 100%)!important;
    }
    [${owned}] .codex-session-actions:has(> [data-cskin-session-delete-button]:not([hidden])) { opacity:1!important }
    [data-cskin-session-delete-button] {
      all:initial!important; position:absolute!important; display:grid!important; place-items:center!important;
      width:24px!important; height:24px!important; z-index:50!important; border-radius:6px!important;
      color:var(--color-text-secondary, CanvasText)!important; cursor:pointer!important; -webkit-app-region:no-drag!important;
    }
    [data-cskin-session-delete-button]:hover { background:var(--color-token-list-hover-background, ButtonFace)!important }
    [data-cskin-session-delete-button][hidden] { display:none!important }
    [data-cskin-session-delete-notice] {
      position:fixed; z-index:51; bottom:20px; left:16px; max-width:calc(100vw - 32px); padding:8px 12px;
      color:var(--color-text-primary, CanvasText); background:var(--color-surface-elevated-secondary, Canvas);
      box-shadow:var(--shadow-dropdown-overlay, 0 2px 10px #0003); border-radius:8px; pointer-events:none;
    }
  }`;
  const button = document.createElement('button');
  button.type = 'button';
  button.tabIndex = -1;
  button.hidden = true;
  button.setAttribute('data-cskin-session-delete-button', '');
  button.setAttribute('aria-label', '删除会话');
  button.setAttribute('aria-keyshortcuts', 'Delete');
  button.title = '删除会话';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5');
  svg.append(path);
  button.append(svg);
  const notice = document.createElement('div');
  notice.setAttribute('data-cskin-session-delete-notice', '');
  notice.setAttribute('role', 'status');

  // Codex++ uses its own helper for local deletes. Use the host's dialog and
  // capability check here so the host owns persistence, navigation and errors.
  // Resolve the active Rspack module by its contract, not by a chunk hash or ID.
  function findNativeAction(require) {
    for (const [id, factory] of Object.entries(require?.m || {})) {
      const source = String(factory);
      if (!source.includes('DeleteThreadDialog') || !source.includes('setPending') || !source.includes('onRetry')) continue;
      const exports = require(id);
      for (const open of Object.values(exports)) {
        if (typeof open !== 'function') continue;
        const code = String(open);
        if (!code.includes('DeleteThreadDialog') || !code.includes('returnFocusTo') || !code.includes('onRetry')) continue;
        const binding = code.match(/\.every\(\s*[\w$]+\s*=>\s*[\w$]+\.get\(\s*([\w$]+)\s*,/)?.[1];
        if (!binding) continue;
        const exportName = [...source.matchAll(/([\w$]+)\s*:\s*(?:\(\)\s*=>\s*)?([\w$]+)\s*[,}]/g)]
          .find(match => match[2] === binding && Object.hasOwn(exports, match[1]))?.[1];
        if (exportName && exports[exportName]) return { open, available: exports[exportName] };
      }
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
      if (!controls.signal.aborted) scan();
    }
  }

  function refFrom(row) {
    if (!row?.isConnected || row.matches('[aria-disabled="true"]') || row.getAttribute(disabledAttr) === 'true') return;
    const hostId = row.getAttribute(hostAttr)?.trim();
    if (!hostId) return;
    const raw = row.getAttribute(idAttr) || '';
    const pending = raw.match(/^(?:(.+):)?client-new-thread:/);
    const split = raw.lastIndexOf(':');
    const keyId = raw.slice(split + 1);
    const nativeId = row.getAttribute(archiveAttr);
    if (pending && (!uuid.test(nativeId || '') || (pending[1] && pending[1] !== hostId))) return;
    if (!pending && split >= 0 && uuid.test(keyId) && raw.slice(0, split) !== hostId) return;
    if (nativeId && (!uuid.test(nativeId) || (!pending && uuid.test(keyId) && keyId.toLowerCase() !== nativeId.toLowerCase()))) return;
    const threadId = nativeId || keyId;
    if (uuid.test(threadId)) return { hostId, threadId };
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

  function eligible(row) {
    if (!native) return;
    const ref = refFrom(row);
    if (!ref) return;
    const scope = scopeFrom(row);
    try { if (scope?.get(native.available, ref) === true) return { scope, ref }; } catch {}
  }

  function scan() {
    if (!native) return;
    if (!style.isConnected) document.head.append(style);
    const rows = new Set();
    for (const row of document.querySelectorAll(rowSelector)) {
      if (!eligible(row)) continue;
      rows.add(row);
      if (!row.hasAttribute(owned)) row.setAttribute(owned, '');
    }
    for (const row of tracked) if (!rows.has(row)) row.removeAttribute(owned);
    tracked.clear();
    for (const row of rows) tracked.add(row);
    position();
  }

  function position() {
    const row = hover?.isConnected ? hover : focus?.isConnected ? focus : document.querySelector(`${rowSelector}:hover`);
    const next = tracked.has(row) ? row : null;
    if (current !== next) current?.style.removeProperty(titleWidth);
    current = next;
    const bounds = current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height || bounds.bottom < 0 || bounds.top >= innerHeight) {
      current?.style.removeProperty(titleWidth);
      button.hidden = true;
      button.remove();
      return;
    }
    const slot = current.querySelector(plus)?.getBoundingClientRect();
    const nativeButtons = [...current.querySelectorAll('button')].filter(el => el !== button).map(el => el.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.width <= 34 && rect.left > bounds.right - 85 && rect.right <= bounds.right);
    // Keep the shortcut within the row so the host's :hover title and action layout stays active.
    // Reuse Codex++'s action group when present so its layout scan doesn't count our button as a native action.
    const group = current.querySelector('.codex-session-actions');
    const groupBounds = group?.getBoundingClientRect();
    const holder = groupBounds?.width ? group : current;
    const anchor = holder === group ? groupBounds : bounds;
    const right = Math.min(bounds.right - 4, ...(groupBounds?.width ? [groupBounds.left - 2] : []), ...nativeButtons.map(rect => rect.left - 2));
    const x = slot?.width ? slot.left + (slot.width - 24) / 2 : right - 24;
    const left = Math.max(bounds.left, x);
    const title = current.querySelector('[data-thread-title]');
    if (title) {
      const width = `${Math.max(0, left - title.getBoundingClientRect().left - 4)}px`;
      if (current.style.getPropertyValue(titleWidth) !== width) current.style.setProperty(titleWidth, width);
    }
    button.style.setProperty('left', `${left - anchor.left - holder.clientLeft}px`, 'important');
    button.style.setProperty('top', `${bounds.top + (bounds.height - 24) / 2 - anchor.top - holder.clientTop}px`, 'important');
    if (button.parentElement !== holder) holder.append(button);
    button.hidden = false;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; scan(); });
  }

  function report() {
    notice.textContent = '暂时无法打开删除确认，请重新选择会话后再试。';
    if (!notice.isConnected) document.body.append(notice);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.remove(), 4200);
  }

  function rowFor(target) { return target instanceof Element ? target.closest(rowSelector) : null; }
  function on(type, fn) { window.addEventListener(type, fn, { capture: true, signal: controls.signal }); }
  function consume(event) { event.preventDefault(); event.stopImmediatePropagation(); }
  async function activate(row) {
    if (opening || !row) return;
    const chosen = eligible(row);
    if (!chosen) { report(); schedule(); return; }
    opening = true;
    try {
      await native.open(chosen.scope, [chosen.ref], { returnFocusTo: row.querySelector('a[href]') || row });
    } catch {
      if (!controls.signal.aborted) report();
    } finally {
      opening = false;
      if (!controls.signal.aborted) schedule();
    }
  }

  on('pointerover', event => {
    hover = rowFor(event.target);
    position();
  });
  on('pointerout', event => {
    if (rowFor(event.relatedTarget) === hover) return;
    hover = null;
    position();
  });
  on('focusin', event => { focus = rowFor(event.target); position(); });
  on('focusout', () => { focus = null; position(); });
  on('scroll', position);
  on('resize', position);
  on('pointerdown', event => { if (button.contains(event.target)) consume(event); });
  on('click', event => {
    if (button.contains(event.target)) {
      consume(event);
      if (event.isTrusted) void activate(current);
    } else if (event.target instanceof Element && event.target.closest(plus)?.closest(`[${owned}]`)) {
      consume(event);
    }
  });
  on('keydown', event => {
    if (event.key !== 'Delete' || !event.isTrusted || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const row = rowFor(event.target);
    if (!tracked.has(row) || (event.target !== row && !event.target.matches('[data-interactive-row-link]')) || event.target.isContentEditable) return;
    consume(event);
    if (!event.repeat) void activate(row);
  });

  const changes = new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' || rowFor(record.target) ||
      [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element && (node.matches(rowSelector) || node.querySelector(rowSelector))))) schedule();
  });
  changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [idAttr, hostAttr, archiveAttr, disabledAttr, 'aria-disabled'] });

  function stop() {
    controls.abort();
    clearTimeout(deadline);
    clearTimeout(noticeTimer);
    cancelAnimationFrame(frame);
    changes.disconnect();
    for (const row of tracked) row.removeAttribute(owned);
    tracked.clear();
    current?.style.removeProperty(titleWidth);
    button.remove();
    style.remove();
    notice.remove();
    delete window.__cskinSessionDelete;
  }

  function beat() {
    clearTimeout(deadline);
    deadline = setTimeout(stop, lease);
    if (native) scan();
    else void discover();
    return { ready: !!native, rows: tracked.size };
  }

  window.__cskinSessionDelete = { revision, beat, stop };
  return beat();
}
