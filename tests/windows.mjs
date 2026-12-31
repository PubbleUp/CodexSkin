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
  JSON.stringify({ background: false, minimize: true }),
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
    const timeout = setTimeout(() => proc.kill(), 45000);
    const [code] = await once(proc, "exit");
    clearTimeout(timeout);
    if (existsSync(join(dir, "failure.txt")))
      throw Error(readFileSync(join(dir, "failure.txt"), "utf8"));
    assert.equal(code, 0);
    const quick = JSON.parse(readFileSync(join(dir, "quick.json"), "utf8"));
    const menu = JSON.parse(readFileSync(join(dir, "menu.json"), "utf8"));
    console.log(quick, menu);
    assert(quick.text.includes("启用皮肤") && quick.text.includes("自动接管"));
    assert(quick.text.includes("启动 Codex"));
    assert(
      menu.text.includes("打开主界面") &&
        menu.text.includes("恢复外观并退出") &&
        menu.text.includes("直接退出"),
    );
    assert.equal(quick.overflow, 0);
    assert.equal(menu.overflow, 0);
    for (const [panel, width, height] of [
      [quick, 278, 292],
      [menu, 170, 110],
    ]) {
      assert(
        Math.abs(panel.size[0] - width) <= 1 &&
          Math.abs(panel.size[1] - height) <= 1,
      );
    }
    assert.equal(quick.switches.length, 3);
    for (const gaps of quick.switches)
      assert(
        gaps.every((v) => Math.abs(v - 3) < 0.6),
        String(gaps),
      );
    console.log("Tray panel, context menu, double click and startup passed", i);
    const record = JSON.parse(readFileSync(marker, "utf8"));
    console.log(record);
    assert.equal(record.previous, Boolean(i));
    assert.equal("background" in record.prefs, false);
    assert.equal("minimize" in record.prefs, false);
    console.log("Minimize, restore, close to tray and reopen passed");
    assert.equal(record.prefs.enabled, !i);
    assert.equal(record.themes, 3);
    assert.equal(record.swatches.length, 10);
    assert.equal(Object.keys(record.baseAlpha).length, 3);
    assert.equal(Object.keys(record.areaAlpha).length, 32);
    assert.deepEqual(record.originalAlpha, {});
    if (i) {
      assert.deepEqual(record.baseAlpha, {
        背景透明度: 12,
        面板透明度: 0,
        次级面板透明度: 94,
      });
      assert.equal(record.areaAlpha.我的消息背景透明度, 27);
      assert.equal(record.areaAlpha.助手回复背景透明度, 63);
      assert.equal(record.areaAlpha.过程回复背景透明度, 32);
      assert.equal(record.areaAlpha.过程回复圆角, 9);
      assert.equal(record.areaAlpha.命令执行边框透明度, 71);
      assert.equal(record.areaAlpha.命令执行模糊, 4);
      assert.equal(record.areaAlpha.输入框附框背景透明度, 6);
      assert.equal(record.areaAlpha.输入框附框边框透明度, 25);
      assert.equal(record.areaAlpha.输入框附框圆角, 12);
      assert.equal(record.areaAlpha.输入框附框模糊, 8);
      assert.equal(record.areaAlpha.输入框聚焦背景透明度, 21);
      assert.equal(record.areaAlpha.输入框失焦背景透明度, 68);
      assert.equal(record.areaAlpha.摘要背景透明度, 35);
      assert.equal(record.areaAlpha.会话定位条悬停预览背景透明度, 25);
      assert.equal(record.areaAlpha.会话定位条悬停预览边框透明度, 50);
      assert.deepEqual(record.railCheck, {
        marker: "rgb(69, 103, 137)",
        active: "rgb(137, 171, 205)",
        bookmark: "rgb(24, 164, 86)",
        tooltipBackground: "rgba(34, 68, 102, 0.75)",
        tooltipText: "rgb(255, 238, 204)",
        tooltipBorder: "rgba(136, 119, 102, 0.5)",
        saved: "#eeddcc",
      });
      assert.deepEqual(record.wallpaperCheck, {
        layout: "tile",
        repeat: "repeat",
        summaryText: "rgb(238, 204, 170)",
        summaryBorder: "rgb(136, 119, 102)",
        size: "100% 100%",
        saved: "stretch",
      });
      assert.equal(record.resetCheck.restored.助手回复背景透明度, 44);
      assert.equal(record.resetCheck.restored.我的消息背景透明度, 44);
      assert.equal(record.resetCheck.persisted, 63);
      const [initial, scrolled, saved, applied] = record.editorCheck;
      assert(scrolled.scroll > 0);
      for (const state of [scrolled, saved, applied]) {
        assert.deepEqual(state.top, initial.top);
        assert.equal(state.tab, "分区");
        assert.equal(state.scroll, scrolled.scroll);
        assert(state.mounted);
        assert.equal(state.dividers, 11);
        assert.equal(state.overflow, 0);
      }
      assert(saved.done && applied.done);
      assert.equal(saved.notice, "已保存到我的主题");
      assert.equal(applied.notice, "已保存并应用");
      assert.deepEqual(record.resetCheck.undone, record.areaAlpha);
      assert.equal(record.areaAlpha.弹出菜单选中透明度, 100);
    }
    assert.equal(record.swatches[0], "#edf4f0");
    assert(record.view.includes(i ? "隔离测试主题" : "我的主题"));
  }
} finally {
  server.close();
}
