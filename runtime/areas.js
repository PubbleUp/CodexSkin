  // Paint one surface per bubble. The user anchor itself may span the conversation column.
  const userBubble='[class*="max-w-"][class*="rounded-2xl"][class*="text-start"]';
  const userAnchor='[data-local-conversation-user-anchor]';
  const userBody='[data-user-message-bubble]';
  const assistantBubble='[data-local-conversation-final-assistant]';
  const assistantRole='[data-message-author-role="assistant"]';
  const agentMessage='[data-content-type="agentMessage"]';
  const replyBody='[data-markdown-text-style="assistant-message"]';
  const promptSurface=`${userAnchor} ${userBubble}, ${userBody}:not(${userBubble} *):not(:has(${userBubble})), [data-message-author-role="user"]:not(:has(${userBody},${userBubble})):not(${userBody} *,${userBubble} *), ${userAnchor}:not(:has(${userBody},${userBubble},[data-message-author-role="user"]))`;
  // The annotation owns the padding and rounded border while streaming or expanding a step.
  // On finalization it moves inside the final card, which then owns the only painted layer.
  const stepBubble='[data-response-annotation-conversation][data-response-annotation-target]';
  const replySurface = [assistantBubble, stepBubble, assistantRole, agentMessage, replyBody]
    .map((selector, index, selectors) => {
      if (!index) return selector;
      const preferred = selectors.slice(0, index).join(",");
      return `${selector}:not(:is(${preferred}) *):not(:has(${preferred}))`;
    }).filter((_, index) => index !== 1).join(", ");
  const codexPlusSkinAreas = [
    ["nav", "顶部导航栏", '[class~="group/application-menu-top-bar"], [class*="ApplicationMenuTopBar"], [data-app-shell-titlebar], .app-header-tint'],
    ["sidebar", "左侧菜单栏", 'aside.app-shell-left-panel, [data-app-shell-left-panel], nav[data-app-navigation-rail]'],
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
  function codexPlusSkinAreaCss(colors,transparency={}) {
    const rules = [];
    for (const [area, , selector] of codexPlusSkinAreas) {
      const inheritReply = area === "progress" && !theme.areas?.progressBg && Number.isFinite(transparency.replyBg);
      const bg = areaBackground(colors,transparency,area+"Bg",inheritReply ? 'var(--cskin-ds-bg)' : undefined);
      const text = codexPlusSkinAreaColor(colors[area + "Text"]);
      if (area === "progress" || area === "command") {
        const card = `html[data-cskin-skin="active"] :is(${selector})`;
        const radius = colors[area + "Radius"];
        const blur = colors[area + "Blur"];
        const border = areaBackground(colors, transparency, area + "Border", "var(--cskin-ds-muted)");
        if (border) rules.push(`${card}{border-color:${border}!important}`);
        if (Number.isFinite(radius)) rules.push(`${card}{border-radius:${n(radius,0,0,40)}px!important}`);
        if (Number.isFinite(blur)) rules.push(`${card}{backdrop-filter:blur(${n(blur,0,0,40)}px) saturate(${area === "progress" ? 125 : 120}%) brightness(${area === "progress" ? 104 : 102}%)!important}`);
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
          const inner=area!=='prompt'?`${stepBubble},${replyBody},${assistantRole},${agentMessage},[class*="MarkdownRoot"]`:`${userBody},[data-message-author-role="user"],[data-markdown-text-style="user-message"]`;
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
    return rules.join("\n");
  }
  function watchCommandResults(colors) {
    if (![colors.commandSuccessText, colors.commandFailureText].some(codexPlusSkinAreaColor)) return;
    const selector = "[data-local-conversation-item-target-ids]";
    function update(el) {
      const header = el.querySelector('summary,button,[role="button"]') || el;
      const label = (header.getAttribute("aria-label") || header.textContent).trim();
      const status = header.dataset.status || el.dataset.status;
      const result = /^(failed|failure|error)$/i.test(status) ? "Failure"
        : /^(success|succeeded)$/i.test(status) ? "Success"
        : /^(命令执行未成功|命令执行失败|Command failed\b)/i.test(label) ? "Failure"
        : /^(命令已在.+?运行完成|命令执行成功|Command (?:completed|succeeded)\b)/i.test(label) ? "Success" : "";
      if (result) el.dataset.cskinResult = result;
      else el.removeAttribute("data-cskin-result");
    }
    document.querySelectorAll(selector).forEach(update);
    const observer = new MutationObserver(records => {
      const cards = new Set();
      for (const record of records) {
        const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const card = target?.closest(selector);
        if (card) cards.add(card);
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches(selector)) cards.add(node);
          node.querySelectorAll(selector).forEach(el => cards.add(el));
        }
      }
      cards.forEach(update);
    });
    observer.observe(document.body, {subtree:true, childList:true, characterData:true, attributeFilter:["data-status","aria-label","data-local-conversation-item-target-ids"]});
    return () => {
      observer.disconnect();
      document.querySelectorAll("[data-cskin-result]").forEach(el => el.removeAttribute("data-cskin-result"));
    };
  }
