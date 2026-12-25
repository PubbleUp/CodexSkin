(width, lease = 22000) => {
  if (!document.body) return false;
  const prior = window.__cskinChat;
  if (prior?.width === width) return prior.beat();
  prior?.stop();
  const body = '[data-thread-user-message-navigation-content], [class*="transcriptContent-"], .mx-auto.shrink-0[class*="max-w-(--thread-"]';
  const footer = '.thread-composer-column > div, .mx-auto.z-10[class*="max-w-(--thread-"]';
  const style = document.createElement('style');
  style.textContent = `@layer codexSkinControls {
    [data-cskin-chat] {
      box-sizing:border-box!important; margin-inline:auto!important;
      width:100%!important; max-width:min(100%,var(--cskin-chat-limit,${width}px))!important;
    }
    [data-cskin-chat="body"] { position:relative!important; left:var(--cskin-chat-offset,0px)!important }
  }`;
  const nodes = new Set();
  let timer, frame;
  function release(el) {
    el.removeAttribute('data-cskin-chat');
    el.style.removeProperty('--cskin-chat-offset');
    el.style.removeProperty('--cskin-chat-limit');
    nodes.delete(el);
  }
  function set(el, name, value) {
    const px = value + 'px';
    if (el.style.getPropertyValue(name) !== px) el.style.setProperty(name, px);
  }
  const hosts = new Map();
  const widths = new WeakMap();
  const layout = '[class~="group/thread-scroll-layout"],.thread-scroll-container,.thread-composer-column';
  const candidates = [body, footer, layout].join(",");
  let discover = true;
  function align() {
    frame = 0;
    if (document.hidden) return;
    if (discover) {
      discover = false;
      hosts.clear();
      for (const content of document.querySelectorAll(body)) {
        const host = content.closest('[class~="group/thread-scroll-layout"]') || content.closest('.thread-scroll-container')?.parentElement;
        if (host) hosts.set(content, [...host.querySelectorAll(footer)].filter(el => el !== content));
      }
    }
    const active = new Set();
    const measurements = [];
    for (const [content, footers] of hosts) {
      const rect = content.getBoundingClientRect();
      if (!rect.width) continue;
      for (const composer of footers) {
        const target = composer.getBoundingClientRect();
        if (!target.width) continue;
        const previous = parseFloat(content.style.getPropertyValue('--cskin-chat-offset')) || 0;
        measurements.push({content, composer, width:target.width, offset:previous + target.left - rect.left + (target.width - rect.width) / 2});
        active.add(content);
        active.add(composer);
        break;
      }
    }
    for (const el of nodes) if (!active.has(el)) {
      resize.unobserve(el);
      widths.delete(el);
      release(el);
    }
    for (const {content, composer, width, offset} of measurements) {
      const fresh = !nodes.has(composer);
      for (const el of [content,composer]) {
        if (nodes.has(el)) continue;
        el.dataset.cskinChat = el === content ? 'body' : 'composer';
        nodes.add(el);
        resize.observe(el);
      }
      if (!fresh) set(content, '--cskin-chat-limit', width);
      set(content, '--cskin-chat-offset', offset);
    }
  }
  function schedule() { if (!frame && !document.hidden) frame = requestAnimationFrame(align); }
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) {
      const width = entry.contentRect.width;
      if (widths.get(entry.target) !== width) {
        widths.set(entry.target,width);
        schedule();
      }
    }
  });
  function transition(event) {
    if (event.target.matches(layout) || [...nodes].some(el => event.target.contains(el))) schedule();
  }
  const changes = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === "style") {
          if (!nodes.has(record.target) && [...nodes].some(el => record.target.contains(el))) schedule();
          continue;
        }
        discover = true;
      } else {
        for (const list of [record.addedNodes,record.removedNodes]) {
          for (const node of list) {
            if (node.nodeType === 1 && (nodes.has(node) || node.matches(candidates) ||
                (node.firstElementChild && node.querySelector(candidates)))) discover = true;
          }
        }
      }
      if (discover) { schedule(); break; }
    }
  });
  changes.observe(document.body, {childList:true, subtree:true, attributeFilter:['style','hidden','data-app-shell-active-page','data-thread-user-message-navigation-content']});
  window.addEventListener('resize', schedule);
  document.addEventListener('visibilitychange', schedule);
  document.addEventListener('transitionend', transition, true);
  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    changes.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', schedule);
    document.removeEventListener('transitionend', transition, true);
    document.removeEventListener('visibilitychange', schedule);
    hosts.clear();
    nodes.forEach(release);
    style.remove();
    delete window.__cskinChat;
  }
  function beat() {
    clearTimeout(timer);
    timer = setTimeout(stop, lease);
    if (!style.isConnected) {
      document.head.append(style);
      align();
    }
    return true;
  }
  window.__cskinChat = {width, beat, stop};
  return beat();
}
