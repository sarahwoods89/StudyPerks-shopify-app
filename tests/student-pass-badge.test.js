import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../extensions/studyperks-theme/assets/connect-wallet.js", import.meta.url), "utf8");
const storefront = "https://thewoo1984.com";
const backend = "https://app.studyperks.me";
const issuer = "https://www.studyperks.me";
const flowId = "f".repeat(43);

function element() {
  const classes = new Set();
  const listeners = new Map();
  return {
    dataset: {},
    style: {},
    value: "student@example.test",
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value),
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    fire(type, event) {
      return Promise.all((listeners.get(type) ?? []).map(handler => handler(event)));
    },
    dispatchEvent(event) { return this.fire(event.type, event); },
    getAttribute() {}, setAttribute() {}, removeAttribute() {},
    checkValidity() { return true; },
    getBoundingClientRect() { return { left: 0, bottom: 30, width: 40, height: 30 }; },
    focus() {},
    replaceChildren(...children) { this.children = children; },
  };
}

test("duplicate Shopify badge scripts open only one popup and verify both badge placements", async () => {
  const wrappers = Array.from({ length: 2 }, () => {
    const node = element();
    const selectors = new Map([
      "#studyperks-wallet-connect", "[data-pass-test-status]", "#studyperks-email-prompt",
      "#studyperks-email-input", "#studyperks-email-submit",
    ].map(selector => [selector, element()]));
    node.dataset = { shop: "the-woo-5021.myshopify.com", passPilotUrl: backend };
    node.querySelector = selector => selectors.get(selector);
    return node;
  });
  let opens = 0;
  let starts = 0;
  let redirects = 0;
  let popupUrl;
  const handoffs = [];
  const popup = {
    location: { replace(url) { popupUrl = new URL(url); } },
    postMessage(message, origin) { handoffs.push({ message, origin }); },
  };
  const window = {
    ...element(),
    innerWidth: 1000, innerHeight: 800,
    location: Object.assign(new URL(storefront + "/products/test"), { assign() { redirects++; } }),
    open() { opens++; return opens === 1 ? popup : null; },
  };
  const document = { ...element(), body: { appendChild() {} }, querySelectorAll: () => wrappers, createElement: element };
  const data = new Map();
  const storage = {
    getItem: key => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  const context = vm.createContext({
    window, document, URL, URLSearchParams, crypto: globalThis.crypto, btoa,
    localStorage: storage, sessionStorage: storage, navigator: { userAgent: "Browser" },
    CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } },
    clearTimeout() {}, setTimeout() {},
    fetch: async (url) => {
      if (String(url).endsWith("cart.js")) return { ok: true, json: async () => ({ item_count: 0 }) };
      starts++;
      return { ok: true, json: async () => ({ url: issuer + "/get-verified?flowId=" + flowId }) };
    },
  });
  vm.runInContext(script, context);
  vm.runInContext(script, context);
  await document.fire("DOMContentLoaded");
  await wrappers[0].querySelector("#studyperks-wallet-connect").fire("click");
  assert.equal(opens, 0);
  assert.ok(wrappers[0].querySelector("#studyperks-email-prompt").classList.contains("studyperks-email-prompt--visible"));
  await wrappers[0].querySelector("#studyperks-email-submit").fire("click");
  assert.equal(opens, 1);
  assert.equal(starts, 1);
  assert.equal(popupUrl.searchParams.has("email"), false);
  const ready = { type: "studyperks_student_signin_ready", flowId };
  await window.fire("message", { origin: storefront, source: popup, data: ready });
  await window.fire("message", { origin: issuer, source: {}, data: ready });
  await window.fire("message", { origin: issuer, source: popup, data: { ...ready, flowId: "x".repeat(43) } });
  assert.equal(handoffs.length, 0);
  await window.fire("message", { origin: issuer, source: popup, data: ready });
  await window.fire("message", { origin: issuer, source: popup, data: ready });
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].origin, issuer);
  assert.equal(handoffs[0].message.email, "student@example.test");
  await window.fire("message", {
    origin: backend, source: popup, data: { type: "studyperks_student_verified", reference: "r".repeat(43) },
  });
  await new Promise(setImmediate);
  assert.ok(wrappers.every(node => node.classList.contains("studyperks-wrapper--applied")));

  await window.fire("studyperks:pass-state", { detail: { shop: "the-woo-5021.myshopify.com", verified: false } });
  await wrappers[1].querySelector("#studyperks-wallet-connect").fire("click");
  await wrappers[1].querySelector("#studyperks-email-submit").fire("click");
  assert.equal(opens, 2);
  assert.equal(starts, 1);
  assert.equal(redirects, 0);
  const [continueButton] = wrappers[1].querySelector("[data-pass-test-status]").children;
  assert.equal(continueButton.textContent, "Continue in this tab");
  await continueButton.fire("click");
  assert.equal(starts, 2);
  assert.equal(redirects, 1);
});
