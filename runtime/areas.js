  const codexPlusSkinAreas = [
    ["nav", "顶部导航栏", '[class~="group/application-menu-top-bar"], [class*="ApplicationMenuTopBar"], [data-app-shell-titlebar], .app-header-tint'],
    ["sidebar", "左侧菜单栏", 'aside.app-shell-left-panel, [data-app-shell-left-panel], nav[data-app-navigation-rail]'],
    ["prompt", "我的 Prompt", '[data-user-message-bubble], [data-message-author-role="user"]'],
    ["reply", "AI 回复", '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"], [data-content-type="agentMessage"] [class*="MarkdownRoot"]'],
    ["composer", "输入框", '.composer-surface-chrome, [class*="_ComposerLayoutRoot_"], [data-composer-surface-variant][data-composer-radius-variant]'],
  ];
  const codexPlusSkinAreaColor = (value) => typeof value === "string" && /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value) ? value : "";
  function codexPlusSkinAreaCss(colors) {
    const rules = [];
    for (const [area, , selector] of codexPlusSkinAreas) {
      const bg = codexPlusSkinAreaColor(colors[area + "Bg"]);
      const text = codexPlusSkinAreaColor(colors[area + "Text"]);
      if (area !== "nav" && area !== "sidebar" && !bg && !text) continue;
      // 优先于主题包的 !important；限于对应区域，不修改工具弹层和代码高亮。
      const base = 'html[data-cskin-skin="active"] :is(' + selector + ')';
      if (area === "nav" || area === "sidebar") {
        const hover = codexPlusSkinAreaColor(colors[area + "HoverBg"]);
        const selected = codexPlusSkinAreaColor(colors[area + "SelectedBg"]);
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
        if (area === "nav") rules.push(base + '::after{background:none !important}');
        if (area === "composer") rules.push(base + ' > [class*="_ComposerLayoutBody_"]{background:transparent !important}');
      }
      if (text) {
        const children = area === "composer" ? 'textarea, [contenteditable="true"], .ProseMirror, .ProseMirror *'
          : area === "prompt" || area === "reply" ? 'p, span, li, strong, em, h1, h2, h3, h4, h5, h6, th, td, blockquote, div'
          : 'button, a, span, label, div, [role="button"], [role="treeitem"]';
        const color = '{color:' + text + ' !important}';
        rules.push(base + ', ' + base + ' :is(' + children + '):not(pre *, code *, [role="menu"] *, [role="dialog"] *, [data-codex-plus-ext] *)' + color);
        if (area === "composer") rules.push(base + ' p.placeholder::after,' + base + ' textarea::placeholder' + color);
      }
    }
    return rules.join("\n");
  }