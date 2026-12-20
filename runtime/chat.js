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
  function align() {
    frame = 0;
    const active = new Set();
    for (const content of document.querySelectorAll(body)) {
      const host = content.closest('[class~="group/thread-scroll-layout"]') || content.closest('.thread-scroll-container')?.parentElement;
      if (!host || !content.offsetWidth) continue;
      const composer = [...host.querySelectorAll(footer)].find(el => el.offsetWidth && el !== content);
      if (!composer) continue;
      for (const el of [content, composer]) {
        if (!nodes.has(el)) {
          el.dataset.cskinChat = el === content ? 'body' : 'composer';
          nodes.add(el);
          resize.observe(el);
        }
        active.add(el);
      }
      // Measure the visible composer, including native sidebar shifts and scrollbar gutters.
      const target = composer.getBoundingClientRect();
      set(content, '--cskin-chat-limit', target.width);
      const rect = content.getBoundingClientRect();
      const previous = parseFloat(content.style.getPropertyValue('--cskin-chat-offset')) || 0;
      set(content, '--cskin-chat-offset', previous + target.left - rect.left + (target.width - rect.width) / 2);
    }
    for (const el of nodes) if (!active.has(el)) {
      resize.unobserve(el);
      release(el);
    }
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(align); }
  const resize = new ResizeObserver(schedule);
  const changes = new MutationObserver(records => {
    if (records.some(r => r.type === 'childList' || !nodes.has(r.target))) schedule();
  });
  changes.observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['style','hidden']});
  window.addEventListener('resize', schedule);
  document.addEventListener('transitionend', schedule, true);
  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    changes.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', schedule);
    document.removeEventListener('transitionend', schedule, true);
    nodes.forEach(release);
    style.remove();
    delete window.__cskinChat;
  }
  function beat() {
    clearTimeout(timer);
    timer = setTimeout(stop, lease);
    if (!style.isConnected) document.head.append(style);
    align();
    return true;
  }
  window.__cskinChat = {width, beat, stop};
  return beat();
}
