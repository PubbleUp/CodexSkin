// @author PubbleUp
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

test("gateway restart protects active requests and requires confirmation", async (t) => {
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const bundle = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { GatewayOverview } from "./src/GatewayOverview";
      createRoot(document.body).render(<GatewayOverview isolated={false} openSettings={() => {}} />);
    `, loader: "tsx", resolveDir: process.cwd() },
    write: false, bundle: true, jsx: "automatic", loader: { ".css": "empty" },
    plugins: [{ name: "mock", setup(b) {
      b.onResolve({ filter: /^@tauri-apps/ }, () => ({ path: "api", namespace: "mock" }));
      b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "export const invoke = (_, args) => window.invoke(args)"
      }));
    }}],
  });
  await page.evaluate(() => {
    window.calls = [];
    window.active = 1;
    window.invoke = ({ action, data }) => {
      if (action === "gateway_restart") window.calls.push(data.pid);
      const current = !!window.calls.length;
      return {
        state: "active", configured: null, route: { local: "http://localhost", pid: current ? 42 : 41 },
        worker: { current, version: current ? "2.8.0" : undefined, clientVersion: "2.8.0" },
        activity: { requests: 1, inFlight: window.active, images: 0, searches: 0 }
      };
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByText(/旧网关未报告版本/).waitFor();
  assert.ok(await button("重启网关").isDisabled());
  await page.evaluate(() => window.active = 0);
  await button("刷新").click();
  await button("重启网关").click();
  await button("取消").click();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await button("重启网关").click();
  await button("确认重启").click();
  await page.getByText(/路由已验证/).waitFor();
  await page.getByText(/与客户端一致/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), [41]);
});
