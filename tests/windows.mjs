import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
const cache = resolve(process.env.SKIN_CACHE || "D:/BuildCache/CodexSkin");
const dir = mkdtempSync(join(cache, "smoke-"));
console.log("Test:", dir);
const server = createServer((c) => c.destroy());
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const target = server.address().port;
// Simulate upgrading from a version that could exit on window close.
writeFileSync(
  join(dir, "settings.json"),
  JSON.stringify({ background: false }),
);
try {
  for (let i = 0; i < 2; i++) {
    const marker = join(dir, "ready.json");
    if (existsSync(marker)) unlinkSync(marker);
    const proc = spawn(
      join(cache, "target/release/codex-skin.exe"),
      ["--background"],
      {
        windowsHide: true,
        env: {
          ...process.env,
          WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
          CODEX_SKIN_TEST_DIR: dir,
          CODEX_SKIN_SMOKE: "1",
          CODEX_SKIN_TEST_PORT: String(target),
        },
      },
    );
    const timeout = setTimeout(() => proc.kill(), 18000);
    const [code] = await once(proc, "exit");
    clearTimeout(timeout);
    if (existsSync(join(dir, "failure.txt")))
      throw Error(readFileSync(join(dir, "failure.txt"), "utf8"));
    assert.equal(code, 0);
    const quick = JSON.parse(readFileSync(join(dir, "quick.json"), "utf8"));
    const menu = JSON.parse(readFileSync(join(dir, "menu.json"), "utf8"));
    console.log(quick, menu);
    assert(quick.text.includes("启用皮肤") && quick.text.includes("自动接管"));
    assert(
      menu.text.includes("打开主界面") && menu.text.includes("恢复外观并退出"),
    );
    assert.equal(quick.overflow, 0);
    assert.equal(menu.overflow, 0);
    console.log("Tray panel, context menu, double click and startup passed", i);
    const record = JSON.parse(readFileSync(marker, "utf8"));
    console.log(record);
    assert.equal(record.previous, Boolean(i));
    assert.equal("background" in record.prefs, false);
    console.log("Window close, tray registration and reopen passed");
    assert.equal(record.prefs.enabled, !i);
    assert.equal(record.themes, 3);
    assert.equal(record.swatches.length, 10);
    assert.equal(record.swatches[0], "#edf4f0");
    assert(record.view.includes(i ? "隔离测试主题" : "我的主题"));
  }
} finally {
  server.close();
}
