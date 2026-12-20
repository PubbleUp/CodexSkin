import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage();
for (const night of [false, true]) {
  const data = await page.evaluate((n) => {
    const c = document.createElement("canvas");
    c.width = 1920;
    c.height = 1080;
    const ctx = c.getContext("2d");
    const sky = ctx.createLinearGradient(0, 0, 0, 920);
    sky.addColorStop(0, n ? "#10243e" : "#c4e3df");
    sky.addColorStop(0.62, n ? "#698baf" : "#fff0d5");
    sky.addColorStop(1, n ? "#213656" : "#bbd9ca");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1920, 1080);
    ctx.fillStyle = n ? "#d6eafb" : "#fffcdd";
    ctx.shadowBlur = 90;
    ctx.shadowColor = ctx.fillStyle;
    ctx.beginPath();
    ctx.arc(1350, 310, 93, 0, 7);
    ctx.fill();
    ctx.shadowBlur = 0;
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 1100);
      for (let x = 0; x <= 1920; x++) {
        const ridge =
          490 +
          i * 85 +
          90 * Math.sin(x / 330 + i * 0.9) +
          45 * Math.cos(x / 131 + i * 11) +
          17 * Math.sin(x / 53 + i * 12) +
          4 * Math.sin(x / 12) +
          2 * Math.cos(x / 6);
        ctx.lineTo(x, ridge);
      }
      ctx.lineTo(1920, 1100);
      const g = ctx.createLinearGradient(0, 430 + i * 85, 0, 690 + i * 85);
      g.addColorStop(
        0,
        `hsl(${n ? 213 : 171} ${n ? 41 : 22}% ${n ? 40 - i * 5 : 72 - i * 8}%)`,
      );
      g.addColorStop(1, n ? "#7898bc" : "#e5efdc");
      ctx.fillStyle = g;
      ctx.fill();
    }
    return c.toDataURL("image/jpeg", 0.94).split(",")[1];
  }, night);
  writeFileSync(
    new URL(`../public/${night ? "night" : "day"}.jpg`, import.meta.url),
    Buffer.from(data, "base64"),
  );
}
await browser.close();
