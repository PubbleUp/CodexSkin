// Derived from the MIT licensed Dream Skin renderer; see runtime/LICENSE.MIT.
export async function getPalette(artUrl, shell) {
  const now = () => performance.now(),
    metrics = { analysisRuns: 0 };
  let analysisTimer;
  const parseRgb = (value) => {
    if (!value || value === "transparent") return null;
    const hex = String(value)
      .trim()
      .match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (hex) {
      const digits = hex[1];
      const rgbHex =
        digits.length <= 4
          ? digits
              .slice(0, 3)
              .split("")
              .map((digit) => `${digit}${digit}`)
              .join("")
          : digits.slice(0, 6);
      const alphaHex =
        digits.length === 4
          ? `${digits[3]}${digits[3]}`
          : digits.length === 8
            ? digits.slice(6, 8)
            : "ff";
      const number = Number.parseInt(rgbHex, 16);
      return {
        r: number >> 16,
        g: (number >> 8) & 255,
        b: number & 255,
        alpha: Number.parseInt(alphaHex, 16) / 255,
      };
    }
    const m = String(value)
      .trim()
      .match(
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
    return rgb
      ? [rgb.r, rgb.g, rgb.b]
          .map((channel) => Math.round(clamp(channel, 0, 255)))
          .join(" ")
      : null;
  };

  const rgbToHex = ({ r, g, b }) =>
    `#${[r, g, b]
      .map((value) =>
        clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0"),
      )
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
    const whiteContrast = Math.min(
      ...luminances.map((value) => 1.05 / (value + 0.05)),
    );
    const blackContrast = Math.min(
      ...luminances.map((value) => (value + 0.05) / 0.05),
    );
    return whiteContrast >= blackContrast ? "rgb(255 255 255)" : "rgb(0 0 0)";
  };

  const rgbToHsl = ({ r, g, b }) => {
    const values = [r, g, b].map((value) => value / 255);
    const max = Math.max(...values);
    const min = Math.min(...values);
    const lightness = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: lightness };
    const delta = max - min;
    const saturation =
      lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let hue;
    if (max === values[0])
      hue = (values[1] - values[2]) / delta + (values[1] < values[2] ? 6 : 0);
    else if (max === values[1]) hue = (values[2] - values[0]) / delta + 2;
    else hue = (values[0] - values[1]) / delta + 4;
    return { h: hue * 60, s: saturation, l: lightness };
  };

  const hslToRgb = ({ h, s, l }) => {
    const hue = (((h % 360) + 360) % 360) / 360;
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
    return {
      r: channel(1 / 3) * 255,
      g: channel(0) * 255,
      b: channel(-1 / 3) * 255,
    };
  };

  const makeAdaptivePalette = (sample, shell) => {
    const source = sample || { r: 108, g: 126, b: 136 };
    const hsl = rgbToHsl(source);
    const hue = hsl.s < 0.12 ? 214 : hsl.h;
    const saturation = clamp(hsl.s, 0.38, 0.72);
    const accent = hslToRgb({
      h: hue,
      s: saturation,
      l: shell === "light" ? 0.42 : 0.66,
    });
    const accentAlt = hslToRgb({
      h: hue + 12,
      s: saturation * 0.82,
      l: shell === "light" ? 0.52 : 0.73,
    });
    const secondary = hslToRgb({
      h: hue - 24,
      s: saturation * 0.64,
      l: shell === "light" ? 0.56 : 0.62,
    });
    const highlight = hslToRgb({
      h: hue + 24,
      s: saturation * 0.76,
      l: shell === "light" ? 0.36 : 0.58,
    });
    const neutral = (lightness, chroma = 0.08) =>
      rgbToHex(hslToRgb({ h: hue, s: chroma, l: lightness }));
    return shell === "light"
      ? {
          background: neutral(0.965, 0.07),
          panel: neutral(0.987, 0.035),
          panelAlt: neutral(0.945, 0.09),
          accent: rgbToHex(accent),
          accentAlt: rgbToHex(accentAlt),
          secondary: rgbToHex(secondary),
          highlight: rgbToHex(highlight),
          text: neutral(0.13, 0.1),
          muted: neutral(0.42, 0.08),
          line: `rgba(${Math.round(accent.r)}, ${Math.round(accent.g)}, ${Math.round(accent.b)}, .24)`,
        }
      : {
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
  const analyzeArt = () =>
    new Promise((resolve) => {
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
        if (analysisTimer) clearTimeout(analysisTimer);
        analysisTimer = null;
        metrics.analysisMs = Number((now() - startedAt).toFixed(3));
        resolve(value);
      };
      analysisTimer = setTimeout(() => finish(null), 6000);
      image.onerror = () => finish(null);
      image.onload = () => {
        try {
          const ratio = image.naturalWidth / image.naturalHeight;
          if (!Number.isFinite(ratio) || ratio <= 0)
            throw new Error("Invalid image dimensions");
          const maxDimension = 96;
          const width = Math.max(
            16,
            Math.round(ratio >= 1 ? maxDimension : maxDimension * ratio),
          );
          const height = Math.max(
            16,
            Math.round(ratio >= 1 ? maxDimension / ratio : maxDimension),
          );
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext?.("2d", {
            willReadFrequently: true,
          });
          if (!context) throw new Error("Canvas is unavailable");
          context.drawImage(image, 0, 0, width, height);
          const data = context.getImageData(0, 0, width, height).data;
          const samples = new Array(width * height);
          const bins = Array.from({ length: 24 }, () => ({
            weight: 0,
            r: 0,
            g: 0,
            b: 0,
          }));
          let lightTotal = 0;
          let count = 0;

          for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
              const offset = (y * width + x) * 4;
              if (data[offset + 3] < 32) continue;
              const rgb = {
                r: data[offset],
                g: data[offset + 1],
                b: data[offset + 2],
              };
              const light =
                (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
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
                if (previous) {
                  edges += Math.abs(sample.light - previous.light);
                  edgeCount += 1;
                }
                if (above) {
                  edges += Math.abs(sample.light - above.light);
                  edgeCount += 1;
                }
              }
            }
            const mean = pixels ? total / pixels : 0;
            const variance = pixels
              ? Math.max(0, totalSquared / pixels - mean * mean)
              : 1;
            return (
              Math.sqrt(variance) * 0.58 +
              (edgeCount ? edges / edgeCount : 1) * 0.42
            );
          };
          const zoneWidth = Math.max(1, Math.floor(width * 0.38));
          const leftInformation = information(0, zoneWidth);
          const rightInformation = information(width - zoneWidth, width);
          let safeArea = "center";
          if (leftInformation < rightInformation * 0.86) safeArea = "left";
          else if (rightInformation < leftInformation * 0.86)
            safeArea = "right";

          let saliencyTotal = 0;
          let saliencyX = 0;
          let saliencyY = 0;
          for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
              const sample = samples[y * width + x];
              if (!sample) continue;
              const previous = x > 0 ? samples[y * width + x - 1] : null;
              const above = y > 0 ? samples[(y - 1) * width + x] : null;
              const edge =
                (previous ? Math.abs(sample.light - previous.light) : 0) +
                (above ? Math.abs(sample.light - above.light) : 0);
              const weight =
                0.01 +
                Math.abs(sample.light - brightness) * 0.48 +
                sample.saturation * 0.34 +
                edge * 0.28;
              saliencyTotal += weight;
              saliencyX += ((x + 0.5) / width) * weight;
              saliencyY += ((y + 0.5) / height) * weight;
            }
          }
          let focusX = saliencyTotal ? saliencyX / saliencyTotal : 0.5;
          let focusY = saliencyTotal ? saliencyY / saliencyTotal : 0.5;
          if (safeArea === "left") focusX = Math.max(0.64, focusX);
          if (safeArea === "right") focusX = Math.min(0.36, focusX);
          focusX = clamp(focusX, 0.12, 0.88);
          focusY = clamp(focusY, 0.18, 0.82);

          const accentBin = bins.reduce(
            (best, candidate) =>
              candidate.weight > best.weight ? candidate : best,
            bins[0],
          );
          const accentRgb =
            accentBin.weight > 0
              ? {
                  r: accentBin.r / accentBin.weight,
                  g: accentBin.g / accentBin.weight,
                  b: accentBin.b / accentBin.weight,
                }
              : null;
          const aspect =
            ratio >= 2.25
              ? "ultrawide"
              : ratio >= 1.45
                ? "wide"
                : ratio >= 1.08
                  ? "landscape"
                  : ratio >= 0.9
                    ? "square"
                    : "portrait";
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

  const analysis = artUrl.startsWith("data:video") ? null : await analyzeArt();
  return makeAdaptivePalette(analysis?.accentRgb, shell);
}
