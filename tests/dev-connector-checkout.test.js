import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";

test("dev connector handoffs require separate keys and bind to one browser", { timeout: 10000 }, async (t) => {
  const reserve = createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const { port } = reserve.address();
  await new Promise((resolve) => reserve.close(resolve));
  const origin = "https://checkout-test.example";
  const base = `http://127.0.0.1:${port}`;
  const issuerKey = "a".repeat(32);
  const connectorKey = "b".repeat(32);
  const child = spawn(process.execPath, ["scripts/guest-pass-browser.mjs"], {
    env: {
      ...process.env,
      STUDYPERKS_PROBE_PORT: String(port),
      STUDYPERKS_PROBE_ORIGIN: origin,
      STUDYPERKS_PROBE_ISSUER: "http://localhost:8080",
      STUDYPERKS_PROBE_CONNECTOR_KEY: connectorKey,
      STUDYPERKS_SHOPIFY_FLOW_SECRET: issuerKey,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(([code]) => { throw new Error(`Probe exited: ${code}`); }),
  ]);
  const post = (path, body, headers = {}) => fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const bearer = (key) => ({ Authorization: `Bearer ${key}` });
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
  const shop = "sperks-devstore.myshopify.com";
  const lines = [{ variantId: "45980006613157", quantity: 1 }];
  assert.equal((await post("/connector/start", { shop, lines }, bearer(issuerKey))).status, 401);
  assert.equal((await post("/connector/start", { shop: "other.myshopify.com", lines }, bearer(connectorKey))).status, 400);
  const created = await post("/connector/start", { shop, lines }, bearer(connectorKey));
  assert.equal(created.status, 201);
  const { handoffId, verificationUrl } = await created.json();
  assert.equal(verificationUrl, `${origin}/?handoff=${handoffId}`);
  assert.deepEqual(await (await post("/connector/status", { handoffId }, bearer(connectorKey))).json(), { status: "pending" });
  assert.equal((await fetch(`${base}/checkout?handoff=${handoffId}`)).status, 404);

  const started = await post("/start", { handoff: handoffId }, { Origin: origin });
  assert.equal(started.status, 200);
  assert.match(started.headers.get("set-cookie"), /HttpOnly; SameSite=Lax.*; Secure/);
  const { flowId } = await started.json();
  assert.equal((await post("/start", { handoff: handoffId }, { Origin: origin })).status, 404);
  assert.equal((await post("/resolve", { flowId }, bearer(connectorKey))).status, 401);
  const resolved = await post("/resolve", { flowId }, bearer(issuerKey));
  assert.equal(resolved.status, 200);
  const flow = await resolved.json();
  assert.equal(flow.audience, shop);
  assert.equal(flow.mode, "redirect");
  assert.equal(flow.returnUrl, `${origin}/`);
});
