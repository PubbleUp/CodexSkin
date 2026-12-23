(profile, revision, lease = 22000) => {
  if (!document.body) return false;
  window.__cskinProfile?.stop();
  const selector =
    'button[aria-haspopup="menu"][class*="data-profile-label-with-subtitle"]';
  const style = document.createElement("style");
  style.textContent = `@layer codexSkinControls {
    button:has(> span > [data-cskin-profile-card="sidebar"]),
    button > span:has(> [data-cskin-profile-card="sidebar"]) {
      justify-content:flex-start!important;text-align:left!important;
    }
    button > span:has(> [data-cskin-profile-card="sidebar"]) {
      flex:1 1 auto!important;min-width:0!important;width:100%!important;
    }
    [data-cskin-profile-card="sidebar"] {justify-content:flex-start!important;margin:0!important}
    [data-cskin-profile-hidden] { display:none!important }
    [data-cskin-profile-card] {display:flex!important;align-items:center;gap:8px;min-width:0;max-width:100%;text-align:start;pointer-events:none}
    [data-cskin-profile-card="menu"] {font:inherit;gap:4px;justify-content:flex-start}
    [data-cskin-profile-card="icon"] {width:20px;height:20px;flex:none;max-width:none}
    [data-cskin-profile-card="menu"] img, [data-cskin-profile-card="icon"] img {width:20px;height:20px;max-width:none}
    [data-cskin-profile-card] img {border-radius:50%!important;object-fit:cover;flex:none}
    [data-cskin-profile-card] span {display:block;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
    [data-cskin-local] {display:flex!important;align-items:center;gap:6px;padding:5px 8px;min-height:29px;box-sizing:border-box;width:100%;border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:19px;text-align:left;cursor:pointer}
    [data-cskin-local]:is(:hover,:focus-visible) {background:var(--color-token-list-hover-background,color-mix(in srgb,currentColor 7%,transparent))!important}
    [data-cskin-local] svg {width:16px;height:16px;flex:none}
    [data-cskin-local] small {margin-left:auto;font-size:12px;opacity:.75}
    [data-cskin-detail] {display:block;font:inherit;font-size:12px;line-height:18px;padding:4px 8px 6px 30px;overflow-wrap:anywhere;white-space:pre-line}
    [data-cskin-local][aria-expanded=false] + [data-cskin-detail] {display:none!important}
    [data-cskin-subtitle] {display:block;font-size:12px;line-height:14px;opacity:.8}
    [data-cskin-profile-card="menu"] {width:100%;min-height:43px;padding:5px 6px;box-sizing:border-box;font-size:13px;line-height:18px}
    [data-cskin-profile-card="menu"] > span:first-child:is([data-initial]) {display:grid;place-items:center;border-radius:50%;width:20px;height:20px;flex:none;background:#ffbf00;color:white;font-size:10px}
  }`;
  const cards = new Map();
  const additions = new Map();
  let paused = false;
  const fallbackItems = [
    [
      "service",
      "Codex Skin 本地服务",
      /本地服务|local service/i,
      "",
      "仅在本机显示虚拟资料",
    ],
    [
      "usage",
      "剩余用量",
      /剩余用量|用量限制|usage|rate limits/i,
      "M3 4v5h5 M3 9a9 9 0 1 1 0 6 M12 7v5l3 2",
      "暂无数据",
    ],
    [
      "custom",
      "个性化",
      /个性化|personalization|customize/i,
      "M21 12a9 9 0 1 0-9 9c2 0 3-2 2-4s0-3 2-3h3q2 0 2-2 M7 11h.5 M10 7h.5 M15 8h.5",
      "头像和名称可在 Codex Skin → 扩展设置中修改",
    ],
    [
      "profile",
      "个人资料",
      /个人资料|个人信息|profile/i,
      "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M6 19q6-9 12 0",
      [
        profile.name,
        profile.username && "@" + profile.username.replace(/^@/, ""),
        profile.email,
      ]
        .filter(Boolean)
        .join("\n") || "本地资料",
    ],
    [
      "exit",
      "退出登录",
      /退出登录|注销|sign out|log out|logout|登录|sign in/i,
      "M10 4H4v16h6 M9 12h12 M16 7l5 5-5 5",
      "",
    ],
  ];
  function item(id, title, path, detail) {
    const group = document.createElement("div");
    group.dataset.cskinExtra = id;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.cskinLocal = id;
    button.setAttribute("role", "menuitem");
    if (path) {
      const ns = "http://www.w3.org/2000/svg",
        svg = document.createElementNS(ns, "svg"),
        d = document.createElementNS(ns, "path");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.5");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      d.setAttribute("d", path);
      svg.append(d);
      button.append(svg);
    }
    const text = document.createElement("span");
    text.textContent = title;
    button.append(text);
    group.append(button);
    const suffix = document.createElement("small");
    button.append(suffix);
    if (id === "exit") {
      suffix.textContent = "本地";
      button.title = "仅切换本窗口的虚拟资料显示";
      button.onclick = () => {
        paused = !paused;
        refresh();
      };
    } else {
      const info = document.createElement("span");
      info.dataset.cskinDetail = id;
      info.textContent = detail;
      group.append(info);
      button.setAttribute("aria-expanded", "false");
      if (id === "usage") suffix.textContent = "›";
      button.onclick = () => {
        const open = button.getAttribute("aria-expanded") === "true";
        button.setAttribute("aria-expanded", String(!open));
        if (id === "usage") suffix.textContent = open ? "›" : "⌄";
      };
    }
    button.onkeydown = (e) => {
      if (["Enter", " "].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        button.click();
      }
    };
    return group;
  }
  function refresh() {
    if (!frame) frame = requestAnimationFrame(sync);
  }
  function supplement(menu, header, active) {
    const items = [...menu.querySelectorAll("[role=menuitem]")].filter(
      (n) =>
        !n.closest("[data-cskin-extra]") && n.closest("[role=menu]") === menu,
    );
    const find = (re) =>
      items.find((n) => n !== header && re.test(n.textContent.trim()));
    const settings = find(/^(设置|Settings|Preferences)/i),
      companion = find(/智能伙伴|companion|pet/i),
      help = find(/^(帮助|Help)/i);
    if (!settings && !companion && !help) return;
    active.add(menu);
    if (!additions.has(menu)) additions.set(menu, new Map());
    const list = additions.get(menu);
    let start = header;
    for (const [id, title, re, path, detail] of fallbackItems) {
      const existing = find(re);
      if (existing || (paused && id !== "exit")) {
        list.get(id)?.remove();
        list.delete(id);
        if (id === "service" && existing) start = existing;
        continue;
      }
      if (!list.has(id)) list.set(id, item(id, title, path, detail));
      const group = list.get(id);
      if (id === "service") {
        if (header.nextElementSibling !== group) header.after(group);
        start = group;
      } else if (id === "exit") {
        const text = group.querySelector("span"),
          titleNow = paused ? "恢复虚拟资料" : title;
        if (text.textContent !== titleNow) text.textContent = titleNow;
        const last = items.at(-1);
        if (last.nextElementSibling !== group) last.after(group);
      } else {
        const anchor =
          (id === "usage" && companion) ||
          (id !== "profile" && find(/个人资料|profile/i)) ||
          settings ||
          help;
        if (anchor) {
          if (
            group.parentElement !== anchor.parentElement ||
            !(
              group.compareDocumentPosition(anchor) &
              Node.DOCUMENT_POSITION_FOLLOWING
            )
          )
            anchor.before(group);
        } else if (!group.isConnected) start.after(group);
      }
    }
  }

  const hidden = new Set();
  const label = profile.name || profile.username || "";
  const avatar = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(
    profile.avatar || "",
  )
    ? profile.avatar
    : "";
  function card(kind) {
    const box = document.createElement("span");
    box.dataset.cskinProfileCard = kind;
    if (avatar && kind !== "name") {
      const img = document.createElement("img");
      img.alt = "";
      img.src = avatar;
      img.width = img.height = 20;
      box.append(img);
    }
    if (kind === "menu" && !avatar) {
      const initial = document.createElement("span");
      initial.dataset.initial = "";
      initial.textContent = Array.from(label || "L")[0].toUpperCase();
      box.append(initial);
    }
    if (label && kind !== "icon") {
      const name = document.createElement("span");
      name.textContent = label;
      if (kind === "menu") {
        const subtitle = document.createElement("span");
        subtitle.dataset.cskinSubtitle = "";
        subtitle.textContent = "Pro · 本地";
        name.append(subtitle);
      }
      box.append(name);
    }
    return box;
  }
  const nativeChildren = (el) =>
    [...el.children].filter(
      (child) => !child.hasAttribute("data-cskin-profile-card"),
    );
  let timer, frame;
  function sync() {
    frame = 0;
    const activeMenus = new Set();
    const current = new Set(),
      hide = new Set();
    function place(host, kind, after = null) {
      current.add(host);
      if (!cards.has(host)) cards.set(host, card(kind));
      const node = cards.get(host);
      if (after) {
        if (after.nextElementSibling !== node) after.after(node);
      } else if (host.firstElementChild !== node) host.prepend(node);
    }
    for (const button of document.querySelectorAll(selector)) {
      const inner = button.firstElementChild;
      if (!inner || inner.tagName !== "SPAN") continue;
      if (!paused) {
        const original = nativeChildren(inner);
        if (avatar && original.length > 1) hide.add(original[0]);
        if (label && original.length) hide.add(original.at(-1));
        const nativeAvatar =
          !avatar && original.length > 1 ? original[0] : null;
        place(inner, "sidebar", nativeAvatar);
      }
      const menu =
        document.getElementById(button.getAttribute("aria-controls")) ||
        (button.id &&
          document.querySelector(
            `[role="menu"][aria-labelledby="${CSS.escape(button.id)}"]`,
          ));
      if (!menu || !menu.matches('[role="menu"]')) continue;
      // Reuse the native icon slot and label column. Leave the subtitle live.
      const header = menu.querySelector(
        '[role="menuitem"]:not([data-cskin-local])',
      );
      if (!header?.matches('[data-disabled], [aria-disabled="true"]')) continue;
      supplement(menu, header, activeMenus);
      if (paused) continue;
      const row = header.querySelector("[data-menu-row-content]");
      const icon = row?.querySelector("[data-leading-icon-slot]");
      if (
        icon &&
        avatar &&
        nativeChildren(row).some(
          (el) => el !== icon && nativeChildren(el).length,
        )
      ) {
        nativeChildren(icon).forEach((child) => hide.add(child));
        place(icon, "icon");
      }
      const column = row && nativeChildren(row).find((child) => child !== icon);
      const name = column && nativeChildren(column)[0];
      if (column && name && label) {
        hide.add(name);
        place(column, "name");
      } else if (column && !name && label) {
        hide.add(column);
        if (icon) hide.add(icon);
        place(row, "menu");
      } else if (!row && !header.childElementCount && label) {
        // Older builds expose only a plain text account label.
        hide.add(header);
        place(header.parentElement, "menu");
      }
    }
    for (const [menu, list] of additions)
      if (!activeMenus.has(menu)) {
        list.forEach((el) => el.remove());
        additions.delete(menu);
      }
    for (const [host, node] of cards)
      if (!current.has(host)) {
        node.remove();
        cards.delete(host);
      }
    for (const el of hidden)
      if (!hide.has(el)) {
        el.removeAttribute("data-cskin-profile-hidden");
        hidden.delete(el);
      }
    for (const el of hide) {
      if (!el.hasAttribute("data-cskin-profile-hidden")) el.setAttribute("data-cskin-profile-hidden", "");
      hidden.add(el);
    }
  }
  const relevant = selector + ',[role="menu"]';
  const observer = new MutationObserver(records => {
    if (frame) return;
    for (const record of records) {
      if (record.target.closest(relevant)) {
        frame = requestAnimationFrame(sync);
        return;
      }
      for (const list of [record.addedNodes, record.removedNodes]) {
        for (const node of list) {
          if (node.nodeType === 1 && (node.matches(relevant) || (node.firstElementChild && node.querySelector(relevant)))) {
            frame = requestAnimationFrame(sync);
            return;
          }
        }
      }
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-controls", "aria-expanded"],
  });
  function stop() {
    clearTimeout(timer);
    observer.disconnect();
    cancelAnimationFrame(frame);
    additions.forEach((list) => list.forEach((el) => el.remove()));
    cards.forEach((node) => node.remove());
    hidden.forEach((el) => el.removeAttribute("data-cskin-profile-hidden"));
    style.remove();
    delete window.__cskinProfile;
  }
  function beat() {
    clearTimeout(timer);
    timer = setTimeout(stop, lease);
    if (!style.isConnected) {
      document.head.append(style);
      if (!frame) sync();
    }
    return true;
  }
  window.__cskinProfile = { revision, beat, stop };
  return beat();
};
