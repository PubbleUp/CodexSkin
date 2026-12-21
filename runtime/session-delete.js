(lease = 22000, revision = '', shortcut = 'Delete', shortcutFromEvent) => {
  if (!document.body || !document.head) return { ready: false, rows: 0 };
  const previous = window.__cskinSessionDelete;
  if (previous?.revision === revision) return previous.beat(shortcut);
  previous?.stop();

  const idAttr = 'data-app-action-sidebar-thread-id';
  const hostAttr = 'data-app-action-sidebar-thread-host-id';
  const archiveAttr = 'data-sidebar-archive-thread-id';
  const disabledAttr = 'data-sidebar-thread-actions-disabled';
  const rowSelector = `[${idAttr}]`;
  const plus = '.codex-delete-button, [data-codex-plus-row-action="builtin:session-delete:rowAction:session-delete"]';
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const controls = new AbortController();
  let native, loading, deadline, opening, noticeTimer, binding;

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
  }`;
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

  function report(message = '暂时无法打开删除确认，请重新选择会话后再试。') {
    notice.textContent = message;
    if (!notice.isConnected) document.body.append(notice);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.remove(), 4200);
  }

  async function activate(row, chosen) {
    opening = true;
    try {
      await native.open(chosen.scope, [chosen.ref], { returnFocusTo: row.querySelector('a[href]') || row });
    } catch {
      if (!controls.signal.aborted && binding) report();
    } finally {
      opening = false;
    }
  }

  // Codex can move focus to the conversation or composer after a row click.
  // Follow only that explicit click through navigation, never hover or selection alone.
  let cancelFocus;
  function keepRowFocus(event) {
    cancelFocus?.();
    const target = event.target;
    if (!binding || !event.isTrusted || event.button !== 0 || event.detail !== 1 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || !(target instanceof Element)) return;
    const row = target.closest(rowSelector);
    if (!row || target.isContentEditable || target.closest('button, input, textarea, select, [role="textbox"], [role="menu"], dialog, [role="dialog"], .codex-session-actions')) return;
    const control = target.closest('[role="button"], a, [tabindex]');
    if (control && control !== row && !control.matches('[data-interactive-row-link]')) return;
    const ref = refFrom(row);
    if (!ref) return;
    const pending = new AbortController();
    const options = { capture: true, signal: pending.signal };
    const timer = setTimeout(cancel, 700);
    function cancel() {
      clearTimeout(timer);
      pending.abort();
      cancelFocus = undefined;
    }
    function restoreFocus() {
      if (pending.signal.aborted) return;
      const active = document.activeElement;
      if (active === row || (active?.matches('[data-interactive-row-link]') && row.contains(active))) return;
      if (active !== document.body && !active?.matches('[role="region"], [data-composer-markdown], [data-codex-composer], main')) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="menu"][data-state="open"]')) return;
      const same = el => {
        const now = refFrom(el);
        return now?.threadId === ref.threadId && now.hostId === ref.hostId;
      };
      const current = same(row) ? row : [...document.querySelectorAll(rowSelector)].find(same);
      if (current && !current.querySelector('input, textarea, [contenteditable="true"]')) {
        current.focus({ preventScroll: true });
      }
    }
    cancelFocus = cancel;
    for (const type of ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'contextmenu']) window.addEventListener(type, cancel, options);
    window.addEventListener('blur', cancel, { signal: pending.signal });
    window.addEventListener('focusin', () => requestAnimationFrame(restoreFocus), options);
    requestAnimationFrame(restoreFocus);
  }
  window.addEventListener('click', keepRowFocus, { capture: true, signal: controls.signal });

  function onKey(event) {
    const target = event.target;
    if (!event.isTrusted || event.defaultPrevented || !(target instanceof Element) || target !== document.activeElement) return;
    const row = target.closest(rowSelector);
    if (!row || (target !== row && !target.matches('[data-interactive-row-link]')) || target.isContentEditable ||
        target.closest('input, textarea, select, [role="textbox"], [role="dialog"], dialog')) return;
    if (shortcutFromEvent(event) !== binding) return;
    const chosen = eligible(row);
    if (!chosen) {
      if (!event.repeat) report(native ? 'Codex 暂不支持删除这条会话。' : '正在等待 Codex 加载删除功能，请稍后重试。');
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat && !opening) void activate(row, chosen);
  }

  function stop() {
    cancelFocus?.();
    controls.abort();
    clearTimeout(deadline);
    clearTimeout(noticeTimer);
    changes.disconnect();
    suppressed.forEach(restore);
    style.remove();
    refreshGroups();
    notice.remove();
    delete window.__cskinSessionDelete;
  }

  function beat(next = binding) {
    clearTimeout(deadline);
    deadline = setTimeout(stop, lease);
    if (!style.isConnected) protectSidebar();
    if (next !== binding) {
      cancelFocus?.();
      binding = next;
      if (binding) window.addEventListener('keydown', onKey, { capture: true, signal: controls.signal });
      else {
        window.removeEventListener('keydown', onKey, true);
        notice.remove();
      }
    }
    if (!binding) return { ready: false, rows: 0 };
    if (!native) void discover();
    const rows = native ? [...document.querySelectorAll(rowSelector)].filter(eligible).length : 0;
    return { ready: !!native, rows };
  }

  window.__cskinSessionDelete = { revision, beat, stop };
  return beat(shortcut);
}
