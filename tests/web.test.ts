import { eventSchema } from "../packages/shared/src/protocol.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildApi } from "../apps/api/src/app.js";
import { buildGateway } from "../apps/gateway/src/app.js";
import { buildWorker } from "../apps/worker/src/app.js";
import { loadConfig } from "../packages/shared/src/config.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { connect } from "../packages/db/src/connections.js";
import { seed } from "../packages/db/src/seed.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
const api = buildApi(config, "test");
let gateway = buildGateway(config, "test");
let worker: ReturnType<typeof buildWorker>;
let browser: Browser;
let vite: ViteDevServer;
let address: string;
let gatewayPort: number;

async function clear() {
  await admin.query(`BEGIN;
    ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
    TRUNCATE users,incident_types,audit_log,location_breadcrumbs,channel_cursors RESTART IDENTITY CASCADE;
    ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
    COMMIT;`);
  await db.redis.flushdb();
}

beforeAll(async () => {
  await migrate(config, "dispatch_test");
  await admin.connect();
  await clear();
  await seed(db.pool, config.DEMO_PASSWORD);
  const apiAddress = await api.listen({ port: 0, host: "127.0.0.1" });
  const gatewayAddress = await gateway.listen({ port: 0, host: "127.0.0.1" });
  gatewayPort = Number(new URL(gatewayAddress).port);
  worker = buildWorker(config, "test");
  vite = await createServer({
    configFile: false,
    mode: "test",
    root: resolve("apps/web"),
    server: {
      host: "127.0.0.1",
      port: 0,
      fs: { allow: [resolve(".")] },
      proxy: {
        "/api": { target: apiAddress, rewrite: (path) => path.slice(4) },
        "/ws": { target: gatewayAddress.replace("http:", "ws:"), ws: true },
      },
    },
  });
  await vite.listen();
  const served = vite.httpServer?.address();
  if (!served || typeof served === "string")
    throw new Error("Vite did not bind HTTP");
  address = `http://127.0.0.1:${served.port}`;
  const executablePath = [
    process.env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ].find((path): path is string => Boolean(path && existsSync(path)));
  if (!executablePath)
    throw new Error(
      "Install Chromium or set CHROMIUM_PATH for browser verification",
    );
  const tmp = process.env.TMPDIR;
  if (existsSync("/dev/shm")) process.env.TMPDIR = "/dev/shm";
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox"],
    });
  } finally {
    if (tmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = tmp;
  }
}, 30000);

afterAll(async () => {
  await browser?.close();
  await Promise.allSettled([
    vite?.close(),
    gateway.close(),
    api.close(),
    worker?.close(),
  ]);
  await clear();
  await Promise.all([admin.end(), db.close()]);
});

async function login(page: Page, role: string, path = "/") {
  await page.goto(address + path);
  await page
    .getByLabel("Email address", { exact: true })
    .fill(`${role}1@dispatch.example.test`);
  await page.getByLabel("Password", { exact: true }).fill(config.DEMO_PASSWORD);
  await page
    .getByRole("button", { name: "Open my workspace", exact: true })
    .click();
}

