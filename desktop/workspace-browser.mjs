import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
const b = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const live = process.env.TEST_ORIGIN;
const base = live || "https://desktop.test";
try {
  for (const width of [1280, 390]) {
    const p = await b.newPage({ viewport: { width, height: 800 } });
    p.setDefaultTimeout(12000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    let logged = false;
    const stubApps = [
      {
        name: "Gmail",
        connected: true,
        enabled: true,
        description: "Read and manage Gmail",
      },
      {
        name: "Google Drive",
        connected: true,
        enabled: true,
        description: "Drive, Docs, Sheets or Slides",
      },
      {
        name: "Google Calendar",
        connected: true,
        enabled: true,
        description: "Manage events",
      },
      {
        name: "GitHub",
        connected: false,
        description: "Manage issues and pull requests",
      },
    ];
    if (!live)
      await p.route("**/*", async (route) => {
        const req = route.request(),
          url = new URL(req.url()),
          path = url.pathname;
        if (url.origin !== base) return route.abort();
        if (path === "/auth") {
          logged = req.postDataJSON().password === "sample";
          return route.fulfill({ json: { ok: logged } });
        }
        if (path === "/desktop/logout") {
          logged = false;
          return route.fulfill({ json: { ok: true } });
        }
        if (path === "/desktop/api") {
          if (!logged) return route.fulfill({ status: 401 });
          const d = req.postDataJSON();
          const models = ["one", "two"].map((model) => ({
            model,
            displayName: model,
            supportedReasoningEfforts: [
              { reasoningEffort: "low" },
              { reasoningEffort: "high" },
            ],
            defaultReasoningEffort: "low",
          }));
          const rows =
            d.op === "market"
              ? stubApps
                  .filter(
                    (a) =>
                      a.name.toLowerCase().includes(d.query.toLowerCase()) &&
                      (!d.connected || a.connected),
                  )
                  .map((a) => ({
                    ...a,
                    link: "https://chatgpt.com/apps/" + a.name,
                    section: "热门",
                  }))
              : [];
          return route.fulfill({
            json: {
              projects: ["/home/node", "/home/node/test"],
              models,
              rows,
              total: rows.length,
              plugins: [],
              name: "Alex",
              plan: "pro",
              windows: [{ usedPercent: 12, windowDurationMins: 300 }],
              running: [],
              requests: [],
              choices: [],
            },
          });
        }
        const name = path.slice(9) || "index.html";
        if (!/^[a-z]+\.(html|js|css)$/.test(name)) return route.abort();
        const file = await readFile(new URL(name, import.meta.url)).catch(() =>
          Buffer.alloc(0),
        );
        return route.fulfill({
          body: file,
          contentType: {
            ".js": "text/javascript",
            ".css": "text/css",
            ".html": "text/html; charset=utf-8",
          }[extname(name)],
        });
      });
    const nav = async () => {
      if (await p.locator("body.fold").count()) await p.click("#menu");
    };
    const menu = async () => {
      await nav();
      await p.click("#profile");
      await p.waitForSelector("#profileMenu");
    };
    await p.goto(base + "/desktop/");
    await p.waitForSelector("#login[open]");
    await p.keyboard.press("Escape");
    assert(await p.isVisible("#login"));
    if (!live) {
      await p.fill("#login input", "bad");
      await p.click("#login button");
      await p.getByText(/密码错误/).waitFor();
    }
    await p.fill(
      "#login input",
      live ? process.env.WEB_TERMINAL_PASSWORD : "sample",
    );
    await p.click("#login button");
    await p.waitForFunction(() => document.querySelector("#model").length);
    await menu();
    if (!live) {
      await p.waitForFunction(
        () => document.querySelector("#profilePlan").textContent === "Pro",
      );
      if (process.env.PREVIEW)
        await p.screenshot({
          animations: "disabled",
          path: "/tmp/profile-" + width + ".png",
        });
    }
    assert(
      await p
        .locator("#profileMenu")
        .evaluate(
          (e) =>
            e.getBoundingClientRect().bottom < innerHeight &&
            e.getBoundingClientRect().top >= 0,
        ),
    );
    await p.click("#theme");
    await p.selectOption("#pref-theme", "dark");
    await p.selectOption("#pref-chatFont", "large");
    await p.selectOption("#pref-chatWidth", "wide");
    await p.reload();
    await p.waitForFunction(() => document.querySelector("#model").length);
    assert(
      await p.evaluate(
        () =>
          document.body.classList.contains("dark") &&
          document.body.dataset.font === "large" &&
          document.body.dataset.width === "wide",
      ),
    );
    await menu();
    await p.click("#settings");
    if (!live) {
      await p.selectOption("#defaultFolder", "/home/node/test");
      await p.selectOption("#defaultModel", "two");
      await p.selectOption("#defaultEffort", "high");
    }
    await p.click("#savePreferences");
    await p.click("#close");
    await p.reload();
    await p.waitForFunction(() => document.querySelector("#model").length);
    if (!live) {
      await nav();
      await p.click("#new");
      assert.deepEqual(
        await p.evaluate(() =>
          ["#project", "#model", "#effort"].map(
            (s) => document.querySelector(s).value,
          ),
        ),
        ["/home/node/test", "two", "high"],
      );
    }
    await nav();
    await p.click("#plugins");
    await p.waitForSelector(
      '.marketRow a[aria-label="连接 GitHub"],.marketRow a[aria-label="管理 GitHub"]',
      { timeout: 60000 },
    );
    if (process.env.PREVIEW && !live)
      await p.screenshot({
        animations: "disabled",
        path: "/tmp/market-" + width + ".png",
      });
    await p.fill(".marketTools input", "GitHub");
    await p.waitForFunction(
      () =>
        !document.querySelector('[aria-label="管理 Gmail"]') &&
        document.querySelector(".marketRow"),
    );
    const link = p.locator('.marketRow a[aria-label$=" GitHub"]').first();
    assert.match(
      await link.getAttribute("href"),
      /^https:\/\/chatgpt\.com\/apps\/github/i,
    );
    assert.equal(await link.getAttribute("target"), "_blank");
    await p
      .context()
      .route("https://chatgpt.com/apps/**", (route) =>
        route.fulfill({ body: "Authorization handoff" }),
      );
    const [popup] = await Promise.all([p.waitForEvent("popup"), link.click()]);
    assert.match(popup.url(), /^https:\/\/chatgpt\.com\/apps\/github/i);
    await popup.close();
    await p.click("#close");
    await menu();
    await p.click("#signout");
    await p.waitForSelector("#login[open]");
    assert.deepEqual(errors, []);
    console.log(
      width,
      live ? "deployed" : "fixture",
      "login, profile, preferences, plugin search and logout passed",
    );
    await p.close();
  }
} finally {
  await b.close();
}
