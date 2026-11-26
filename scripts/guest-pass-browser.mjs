import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createStudentPassVerifier } from "../app/lib/studentPass.server.js";

const shop = "sperks-devstore.myshopify.com";
const issuer = process.env.STUDYPERKS_PROBE_ISSUER || "http://localhost:8080";
const origin = process.env.STUDYPERKS_PROBE_ORIGIN || "http://localhost:8787";
const port = Number(process.env.STUDYPERKS_PROBE_PORT || process.env.PORT || 8787);
const bindHost = process.env.STUDYPERKS_PROBE_HOST || "127.0.0.1";
const publicUrl = new URL(origin);
if (publicUrl.origin !== origin || (publicUrl.protocol !== "https:" && origin !== "http://localhost:8787")) {
  throw new Error("Use an HTTPS probe origin or the default localhost origin.");
}
if (bindHost !== "127.0.0.1" && (publicUrl.protocol !== "https:" || new URL(issuer).protocol !== "https:")) {
  throw new Error("A remote probe requires HTTPS origins for checkout and sign-in.");
}
const secret = process.env.STUDYPERKS_SHOPIFY_FLOW_SECRET;
const connectorKey = process.env.STUDYPERKS_PROBE_CONNECTOR_KEY;
if (!secret || Buffer.byteLength(secret) < 32) throw new Error("Set a local issuer back-channel secret.");
if (connectorKey && (Buffer.byteLength(connectorKey) < 32 || connectorKey === secret)) {
  throw new Error("Use a separate connector key of at least 32 bytes.");
}
const flows = new Map();
const handoffs = new Map();
const makeId = () => randomBytes(32).toString("base64url");
const expiresIn = 10 * 60 * 1000;
const probe = fileURLToPath(new URL("./guest-pass-probe.mjs", import.meta.url));
const verifyPass = createStudentPassVerifier(issuer);

function send(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function matchesSecret(value, key) {
  if (!key) return false;
  const supplied = Buffer.from(value || "");
  const expected = Buffer.from(`Bearer ${key}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function normalizeLines(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 20 || items.some((line) =>
    typeof line?.variantId !== "string" || !/^\d{1,20}$/.test(line.variantId)
    || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99)) return null;
  return items.map(({ variantId, quantity }) => ({
    merchandiseId: `gid://shopify/ProductVariant/${variantId}`, quantity,
  }));
}

function signedCheckout(pass, nonce, lines) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probe], {
      env: {
        ...process.env,
        STUDYPERKS_PROBE_NONCE: nonce,
        ...(lines && { STUDYPERKS_PROBE_CART_LINES: JSON.stringify(lines) }),
      },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 35000,
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("Checkout probe failed"));
      try { resolve(JSON.parse(output)); } catch { reject(new Error("Checkout probe returned invalid output")); }
    });
    child.stdin.end(pass + "\n");
  });
}

