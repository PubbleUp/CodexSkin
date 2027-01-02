// @author PubbleUp
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const lib = await build({
  entryPoints: [root + "src/usage.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { merge, stats, day, cost, warnings, standard, catalog, cacheRate } =
  await import(
    "data:text/javascript;base64," +
      Buffer.from(lib.outputFiles[0].contents).toString("base64")
  );
const cfg = {
  prices: [
    {
      model: "ModelA",
      input: 10,
      cached: 2,
      output: 20,
      tokens: 101,
      month: 1,
    },
  ],
  day: 0.001,
  month: 10,
  tokens: 140,
};
const usage = { input: 100, output: 20, cached: 50, reasoning: 6 };
const at = Date.now() - 20000;
const row = (source, time, status, reason, extra = {}) => ({
  source,
  model: "ModelA",
  thread: "alpha",
  turn: "turn",
  project: "project",
  usage: null,
  provider: "main",
  record: { end_unix_ms: time, status, reason },
  ...extra,
});
const mock = {
  config: cfg,
  projects: {},
  threadCreatedAt: { alpha: Date.UTC(2027, 0, 1, 17, 2, 3) },
  diagnostics: true,
  rows: [
    row("legacy", at, 504, "headers_timeout", {
      thread: "",
      turn: "",
      record: {
        end_unix_ms: at,
        status: 504,
        reason: "headers_timeout",
        duration_ms: 60000,
      },
    }),
    row("http", at + 5, 504, "http_error"),
    row("gateway", at + 7000, 200, "completed", {
      effort: "xhigh",
      usage,
      record: {
        end_unix_ms: at + 7000,
        status: 200,
        reason: "completed",
        headers_ms: 1300,
        first_ms: 1500,
        last_ms: 6500,
        duration_ms: 6500,
      },
    }),
    row("legacy", at + 7000, 200, "completed", {
      record: {
        end_unix_ms: at + 7000,
        status: 200,
        reason: "completed",
        duration_ms: 6500,
      },
    }),
    row("http", at + 1801, 200, "headers"),
    row("history", at + 7010, null, "usage", { usage }),
  ],
};
test("delayed custom usage counts once and keeps the gateway details", () => {
  const gateway = row("gateway", at, 200, "completed", { usage });
  const history = row("history", at + 15000, null, "usage", {
    usage, provider: "custom",
  });
  const run = (...rows) => merge({ ...mock, rows }, cfg);
  for (const delay of [15000, 61000, 68000, 3600000]) {
    const late = { ...history, record: { ...history.record, end_unix_ms: at + delay } };
    const merged = run(gateway, late);
    assert.deepEqual(merged, run(gateway));
    assert.equal(stats(merged).tokens, 120);
    assert.equal(stats(merged).cost, 0.001);
    const headers = row("http", at + 3000, 200, "headers");
    assert.deepEqual(run(gateway, headers, late), run(gateway, headers));
  }
  assert.deepEqual(run(history), []);
  assert.equal(run(gateway, gateway, history).length, 2);
  const missing = { ...gateway, usage: null };
  const near = row("history", at + 100, null, "usage", { usage });
  assert.deepEqual(run(missing, near)[0].usage, usage);
  assert.equal(run(missing, { ...near, turn: "other" })[0].usage, null);
});
test("one billed completion, two attempts, one retry and one turn", () => {
  const rows = merge(mock, cfg),
    s = stats(rows);
  assert.equal(rows.length, 2);
  assert.equal(s.tokens, 120);
  assert.equal(s.reasoning, 6);
  assert.equal(s.calls, 2);
  assert.equal(s.retries, 1);
  assert.equal(s.turns, 1);
  assert.equal(s.lost, 60000);
  assert.equal(s.p95, 1500);
  assert.equal(s.speed, 4);
  assert.equal(s.success, 0.5);
  assert.equal(s.cost, 0.001);
  assert.equal(cost({ ...usage, cached: null }, cfg.prices[0]), null);
  assert.equal(warnings(rows, cfg, day(at + 7000)).length, 3);
  assert.equal(day(Date.parse("2026-12-31T16:00:00Z")), "2027-01-01");
  assert.deepEqual(merge(mock, cfg), rows);
});
test("unconfirmed responses, distinct turns and missing usage are kept separate", () => {
  const rows = merge(
    {
      ...mock,
      rows: [
        row("http", at, 504, "http_error"),
        row("http", at + 1000, 200, "headers", { turn: "other" }),
      ],
    },
    cfg,
  );
  const s = stats(rows);
  assert.equal(s.retries, 0);
  assert.equal(s.success, 0);
  assert.equal(s.tokens, null);
  assert.equal(s.cost, null);
  assert.equal(stats([]).success, null);
});
test("usage screens, pricing, drill-down, backup settings and date chart", async (t) => {
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1080, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {UsageDashboard} from './src/UsageDashboard';createRoot(document.getElementById('root')).render(<UsageDashboard isolated={false}/>);`,
      resolveDir: root,
      loader: "tsx",
    },
    define: { "process.env.NODE_ENV": '"production"' },
    jsx: "automatic",
    bundle: true,
    write: false,
    outdir: root + "dist",
    plugins: [
      {
        name: "mock",
        setup(b) {
          b.onResolve({ filter: /^@tauri-apps/ }, (args) => ({
            path: args.path,
            namespace: "mock",
          }));
          b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents: `export const invoke=(_,a)=>window.invoke(a);
              export async function listen(name, cb) {
                window.addEventListener(name, cb);
                return () => window.removeEventListener(name, cb);
              }`,
          }));
        },
      },
    ],
  });
  await page.clock.install();
  await page.setContent(
    '<html data-mode="dark"><body><main><div id="root"></div></main></body></html>',
  );
  await page.addStyleTag({ path: root + "src/style.css" });
  await page.addStyleTag({
    content: bundle.outputFiles.find((f) => f.path.endsWith(".css")).text,
  });
  await page.evaluate((data) => {
    window.invoke = async ({ action, data: params }) => {
      if (action === "usage_watch") {
        window.watching = !params.stop && !window.gatewayOff;
        return window.watching ? "test-watch" : null;
      }
      if (action === "usage_snapshot") {
        window.reads = (window.reads || 0) + 1;
        return data;
      }
      if (action === "usage_route")
        return { url: "", mode: "primary", threshold: 3, cooldown: 120 };
      if (action === "usage_save") window.saved = params.config;
      return {};
    };
  }, mock);
  await page.addScriptTag({
    content: bundle.outputFiles.find((f) => f.path.endsWith(".js")).text,
  });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.locator(".ua-chart").waitFor();
  assert.equal(
    await page.locator(".ua-metrics strong").first().innerText(),
    "2",
  );
  for (const name of [
    "模型分析",
    "项目分析",
    "会话分析",
    "请求记录",
    "异常分析",
    "每日简报",
    "费用与预算",
    "备用线路",
    "数据概览",
  ]) {
    await click(name);
    await page.waitForTimeout(50);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      name,
    );
  }
  await click("模型分析");
  assert.equal(
    await page.locator("th").filter({ hasText: "缓存命中率" }).count(),
    2,
  );
  await click("项目分析");
  await click("project");
  const session = page.locator(".ua-link .ua-thread").first();
  assert.equal(await session.textContent(), "01-02 01:02:03");
  assert.equal(await session.getAttribute("title"), "2027-01-02 01:02:03（上海时间）");
  await session.click();
  await page.getByText(/请求时间线/).waitFor();
  await page.getByText("实时监听").waitFor();
  for (const selector of ["button .ua-thread", "td .ua-thread"]) {
    assert.equal(await page.locator(selector).first().textContent(), "01-02 01:02:03");
  }
  assert.equal(await page.getByRole("columnheader", { name: "思考等级" }).count(), 1);
  assert.equal(await page.getByText("xhigh", { exact: true }).count(), 1);
  const reads = () => page.evaluate(() => window.reads);
  const before = await reads();
  await page.clock.fastForward(61000);
  assert.equal(await reads(), before);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("usage-changed"));
    window.dispatchEvent(new Event("usage-changed"));
  });
  await page.clock.fastForward(300);
  assert.equal(await reads(), before + 1);
  await click("刷新");
  assert.equal(await reads(), before + 2);
  const hide = (hidden) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await hide(true);
  await page.waitForFunction(() => window.watching === false);
  await page.evaluate(() => window.dispatchEvent(new Event("usage-changed")));
  await page.clock.fastForward(500);
  assert.equal(await reads(), before + 2);
  await hide(false);
  await page.waitForFunction((expected) => window.watching && window.reads === expected, before + 3, { timeout: 3000 });
  assert.equal(await reads(), before + 3);
  await page.evaluate(() => {
    window.gatewayOff = true;
    window.dispatchEvent(new Event("usage-gateway-changed"));
  });
  await page.getByText("网关未启用").waitFor({ timeout: 3000 });
  assert.equal(await page.evaluate(() => window.watching), false);
  await page.evaluate(() => {
    window.gatewayOff = false;
    window.dispatchEvent(new Event("usage-gateway-changed"));
  });
  await page.getByText("实时监听").waitFor({ timeout: 3000 });
  await click("费用与预算");
  await page
    .locator("td")
    .getByText("gpt-6.3-astra", { exact: true })
    .waitFor();
  await click("Claude");
  await page
    .locator("td")
    .getByText("claude-fable-5-2", { exact: true })
    .waitFor();
  await click("Gemini");
  await page
    .locator("td")
    .getByText("gemini-4-carbon", { exact: true })
    .waitFor();
  await click("保存设置");
  await page.getByText("费用设置已保存").waitFor();
  assert.equal(await page.evaluate(() => window.saved.prices.length), 1);
  await click("备用线路");
  assert.equal(await page.locator("form select").inputValue(), "primary");
  await click("数据概览");
  await click("今天");
  assert.equal(await page.locator(".ua-column").count(), 24);
  assert.deepEqual(errors, []);
});

test("built-in standard tier, aliases and custom pricing", () => {
  assert.equal(catalog.length, 21);
  for (const p of catalog) {
    assert.equal(standard(p.model, p.long?.above ?? 0), p);
    if (p.long) assert.equal(standard(p.model, p.long.above + 1), p.long);
  }
  assert.equal(standard("openai/gpt-6.3-astra-2026-12-01", 272001).cached, 0.8);
  assert.equal(standard("claude-opus-5.6", 1).input, 4);
  assert.equal(standard("claude-fable-5-2", 1).cached, 0.2);
  assert.equal(standard("gemini-3.1-pro-preview", 200001).output, 18);
  assert.equal(standard("gpt-6.2", 500), undefined);
  const data = {
    ...mock,
    rows: [
      row("gateway", at, 200, "completed", { model: "gpt-6.3-astra", usage }),
    ],
  };
  assert.equal(merge(data, cfg)[0].cost, 1220 / 1e6);
  assert.equal(
    merge(data, {
      ...cfg,
      prices: [{ ...cfg.prices[0], model: "gpt-6.3-astra" }],
    })[0].cost,
    0.001,
  );
});
test("weighted cache rate excludes missing usage and zero denominators", () => {
  const rows = [
    { usage },
    { usage: { ...usage, input: 900, cached: 0 } },
    { usage: { ...usage, input: 8000, cached: null } },
  ].map((r) => ({ ...r, record: {} }));
  assert.equal(stats(rows).cacheRate, 0.05);
  assert.equal(stats(rows).cacheInput, 1000);
  assert.equal(cacheRate(rows[1].usage), 0);
  assert.equal(cacheRate({ ...usage, input: 0, cached: 0 }), null);
  assert.equal(stats(rows.slice(-1)).cacheRate, null);
});
