  // @author PubbleUp Keep structural tests off the stylesheet's invalidation path.
  const areaPredicates = [];
  function structural(owner, relative, dependencies = relative, classes = 1, tags = 0) {
    const attribute = "data-cskin-area-" + areaPredicates.length;
    const selector = ":has(" + relative + ")";
    areaPredicates.push({owner, selector, attribute, dependencies});
    if (classes === 1 && !tags) return "[" + attribute + "]";
    const weight = "[data-cskin-weight]".repeat(classes) + ":is(cskin-weight)".repeat(tags);
    return ":is(:where([" + attribute + "]),:not(*)" + weight + ")";
  }
  const userBubble='[class*="max-w-"][class*="rounded-2xl"][class*="text-start"]';
  const userAnchor='[data-local-conversation-user-anchor]';
  const userBody='[data-user-message-bubble]';
  const assistantBubble='[data-local-conversation-final-assistant]';
  const assistantRole='[data-message-author-role="assistant"]';
  const agentMessage='[data-content-type="agentMessage"]';
  const replyBody='[data-markdown-text-style="assistant-message"]';
  const userRole = '[data-message-author-role="user"]';
  // The first turn can mount before its anchor, while the transcript index
  // is still queued. Resolve the painted layer in CSS on that same frame.
  const userText = '[data-markdown-text-style="user-message"]';
  const userContents = [userBody, userText, userBubble].join(',');
  const promptSurface = [
    `:is(${userAnchor},${userRole},${userBody}) ${userBubble}`,
    `${userBubble}:has(${userBody},${userText})`,
    `${userBody}:not(${userBubble} *):not(:has(${userBubble}))`,
    `${userText}:not(${userBody} *,${userBubble} *):not(:has(${userBody},${userBubble}))`,
    `${userRole}:not(:has(${userContents})):not(${userBody} *,${userBubble} *,${userText} *)`,
    `${userAnchor}:not(:has(${userContents},${userRole}))`,
  ].join(", ");
  // The annotation owns the padding and rounded border while streaming or expanding a step.
  // On finalization it moves inside the final card, which then owns the only painted layer.
  const stepBubble='[data-response-annotation-conversation][data-response-annotation-target]';
  const summaryPanel = '[data-summary-panel-variant="summary"]';
  const summaryDock = `aside[data-app-shell-focus-area="right-panel"]:is([data-pip-obstacle="thread-summary-panel"], ${structural("aside",summaryPanel)})`;
  // The dock title is rendered in a separate slot in the app title bar.
  const summaryTitle = 'header[data-app-shell-titlebar] > [class~="end-0"][class~="border-s"]' + structural('.end-0.border-s','> div > h2[class~="pe-24"]','h2.pe-24',1,2);
  const summarySurface = `${summaryDock}, ${summaryPanel}:not(${summaryDock} *)`;
  const replySurface = [assistantBubble, stepBubble, assistantRole, agentMessage, replyBody]
    .map((selector, index, selectors) => {
      if (index < 2) return selector;
      const preferred = selectors.slice(0, index).join(",");
      return `${selector}:not(:is(${preferred}) *):not(${structural(selector,preferred,preferred,2)})`;
    }).filter((_, index) => index !== 1).join(", ");
  const codexPlusSkinAreas = [
    ["nav", "顶部导航栏", '[class~="group/application-menu-top-bar"], [class*="ApplicationMenuTopBar"], [data-app-shell-titlebar], .app-header-tint'],
    ["sidebar", "左侧菜单栏", 'aside.app-shell-left-panel, [data-app-shell-left-panel], nav[data-app-navigation-rail]'],
    ["summary", "摘要", summarySurface],
    ["prompt", "我的消息", promptSurface],
    ["reply", "助手回复", replySurface],
    ["progress", "过程回复", `${stepBubble}:not(${assistantBubble},${assistantBubble} *)`],
    ["command", "命令执行", '[data-local-conversation-item-target-ids]'],
    ["composer", "输入框", '.composer-surface-chrome, [class*="_ComposerLayoutRoot_"], [data-composer-surface-variant][data-composer-radius-variant]'],
  ];
  const codexPlusSkinAreaColor = (value) => typeof value === "string" && /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value) ? value : "";
  function areaBackground(colors,transparency,key,defaultColor){
    const color=codexPlusSkinAreaColor(colors[key]);
    const percent=transparency?.[key];
    if(!Number.isFinite(percent))return color;
    const alpha=Math.max(0,Math.min(100,100-percent))/100;
    const base=color||defaultColor||(key==='replyBg'?'var(--cskin-ds-bg)':key==='codeBg'?'var(--cskin-ds-panel-2)':'var(--cskin-ds-panel)');
    return `rgb(from ${base} r g b / ${alpha})`;
  }
  function navigationRailCss(colors, transparency) {
    const rail = 'html[data-cskin-skin="active"] [data-thread-user-message-navigation-rail-list]';
    const scrub = structural('[data-thread-user-message-navigation-rail-list]', '[data-scrub-target]');
    const item = '[data-thread-user-message-navigation-item-id]';
    const marker = `${rail} ${item} > span`;
    const normal = codexPlusSkinAreaColor(colors.railMarker) || 'color-mix(in srgb,var(--cskin-ds-text) 52%,var(--cskin-ds-bg))';
    const active = codexPlusSkinAreaColor(colors.railActive) || 'color-mix(in srgb,var(--cskin-ds-text) 76%,var(--cskin-ds-bg))';
    const hover = codexPlusSkinAreaColor(colors.railHover) || 'var(--cskin-ds-text)';
    const bookmark = codexPlusSkinAreaColor(colors.railBookmark) || 'var(--cskin-ds-accent)';
    const preview = 'html[data-cskin-skin="active"] [data-thread-user-message-navigation-tooltip-preview]';
    const fill = areaBackground(colors,transparency,'railPreviewBg','var(--cskin-ds-panel-2)') || 'var(--cskin-ds-panel-2)';
    const text = codexPlusSkinAreaColor(colors.railPreviewText) || 'var(--cskin-ds-text)';
    const border = areaBackground(colors,transparency,'railPreviewBorder','var(--cskin-ds-line)') || 'var(--cskin-ds-line)';
    // Codex++ shifts both placements by one card width when its right overlay is enabled.
    // Radix already places left-facing cards at the rail's left edge.
    const wrapper = 'html[data-cskin-skin="active"][data-codex-plus-activity-overlay-right="true"] [data-radix-popper-content-wrapper]';
    const popup = '[role="dialog"] > [data-thread-user-message-navigation-tooltip-preview]';
    // Native markers paint their pseudo-elements using currentColor. Their
    // length, scrub animation and bookmark dot stay owned by Codex.
    return `
${wrapper}:has(> [data-side="left"]${popup}){translate:-8px 0!important}
${wrapper}:has(> [data-side="right"]${popup}){translate:calc(-100% - var(--radix-popper-anchor-width, 36px) - 8px) 0!important}
${marker}{color:${normal}!important;opacity:1!important}
${rail}:where(:not(:hover):not(${scrub})) ${item}[aria-current="true"] > span{color:${active}!important}
${marker}[data-bookmarked]{color:${bookmark}!important}
${rail} ${item}:is(:focus-visible,[data-scrub-target]) > span,
${rail}:where(:not([data-scrubbing]):not(${scrub})) ${item}:hover > span{color:${hover}!important}
html[data-cskin-skin="active"] [role="dialog"]:has(> [data-thread-user-message-navigation-tooltip-preview]){background:transparent!important;border-color:transparent!important;box-shadow:none!important;backdrop-filter:none!important}
${preview}{background:${fill}!important;color:${text}!important;--color-text:${text}!important;--color-text-primary:${text}!important;--color-text-secondary:${text}!important;--color-text-tertiary:${text}!important;--color-codex-description:${text}!important;--color-border:${border}!important;--tw-ring-color:${border}!important;outline:1px solid ${border}!important;outline-offset:-1px!important}
${preview} :is(p,span,div,li,button,strong,em):not(pre *,code *){color:${text}!important}
${preview} button[aria-pressed="true"]{color:${bookmark}!important}
`;
  }
  function areaPixels(value, fallback) {
    return Number.isFinite(value) ? Math.max(0, Math.min(40, value)) : fallback;
  }
  function composerOverlayCss(colors, transparency) {
    // The floating host also wraps annotations. Only paint the suggestion panel.
    const suggestions = '[data-composer-overlay-floating-ui="true"] div:has(> div[data-mention-list-scroll-area])';
    const queueList = '.vertical-scroll-fade-mask.min-h-token-button-composer.scrollbar-stable';
    const queue = `[data-composer-rail-item]${structural("[data-composer-rail-item]",queueList,queueList,3)}`;
    const panel = `html[data-cskin-skin="active"] :is(${suggestions}, ${queue})`;
    const item = `${panel} :is([data-list-navigation-item], [role="option"], [role="menuitem"], ${queueList} > *)`;
    const fill = (key, fallback) => areaBackground(colors, transparency, key, fallback) || fallback;
    const surface = 'rgb(from var(--cskin-ds-panel-2) r g b / 1)';
    const background = fill("overlayBg", surface);
    const border = fill("overlayBorder", 'var(--cskin-ds-line)');
    const text = codexPlusSkinAreaColor(colors.overlayText) || 'var(--cskin-ds-text)';
    const muted = codexPlusSkinAreaColor(colors.overlayMuted) || 'var(--cskin-ds-muted)';
    const tint = percent => `color-mix(in srgb,var(--cskin-ds-green) ${percent}%,${surface})`;
    const hover = fill("overlayHoverBg", tint(9));
    const selected = fill("overlaySelectedBg", tint(16));
    return `
${panel} {
  background: ${background} !important;
  border-color: ${border} !important;
  border-radius: ${areaPixels(colors.overlayRadius, 14)}px !important;
  backdrop-filter: blur(${areaPixels(colors.overlayBlur, 24)}px) !important;
  color: ${text} !important;
  --color-text: ${text} !important;
  --color-text-primary: ${text} !important;
  --color-text-secondary: ${muted} !important;
  --color-text-tertiary: ${muted} !important;
  --color-codex-description: ${muted} !important;
  --suggestion-menu-header-background: ${background} !important;
}
${panel} > [data-mention-list-scroll-area] {
  background: transparent !important;
  border-color: transparent !important;
  color: inherit !important;
}
${item}, ${panel} .text-default, ${panel} [role="group"] .line-clamp-1 .text-secondary {color:${text} !important}
${panel} :is(.text-codex-description,.text-secondary,.text-tertiary) {color:${muted} !important}
${item}:is([aria-selected="true"],[aria-current="true"],[data-highlighted],.bg-secondary-ghost-hover) {background:${selected} !important}
${item}:hover:not(:disabled,[aria-disabled="true"]) {background:${hover} !important}
`;
  }
  function codexPlusSkinAreaCss(colors,transparency={},inheritReplyBackground=false) {
    const rules = [];
    for (const [area, , selector] of codexPlusSkinAreas) {
      const inheritReply = area === "progress" && inheritReplyBackground;
      const bg = areaBackground(colors,transparency,area+"Bg",inheritReply ? 'var(--cskin-ds-bg)' : undefined);
      const text = codexPlusSkinAreaColor(colors[area + "Text"]);
      if (area === "summary") {
        const panel = `html[data-cskin-skin="active"] :is(${selector}, ${summaryTitle})`;
        const border = codexPlusSkinAreaColor(colors.summaryBorder);
        if (bg) {
          rules.push(`${panel}{background:${bg}!important}`);
          // The dock and its sticky section headings otherwise paint over the panel's wallpaper blend.
          rules.push(`html[data-cskin-skin="active"] ${summaryDock} ${summaryPanel},${panel} section > header,${panel} section > header::before{background:transparent!important}`);
        }
        if (text) rules.push(`${panel},${panel} :is(h2,header,button,a,span):not([role="menu"] *,[role="dialog"] *){color:${text}!important;--color-text-primary:${text};--color-text-secondary:${text};--color-text-tertiary:${text}}`);
        if (border) rules.push(`${panel}{--color-border:${border}!important;border-color:${border}!important}`);
        continue;
      }
      if (area === "progress" || area === "command") {
        const card = `html[data-cskin-skin="active"] :is(${selector})`;
        const radius = colors[area + "Radius"];
        const blur = colors[area + "Blur"];
        const border = areaBackground(colors, transparency, area + "Border", "var(--cskin-ds-muted)");
        const declarations = [];
        if (border) declarations.push(`border-color:${border}!important`);
        if (Number.isFinite(radius)) declarations.push(`border-radius:${areaPixels(radius,0)}px!important`);
        if (Number.isFinite(blur)) declarations.push(`backdrop-filter:blur(${areaPixels(blur,0)}px) saturate(${area === "progress" ? 125 : 120}%) brightness(${area === "progress" ? 104 : 102}%)!important`);
        if (declarations.length) rules.push(`${card}{${declarations.join(";")}}`);
        if (area === "command") {
          for (const status of ["Success", "Failure"]) {
            const color = codexPlusSkinAreaColor(colors["command" + status + "Text"]);
            if (!color) continue;
            const target = `${card}[data-cskin-result="${status}"]`;
            rules.push(`${target},${target} :is(button,span,div,label,summary,[role="button"]):not(pre *,code *,[data-code-block] *,[role="menu"] *,[role="dialog"] *){color:${color}!important}`);
          }
        }
      }
      if (area !== "nav" && area !== "sidebar" && area !== "composer" && !bg && !text) continue;
      // 优先于主题包的 !important；限于对应区域，不修改工具弹层和代码高亮。
      const base = 'html[data-cskin-skin="active"] :is(' + selector + ')';
      if (area === "composer") {
        for (const [prefix, state] of [["composerFocus", ":focus-within"], ["composerBlur", ":not(:focus-within)"]]) {
          const fill = areaBackground(colors, transparency, prefix + "Bg", codexPlusSkinAreaColor(colors.composerBg));
          const border = codexPlusSkinAreaColor(colors[prefix + "Border"]) || codexPlusSkinAreaColor(colors.composerBorder);
          const target = base + state;
          if (fill) {
            rules.push(target + '{background:' + fill + ' !important;transition:background-color 0s !important}');
            rules.push(target + ' > [class*="_ComposerLayoutBody_"]{background:transparent !important}');
          }
          if (border) {
            // Community themes can bind inline !important border properties to these variables.
            // Override the variable for the active state, including per-side bindings.
            const overrides = ["", "top-", "right-", "bottom-", "left-"].map(side =>
              [ ["color",border], ["style","solid"], ["width","1px"] ].map(([key,value]) =>
                "--cskin-ds-community-composer-border-" + side + key + ": " + value + " !important;"
              ).join("")
            ).join("");
            rules.push(target + '{' + overrides + 'border:1px solid ' + border + ' !important;outline:1px solid ' + border + ' !important;outline-offset:-1px !important;transition:border-color 0s !important}');
          }
        }
      }
      if (area === "nav" || area === "sidebar") {
        const hover = areaBackground(colors,transparency,area+"HoverBg","color-mix(in srgb,var(--cskin-ds-green) 9%,var(--cskin-ds-panel))");
        const selected = areaBackground(colors,transparency,area+"SelectedBg","color-mix(in srgb,var(--cskin-ds-green) 12%,var(--cskin-ds-panel))");
        const thread = '[data-app-action-sidebar-thread-row]';
        const items = area === "nav"
          ? ':is(button, a[href], [role="button"], [role="menuitem"], [role="tab"])'
          : ':is(.sidebar-item, [data-sidebar-destination], [data-app-action-sidebar-thread-row], [data-app-action-sidebar-thread-id], [role="treeitem"], button, a[href], [role="button"], [role="tab"]):not([data-app-action-sidebar-thread-row] *, .sidebar-item *, [data-sidebar-destination] *)';
        const target = base + ' ' + items + ':not(:disabled, [aria-disabled="true"], [role="menu"] *, [role="dialog"] *, [role="listbox"] *)';
        const current = ':is([aria-current]:not([aria-current="false"]), [aria-selected="true"], [aria-pressed="true"], [data-active="true"], [data-selected="true"], [data-state="active"], [data-state="open"], [data-app-action-sidebar-thread-active="true"]' + (area === "nav" ? ', [aria-expanded="true"]' : '') + ')';
        // 只在命中对应状态时覆盖主题。新版本会话行由外层负责背景，标题按钮保持透明。
        const paint = (selector, color) => {
          rules.push(selector + '{background:' + color + ' !important;transition:background-color 0s !important}');
          if (area === "sidebar") {
            rules.push(selector + thread + ' :is([data-thread-title-trigger], [aria-current="page"]){background:transparent !important}');
          }
        };
        if (hover) paint(target + ':hover:not(' + current + ')', hover);
        if (selected) paint(target + current, selected);
      }
      if (bg) {
        rules.push(base + '{background:' + bg + ' !important;transition:background-color 0s !important}');
        if (area === "reply" || area === "progress" || area === "prompt") {
          const inner=area!=='prompt'?`${stepBubble},${replyBody},${assistantRole},${agentMessage},[class*="MarkdownRoot"]`:`${userBody},${userRole},${userText}`;
          rules.push(`${base} :is(${inner}):not(pre,code,pre *,code *,[data-code-block] *){background:transparent!important}`);
        }
        if (area === "nav") rules.push(base + '::after{background:none !important}');
        if (area === "composer") rules.push(base + ' > [class*="_ComposerLayoutBody_"]{background:transparent !important}');
      }
      if (text) {
        const children = area === "composer" ? 'textarea, [contenteditable="true"], .ProseMirror, .ProseMirror *'
          : area === "prompt" || area === "reply" || area === "progress" ? 'p, span, li, strong, em, h1, h2, h3, h4, h5, h6, th, td, blockquote, div'
          : 'button, a, span, label, div, summary, [role="button"], [role="treeitem"]';
        const color = '{color:' + text + ' !important}';
        rules.push(base + ', ' + base + ' :is(' + children + '):not(pre *, code *, [role="menu"] *, [role="dialog"] *, [data-codex-plus-ext] *)' + color);
        if (area === "composer") rules.push(base + ' p.placeholder::after,' + base + ' textarea::placeholder' + color);
      }
    }
    rules.push(navigationRailCss(colors, transparency));
    rules.push(composerOverlayCss(colors, transparency));
    return rules.join("\n");
  }
  function watchCommandResults(colors) {
    if (![colors.commandSuccessText, colors.commandFailureText].some(codexPlusSkinAreaColor)) return;
    const selector = "[data-local-conversation-item-target-ids]";
    const cards = new Map();
    function update(el, mark) {
      const header = el.querySelector('summary,button,[role="button"]') || el;
      const label = (header.getAttribute("aria-label") || header.textContent).trim();
      const status = header.dataset.status || el.dataset.status;
      const result = /^(failed|failure|error)$/i.test(status) ? "Failure"
        : /^(success|succeeded)$/i.test(status) ? "Success"
        : /^(命令执行未成功|命令执行失败|Command failed\b)/i.test(label) ? "Failure"
        : /^(命令已在.+?运行完成|命令执行成功|Command (?:completed|succeeded)\b)/i.test(label) ? "Success" : "";
      mark(el, "data-cskin-result", result || null, "commandWrites");
    }
    const release = el => {
      cards.get(el)?.disconnect();
      cards.delete(el);
      if (el.hasAttribute("data-cskin-result")) el.removeAttribute("data-cskin-result");
    };
    return {
      selector,
      sync(el, mark, metrics) {
        if (!el.isConnected || !el.matches(selector)) {
          if (cards.has(el)) release(el);
          return;
        }
        if (cards.has(el)) return;
        const observer = new MutationObserver(() => {
          metrics.observerCalls++;
          if (el.isConnected && el.matches(selector)) update(el, mark);
        });
        observer.observe(el, {childList:true, subtree:true, characterData:true, attributeFilter:["aria-label","data-status"]});
        cards.set(el, observer);
        update(el, mark);
      },
      stop() { for (const el of cards.keys()) release(el); },
    };
  }