it("completes a live requester, responder and dispatcher handoff and reconnect in Chromium", async () => {
  const requester = await browser.newPage();
  const responder = await browser.newPage();
  const dispatcher = await browser.newPage();
  const errors: string[] = [];
  const delivered: number[] = [];
  requester.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      try {
        const event = eventSchema.safeParse(JSON.parse(payload.toString()));
        if (event.success && event.data.type === "assignment.en_route") {
          delivered.push(Date.now() - Date.parse(event.data.ts));
        }
      } catch {
        /* Individual control frames do not carry delivery timestamps. */
      }
    }),
  );
  for (const page of [requester, responder, dispatcher])
    page.on("pageerror", (error) => errors.push(error.message));
  await Promise.all([
    login(requester, "requester", "/dispatcher"),
    login(responder, "responder"),
    login(dispatcher, "dispatcher"),
  ]);
  await requester
    .getByRole("heading", { name: "Workspace unavailable" })
    .waitFor();
  await requester.getByRole("button", { name: "Open my workspace" }).click();
  await responder.getByRole("button", { name: "Go on duty" }).click();
  await responder.getByRole("button", { name: "Go off duty" }).waitFor();
  const ready = async () => {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      const { rows } = await db.pool.query(
        "SELECT id FROM responders WHERE status='available' AND conn_state='connected' AND location_updated_at IS NOT NULL",
      );
      if (rows.length) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Browser location did not reach the database");
  };
  await ready();
  await requester
    .getByLabel("Emergency detail", { exact: true })
    .selectOption("medical_general");
  await requester.getByRole("button", { name: "Send help request" }).click();
  await responder
    .getByRole("heading", { name: "Incoming offer" })
    .first()
    .waitFor({ timeout: 15000 });
  await responder.getByRole("button", { name: "Accept", exact: true }).click();
  await responder
    .getByRole("button", { name: "En route", exact: true })
    .click();
  await requester.getByText("En route", { exact: true }).first().waitFor();
  const markers = requester
    .getByLabel("Live map")
    .locator(".map-marker-icon");
  await expect.poll(() => markers.count()).toBe(2);
  const before = await markers.last().getAttribute("style");
  await responder.getByLabel("Simulate movement").check();
  await expect
    .poll(() => markers.last().getAttribute("style"), { timeout: 12000 })
    .not.toBe(before);
  await dispatcher.getByRole("button", { name: /Medical general/ }).click();
  await dispatcher
    .getByRole("heading", { name: "Assignment history" })
    .waitFor();
  await gateway.close();
  await requester.getByText("Reconnecting", { exact: true }).waitFor();
  gateway = buildGateway(config, "test");
  await gateway.listen({ port: gatewayPort, host: "127.0.0.1" });
  await requester.getByText("Live", { exact: true }).waitFor();
  await responder
    .getByRole("button", { name: "On scene", exact: true })
    .click();
  await responder
    .getByRole("button", { name: "Completed", exact: true })
    .click();
  await requester.getByText("Resolved", { exact: true }).first().waitFor();
  await dispatcher
    .getByRole("button", { name: "Audit log", exact: true })
    .click();
  await dispatcher
    .getByRole("heading", { name: "Audit log", exact: true })
    .waitFor();
  // Session survives a reload via the httpOnly refresh cookie.
  await dispatcher.reload();
  await dispatcher
    .getByRole("heading", { name: "Incident queue" })
    .waitFor({ timeout: 15000 });
  // No fullscreen: floating panel minimizes/resizes, map + header stay in place.
  await expect
    .poll(() => dispatcher.getByRole("button", { name: "Expand map" }).count())
    .toBe(0);
  const mapBoxBefore = await dispatcher.locator(".map-frame").boundingBox();
  const panelBoxBefore = await dispatcher.locator(".floating-panel").boundingBox();
  await dispatcher
    .getByRole("separator", { name: "Resize Dispatcher panel" })
    .focus();
  await dispatcher.keyboard.press("ArrowRight");
  await expect
    .poll(async () =>
      (await dispatcher.locator(".floating-panel").boundingBox())?.width,
    )
    .toBeGreaterThan(panelBoxBefore?.width ?? 0);
  await dispatcher.getByRole("button", { name: "Minimize panel" }).click();
  await dispatcher.getByRole("button", { name: "Restore panel" }).waitFor();
  await expect
    .poll(() =>
      dispatcher.getByRole("heading", { name: "Incident queue" }).isHidden(),
    )
    .toBe(true);
  const mapBoxAfter = await dispatcher.locator(".map-frame").boundingBox();
  expect(mapBoxAfter?.x).toBe(mapBoxBefore?.x);
  expect(mapBoxAfter?.y).toBe(mapBoxBefore?.y);
  expect(mapBoxAfter?.width).toBe(mapBoxBefore?.width);
  await dispatcher.getByRole("button", { name: "Restore panel" }).click();
  await dispatcher
    .getByRole("heading", { name: "Incident queue" })
    .waitFor();
  expect(errors).toEqual([]);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toBeGreaterThanOrEqual(0);
  expect(delivered[0]).toBeLessThan(1000);
  console.log(
    JSON.stringify({
      scenario: "requester-live-delivery",
      milliseconds: delivered[0],
    }),
  );
}, 60000);
