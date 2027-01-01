(owner, style, createMonitor, labels, css, lease = 22000) => {
  if (!document.body) return false;
  window.__cskinSessionLog?.stop();
  const monitor = createMonitor();
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const host = document.createElement('div');
  host.dataset.cskinSessionLog = '';
  const root = host.attachShadow({mode:'open'});
  const sheet = document.createElement('style');
  sheet.textContent = css;
  root.append(sheet);
  function make(parent, tag, cls, value) {
    const el = document.createElement(tag);
    el.className = cls;
    if (value != null) el.textContent = value;
    parent.append(el);
    return el;
  }
  const panel = make(root,'section','panel');
  panel.hidden = true;
  panel.setAttribute('aria-label','会话日志');
  const header = make(panel,'div','head');
  const model = make(header,'strong','model');
  const total = make(header,'span','total');
  const list = make(panel,'div','list');
  list.tabIndex = 0;
  const controls = make(root,'div','controls');
  const keep = make(controls,'button','keep','继续等待');
  const cancel = make(controls,'button','cancel','停止');
  const hint = make(controls,'span','hint','可用输入框的停止按钮结束本轮');
  keep.type = cancel.type = 'button';
  controls.hidden = true;
  const pill = make(root,'button','pill');
  pill.type = 'button';
  pill.title = '会话日志';
  pill.setAttribute('aria-expanded','false');
  const light = make(pill,'i','dot');
  const label = make(pill,'span','label');
  const elapsed = make(pill,'span','elapsed');
  make(pill,'i','arrow');

  // Match the live composer, including a collapsed sidebar. React may keep old
  // pages and alternate fibers around during a switch, so reject ambiguity.
  function target() {
    const visible = [...document.querySelectorAll('[data-thread-composer-backdrop] > [data-thread-find-composer]')]
      .filter(el => !el.closest('[data-app-shell-active-page="false"]') && el.offsetWidth && el.offsetHeight &&
        el.querySelector('[data-codex-composer-root][data-composer-placement="thread"]'));
    if (visible.length !== 1) return;
    const anchor = visible[0];
    const selected = [...document.querySelectorAll('[data-app-action-sidebar-thread-active="true"]')]
      .filter(row => !row.closest('[data-app-shell-active-page="false"]'));
    const ids = new Set();
    let local = true;
    for (const row of selected) {
      const id = row.dataset.sidebarArchiveThreadId || row.dataset.appActionSidebarThreadId?.split(':').pop();
      if (id) ids.add(id);
      if (row.dataset.appActionSidebarThreadHostId !== 'local') local = false;
    }
    let fiber = anchor[Object.keys(anchor).find(k => k.startsWith('__reactFiber$'))];
    for (let i = 0; fiber && i < 16; i++, fiber = fiber.return) {
      const p = fiber.memoizedProps;
      if (!p?.conversationId) continue;
      ids.add(p.conversationId);
      if (p.hostId && p.hostId !== 'local') local = false;
      break;
    }
    const [thread] = ids;
    if (ids.size !== 1 || typeof thread !== 'string' || !/^[\w-]{1,120}$/.test(thread)) return;
    return {anchor, thread, local};
  }

  let current, rendered, renderedStyle, latestDuration, frame, expiry;
  const seconds = ms => (Math.max(0, ms) / 1000).toFixed(1) + 's';
  const setText = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const caption = state => labels[state][style === 'friendly' ? 2 : style === 'playful' ? 3 : 1];
  function stopButton(anchor) {
    const selector = '[data-codex-composer-root][data-composer-placement="thread"] button';
    const buttons = [...anchor.querySelectorAll(selector)].filter(button =>
      !button.disabled && button.getAttribute('aria-disabled') !== 'true' && button.getClientRects().length &&
      (button.matches('[data-testid="stop-button"],[data-testid="stop-response-button"]') ||
       /^(停止|停止生成|停止回复|Stop|Stop generating|Stop response)$/i.test(button.getAttribute('aria-label') || '')));
    return buttons.length === 1 ? buttons[0] : undefined;
  }
  function handleWait(stop) {
    const next = target();
    if (!next || next.thread !== current?.thread || next.anchor !== current.anchor ||
        monitor.sessions.get(next.thread)?.history.at(-1) !== rendered ||
        !rendered?.wait || rendered.round.last !== rendered || rendered.round.end != null ||
        rendered.round.idle != null || controls.hidden) return;
    if (stop) {
      const button = stopButton(next.anchor);
      if (!button || monitor.sessions.get(next.thread).active.size !== 1) return;
      button.click();
    } else {
      rendered.wait.dismissed = true;
      render(Date.now());
    }
  }
  keep.onclick = () => handleWait(false);
  cancel.onclick = () => handleWait(true);
  function describe(entry) {
    const {state, wait} = entry;
    if (!wait?.count) return caption(state);
    const prefix = state === 'retry' ? caption(state) + ' · ' : '';
    const reason = {502:'网关错误', 503:'服务不可用', 504:'网关超时', 429:'请求受限'}[wait.code];
    return prefix + 'HTTP ' + wait.code + (reason ? ' ' + reason : '') + ' · 连续失败 ' + wait.count + ' 次';
  }
  function duration(entry, now) {
    const {round, time, until} = entry;
    if (round.end != null && entry === round.last) {
      return round.start == null ? '' : seconds(round.end - round.start);
    }
    return seconds((until ?? now) - time);
  }
  function render(now) {
    const history = monitor.sessions.get(current?.thread)?.history;
    const entry = history?.at(-1);
    if (!entry || !current.anchor.isConnected) {
      host.remove();
      return;
    }
    // The entire queue and editor stay together. Never insert into the editor.
    if (host.nextElementSibling !== current.anchor) current.anchor.before(host);
    const {round, state} = entry;
    const wait = entry.wait;
    const long = wait && now - wait.since >= 120000;
    const warning = !!(wait?.count >= 2 || long);
    const message = long && !wait.count && state !== 'retry' ? '等待过久' : describe(entry);
    const changed = rendered !== entry || renderedStyle !== style || label.textContent !== message;
    controls.hidden = !long || !!wait.dismissed;
    if (!controls.hidden) {
      cancel.hidden = monitor.sessions.get(current.thread).active.size !== 1 || !stopButton(current.anchor);
      hint.hidden = !cancel.hidden;
    }
    pill.classList.toggle('warning', warning);
    if (changed) {
      light.style.backgroundColor = wait?.count || long ? labels.retry[0] : labels[state][0];
      light.classList.toggle('live', round.end == null);
      setText(label, message);
      pill.title = wait?.count ? '连续失败 ' + wait.count + ' 次，最近一次 HTTP ' + wait.code +
        '。由 Codex 决定是否重试。' : '会话日志';
    }
    setText(elapsed, wait ? seconds(now - wait.since) : duration(entry, now));
    if (!panel.hidden) {
      const name = round.model?.split('/').at(-1) || '模型未知';
      setText(model, name);
      setText(total, round.start == null ? '' : '本轮 ' + seconds((round.end ?? now) - round.start));
      if (changed || !latestDuration) {
        const top = list.scrollTop;
        const follow = !latestDuration || list.scrollHeight - top - list.clientHeight < 3;
        const fragment = document.createDocumentFragment();
        let previous;
        for (const item of history) {
          const row = make(fragment,'div','row');
          if (previous && previous !== item.round) row.classList.add('next');
          previous = item.round;
          make(row,'i','dot').style.backgroundColor = labels[item.state][0];
          make(row,'time','time',clock.format(item.time));
          const text = make(row,'span','label',describe(item));
          text.title = text.textContent;
          latestDuration = make(row,'span','duration',duration(item, now));
        }
        list.replaceChildren(fragment);
        list.scrollTop = follow ? list.scrollHeight : top;
      }
      setText(latestDuration, duration(entry, now));
    }
    rendered = entry;
    renderedStyle = style;
  }
  function collapse() {
    panel.hidden = true;
    pill.setAttribute('aria-expanded','false');
    latestDuration = undefined;
  }
  function sync() {
    frame = 0;
    const next = target();
    if (current?.thread !== next?.thread) collapse();
    current = next;
    render(Date.now());
  }
  function schedule() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(sync);
  }
  function outside(e) {
    if (!panel.hidden && !e.composedPath().includes(host)) collapse();
  }
  function escape(e) {
    if (!panel.hidden && e.key === 'Escape' && !e.isComposing) {
      e.stopPropagation();
      e.preventDefault();
      if (root.activeElement) pill.focus({preventScroll:true});
      collapse();
    }
  }
  pill.onmousedown = e => e.preventDefault();
  pill.onclick = () => {
    if (!panel.hidden) return collapse();
    const space = Math.max(0, pill.getBoundingClientRect().top - 60);
    panel.style.setProperty('--space', space + 'px');
    panel.hidden = false;
    pill.setAttribute('aria-expanded','true');
    render(Date.now());
  };
  function receive(e) {
    if (e.source && e.source !== window) return;
    monitor.observe(e.data, Date.now());
    if (monitor.sessions.size) scheduleTick();
  }
  const targets = "[data-thread-composer-backdrop],[data-thread-find-composer],[data-codex-composer-root],[data-app-action-sidebar-thread-active]";
  const changes = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') return schedule();
      for (const list of [record.addedNodes, record.removedNodes]) {
        for (const node of list) {
          if (node.nodeType !== 1 || node === host) continue;
          if (node.matches(targets) || (node.firstElementChild && node.querySelector(targets))) return schedule();
        }
      }
      if (current && !current.anchor.isConnected) return schedule();
    }
  });
  changes.observe(document.body, {subtree:true, childList:true, attributes:true,
    attributeFilter:['data-app-shell-active-page','data-app-action-sidebar-thread-active',
      'data-sidebar-archive-thread-id','data-app-action-sidebar-thread-id','data-composer-placement','hidden']});
  window.addEventListener('message',receive);
  window.addEventListener('resize',schedule);
  window.addEventListener('keydown',escape,true);
  document.addEventListener('pointerdown',outside,true);
  let tick;
  function scheduleTick() {
    if (tick || document.hidden) return;
    tick = setTimeout(() => {
      tick = 0;
      const now = Date.now();
      monitor.advance(now);
      if (document.hidden) return;
      render(now);
      for (const session of monitor.sessions.values()) {
        if (session.active.size) return scheduleTick();
      }
    }, 150);
  }
  function visibility() {
    if (document.hidden) {
      clearTimeout(tick);
      tick = 0;
    } else {
      schedule();
      scheduleTick();
    }
  }
  document.addEventListener('visibilitychange', visibility);
  function stop() {
    clearTimeout(tick);
    document.removeEventListener('visibilitychange', visibility);
    clearTimeout(expiry);
    cancelAnimationFrame(frame);
    changes.disconnect();
    window.removeEventListener('message',receive);
    window.removeEventListener('resize',schedule);
    window.removeEventListener('keydown',escape,true);
    document.removeEventListener('pointerdown',outside,true);
    host.remove();
    monitor.sessions.clear();
    delete window.__cskinSessionLog;
  }
  function beat(nextStyle) {
    clearTimeout(expiry);
    expiry = setTimeout(stop, lease);
    const changed = style !== nextStyle;
    style = nextStyle;
    if (!document.hidden && (frame || !current?.anchor.isConnected || changed)) {
      cancelAnimationFrame(frame);
      sync();
    }
    const round = monitor.sessions.get(current?.thread)?.history.at(-1)?.round;
    if (!document.hidden && current?.local && round) {
      const model = !round.model && !(round.lookups >= 3);
      if (model) round.lookups = (round.lookups || 0) + 1;
      const wait = round.last?.wait;
      if (model || wait) return {thread: current.thread, turn: round.turn,
        model, since: wait?.since, warned: !!wait?.count};
    }
    return true;
  }
  function fill(thread, turn, name, since, failures) {
    const round = monitor.sessions.get(thread)?.history.at(-1)?.round;
    if (!round || round.turn !== turn) return;
    if (name && !round.model) round.model = name;
    const wait = round.last?.wait;
    if (wait && wait.since === since && failures && current?.local && current.thread === thread) {
      [wait.count, wait.code] = failures;
      schedule();
    }
  }
  window.__cskinSessionLog = {owner, beat, fill, stop};
  return beat(style);
}
