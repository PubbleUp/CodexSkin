((runtime, source) => {
  if (!/^data:video\/(mp4|webm);base64,/.test(source)) return;
  const video = document.createElement("video");
  video.setAttribute("data-cskin-media", "dream-skin-video");
  video.setAttribute("aria-hidden", "true");
  video.muted = video.defaultMuted = video.loop = video.playsInline = true;
  video.disablePictureInPicture = true;
  video.tabIndex = -1;
  video.preload = "metadata";
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const selector = 'main:is([data-app-shell-main-surface],.main-surface,[class*="_MainContentSurface_"]):not([data-app-shell-active-page="false"],[data-app-shell-active-page="false"] *)';
  let host;
  let disposed = false;
  const detach = () => {
    video.parentElement?.removeAttribute("data-cskin-video-host");
    video.remove();
  };
  const sync = () => {
    if (disposed) return;
    if (!host?.isConnected || !host.matches(selector)) host = document.querySelector(selector);
    const off = document.documentElement.dataset.cskinTaskMode === "off" && !host?.querySelector('[data-composer-placement="home"]');
    if (!host || off) { video.pause(); detach(); return; }
    if (host !== video.parentElement) {
      detach();
      host.setAttribute("data-cskin-video-host", "");
      host.appendChild(video);
    }
    if (document.hidden || motion.matches) video.pause();
    else if (video.paused) video.play().catch(() => {});
  };
  const observer = new MutationObserver((records) => {
    if ((host && !host.isConnected) || records.some(record => record.type === "attributes")) return sync();
    const off = document.documentElement.dataset.cskinTaskMode === "off";
    if (host && !off) {
      if (!video.isConnected) sync();
      return;
    }
    const relevant = host ? '[data-composer-placement="home"]' : "main";
    for (const record of records) {
      for (const list of [record.addedNodes, record.removedNodes]) {
        for (const node of list) {
          if (node.nodeType === 1 && node !== video &&
              (node.matches(relevant) || (node.firstElementChild && node.querySelector(relevant)))) return sync();
        }
      }
    }
  });
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", sync);
    video.removeEventListener("error", cleanup);
    video.pause();
    video.removeAttribute("src");
    video.load();
    detach();
  };
  const previousCleanup = runtime.cleanup;
  runtime.cleanup = (...args) => { cleanup(); return previousCleanup?.apply(runtime, args); };
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-app-shell-active-page", "data-composer-placement", "data-app-shell-main-surface"] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-cskin-task-mode"] });
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  video.addEventListener("error", cleanup);
  video.src = source;
  sync();
})(state, source);
