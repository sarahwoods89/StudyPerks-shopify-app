import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../extensions/studyperks-theme/assets/connect-wallet.js", import.meta.url), "utf8");
const storefront = "https://thewoo1984.com";
const backend = "https://app.studyperks.me";

function element() {
  const classes = new Set();
  const listeners = new Map();
  return {
    dataset: {},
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
    replaceChildren(...children) { this.children = children; },
  };
}

test("duplicate Shopify badge scripts open only one popup and verify both badge placements", async () => {
  const wrappers = Array.from({ length: 2 }, () => {
    const node = element();
    const selectors = new Map([["#studyperks-wallet-connect", element()], ["[data-pass-test-status]", element()]]);
    node.dataset = { shop: "the-woo-5021.myshopify.com", passPilotUrl: backend };
    node.querySelector = selector => selectors.get(selector);
    return node;
  });
  let opens = 0;
  let starts = 0;
  let redirects = 0;
  const popup = { location: { replace() {} } };
  const window = {
    ...element(),
    location: Object.assign(new URL(storefront + "/products/test"), { assign() { redirects++; } }),
    open() { opens++; return opens === 1 ? popup : null; },
  };
  const document = { ...element(), querySelectorAll: () => wrappers, createElement: element };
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
      return { ok: true, json: async () => ({ url: "https://www.studyperks.me/get-verified" }) };
    },
  });
  vm.runInContext(script, context);
  vm.runInContext(script, context);
  await document.fire("DOMContentLoaded");
  await wrappers[0].querySelector("#studyperks-wallet-connect").fire("click");
  assert.equal(opens, 1);
  assert.equal(starts, 1);
  await window.fire("message", {
    origin: backend, source: popup, data: { type: "studyperks_student_verified", reference: "r".repeat(43) },
  });
  await new Promise(setImmediate);
  assert.ok(wrappers.every(node => node.classList.contains("studyperks-wrapper--applied")));

  await window.fire("studyperks:pass-state", { detail: { shop: "the-woo-5021.myshopify.com", verified: false } });
  await wrappers[1].querySelector("#studyperks-wallet-connect").fire("click");
  assert.equal(opens, 2);
  assert.equal(starts, 1);
  assert.equal(redirects, 0);
  const [continueButton] = wrappers[1].querySelector("[data-pass-test-status]").children;
  assert.equal(continueButton.textContent, "Continue in this tab");
  await continueButton.fire("click");
  assert.equal(starts, 2);
  assert.equal(redirects, 1);
});
