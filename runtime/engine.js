((cssText, artDataUrl, themeConfig, areaPredicates = [], commands, canUpdate) => {
  const SELECTOR_CONTRACT = {"schema":"codex-dream-skin-selectors/1","selectors":[{"key":"shell-main","selector":"main:is(.main-surface, [data-app-shell-main-surface], [class*=\"_MainContentSurface_\"])","tier":"L1","scope":"all","required":true},{"key":"left-panel","selector":"aside.app-shell-left-panel","tier":"L1","scope":"all","required":true},{"key":"header-tint","selector":"header:is(.app-header-tint, [data-app-shell-header-edge-scroll], [class*=\"_Header_\"])","tier":"L1","scope":"all","required":true},{"key":"main-content-top-fade","selector":":is(.app-shell-main-content-top-fade, [data-app-shell-main-content-top-fade]:not(:has(*)), [class*=\"_MainContentTopFade_\"])","tier":"L2","scope":"all","required":false},{"key":"home-icon","selector":"[data-testid=\"home-icon\"]","tier":"L1","scope":"home","required":true},{"key":"home-route","selector":"[role=\"main\"]:has([data-testid=\"home-icon\"])","tier":"L1","scope":"home","required":true},{"key":"home-route-css","selector":"[role=\"main\"]","tier":"L1","scope":"home","required":true},{"key":"home-banners","selector":".home-banners","tier":"L2","scope":"home","required":false},{"key":"composer-chrome","selector":":is(.composer-surface-chrome, [class*=\"_ComposerLayoutRoot_\"], [data-composer-surface-variant][data-composer-radius-variant])","tier":"L2","scope":"home+thread","required":false},{"key":"composer-toolbar","selector":":is(.composer-surface-chrome [class*=\"_footer_\"], [class*=\"_ComposerLayoutRoot_\"] [class*=\"_ComposerLayoutFooter_\"], [data-composer-surface-variant][data-composer-radius-variant] :is([data-composer-footer-responsive], [class*=\"_ComposerLayoutFooter_\"], [class*=\"_footer_\"]))","tier":"L2","scope":"home+thread","required":false},{"key":"home-utility","selector":":is([class*=\"_homeUtilityBar_\"], [class*=\"_ComposerHomeUtilityBar_\"])","tier":"L2","scope":"home","required":false},{"key":"game-source","selector":"[data-feature=\"game-source\"]","tier":"L2","scope":"home","required":false},{"key":"home-suggestions","selector":".group\\/home-suggestions","tier":"L2","scope":"home","required":false},{"key":"project-selector","selector":".group\\/project-selector","tier":"L2","scope":"home config","required":false},{"key":"markdown","selector":"[class*=\"_markdown\"]","tier":"L2","scope":"thread","required":false},{"key":"thread-surface","selector":".thread-scroll-container","tier":"L2","scope":"thread","required":false},{"key":"message","selector":":is([data-message-author-role], [data-local-conversation-user-anchor], [data-local-conversation-final-assistant])","tier":"L2","scope":"thread","required":false},{"key":"settings-panel","selector":"[data-settings-panel-slug=\"general-settings\"]","tier":"L2","scope":"settings","required":false},{"key":"appearance-radio","selector":"input[name=\"appearance-theme\"]","tier":"L2","scope":"settings","required":false},{"key":"overlay-menu","selector":"[role=\"menu\"]","tier":"L2","scope":"overlay","required":false},{"key":"overlay-dialog","selector":"[role=\"dialog\"]","tier":"L2","scope":"overlay","required":false},{"key":"overlay-popper","selector":"[data-radix-popper-content-wrapper]","tier":"L2","scope":"overlay","required":false}],"stableTestids":["app-shell-header-context-menu-surface","home-icon","theme-preview"]};
  const STATE_KEY = "__CODEX_SKIN_ENGINE_STATE__";
  const DISABLED_KEY = "__CODEX_SKIN_ENGINE_DISABLED__";
  const STYLE_REGISTRY_KEY = "__CODEX_SKIN_ENGINE_STYLE_SHEETS__";
  const STYLE_ID = "codex-skin-engine-style";
  const SHELL_ATTR = "data-cskin-shell";
  const PART_ATTR = "data-cskin-ds-part";
  const themeStart = cssText.indexOf("@layer codexSkinTheme{");
  const themeStyles = themeStart < 0 ? cssText : cssText.slice(themeStart);
  const COMPOSER_BORDER_BRIDGES = [
    "border-color", "border-top-color", "border-right-color", "border-bottom-color",
    "border-left-color", "border-width", "border-top-width", "border-right-width",
    "border-bottom-width", "border-left-width", "border-style", "border-top-style",
    "border-right-style", "border-bottom-style", "border-left-style",
  ].map((property) => ({
    property,
    variable: `--cskin-ds-community-composer-${property}`,
  })).filter(({ variable }) => themeStyles.includes(`${variable}:`));
  const ROOT_ATTRS = [
    "data-cskin-skin", SHELL_ATTR, "data-cskin-upload-alpha",
    "data-cskin-art-wide", "data-cskin-art-safe", "data-cskin-task-mode",
    "data-cskin-art-safe-area", "data-cskin-art-task-mode", "data-cskin-art-aspect",
    "data-cskin-art-ready",
  ];
  const initialRoute = new URLSearchParams(String(location.search || ""))
    .get("initialRoute") || "";
  const pathname = String(location.pathname || "");
  const excludedPetSurface = location.protocol === "app:" && (
    pathname.endsWith("/avatar-overlay-composition-surface.html") ||
    initialRoute === "/avatar-overlay" || initialRoute.startsWith("/avatar-overlay/")
  );
  if (excludedPetSurface) {
    const previous = window[STATE_KEY];
    if (typeof previous?.cleanup === "function") previous.cleanup();
    window[DISABLED_KEY] = true;
    return;
  }
  const VERSION = "1.3.0";
  const STYLE_REVISION = themeConfig.revision;
  const PAYLOAD_REVISION = themeConfig.revision;
  let THEME = themeConfig && typeof themeConfig === "object" ? themeConfig : {};
  // Only adapt declarations in the already validated community layer. Keep
  // foregrounds, borders and element opacity intact. Relative colors preserve
  // authored RGB/alpha (including percentages); local preferences replace alpha
  // rather than multiplying it. Opaque legacy literals use the same 30% default
  // as public background tokens. Explicit `transparent` remains an empty layer.
  const communityStart = cssText.indexOf("@layer dreamskin-community {");
  if (communityStart >= 0) {
    const communityCss = cssText.slice(communityStart).replace(
      /(^[ \t]*background-color:\s*)([^;]+?)(\s*!important;)/gm,
      (declaration, prefix, color, suffix) => {
        const value = color.trim();
        if (value.toLowerCase() === "transparent") return declaration;
        const hasAlpha = /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.test(value)
          || /^rgba\(/i.test(value) || /^var\(/i.test(value);
        return `${prefix}rgb(from ${value} r g b / var(--cskin-ds-user-surface-alpha, ${hasAlpha ? "alpha" : "0.70"}))${suffix}`;
      },
    );
    cssText = cssText.slice(0, communityStart) + communityCss;
  }
  // @author PubbleUp The owner and dependency selectors describe the built-in CSS only.
  const mainSurface = SELECTOR_CONTRACT.selectors.find(s => s.key === "shell-main").selector;
  const activeMain = mainSurface + ':not([data-app-shell-active-page="false"], [data-app-shell-active-page="false"] *)';
  const homeUtility = ':is([class*="_homeUtilityBar_"], [class*="_ComposerHomeUtilityBar_"])';
  const composer = ':is(.composer-surface-chrome, [class*="_ComposerLayoutRoot_"])';
  const preview = '[data-testid="image-preview-dismiss-area"]';
  const shellPredicates = [
    [mainSurface, '[role="main"]'],
    ["html", mainSurface],
    ["html", activeMain + ' [role="main"]'],
    ['[role="main"]', '[data-testid="home-icon"]'],
    [null, "> .home-banners", ".home-banners"],
    [null, '[data-cskin-ds-part="main"]', '[data-cskin-ds-part="home"]'],
    ["body", '[data-cskin-ds-part="main"], [data-cskin-ds-part="home"]'],
    ['[role="main"]', homeUtility],
    ["div.sticky", 'input[type="text"]'],
    ["div.no-drag", '> input[type="text"]'],
    ["[data-sticky]", "[data-codex-composer-root]"],
    ["[data-app-shell-main-content-top-fade]", "*"],
    [null, "> .horizontal-scroll-fade-mask .group\\/project-selector", ".horizontal-scroll-fade-mask"],
    [null, "> [data-mention-list-scroll-area]", "[data-mention-list-scroll-area]"],
    [".codex-dialog-overlay", '~ [role="dialog"] ' + preview + " table"],
    ['[role="dialog"]', preview + " table"],
    [null, "table", preview, true],
    ['[data-codex-composer-root][data-composer-placement="home"]', '[data-composer-home-utility-bar-position="above"]'],
    ['[data-app-action-timeline-scroll] > .pointer-events-none.absolute', composer],
    ['.pointer-events-none.absolute', '> [data-thread-scroll-footer] [data-thread-composer-backdrop] [data-composer-body]'],
    [null, "> div[data-mention-list-scroll-area]", "div[data-mention-list-scroll-area]"],
  ].map(([owner, relative, anchor, children], index) => {
    const attribute = "data-cskin-has-" + index;
    const selector = ":has(" + relative + ")";
    return {attribute, selector, owner, anchor, children, relative};
  }).filter(rule => cssText.includes(rule.selector));
  for (const {attribute, selector, relative} of shellPredicates) {
    const weight = relative.replace(/^[>~] /, "");
    const replacement = relative === "*" ? ":where([" + attribute + "])"
      : ":is(:where([" + attribute + "]),:is(" + weight + "):not(*))";
    cssText = cssText.replaceAll(selector, replacement);
  }
  const localPredicates = areaPredicates.filter(rule => cssText.includes("[" + rule.attribute + "]"));
  let ART = THEME.art && typeof THEME.art === "object" ? THEME.art : {};
  let ART_METADATA = THEME.artMetadata && typeof THEME.artMetadata === "object"
    ? THEME.artMetadata : null;
  const ANALYSIS_CACHE_KEY = "__CODEX_SKIN_ENGINE_ANALYSIS_CACHE__";
  const THEME_VARIABLES = [
    "--cskin-ds-upload-panel-alpha", "--cskin-ds-upload-bg-alpha", "--cskin-ds-upload-panel-alt-alpha",
    "--cskin-ds-user-surface-alpha",
    "--cskin-ds-bg", "--cskin-ds-panel", "--cskin-ds-panel-2", "--cskin-ds-green", "--cskin-ds-lime", "--cskin-ds-on-accent",
    "--cskin-ds-cyan", "--cskin-ds-purple", "--cskin-ds-text", "--cskin-ds-muted", "--cskin-ds-line",
    "--cskin-ds-bg-rgb", "--cskin-ds-panel-rgb", "--cskin-ds-panel-2-rgb", "--cskin-ds-accent-rgb",
    "--cskin-ds-accent-alt-rgb", "--cskin-ds-secondary-rgb", "--cskin-ds-highlight-rgb",
    "--cskin-ds-text-rgb", "--cskin-ds-muted-rgb", "--cskin-ds-line-rgb",
    "--cskin-art-focus-x", "--cskin-art-focus-y", "--cskin-art-position",
    "--cskin-skin-focus-x", "--cskin-skin-focus-y", "--cskin-skin-art-position",
    "--cskin-skin-name", "--cskin-skin-tagline", "--cskin-skin-project-prefix",
    "--cskin-skin-project-label", "--cskin-skin-brand-subtitle", "--cskin-skin-status",
    "--cskin-skin-quote", "--cskin-skin-art",
    "--cskin-ds-theme-color-background", "--cskin-ds-theme-color-panel",
    "--cskin-ds-theme-color-panel-alt", "--cskin-ds-theme-color-accent",
    "--cskin-ds-theme-color-accent-alt", "--cskin-ds-theme-color-secondary",
    "--cskin-ds-theme-color-highlight", "--cskin-ds-theme-color-text",
    "--cskin-ds-theme-color-muted", "--cskin-ds-theme-color-line",
    "--cskin-ds-theme-font-family", "--cskin-ds-theme-font-scale",
    "--cskin-ds-theme-surface-radius", "--cskin-ds-theme-surface-opacity",
    "--cskin-ds-theme-surface-blur", "--cskin-ds-theme-surface-border-alpha",
    "--cskin-ds-theme-surface-shadow", "--cskin-ds-theme-image-focus-x",
    "--cskin-ds-theme-image-focus-y", "--cskin-ds-theme-image-zoom",
    "--cskin-ds-theme-image-dim", "--cskin-ds-theme-image-task-intensity",
    "--cskin-ds-theme-density-scale", "--cskin-ds-theme-motion-level",
  ];
  const selectorByKey = new Map(SELECTOR_CONTRACT.selectors.map((entry) => [entry.key, entry]));
  const stableTestidSelector = (testid) => SELECTOR_CONTRACT.stableTestids?.includes(testid)
    ? `[data-testid="${testid}"]` : null;
  const installToken = {};
  const existingAnalysisCache = window[ANALYSIS_CACHE_KEY];
  const analysisCache = existingAnalysisCache && typeof existingAnalysisCache.get === "function" &&
    typeof existingAnalysisCache.set === "function" ? existingAnalysisCache : new Map();
  window[ANALYSIS_CACHE_KEY] = analysisCache;
  let artAnalysis = typeof THEME.artKey === "string" ? analysisCache.get(THEME.artKey) ?? null : null;
  let analysisTimer = null;
  let cancelAnalysis;
  let rootObserver = null;
  let partObserver = null;
  let bodyReadyHandler = null;
  let styleMode = null;
  let styleNode = null;
  let styleSheet = null;
  const now = () => typeof performance === "object" && typeof performance.now === "function"
    ? performance.now() : Date.now();
  const metrics = {
    ensureMs: 0, maxEnsureMs: 0, fullScans: 0, scannedNodes: 0, observerCalls: 0,
    predicateMatches: 0, skippedWrites: 0, cacheHits: 0, cacheMisses: 0,
    cssCompiles: 1, cssInjections: 0, commandWrites: 0,
    ensureCalls: 0,
    rootPasses: 0,
    routePasses: 0,
    layoutReads: 0,
    attributeWrites: 0,
    styleWrites: 0,
    styleRepairs: 0,
    partPasses: 0,
    partWrites: 0,
    predicatePasses: 0,
    predicateWrites: 0,
    predicateMs: 0,
    navigationEvents: 0,
    safetyPasses: 0,
    analysisRuns: 0,
    analysisCacheHits: artAnalysis ? 1 : 0,
    firstEnsureMs: null,
    analysisMs: null,
  };

  const previous = window[STATE_KEY];
  const contract = JSON.stringify([shellPredicates, localPredicates, !!commands]);
  if (canUpdate && window.__skinLease?.verified !== false && previous?.version === VERSION && window.__skinLease?.canUpdate && !THEME.companion &&
      artDataUrl.startsWith("data:image/") && !COMPOSER_BORDER_BRIDGES.length &&
      previous.update?.(THEME, artDataUrl, cssText, contract)) {
    window.__skinLease.detach();
    return {installed:true};
  }
  window.__skinLease?.stop();
  if (typeof previous?.cleanup === "function") previous.cleanup();
  window[DISABLED_KEY] = false;

  const existingStyleRegistry = window[STYLE_REGISTRY_KEY];
  const styleRegistry = existingStyleRegistry instanceof Set ? existingStyleRegistry : new Set();
  window[STYLE_REGISTRY_KEY] = styleRegistry;
  const makeArtUrl = (artDataUrl) => {
    const comma = artDataUrl.indexOf(",");
    const mime = /^data:([^;,]+)/.exec(artDataUrl)?.[1] || "image/png";
    const encoded = artDataUrl.slice(comma + 1);
    if (typeof Uint8Array.fromBase64 === "function") {
      return URL.createObjectURL(new Blob([Uint8Array.fromBase64(encoded)], { type: mime }));
    }
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  };
  let artUrl = makeArtUrl(artDataUrl);

  const cssString = (value) => JSON.stringify(String(value ?? ""));

  const rootStyles = new Map();
  const rootAttributes = new Map();
  const setStyleProperty = (root, name, value) => {
    rootStyles.set(name, value);
    if (root.style.getPropertyValue(name) !== value) {
      root.style.setProperty(name, value);
      metrics.styleWrites += 1;
    } else metrics.skippedWrites++;
  };

  const setAttribute = (root, name, value) => {
    const normalized = String(value);
    rootAttributes.set(name, normalized);
    if (root.getAttribute(name) !== normalized) {
      root.setAttribute(name, normalized);
      metrics.attributeWrites += 1;
    } else metrics.skippedWrites++;
  };

  const parseRgb = (value) => {
    if (!value || value === "transparent") return null;
    const hex = String(value).trim().match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
      const digits = hex[1];
      const rgbHex = digits.length <= 4
        ? digits.slice(0, 3).split("").map((digit) => `${digit}${digit}`).join("")
        : digits.slice(0, 6);
      const alphaHex = digits.length === 4
        ? `${digits[3]}${digits[3]}`
        : digits.length === 8 ? digits.slice(6, 8) : "ff";
      const number = Number.parseInt(rgbHex, 16);
      return {
        r: number >> 16,
        g: (number >> 8) & 255,
        b: number & 255,
        alpha: Number.parseInt(alphaHex, 16) / 255,
      };
    }
    const m = String(value).trim().match(
      /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
    );
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      alpha: m[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(m[4]))),
    };
  };

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  const rgbString = (value) => {
    const rgb = parseRgb(value);
    return rgb ? [rgb.r, rgb.g, rgb.b]
      .map((channel) => Math.round(clamp(channel, 0, 255)))
      .join(" ") : null;
  };

  const rgbToHex = ({ r, g, b }) => `#${[r, g, b]
    .map((value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;

  const relativeLuminance = ({ r, g, b }) => {
    const channels = [r, g, b].map((value) => {
      const normalized = clamp(value, 0, 255) / 255;
      return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };

  const compositeColor = (value, background, alphaOverride = null) => {
    const foreground = parseRgb(value);
    if (!foreground) return background;
    const alpha = clamp(alphaOverride ?? foreground.alpha ?? 1, 0, 1);
    return {
      r: clamp(foreground.r, 0, 255) * alpha + background.r * (1 - alpha),
      g: clamp(foreground.g, 0, 255) * alpha + background.g * (1 - alpha),
      b: clamp(foreground.b, 0, 255) * alpha + background.b * (1 - alpha),
    };
  };

  const readableAccentInk = (accent, panel, panelAlpha = 0.94) => {
    // Match the composer background alpha and compare both possible backdrop
    // extremes so artwork cannot flip the decision.
    const luminances = [0, 255].map((backdrop) => {
      const surface = compositeColor(
        panel,
        { r: backdrop, g: backdrop, b: backdrop },
        panelAlpha,
      );
      return relativeLuminance(compositeColor(accent, surface));
    });
    const whiteContrast = Math.min(...luminances.map((value) => 1.05 / (value + 0.05)));
    const blackContrast = Math.min(...luminances.map((value) => (value + 0.05) / 0.05));
    return whiteContrast >= blackContrast ? "rgb(255 255 255)" : "rgb(0 0 0)";
  };

  const rgbToHsl = ({ r, g, b }) => {
    const values = [r, g, b].map((value) => value / 255);
    const max = Math.max(...values);
    const min = Math.min(...values);
    const lightness = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: lightness };
    const delta = max - min;
    const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let hue;
    if (max === values[0]) hue = (values[1] - values[2]) / delta + (values[1] < values[2] ? 6 : 0);
    else if (max === values[1]) hue = (values[2] - values[0]) / delta + 2;
    else hue = (values[0] - values[1]) / delta + 4;
    return { h: hue * 60, s: saturation, l: lightness };
  };

  const hslToRgb = ({ h, s, l }) => {
    const hue = ((h % 360) + 360) % 360 / 360;
    if (s === 0) {
      const neutral = Math.round(l * 255);
      return { r: neutral, g: neutral, b: neutral };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const channel = (offset) => {
      let t = hue + offset;
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return { r: channel(1 / 3) * 255, g: channel(0) * 255, b: channel(-1 / 3) * 255 };
  };

  const detectShellAppearance = () => {
    const root = document.documentElement;
    const nativeTheme = root?.getAttribute("data-theme");
    if (nativeTheme === "dark" || nativeTheme === "light") return nativeTheme;
    if (root?.classList?.contains("electron-dark")) return "dark";
    if (root?.classList?.contains("electron-light")) return "light";
    try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch {}
    return "light";
  };

  const makeAdaptivePalette = (sample, shell) => {
    const source = sample || { r: 108, g: 126, b: 136 };
    const hsl = rgbToHsl(source);
    const hue = hsl.s < 0.12 ? 214 : hsl.h;
    const saturation = clamp(hsl.s, 0.38, 0.72);
    const accent = hslToRgb({ h: hue, s: saturation, l: shell === "light" ? 0.42 : 0.66 });
    const accentAlt = hslToRgb({ h: hue + 12, s: saturation * 0.82, l: shell === "light" ? 0.52 : 0.73 });
    const secondary = hslToRgb({ h: hue - 24, s: saturation * 0.64, l: shell === "light" ? 0.56 : 0.62 });
    const highlight = hslToRgb({ h: hue + 24, s: saturation * 0.76, l: shell === "light" ? 0.36 : 0.58 });
    const neutral = (lightness, chroma = 0.08) => rgbToHex(hslToRgb({ h: hue, s: chroma, l: lightness }));
    return shell === "light" ? {
      background: neutral(0.965, 0.07),
      panel: neutral(0.987, 0.035),
      panelAlt: neutral(0.945, 0.09),
      accent: rgbToHex(accent),
      accentAlt: rgbToHex(accentAlt),
      secondary: rgbToHex(secondary),
      highlight: rgbToHex(highlight),
      text: neutral(0.13, 0.10),
      muted: neutral(0.42, 0.08),
      line: `rgba(${Math.round(accent.r)}, ${Math.round(accent.g)}, ${Math.round(accent.b)}, .24)`,
    } : {
      background: neutral(0.055, 0.045),
      panel: neutral(0.085, 0.04),
      panelAlt: neutral(0.125, 0.05),
      accent: rgbToHex(accent),
      accentAlt: rgbToHex(accentAlt),
      secondary: rgbToHex(secondary),
      highlight: rgbToHex(highlight),
      text: neutral(0.93, 0.025),
      muted: neutral(0.69, 0.03),
      line: `rgba(${Math.round(accent.r)}, ${Math.round(accent.g)}, ${Math.round(accent.b)}, .28)`,
    };
  };

  const resolvedShell = () => {
    if (THEME.appearance === "light" || THEME.appearance === "dark") return THEME.appearance;
    // Image luminance may tune accents and scrims, but auto appearance follows
    // Codex/ChatGPT (or the OS fallback) so a bright wallpaper cannot flip a
    // native dark session back to a light shell after analysis.
    return detectShellAppearance();
  };

  const applyTheme = (root, shell) => {
    const declaredColors = THEME.colors && typeof THEME.colors === "object" ? THEME.colors : {};
    const legacyPalette = THEME.palette && typeof THEME.palette === "object" ? THEME.palette : {};
    // macOS themes use the full `colors` contract; older Windows themes used
    // `palette.accent`. Accept both while keeping one renderer source.
    const colors = Object.keys(declaredColors).length ? declaredColors : legacyPalette;
    const hasExplicitKeyList = Array.isArray(THEME.explicitColorKeys);
    const explicit = new Set(hasExplicitKeyList ? THEME.explicitColorKeys : []);
    if (!hasExplicitKeyList && (THEME.colorMode === "explicit" || !Object.hasOwn(THEME, "colorMode"))) {
      for (const key of Object.keys(declaredColors)) explicit.add(key);
    }
    if (typeof legacyPalette.accent === "string") explicit.add("accent");
    const explicitAlpha = (name) => {
      const value = declaredColors[name];
      if (!explicit.has(name) || typeof value !== "string") return null;
      const source = value.trim();
      const supplied = /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.test(source)
        || /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*\)$/i.test(source);
      return supplied ? parseRgb(source)?.alpha ?? null : null;
    };
    // Preferences are supplied by the local injector, never by the theme ZIP.
    // Transparency is the visible wallpaper percentage (30 => alpha .70).
    const userAlpha = typeof THEME.userTransparency === "number"
      && Number.isFinite(THEME.userTransparency)
      && THEME.userTransparency >= 0 && THEME.userTransparency <= 100
      ? (100 - THEME.userTransparency) / 100 : null;
    const localAlpha = key => {
      const percent = THEME.transparency?.[key];
      return Number.isFinite(percent) ? 1 - clamp(percent,0,100)/100 : null;
    };
    const panelAlpha = localAlpha("panel") ?? userAlpha ?? explicitAlpha("panel") ?? 0.70;
    const backgroundAlpha = localAlpha("background") ?? userAlpha ?? explicitAlpha("background") ?? panelAlpha;
    const panelAltAlpha = localAlpha("panelAlt") ?? userAlpha ?? explicitAlpha("panelAlt") ?? panelAlpha;
    if (userAlpha !== null) setStyleProperty(root, "--cskin-ds-user-surface-alpha", String(userAlpha));
    else root.style.removeProperty("--cskin-ds-user-surface-alpha");
    const uploadAlphas = {
      "--cskin-ds-upload-panel-alpha": panelAlpha,
      "--cskin-ds-upload-bg-alpha": backgroundAlpha,
      "--cskin-ds-upload-panel-alt-alpha": panelAltAlpha,
    };
    for (const [name, alpha] of Object.entries(uploadAlphas)) {
      if (alpha !== null) setStyleProperty(root, name, String(alpha));
      else root.style.removeProperty(name);
    }
    if (Object.values(uploadAlphas).some((alpha) => alpha !== null)) {
      setAttribute(root, "data-cskin-upload-alpha", "true");
    } else root.removeAttribute("data-cskin-upload-alpha");

    const adaptive = makeAdaptivePalette(artAnalysis?.accentRgb, shell);
    const legacyLight = (THEME.appearance === undefined || THEME.appearance === "auto")
      && THEME.colorMode !== "explicit" && shell === "light";
    const structural = new Set(["background", "panel", "panelAlt", "text", "muted"]);
    const pick = (name) => {
      const allowExplicit = explicit.has(name) && !(legacyLight && structural.has(name));
      return allowExplicit && typeof colors[name] === "string" ? colors[name] : adaptive[name];
    };
    const accent = pick("accent");
    const accentAlt = explicit.has("accentAlt") ? pick("accentAlt") : (explicit.has("accent") ? accent : adaptive.accentAlt);
    const variables = {
      "--cskin-ds-bg": pick("background"),
      "--cskin-ds-panel": pick("panel"),
      "--cskin-ds-panel-2": pick("panelAlt"),
      "--cskin-ds-green": accent,
      "--cskin-ds-lime": accentAlt,
      "--cskin-ds-cyan": pick("secondary"),
      "--cskin-ds-purple": pick("highlight"),
      "--cskin-ds-text": pick("text"),
      "--cskin-ds-muted": pick("muted"),
      "--cskin-ds-line": explicit.has("line") && typeof colors.line === "string" ? colors.line : adaptive.line,
    };

    for (const [name, value] of Object.entries(variables)) {
      if (typeof value === "string" && value) setStyleProperty(root, name, value);
    }
    if (explicit.has("accent")) {
      const accentInk = readableAccentInk(
        accent,
        variables["--cskin-ds-panel"],
        panelAlpha ?? 0.94,
      );
      if (accentInk) setStyleProperty(root, "--cskin-ds-on-accent", accentInk);
      else root.style.removeProperty("--cskin-ds-on-accent");
    } else root.style.removeProperty("--cskin-ds-on-accent");
    const publicColors = {
      "--cskin-ds-theme-color-background": `rgb(${rgbString(variables["--cskin-ds-bg"])} / ${backgroundAlpha})`,
      "--cskin-ds-theme-color-panel": `rgb(${rgbString(variables["--cskin-ds-panel"])} / ${panelAlpha})`,
      "--cskin-ds-theme-color-panel-alt": `rgb(${rgbString(variables["--cskin-ds-panel-2"])} / ${panelAltAlpha})`,
      "--cskin-ds-theme-color-accent": variables["--cskin-ds-green"],
      "--cskin-ds-theme-color-accent-alt": variables["--cskin-ds-lime"],
      "--cskin-ds-theme-color-secondary": variables["--cskin-ds-cyan"],
      "--cskin-ds-theme-color-highlight": variables["--cskin-ds-purple"],
      "--cskin-ds-theme-color-text": variables["--cskin-ds-text"],
      "--cskin-ds-theme-color-muted": variables["--cskin-ds-muted"],
      "--cskin-ds-theme-color-line": variables["--cskin-ds-line"],
    };
    for (const [name, value] of Object.entries(publicColors)) {
      if (typeof value === "string" && value) setStyleProperty(root, name, value);
    }
    setStyleProperty(root, "--cskin-ds-theme-surface-radius", "12px");
    setStyleProperty(root, "--cskin-ds-theme-surface-opacity", "1");
    setStyleProperty(root, "--cskin-ds-theme-surface-blur", "0px");
    setStyleProperty(root, "--cskin-ds-theme-font-family", "system");
    setStyleProperty(root, "--cskin-ds-theme-font-scale", "1");
    setStyleProperty(root, "--cskin-ds-theme-surface-border-alpha", "0.14");
    setStyleProperty(root, "--cskin-ds-theme-surface-shadow", "soft");
    setStyleProperty(root, "--cskin-ds-theme-image-zoom", "1");
    setStyleProperty(root, "--cskin-ds-theme-image-dim", "0");
    setStyleProperty(root, "--cskin-ds-theme-image-task-intensity", "0.35");
    setStyleProperty(root, "--cskin-ds-theme-density-scale", "standard");
    setStyleProperty(root, "--cskin-ds-theme-motion-level", "standard");
    const rgbVariables = {
      "--cskin-ds-bg-rgb": variables["--cskin-ds-bg"],
      "--cskin-ds-panel-rgb": variables["--cskin-ds-panel"],
      "--cskin-ds-panel-2-rgb": variables["--cskin-ds-panel-2"],
      "--cskin-ds-accent-rgb": variables["--cskin-ds-green"],
      "--cskin-ds-accent-alt-rgb": variables["--cskin-ds-lime"],
      "--cskin-ds-secondary-rgb": variables["--cskin-ds-cyan"],
      "--cskin-ds-highlight-rgb": variables["--cskin-ds-purple"],
      "--cskin-ds-text-rgb": variables["--cskin-ds-text"],
      "--cskin-ds-muted-rgb": variables["--cskin-ds-muted"],
      "--cskin-ds-line-rgb": variables["--cskin-ds-line"],
    };
    for (const [name, value] of Object.entries(rgbVariables)) {
      const rgb = rgbString(value);
      if (rgb) setStyleProperty(root, name, rgb);
    }
    setStyleProperty(root, "--cskin-skin-name", cssString(THEME.name || "Codex Dream Skin"));
    setStyleProperty(root, "--cskin-skin-tagline", cssString(THEME.tagline || "Make something wonderful."));
    setStyleProperty(root, "--cskin-skin-quote", cssString(THEME.quote || "MAKE SOMETHING WONDERFUL"));
    setStyleProperty(root, "--cskin-skin-brand-subtitle", cssString(
      THEME.brandSubtitle || "CODEX DREAM SKIN",
    ));
    setStyleProperty(root, "--cskin-skin-status", cssString(THEME.statusText || "DREAM SKIN ONLINE"));
    setStyleProperty(root, "--cskin-skin-project-prefix", cssString(THEME.projectPrefix || "选择项目 · "));
    setStyleProperty(root, "--cskin-skin-project-label", cssString(THEME.projectLabel || "◉  选择项目"));
  };

  const applyArtMetadata = (root) => {
    const profile = artAnalysis || ART_METADATA;
    const inferredSafe = profile?.safeArea || "center";
    const safeArea = ART.safeArea && ART.safeArea !== "auto" ? ART.safeArea : inferredSafe;
    const canonicalSafe = ["left", "right", "center", "none"].includes(safeArea)
      ? safeArea : "center";
    const focusX = typeof ART.focusX === "number" ? ART.focusX
      : profile?.focusX ?? (safeArea === "left" ? 0.72 : safeArea === "right" ? 0.28 : 0.5);
    const focusY = typeof ART.focusY === "number" ? ART.focusY : profile?.focusY ?? 0.5;
    const taskMode = ART.taskMode && ART.taskMode !== "auto"
      ? ART.taskMode : profile?.taskMode || "ambient";
    const wide = profile?.wide || profile?.aspect === "wide" || profile?.aspect === "ultrawide";
    const aspect = profile?.aspect || "unknown";
    const focusXValue = `${(clamp(focusX, 0, 1) * 100).toFixed(2)}%`;
    const focusYValue = `${(clamp(focusY, 0, 1) * 100).toFixed(2)}%`;

    setAttribute(root, "data-cskin-art-wide", wide ? "true" : "false");
    setAttribute(root, "data-cskin-art-safe", canonicalSafe);
    setAttribute(root, "data-cskin-task-mode", taskMode);
    setAttribute(root, "data-cskin-art-safe-area", safeArea);
    setAttribute(root, "data-cskin-art-task-mode", taskMode);
    setAttribute(root, "data-cskin-art-aspect", aspect);
    setAttribute(root, "data-cskin-art-ready", artAnalysis ? "true" : "false");
    setStyleProperty(root, "--cskin-art-focus-x", focusXValue);
    setStyleProperty(root, "--cskin-art-focus-y", focusYValue);
    setStyleProperty(root, "--cskin-art-position", `${focusXValue} ${focusYValue}`);
    setStyleProperty(root, "--cskin-skin-focus-x", focusXValue);
    setStyleProperty(root, "--cskin-skin-focus-y", focusYValue);
    setStyleProperty(root, "--cskin-skin-art-position", `${focusXValue} ${focusYValue}`);
    setStyleProperty(root, "--cskin-ds-theme-image-focus-x", String(Number(focusX.toFixed(4))));
    setStyleProperty(root, "--cskin-ds-theme-image-focus-y", String(Number(focusY.toFixed(4))));
  };

  const analyzeArt = () => new Promise((resolve) => {
    const startedAt = now();
    metrics.analysisRuns += 1;
    if (typeof window.Image !== "function" || !document?.createElement) {
      metrics.analysisMs = Number((now() - startedAt).toFixed(3));
      resolve(null);
      return;
    }
    const image = new window.Image();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      cancelAnalysis = null;
      image.onload = image.onerror = null;
      if (analysisTimer) clearTimeout(analysisTimer);
      analysisTimer = null;
      metrics.analysisMs = Number((now() - startedAt).toFixed(3));
      resolve(value);
    };
    cancelAnalysis = () => finish(null);
    analysisTimer = setTimeout(() => finish(null), 6000);
    image.onerror = () => finish(null);
    image.onload = () => {
      try {
        const ratio = image.naturalWidth / image.naturalHeight;
        if (!Number.isFinite(ratio) || ratio <= 0) throw new Error("Invalid image dimensions");
        const maxDimension = 96;
        const width = Math.max(16, Math.round(ratio >= 1 ? maxDimension : maxDimension * ratio));
        const height = Math.max(16, Math.round(ratio >= 1 ? maxDimension / ratio : maxDimension));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext?.("2d", { willReadFrequently: true });
        if (!context) throw new Error("Canvas is unavailable");
        context.drawImage(image, 0, 0, width, height);
        const data = context.getImageData(0, 0, width, height).data;
        const samples = new Array(width * height);
        const bins = Array.from({ length: 24 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
        let lightTotal = 0;
        let count = 0;

        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const offset = (y * width + x) * 4;
            if (data[offset + 3] < 32) continue;
            const rgb = { r: data[offset], g: data[offset + 1], b: data[offset + 2] };
            const light = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
            const hsl = rgbToHsl(rgb);
            samples[y * width + x] = { light, saturation: hsl.s };
            lightTotal += light;
            count += 1;
            if (hsl.s >= 0.16 && hsl.l >= 0.16 && hsl.l <= 0.86) {
              const bin = bins[Math.min(23, Math.floor(hsl.h / 15))];
              const weight = hsl.s * (1 - Math.abs(hsl.l - 0.52) * 0.85);
              bin.weight += weight;
              bin.r += rgb.r * weight;
              bin.g += rgb.g * weight;
              bin.b += rgb.b * weight;
            }
          }
        }
        if (!count) throw new Error("Image has no visible pixels");
        const brightness = lightTotal / count;
        const information = (start, end) => {
          let total = 0;
          let totalSquared = 0;
          let edges = 0;
          let edgeCount = 0;
          let pixels = 0;
          for (let y = 0; y < height; y += 1) {
            for (let x = start; x < end; x += 1) {
              const sample = samples[y * width + x];
              if (!sample) continue;
              total += sample.light;
              totalSquared += sample.light * sample.light;
              pixels += 1;
              const previous = x > start ? samples[y * width + x - 1] : null;
              const above = y > 0 ? samples[(y - 1) * width + x] : null;
              if (previous) { edges += Math.abs(sample.light - previous.light); edgeCount += 1; }
              if (above) { edges += Math.abs(sample.light - above.light); edgeCount += 1; }
            }
          }
          const mean = pixels ? total / pixels : 0;
          const variance = pixels ? Math.max(0, totalSquared / pixels - mean * mean) : 1;
          return Math.sqrt(variance) * 0.58 + (edgeCount ? edges / edgeCount : 1) * 0.42;
        };
        const zoneWidth = Math.max(1, Math.floor(width * 0.38));
        const leftInformation = information(0, zoneWidth);
        const rightInformation = information(width - zoneWidth, width);
        let safeArea = "center";
        if (leftInformation < rightInformation * 0.86) safeArea = "left";
        else if (rightInformation < leftInformation * 0.86) safeArea = "right";

        let saliencyTotal = 0;
        let saliencyX = 0;
        let saliencyY = 0;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const sample = samples[y * width + x];
            if (!sample) continue;
            const previous = x > 0 ? samples[y * width + x - 1] : null;
            const above = y > 0 ? samples[(y - 1) * width + x] : null;
            const edge = (previous ? Math.abs(sample.light - previous.light) : 0) +
              (above ? Math.abs(sample.light - above.light) : 0);
            const weight = 0.01 + Math.abs(sample.light - brightness) * 0.48 +
              sample.saturation * 0.34 + edge * 0.28;
            saliencyTotal += weight;
            saliencyX += (x + 0.5) / width * weight;
            saliencyY += (y + 0.5) / height * weight;
          }
        }
        let focusX = saliencyTotal ? saliencyX / saliencyTotal : 0.5;
        let focusY = saliencyTotal ? saliencyY / saliencyTotal : 0.5;
        if (safeArea === "left") focusX = Math.max(0.64, focusX);
        if (safeArea === "right") focusX = Math.min(0.36, focusX);
        focusX = clamp(focusX, 0.12, 0.88);
        focusY = clamp(focusY, 0.18, 0.82);

        const accentBin = bins.reduce((best, candidate) => candidate.weight > best.weight ? candidate : best, bins[0]);
        const accentRgb = accentBin.weight > 0 ? {
          r: accentBin.r / accentBin.weight,
          g: accentBin.g / accentBin.weight,
          b: accentBin.b / accentBin.weight,
        } : null;
        const aspect = ratio >= 2.25 ? "ultrawide" : ratio >= 1.45 ? "wide"
          : ratio >= 1.08 ? "landscape" : ratio >= 0.9 ? "square" : "portrait";
        finish({
          width: image.naturalWidth,
          height: image.naturalHeight,
          ratio,
          wide: ratio >= 1.75,
          aspect,
          brightness,
          shell: brightness >= 0.58 ? "light" : "dark",
          safeArea,
          focusX,
          focusY,
          taskMode: ratio >= 2.25 ? "banner" : "ambient",
          accentRgb,
        });
      } catch {
        finish(null);
      }
    };
    image.src = artUrl;
  });

  const installStyle = () => {
    metrics.cssInjections++;
    try {
      if (!("adoptedStyleSheets" in document) || typeof CSSStyleSheet !== "function") {
        throw new Error("Constructable stylesheets are unavailable");
      }
      const sheet = new CSSStyleSheet();
      if (typeof sheet.replaceSync !== "function") throw new Error("replaceSync is unavailable");
      sheet.replaceSync(cssText);
      const retained = [...document.adoptedStyleSheets]
        .filter((candidate) => !styleRegistry.has(candidate));
      document.adoptedStyleSheets = [...retained, sheet];
      styleRegistry.clear();
      styleRegistry.add(sheet);
      document.getElementById(STYLE_ID)?.remove();
      styleSheet = sheet;
      styleMode = "adopted";
      return;
    } catch {
      styleSheet = null;
    }

    styleNode = document.getElementById(STYLE_ID) || document.createElement("style");
    styleNode.id = STYLE_ID;
    styleNode.textContent = cssText;
    if (!styleNode.parentElement) (document.head || document.documentElement).appendChild(styleNode);
    styleMode = "style";
  };

  const ensureStyle = () => {
    if (styleMode === "adopted" && styleSheet) {
      if (styleSheet.disabled) {
        styleSheet.disabled = false;
        metrics.styleRepairs++;
      }
      if (styleSheet.cssRules.length !== ruleCount) {
        styleSheet.replaceSync(cssText);
        metrics.cssInjections++;
        metrics.styleRepairs++;
      }
      const current = [...document.adoptedStyleSheets];
      if (!current.includes(styleSheet)) {
        document.adoptedStyleSheets = [...current, styleSheet];
        metrics.cssInjections++;
        metrics.styleRepairs += 1;
      }
      return;
    }
    if (styleNode?.disabled) {
      styleNode.disabled = false;
      metrics.styleRepairs++;
    }
    if (styleNode && styleNode.textContent !== cssText) {
      styleNode.textContent = cssText;
      metrics.styleRepairs++;
      metrics.cssInjections++;
    }
    if (styleNode && document.getElementById(STYLE_ID) !== styleNode) {
      document.getElementById(STYLE_ID)?.remove();
      (document.head || document.documentElement).appendChild(styleNode);
      metrics.cssInjections++;
      metrics.styleRepairs += 1;
    }
  };

  installStyle();
  let ruleCount = styleSheet?.cssRules.length;

  const applyRootState = (root) => {
    metrics.rootPasses += 1;
    ensureStyle();
    rootStyles.clear();
    rootAttributes.clear();
    const shell = resolvedShell();
    setAttribute(root, "data-cskin-skin", "active");
    setAttribute(root, SHELL_ATTR, shell);
    setStyleProperty(root, "--cskin-skin-art", `url("${artUrl}")`);
    applyTheme(root, shell);
    applyArtMetadata(root);
    return shell;
  };

  function repair() {
    ensureStyle();
    const root = document.documentElement;
    for (const [name, value] of rootAttributes) {
      if (root.getAttribute(name) !== value) setAttribute(root, name, value);
    }
    for (const [name, value] of rootStyles) {
      if (root.style.getPropertyValue(name) !== value) setStyleProperty(root, name, value);
    }
  }

  // @author PubbleUp Only shell landmarks participate in route/fallback resolution.
  const landmarks = [
    "html", "body", "main", "aside", "header", "nav[aria-label]", "textarea", "input",
    "[contenteditable=true]", '[role="textbox"]', '[role="main"]', '[role="dialog"]', '[role="menu"]',
    "[data-radix-popper-content-wrapper]", "[data-settings-panel-slug]", '[data-testid="theme-preview"]',
    '[data-testid="home-icon"]', '[data-feature="game-source"]', ".thread-scroll-container",
    ".group\\/project-selector", ".horizontal-scroll-fade-mask", ".home-banners", homeUtility,
    ".composer-surface-chrome", '[class*="_ComposerLayoutRoot_"]', "[data-composer-surface-variant]",
    "[data-composer-footer-responsive]", '[class*="_ComposerLayoutFooter_"]', '[class*="_footer_"]',
    "div.sticky","div.no-drag","[data-sticky]","[data-codex-composer-root]","[data-composer-home-utility-bar-position]",
    "[data-app-shell-main-content-top-fade]", "[data-mention-list-scroll-area]", ".codex-dialog-overlay",
    preview, ".pointer-events-none.absolute", "[data-thread-scroll-footer]", "[data-thread-composer-backdrop]",
    "[data-composer-body]", "[data-app-action-timeline-scroll]", "[data-app-shell-active-page]",
  ].join(",");
  const messageSelector = selectorByKey.get("message").selector;
  const bubble = '[class*="max-w-"][class*="rounded-2xl"][class*="text-start"]';
  const shellNodes = new Set();
  let ordered = [];
  const queries = new Map();
  const queryAll = (selector) => {
    if (!selector) return [];
    if (queries.has(selector)) {
      metrics.cacheHits++;
      return queries.get(selector);
    }
    metrics.cacheMisses++;
    const nodes = ordered.filter(node => node.matches(selector));
    queries.set(selector, nodes);
    return nodes;
  };
  const selectorHit = (key) => queryAll(selectorByKey.get(key)?.selector).length > 0;
  const stableTestidHit = (testid) => queryAll(stableTestidSelector(testid)).length > 0;

  const partNodes = new Set();
  const composerBorderRestores = new Map();
  const selectorNodes = (key) => queryAll(selectorByKey.get(key)?.selector);
  const genericNodes = (selector) => queryAll(selector)
    .filter((node) => node && typeof node.setAttribute === "function");
  const genericInputNodes = () => genericNodes(
    'textarea, [contenteditable="true"], [role="textbox"]',
  ).filter((node) => !node.closest?.('[role="dialog"], [aria-modal="true"]'));
  const resolvedMainNode = () => {
    const exact = selectorNodes("shell-main")[0];
    if (exact) return exact;
    for (const input of genericInputNodes()) {
      const main = input.closest?.('main, [role="main"]');
      if (main && typeof main.setAttribute === "function") return main;
    }
    return genericNodes('main, [role="main"]')
      .find((node) => !node.closest?.('[role="dialog"], [aria-modal="true"]')) ?? null;
  };
  const fallbackMainNodes = () => selectorNodes("shell-main").length
    ? [] : [resolvedMainNode()].filter(Boolean);
  const fallbackSidebarNodes = () => {
    if (selectorNodes("left-panel").length) return [];
    const main = resolvedMainNode();
    const mainParent = main?.parentElement;
    if (!main || !mainParent) return [];
    const candidate = genericNodes('aside, nav[aria-label]')
      .filter((node) => !main.contains?.(node))
      .filter((node) => !node.closest?.('[role="dialog"], [aria-modal="true"]'))
      .find((node) => node.parentElement === mainParent
        || node.parentElement?.parentElement === mainParent
        || node.parentElement === mainParent.parentElement);
    return candidate ? [candidate] : [];
  };
  const fallbackComposerNodes = () => selectorNodes("composer-chrome").length
    ? [] : (() => {
      const main = resolvedMainNode();
      for (const input of genericInputNodes()) {
        if (main && !main.contains?.(input)) continue;
        const layoutRoot = input.closest?.('[class*="_ComposerLayoutRoot_"]');
        if (layoutRoot && (!main || main.contains?.(layoutRoot))) return [layoutRoot];
        const semanticOwner = input.closest?.(
          '.composer-surface-chrome, [data-composer-surface-variant][data-composer-radius-variant], ' +
          '[class*="_ComposerLayoutRoot_"]',
        );
        if (semanticOwner && (!main || main.contains?.(semanticOwner))) return [semanticOwner];
        const ownerSelector =
          '[data-testid*="composer" i], [data-testid*="prompt" i], ' +
          '[class*="composer" i], [class*="prompt" i]';
        const nearest = input.closest?.(ownerSelector);
        if (!nearest || (main && !main.contains?.(nearest))) continue;
        let owner = nearest;
        for (let parent = nearest.parentElement; parent && parent !== main;
          parent = parent.parentElement) {
          if (parent.matches?.(ownerSelector)) owner = parent;
        }
        return [owner];
      }
      return [];
    })();
  const fallbackComposerToolbarNodes = (composerNodes) => {
    if (selectorNodes("composer-toolbar").length || !composerNodes.length) return [];
    return genericNodes(
      '[data-composer-footer-responsive], [class*="_ComposerLayoutFooter_"], [class*="_footer_"]',
    ).filter((node) => composerNodes.some((composer) =>
      composer !== node && composer.contains?.(node)));
  };
  const addPart = (desired, part, nodes) => {
    for (const node of nodes) {
      if (node && typeof node.setAttribute === "function" && !desired.has(node)) {
        desired.set(node, part);
      }
    }
  };
  const restoreComposerBorders = (node) => {
    const saved = composerBorderRestores.get(node);
    if (!saved) return;
    for (const [property, { value, priority }] of saved) {
      if (value) node.style.setProperty(property, value, priority);
      else node.style.removeProperty(property);
      metrics.styleWrites += 1;
    }
    composerBorderRestores.delete(node);
  };
  const refreshComposerBorders = (composerNodes) => {
    const desired = new Set(COMPOSER_BORDER_BRIDGES.length ? composerNodes : []);
    for (const node of composerBorderRestores.keys()) {
      if (!desired.has(node)) restoreComposerBorders(node);
    }
    for (const node of desired) {
      if (!node?.style || composerBorderRestores.has(node)) continue;
      const saved = new Map();
      for (const { property, variable } of COMPOSER_BORDER_BRIDGES) {
        saved.set(property, {
          value: node.style.getPropertyValue(property),
          priority: node.style.getPropertyPriority(property),
        });
        node.style.setProperty(property, `var(${variable})`, "important");
        metrics.styleWrites += 1;
      }
      composerBorderRestores.set(node, saved);
    }
  };
  const refreshParts = () => {
    metrics.partPasses += 1;
    const desired = new Map();
    addPart(desired, "root", [document.documentElement]);
    addPart(desired, "sidebar", [...selectorNodes("left-panel"), ...fallbackSidebarNodes()]);
    addPart(desired, "header", selectorNodes("header-tint"));
    // Route-specific parts win when a generic shell collapses home and main
    // onto the same element.
    addPart(desired, "home", selectorNodes("home-route"));
    addPart(desired, "main", [...selectorNodes("shell-main"), ...fallbackMainNodes()]);
    addPart(desired, "project-list", selectorNodes("project-selector"));
    addPart(desired, "thread", selectorNodes("thread-surface"));
    const composerNodes = [...selectorNodes("composer-chrome"), ...fallbackComposerNodes()];
    addPart(desired, "composer", composerNodes);
    addPart(desired, "composer-toolbar", [
      ...selectorNodes("composer-toolbar"), ...fallbackComposerToolbarNodes(composerNodes),
    ]);
    addPart(desired, "dialog", selectorNodes("overlay-dialog"));
    const homeHero = selectorNodes("game-source")[0] ??
      selectorNodes("home-icon")[0]?.parentElement;
    addPart(desired, "home-hero", homeHero ? [homeHero] : []);

    for (const node of partNodes) {
      if (!desired.has(node)) {
        mark(node, PART_ATTR, null, "partWrites");
        if (messages.has(node)) dirtyMessages.add(node);
      }
    }
    partNodes.clear();
    for (const [node, part] of desired) {
      mark(node, PART_ATTR, part, "partWrites");
      partNodes.add(node);
    }
    refreshComposerBorders(composerNodes);
  };

  const markers = new Map();
  const mark = (node, name, value, counter) => {
    if (node.getAttribute(name) === value) {
      metrics.skippedWrites++;
      return;
    }
    if (value === null) node.removeAttribute(name);
    else node.setAttribute(name, value);
    metrics[counter]++;
    metrics.attributeWrites++;
  };
  const evaluatePredicate = (node, rule, eligible) => {
    let present = false;
    if (eligible && !node.closest('[contenteditable="true"], .ProseMirror')) {
      metrics.predicateMatches++;
      present = node.matches(rule.selector);
    }
    const {attribute} = rule;
    mark(node, attribute, present ? "true" : null, "predicateWrites");
    let names = markers.get(node);
    if (present) {
      if (!names) markers.set(node, names = new Set());
      names.add(attribute);
    } else if (names) {
      names.delete(attribute);
      if (!names.size) markers.delete(node);
    }
  };
  const refreshPredicates = (shell, local) => {
    if (!shell && !local.size) return;
    const started = now();
    metrics.predicatePasses++;
    if (shell) {
      for (const rule of shellPredicates) {
        const candidates = new Set();
        for (const node of shellNodes) {
          if (rule.owner) {
            if (node.matches(rule.owner)) candidates.add(node);
          } else if (node.matches(rule.anchor)) {
            if (rule.children) for (const child of node.children) candidates.add(child);
            else if (node.parentElement) candidates.add(node.parentElement);
          }
        }
        for (const node of rule.previous || []) {
          if (!candidates.has(node)) evaluatePredicate(node, rule, false);
        }
        for (const node of candidates) evaluatePredicate(node, rule, true);
        rule.previous = candidates;
      }
    }
    for (const node of local) {
      const connected = node.isConnected;
      for (const rule of localPredicates) {
        const eligible = connected && node.matches(rule.owner);
        if (eligible || markers.get(node)?.has(rule.attribute)) evaluatePredicate(node, rule, eligible);
      }
    }
    metrics.predicateMs += now() - started;
  };
  const removePredicates = () => {
    for (const [node, names] of markers) for (const name of names) node.removeAttribute(name);
    markers.clear();
  };
  const messages = new Map();
  const syncMessages = (dirty) => {
    const next = new Set();
    for (const node of dirty) {
      const previous = messages.get(node);
      if (previous) next.add(previous);
      messages.delete(node);
      if (!node.isConnected || !node.matches(messageSelector) ||
          node.closest('[data-app-shell-active-page="false"]')) continue;
      const target = node.hasAttribute("data-local-conversation-user-anchor")
        ? node.querySelector(bubble) || node : node;
      messages.set(node, target);
      next.add(target);
    }
    for (const target of next) {
      if (partNodes.has(target)) continue;
      const anchor = target.closest("[data-local-conversation-user-anchor]");
      const wanted = messages.get(target) === target || messages.get(anchor) === target;
      if (wanted || target.getAttribute(PART_ATTR) === "message") {
        mark(target, PART_ATTR, wanted ? "message" : null, "partWrites");
      }
    }
  };
  const ownerSelector = localPredicates.map(rule => rule.owner).join(",") || ":not(*)";
  const dependencySelector = localPredicates.map(rule => rule.dependencies).join(",") || ":not(*)";
  const relevant = [commands?.selector,landmarks, messageSelector, bubble, ownerSelector, dependencySelector].filter(Boolean).join(",");
  const tracked = new WeakSet();
  const localOwners = new WeakSet();
  const queuedNodes = new Set();
  const dirtyMessages = new Set();
  const dirtyOwners = new Set();
  let shellDirty = false;
  const addAncestors = node => {
    for (let parent = node; parent; parent = parent.parentElement) {
      if (parent.matches(ownerSelector)) dirtyOwners.add(parent);
      if (parent.matches("[data-local-conversation-user-anchor]")) dirtyMessages.add(parent);
    }
  };
  const indexNode = (node, initial) => {
    metrics.scannedNodes++;
    const active = node.isConnected;
    commands?.sync(node, mark, metrics);
    const landmark = active && node.matches(landmarks);
    if (shellNodes.has(node) || landmark) {
      shellDirty = true;
      if (landmark) shellNodes.add(node);
      else shellNodes.delete(node);
    }
    if (messages.has(node) || node.matches(messageSelector)) dirtyMessages.add(node);
    const owner = active && node.matches(ownerSelector);
    if (localOwners.has(node) || owner) dirtyOwners.add(node);
    if (owner) localOwners.add(node);
    else localOwners.delete(node);
    if (!initial && (tracked.has(node) || node.matches(dependencySelector) || node.matches(bubble))) {
      addAncestors(node.parentElement);
    }
    if (active) tracked.add(node);
    else tracked.delete(node);
  };
  const collectTree = (node, initial = false) => {
    if (node.nodeType !== 1) return;
    if (tracked.has(node) || node.matches(relevant)) {
      if (initial) indexNode(node, true);
      else queuedNodes.add(node);
    }
    if (!node.firstElementChild) return;
    const descendants = node.querySelectorAll(relevant);
    for (const child of descendants) {
      if (initial) indexNode(child, true);
      else queuedNodes.add(child);
    }
  };
  const syncIndex = () => {
    if (shellDirty) {
      ordered = [...shellNodes].filter(node => !node.closest('[data-app-shell-active-page="false"]'))
        .sort((a,b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      queries.clear();
      refreshParts();
      refreshScope();
    }
    syncMessages(dirtyMessages);
    refreshPredicates(shellDirty, dirtyOwners);
    dirtyMessages.clear();
    dirtyOwners.clear();
    shellDirty = false;
  };
  const removeParts = () => {
    for (const node of [...composerBorderRestores.keys()]) restoreComposerBorders(node);
    for (const node of partNodes) node.removeAttribute?.(PART_ATTR);
    partNodes.clear();
    for (const node of messages.values()) node.removeAttribute(PART_ATTR);
    messages.clear();
    shellNodes.clear();
    ordered = [];
    queries.clear();
    dirtyMessages.clear();
    dirtyOwners.clear();
  };

  const scopeMatches = (scope, baseState, overlay) => {
    return scope === baseState || (scope === "all" && baseState !== "settings") ||
      (scope === "overlay" && overlay);
  };

  const detectScope = () => {
    const overlay = selectorHit("overlay-menu") || selectorHit("overlay-dialog") ||
      selectorHit("overlay-popper");
    let baseState = "thread";
    if (selectorHit("settings-panel") || selectorHit("appearance-radio") ||
      stableTestidHit("theme-preview")) baseState = "settings";
    else if (selectorHit("home-icon") || selectorHit("home-route")) baseState = "home";
    else if (!selectorHit("shell-main") && !queryAll('main, [role="main"]').length) baseState = "settings";
    const missingL1 = SELECTOR_CONTRACT.selectors
      .filter((entry) => entry.tier === "L1" && entry.required &&
        scopeMatches(entry.scope, baseState, overlay) && !selectorHit(entry.key))
      .map((entry) => entry.key);
    return {
      state: overlay ? "overlay" : baseState,
      baseState,
      overlay,
      // Settings replaces (or partially replaces) the app shell on macOS and
      // can retain a shell on Windows.  It is therefore always an L0 scope;
      // never treat the absence of the home/thread L1 anchors as a failure.
      level: baseState === "settings" || missingL1.length ? "L0" : "L1",
      missingL1,
    };
  };

  const refreshScope = () => {
    metrics.routePasses += 1;
    const scope = detectScope();
    const state = window[STATE_KEY];
    if (state?.installToken === installToken) state.scope = scope;
    return scope;
  };

  const ensure = ({ root: rootPass = true, scope: scopePass = false, parts: partPass = false } = {}) => {
    if (window[DISABLED_KEY]) return;
    const root = document.documentElement;
    if (!root) return;
    const start = now();
    metrics.ensureCalls++;
    if (rootPass) applyRootState(root);
    if (partPass) syncIndex();
    else if (scopePass) refreshScope();
    const duration = now() - start;
    metrics.ensureMs += duration;
    metrics.maxEnsureMs = Math.max(metrics.maxEnsureMs, duration);

  };

  let recordUpdate;
  // @author PubbleUp Only the opt-in profiler requests continuous frames.
  let profiler;
  function monitor(enabled = true) {
    if (!enabled) {
      profiler?.stop();
      return;
    }
    if (profiler) return profiler;
    const frames = [], updates = [];
    const push = (list, value) => {
      if (list.length === 2048) list.splice(0, 512);
      list.push(value);
    };
    const distribution = list => {
      const sorted = list.slice().sort((a,b) => a-b);
      const at = p => sorted[Math.ceil(sorted.length*p)-1] ?? null;
      return {count:list.length, p50:at(.5), p95:at(.95), p99:at(.99), max:at(1)};
    };
    let longTasks = 0, longFrames = 0, longFrameStyleLayoutMs = 0, frame, last;
    const observers = [];
    for (const type of ["longtask","long-animation-frame"]) {
      if (!window.PerformanceObserver?.supportedEntryTypes.includes(type)) continue;
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (type === "longtask") longTasks++;
          else {
            longFrames++;
            if (entry.styleAndLayoutStart) longFrameStyleLayoutMs += entry.startTime + entry.duration - entry.styleAndLayoutStart;
          }
        }
      });
      observer.observe({type});
      observers.push(observer);
    }
    const tick = time => {
      if (last != null && time > last) push(frames,time-last);
      last = time;
      frame = requestAnimationFrame(tick);
    };
    const reset = () => { last = null; };
    document.addEventListener("visibilitychange",reset);
    frame = requestAnimationFrame(tick);
    recordUpdate = ms => push(updates,ms);
    return profiler = {
      snapshot: () => ({
        ...metrics, longTasks, longFrames, longFrameStyleLayoutMs,
        cacheHitRate:metrics.cacheHits / Math.max(1,metrics.cacheHits+metrics.cacheMisses),
        frameMs:distribution(frames), updateMs:distribution(updates),
      }),
      stop() {
        cancelAnimationFrame(frame);
        document.removeEventListener("visibilitychange",reset);
        for (const observer of observers) observer.disconnect();
        profiler = recordUpdate = undefined;
      },
    };
  }

  const cleanup = () => {
    const state = window[STATE_KEY];
    if (state?.installToken !== installToken) return false;
    window[DISABLED_KEY] = true;
    profiler?.stop();
    const root = document.documentElement;
    for (const name of ROOT_ATTRS) root?.removeAttribute(name);
    for (const attribute of [...(root?.attributes || [])]) {
      if (attribute.name.startsWith("data-cskin-")) root.removeAttribute(attribute.name);
    }
    for (const name of THEME_VARIABLES) root?.style.removeProperty(name);
    for (const property of [...(root?.style || [])]) {
      if (property.startsWith("--cskin-") || property.startsWith("--cskin-ds-")) {
        root.style.removeProperty(property);
      }
    }
    removeParts();
    removePredicates();
    commands?.stop();
    state?.rootObserver?.disconnect();
    state?.partObserver?.disconnect();
    if (bodyReadyHandler && typeof document.removeEventListener === "function") {
      document.removeEventListener("DOMContentLoaded", bodyReadyHandler);
    }
    cancelAnimationFrame(scheduler.frame);
    document.removeEventListener("visibilitychange", visibility);
    queuedNodes.clear();
    pendingAttributes.clear();
    pendingTrees.clear();
    pendingParents.clear();
    if (analysisTimer) clearTimeout(analysisTimer);
    cancelAnalysis?.();
    if (state?.mediaHandler && state?.mediaQuery) {
      try { state.mediaQuery.removeEventListener("change", state.mediaHandler); } catch {}
    }
    if (state?.navigationHandler && state?.navigation) {
      try { state.navigation.removeEventListener("navigate", state.navigationHandler); } catch {}
    }
    if (styleSheet) {
      try {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets]
          .filter((candidate) => candidate !== styleSheet);
      } catch {}
      styleRegistry.delete(styleSheet);
    }
    styleNode?.remove();
    if (document.getElementById(STYLE_ID) === styleNode) document.getElementById(STYLE_ID)?.remove();
    if (styleRegistry.size === 0) delete window[STYLE_REGISTRY_KEY];
    if (state?.artUrl) URL.revokeObjectURL(state.artUrl);
    delete window[STATE_KEY];
    return true;
  };

  const scheduler = { frame: 0, root: false, scope: false };
  const pendingTrees = new Set();
  const pendingAttributes = new Set();
  const pendingParents = new Set();
  const structuralClass = /main-surface|_MainContentSurface_|home-banners|_homeUtilityBar_|_ComposerHomeUtilityBar_|horizontal-scroll-fade-mask|group\/project-selector|composer|prompt|Composer|pointer-events-none|absolute|sticky|no-drag|app-shell-left-panel|app-header-tint|_Header_|thread-scroll-container|_footer_|max-w-|rounded-2xl|text-start|codex-dialog-overlay|end-0|border-s|pe-24|vertical-scroll-fade-mask|min-h-token-button-composer|scrollbar-stable|rounded-full|ProseMirror/;
  const signature = value => (value || "").split(/\s+/).filter(token => structuralClass.test(token)).sort().join(" ");
  const flushScheduledEnsure = (immediate) => {
    scheduler.frame = 0;
    if (document.hidden || window[STATE_KEY]?.installToken !== installToken) return;
    const start = now();
    for (const node of pendingAttributes) {
      pendingAttributes.delete(node);
      if (tracked.has(node) || node.matches(relevant)) queuedNodes.add(node);
      else if (node.querySelector('textarea,[contenteditable="true"],[role="textbox"]')) shellDirty = true;
      if (now() - start >= 3) break;
    }
    for (const node of pendingTrees) {
      pendingTrees.delete(node);
      if (!pendingTrees.has(node.parentElement)) collectTree(node);
      if (now() - start >= 3) break;
    }
    // @author PubbleUp Bound JS work on a remounted transcript. The queue stores identities only.
    let processed = 0;
    for (const node of queuedNodes) {
      queuedNodes.delete(node);
      indexNode(node, false);
      if (++processed >= 96 || now() - start >= 2) break;
    }
    for (const node of pendingParents) addAncestors(node);
    pendingParents.clear();
    const parts = shellDirty || dirtyOwners.size || dirtyMessages.size;
    if (scheduler.root || scheduler.scope || parts) {
      ensure({root:scheduler.root, scope:scheduler.scope, parts});
    }
    scheduler.root = scheduler.scope = false;
    if (immediate !== true) recordUpdate?.(now() - start);
    if (pendingAttributes.size || pendingTrees.size || queuedNodes.size) scheduleEnsure();
  };
  const scheduleEnsure = ({ root = false, scope = false } = {}) => {
    scheduler.root ||= root;
    scheduler.scope ||= scope;
    if (!document.hidden && !scheduler.frame) scheduler.frame = requestAnimationFrame(flushScheduledEnsure);
  };
  const visibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(scheduler.frame);
      scheduler.frame = 0;
    } else {
      ensureStyle();
      scheduleEnsure();
    }
  };
  document.addEventListener("visibilitychange", visibility);
  if (typeof MutationObserver === "function") {
    rootObserver = new MutationObserver(() => {
      metrics.observerCalls++;
      if (resolvedShell() !== document.documentElement.getAttribute(SHELL_ATTR) ||
          document.documentElement.getAttribute("data-cskin-skin") !== "active") scheduleEnsure({root:true});
    });
    partObserver = new MutationObserver(records => {
      const started = recordUpdate && now();
      metrics.observerCalls++;
      for (const record of records) {
        const target = record.target;
        if (record.type === "attributes") {
          const name = record.attributeName;
          if (name === "aria-label" && target.localName !== "nav") continue;
          const value = target.getAttribute(name);
          if (value === record.oldValue || (name === "class" && signature(value) === signature(record.oldValue))) continue;
          if (["data-app-shell-active-page","contenteditable","aria-modal"].includes(name)) {
            pendingTrees.add(target);
            shellDirty = true;
          } else pendingAttributes.add(target);
          continue;
        }
        let structural = false;
        for (const list of [record.addedNodes,record.removedNodes]) {
          for (const node of list) {
            if (node.nodeType !== 1) continue;
            structural = true;
            if (!node.firstElementChild && !tracked.has(node) && !node.matches(relevant)) continue;
            pendingTrees.add(node);
            if (list === record.removedNodes) pendingParents.add(target);
          }
        }
        if (!structural) continue;
        if (target.matches("[data-app-shell-main-content-top-fade]") ||
            target.closest('[data-testid="image-preview-dismiss-area"]')) shellDirty = true;
      }
      if (!document.hidden && (pendingTrees.size || pendingAttributes.size || shellDirty)) {
        if (!scheduler.frame && pendingTrees.size + pendingAttributes.size <= 8) flushScheduledEnsure(true);
        else scheduleEnsure();
      }
      if (recordUpdate) recordUpdate(now() - started);
    });
  }

  let mediaQuery = null;
  let mediaHandler = null;
  try {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaHandler = () => scheduleEnsure({ root: true });
  } catch {}

  const navigationApi = window.navigation && typeof window.navigation.addEventListener === "function"
    ? window.navigation : null;
  const navigationHandler = navigationApi ? () => {
    metrics.navigationEvents += 1;
    scheduleEnsure({ scope: true });
  } : null;

  window[STATE_KEY] = {
    ensure,
    cleanup,
    rootObserver,
    partObserver,
    repair,
    monitor,
    update,
    scheduler,
    mediaQuery,
    mediaHandler,
    navigation: navigationApi,
    navigationHandler,
    artUrl,
    installToken,
    styleMode,
    styleNode,
    styleSheet,
    styleRevision: STYLE_REVISION,
    analysis: artAnalysis,
    artMetadata: ART_METADATA,
    scope: null,
    selectorsSchema: SELECTOR_CONTRACT.schema,
    metrics,
    version: VERSION,
    themeId: THEME.id || "custom",
    revision: PAYLOAD_REVISION,
    detectShellAppearance,
  };
  const firstEnsureStartedAt = now();
  metrics.fullScans++;
  collectTree(document.documentElement, true);
  ensure({ root: true, parts: true });
  const initialScope = window[STATE_KEY].scope;
  metrics.firstEnsureMs = Number((now() - firstEnsureStartedAt).toFixed(3));

  const observeAttributes = (node) => {
    if (!rootObserver || !node) return;
    rootObserver.observe(node, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-cskin-skin", SHELL_ATTR],
    });
  };
  const observePartTree = (node) => {
    if (!partObserver || !node) return;
    partObserver.observe(node, {
      childList: true, subtree: true,
      attributes: true, attributeOldValue: true,
      attributeFilter: [
        "class", "role", "data-testid", "data-app-shell-main-surface",
        "data-app-shell-active-page", "data-codex-composer-root", "type",
        "data-mention-list-scroll-area",
        "data-composer-placement", "data-composer-home-utility-bar-position",
        "data-app-action-timeline-scroll", "data-app-shell-header-edge-scroll", "data-sticky",
        "data-app-shell-main-content-top-fade", "data-composer-footer-responsive", "data-feature",
        "data-composer-surface-variant", "data-composer-radius-variant", "data-radix-popper-content-wrapper",
        "data-settings-panel-slug", "name", "contenteditable", "aria-modal", "aria-label",
        "data-message-author-role", "data-local-conversation-user-anchor", "data-user-message-bubble",
        "data-markdown-text-style", "data-local-conversation-final-assistant", "data-content-type",
        "data-response-annotation-conversation", "data-response-annotation-target", "data-composer-rail-item",
        "data-composer-body", "data-thread-scroll-footer", "data-thread-composer-backdrop",
        "data-scrub-target", "data-thread-user-message-navigation-rail-list",
        "data-summary-panel-variant", ...(commands ? ["data-local-conversation-item-target-ids"] : []),
      ],
    });
  };
  observeAttributes(document.documentElement);
  const observeBody = () => {
    observePartTree(document.body);
  };
  if (document.body) observeBody();
  else if (typeof document.addEventListener === "function") {
    bodyReadyHandler = () => {
      if (!window[DISABLED_KEY]) {
        observeBody();
        pendingTrees.add(document.body);
        scheduleEnsure({ scope: true });
      }
    };
    document.addEventListener("DOMContentLoaded", bodyReadyHandler, { once: true });
  }
  if (mediaHandler && mediaQuery && typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", mediaHandler);
  }
  if (navigationHandler && navigationApi) {
    navigationApi.addEventListener("navigate", navigationHandler);
  }
  function startAnalysis() {
    if (artAnalysis) return;
    const activeUrl = artUrl;
    const analysisPromise = analyzeArt();
    window[STATE_KEY].analysisTimer = analysisTimer;
    analysisPromise.then((analysis) => {
      const state = window[STATE_KEY];
      if (activeUrl !== artUrl || !analysis || state?.installToken !== installToken || window[DISABLED_KEY]) return;
      artAnalysis = analysis;
      state.analysis = analysis;
      if (typeof THEME.artKey === "string") {
        analysisCache.set(THEME.artKey, analysis);
        while (analysisCache.size > 8) analysisCache.delete(analysisCache.keys().next().value);
      }
      ensure({ root: true });
    }).catch(() => {});
  }
  startAnalysis();

  function update(next, source, compiled, signature) {
    const state = window[STATE_KEY];
    if (state?.installToken !== installToken || COMPOSER_BORDER_BRIDGES.length ||
        (signature && signature !== contract)) return false;
    const mediaChanged = artDataUrl !== source;
    if (compiled == null && !mediaChanged && JSON.stringify(THEME) === JSON.stringify(next)) {
      metrics.cacheHits++;
      return true;
    }
    if (compiled != null) {
      metrics.cssCompiles++;
      if (cssText !== compiled) {
        cssText = compiled;
        if (styleSheet) {
          styleSheet.replaceSync(cssText);
          ruleCount = styleSheet.cssRules.length;
        } else styleNode.textContent = cssText;
        metrics.cssInjections++;
      }
    } else metrics.cacheHits++;
    if (mediaChanged) {
      const oldUrl = artUrl;
      artDataUrl = source;
      artUrl = state.artUrl = makeArtUrl(source);
      URL.revokeObjectURL(oldUrl);
      cancelAnalysis?.();
      artAnalysis = state.analysis = null;
    }
    THEME = next;
    ART = next.art || {};
    ART_METADATA = state.artMetadata = next.artMetadata || null;
    state.revision = state.styleRevision = next.revision;
    state.themeId = next.id || "custom";
    ensure({root:true});
    if (mediaChanged) startAnalysis();
    return true;
  }
  return {
    installed: true,
    version: VERSION,
    themeId: THEME.id || "custom",
    revision: PAYLOAD_REVISION,
    shell: resolvedShell(),
    scope: initialScope,
    styleMode,
    analysis: artAnalysis,
  };
})