const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>StudyPerks dev checkout</title>
<main><h1 id="heading">StudyPerks dev checkout</h1>
<button id="start">Verify with StudyPerks</button>
<button id="same-tab">Continue in this tab</button>
<p role="status" id="status"></p><a id="checkout" hidden>Open test checkout</a></main>
<script>
const button = document.querySelector("#start");
const sameTab = document.querySelector("#same-tab");
const status = document.querySelector("#status");
const link = document.querySelector("#checkout");
const params = new URLSearchParams(location.search);
const handoff = params.get("handoff");
const assistant = handoff || params.get("studyperks_entry") === "assistant";
const cart = new URLSearchParams(location.hash.slice(1)).get("cart");
if (cart) history.replaceState(null, "", location.pathname);
if (assistant) {
  document.querySelector("#heading").textContent = "Verify your student discount";
  sameTab.hidden = true;
  status.textContent = "Verify with StudyPerks to continue to the development store checkout.";
}
let popup, flow, timeout;
function retry() {
  clearTimeout(timeout);
  flow = null;
  button.disabled = false;
  sameTab.disabled = false;
  status.textContent = "Couldn't verify right now, please try again.";
}
function ready(result) {
  link.href = result.authorized.checkoutUrl;
  link.hidden = false;
  status.textContent = "StudyPerks student discount ready.";
  button.disabled = false;
  sameTab.disabled = false;
}
async function post(path, data) {
  const response = await fetch(path, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  if (!response.ok) throw Error();
  return response.json();
}
async function start(mode) {
  if (mode === "popup") {
    popup = window.open("about:blank", "_blank", "popup,width=460,height=650");
    if (!popup) mode = "redirect";
  }
  button.disabled = true;
  sameTab.disabled = true;
  link.hidden = true;
  try {
    if (mode === "redirect" && flow) {
      await post("/switch", {flowId:flow.flowId});
      popup?.close();
    } else {
      flow = await post("/start", {cart,mode,handoff});
    }
    if (mode === "redirect") return location.assign(flow.url);
    popup.location.replace(flow.url);
    status.textContent = "Continue in the StudyPerks window.";
    sameTab.disabled = false;
    timeout = setTimeout(retry, 600000);
  } catch { popup?.close(); retry(); }
}
button.onclick = () => start(assistant || /Instagram|FBAN|FBAV|FB_IAB|TikTok|BytedanceWebview/i.test(navigator.userAgent) ? "redirect" : "popup");
sameTab.onclick = () => start("redirect");
window.addEventListener("message", async (event) => {
  if (!flow || event.origin !== new URL(flow.url).origin || event.source !== popup
      || event.data?.type !== "studyperks_student_pass" || event.data.flowId !== flow.flowId
      || typeof event.data.pass !== "string") return;
  clearTimeout(timeout);
  const active = flow;
  flow = null;
  try {
    ready(await post("/redeem", {flowId:active.flowId,pass:event.data.pass}));
  } catch { retry(); }
});
const reference = params.get("studyperks_flow");
if (reference) {
  history.replaceState(null, "", location.pathname);
  button.disabled = true;
  sameTab.disabled = true;
  status.textContent = "Preparing your checkout.";
  post("/resume", {reference}).then(ready, retry);
}
</script></html>`;

createServer(async (req, res) => {
  try {
    res.setHeader("Referrer-Policy", "no-referrer");
    const url = new URL(req.url, origin);
    const cookie = (req.headers.cookie || "").split(";").map((value) => value.trim());
    const browserOwns = (flow) => cookie.includes(`studyperks_probe=${flow.binding}`);
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
    if (req.method === "GET" && url.pathname === "/checkout") {
      const handoff = handoffs.get(url.searchParams.get("handoff"));
      if (!handoff?.result || handoff.expiry <= Date.now() || !browserOwns(handoff)) return send(res, 404, {});
      res.writeHead(303, { Location: handoff.result.authorized.checkoutUrl, "Cache-Control": "no-store" });
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(html);
    }
    if (req.method !== "POST") return send(res, 404, {});
    const backChannel = req.url === "/resolve" || req.url === "/complete";
    const connector = req.url === "/connector/start" || req.url === "/connector/status";
    if (backChannel && !matchesSecret(req.headers.authorization, secret)) return send(res, 401, {});
    if (connector && !matchesSecret(req.headers.authorization, connectorKey)) return send(res, 401, {});
    if (!backChannel && !connector && req.headers.origin !== origin) return send(res, 403, {});
    let raw = "";
    for await (const part of req) {
      raw += part;
      if (raw.length > 8192) return send(res, 413, {});
    }
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === "/connector/start") {
      const lines = body.shop === shop && normalizeLines(body.lines);
      if (!lines) return send(res, 400, { error: "Use the dev shop and valid cart lines." });
      for (const [id, handoff] of handoffs) if (handoff.expiry <= Date.now()) handoffs.delete(id);
      const handoffId = makeId();
      const expiry = Date.now() + expiresIn;
      handoffs.set(handoffId, { lines, expiry });
      return send(res, 201, { handoffId, verificationUrl: `${origin}/?handoff=${handoffId}`, expiresAt: new Date(expiry).toISOString() });
    }
    if (req.url === "/connector/status") {
      const handoff = handoffs.get(body.handoffId);
      if (!handoff || handoff.expiry <= Date.now()) return send(res, 404, { status: "expired" });
      if (handoff.failed) return send(res, 200, { status: "failed" });
      if (!handoff.result) return send(res, 200, { status: "pending" });
      const total = handoff.result.authorized.cost.totalAmount;
      return send(res, 200, {
        status: "verified", discountApplied: true, total,
        checkoutUrl: `${origin}/checkout?handoff=${body.handoffId}`,
      });
    }
    if (req.url === "/start") {
      let lines;
      let handoff;
      if (body.handoff != null) {
        handoff = handoffs.get(body.handoff);
        if (!handoff || handoff.expiry <= Date.now() || handoff.binding) return send(res, 404, {});
        lines = handoff.lines;
      }
      if (body.cart != null) {
        if (handoff || typeof body.cart !== "string") return send(res, 400, {});
        lines = normalizeLines(JSON.parse(body.cart));
        if (!lines) return send(res, 400, {});
      }
      const flowId = makeId();
      const binding = makeId();
      for (const [id, flow] of flows) if (flow.expiry <= Date.now()) flows.delete(id);
      const expiry = handoff?.expiry ?? Date.now() + expiresIn;
      const mode = handoff || body.mode === "redirect" ? "redirect" : "popup";
      if (handoff) handoff.binding = binding;
      flows.set(flowId, { binding, nonce: makeId(), expiry, lines, mode, handoff });
      const url = new URL("/get-verified", issuer);
      url.searchParams.set("flowId", flowId);
      const secure = publicUrl.protocol === "https:" ? "; Secure" : "";
      res.setHeader("Set-Cookie", `studyperks_probe=${binding}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`);
      return send(res, 200, { flowId, url: url.toString() });
    }
    if (req.url === "/resume") {
      if (typeof body.reference !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.reference)) {
        return send(res, 404, {});
      }
      const completed = [...flows.values()].find((flow) => flow.reference === body.reference);
      if (!completed || completed.expiry <= Date.now() || !browserOwns(completed)) return send(res, 404, {});
      if (!completed.checkout) {
        completed.checkout = signedCheckout(completed.pass, completed.nonce, completed.lines).then((result) => {
          if (completed.handoff) {
            if (result.authorized.cost.totalAmount.currencyCode !== "USD") throw new Error("Expected USD");
            completed.handoff.result = result;
          }
          return result;
        }).catch((error) => {
          if (completed.handoff) completed.handoff.failed = true;
          throw error;
        });
        delete completed.pass;
      }
      return send(res, 200, await completed.checkout);
    }
    const { flowId, pass } = body;
    const flow = flows.get(flowId);
    if (!flow || flow.expiry <= Date.now() || flow.used) return send(res, 404, {});
    if (req.url === "/resolve") {
      return send(res, 200, {
        flowId, mode: flow.mode, audience: shop, nonce: flow.nonce,
        approvedOrigin: origin, expiresAt: new Date(flow.expiry).toISOString(),
        ...(flow.mode === "redirect" && { returnUrl: `${origin}/` }),
      });
    }
    if (req.url === "/switch") {
      if (!browserOwns(flow)) return send(res, 403, {});
      flow.mode = "redirect";
      return send(res, 200, {});
    }
    const completingRedirect = req.url === "/complete" && flow.mode === "redirect";
    const completingPopup = req.url === "/redeem" && flow.mode === "popup" && browserOwns(flow);
    if ((!completingRedirect && !completingPopup) || typeof pass !== "string"
      || !pass || pass.length > 4096 || /\s/.test(pass)) return send(res, 403, {});
    if (completingPopup) {
      flow.used = true;
      return send(res, 200, await signedCheckout(pass, flow.nonce, flow.lines));
    }
    // The issuer waits only five seconds. Verify and acknowledge the pass here,
    // then create the Shopify cart after the initiating browser returns.
    if (!await verifyPass(pass, { shop, nonce: flow.nonce })) return send(res, 403, {});
    if (flow.used || flow.expiry <= Date.now()) return send(res, 409, {});
    flow.used = true;
    flow.reference = makeId();
    flow.pass = pass;
    return send(res, 200, { flowId, approvedOrigin: origin, flowReference: flow.reference, returnUrl: `${origin}/` });
  } catch {
    console.error("Dev checkout request failed", { path: req.url?.split("?")[0] });
    return send(res, 503, { error: "Couldn't verify right now, please try again." });
  }
}).listen(port, bindHost, () => console.log(`StudyPerks dev checkout at ${origin}`));
