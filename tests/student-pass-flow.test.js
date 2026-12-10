import assert from "node:assert/strict";
import test from "node:test";
import { authorizeStudentCart, getOrderCartHash, getStorefrontCartId, removeStudentCartAuthorization } from "../app/lib/studentPassCart.server.js";
import { cartLinesDiscountsGenerateRun } from "../extensions/student-pass-discount/src/cart_lines_discounts_generate_run.js";
import {
  getStudentPassPilot, isPassFlowValue, isPassIssuerRequest, makePassFlow,
  newPassFlowValue, passFlowDigest, STUDENT_PASS_DEV_SHOP, validatePassReturnUrl,
} from "../app/lib/studentPassFlow.server.js";

test("student pass pilot requires an explicit flag, HTTPS issuer and a separate issuer request credential", (t) => {
  const settings = {
    SHOPIFY_APP_URL: "https://shopify-app.example",
    STUDYPERKS_STOREFRONT_PASS_PILOT: "false",
    STUDYPERKS_STOREFRONT_PASS_ISSUER: "https://issuer.example",
    STUDYPERKS_STOREFRONT_PASS_SECRET: "x".repeat(32),
    STUDYPERKS_STOREFRONT_PASS_CART_TOKEN: "test-storefront-token",
    STUDYPERKS_STOREFRONT_PASS_SHOPS: STUDENT_PASS_DEV_SHOP,
    STUDYPERKS_STOREFRONT_PASS_CART_TOKENS: "{}",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);
  assert.equal(getStudentPassPilot(), null);
  process.env.STUDYPERKS_STOREFRONT_PASS_PILOT = "true";
  process.env.STUDYPERKS_STOREFRONT_PASS_ISSUER = "http://issuer.example";
  assert.equal(getStudentPassPilot(), null);
  process.env.STUDYPERKS_STOREFRONT_PASS_ISSUER = settings.STUDYPERKS_STOREFRONT_PASS_ISSUER;
  const pilot = getStudentPassPilot();
  assert.equal(pilot.issuer, "https://issuer.example");
  assert.equal(pilot.apiOrigin, "https://shopify-app.example");
  assert.equal(pilot.storefrontTokens.get(STUDENT_PASS_DEV_SHOP), "test-storefront-token");
  process.env.STUDYPERKS_STOREFRONT_PASS_SHOPS += ",enabled.myshopify.com,missing-token.myshopify.com";
  process.env.STUDYPERKS_STOREFRONT_PASS_CART_TOKENS = JSON.stringify({
    "enabled.myshopify.com": "enabled-store-token",
    "unlisted.myshopify.com": "unlisted-store-token",
  });
  const enabled = getStudentPassPilot().storefrontTokens;
  assert.equal(enabled.get("enabled.myshopify.com"), "enabled-store-token");
  assert.equal(enabled.get("missing-token.myshopify.com"), undefined);
  assert.equal(enabled.get("unlisted.myshopify.com"), undefined);
  assert.equal(isPassIssuerRequest(null, pilot.secret), false);
  assert.equal(isPassIssuerRequest(`Bearer ${"y".repeat(32)}`, pilot.secret), false);
  assert.equal(isPassIssuerRequest(`Bearer ${pilot.secret}`, pilot.secret), true);
});

test("return URL is bound to the registered storefront and a fresh challenge stores only a digest of the browser binding", () => {
  const origin = "https://store.example";
  const approved = new Set([origin, `https://${STUDENT_PASS_DEV_SHOP}`]);
  for (const unsafe of ["https://other.example/cart", "https://user@store.example/cart", "http://store.example/cart"]) {
    assert.equal(validatePassReturnUrl(unsafe, origin, approved), null);
  }
  assert.equal(validatePassReturnUrl("https://other.example", "https://other.example", approved), null);
  const returnUrl = validatePassReturnUrl(`${origin}/cart?locale=en&studyperks_flow=previous#cart`, origin, approved);
  assert.equal(returnUrl, `${origin}/cart?locale=en`);
  const binding = newPassFlowValue();
  const flow = makePassFlow({ shop: STUDENT_PASS_DEV_SHOP, origin, returnUrl, binding });
  assert.ok(isPassFlowValue(flow.id));
  assert.ok(isPassFlowValue(flow.nonce));
  assert.notEqual(flow.id, flow.nonce);
  assert.equal(flow.bindingHash, passFlowDigest(binding));
  assert.notEqual(flow.bindingHash, passFlowDigest(newPassFlowValue()));
  assert.equal(Object.hasOwn(flow, "binding"), false);
  assert.ok(flow.expiresAt > new Date());
});

test("cart IDs retain the secret token and reject paths and extra parameters", () => {
  const token = "Z2NwLXVzLXdlc3Qx?key=abcdefghijkl";
  assert.equal(getStorefrontCartId(token), `gid://shopify/Cart/${token}`);
  assert.equal(getOrderCartHash(token), getOrderCartHash(token.split("?")[0]));
  assert.notEqual(getOrderCartHash(token), getOrderCartHash("another-cart"));
  for (const invalid of ["Z2NwLXVzLXdlc3Qx", token + "&shop=test", "/" + token, null]) {
    assert.equal(getStorefrontCartId(invalid), null);
  }
});

test("only the verified app-owned cart input qualifies for the automatic discount", () => {
  const order = { discountClasses: ["ORDER"], percentage: { value: "10" } };
  const lines = [{ id: "line" }];
  const purchaseReference = `SP-REF-${newPassFlowValue()}`;
  assert.deepEqual(cartLinesDiscountsGenerateRun({ cart: { lines }, discount: order }), { operations: [] });
  assert.deepEqual(cartLinesDiscountsGenerateRun({
    cart: { lines, verification: { value: purchaseReference } }, discount: order,
  }), { operations: [] });
  const cart = { lines, verification: { value: "verified" } };
  assert.deepEqual(cartLinesDiscountsGenerateRun({ cart, discount: { discountClasses: ["PRODUCT"] } }), { operations: [] });
  const result = cartLinesDiscountsGenerateRun({ cart, discount: order });
  assert.equal(result.operations[0].orderDiscountsAdd.candidates[0].value.percentage.value, "10");
  for (const rate of ["5", "12.5", "15", "20"]) {
    const discount = { ...order, percentage: { value: rate } };
    const [operation] = cartLinesDiscountsGenerateRun({ cart, discount }).operations;
    assert.equal(operation.orderDiscountsAdd.candidates[0].value.percentage.value, rate);
  }
  for (const rate of [undefined, "", "0", "101", "10%"]) {
    const discount = { ...order, percentage: { value: rate } };
    assert.deepEqual(cartLinesDiscountsGenerateRun({ cart, discount }), { operations: [] });
  }
});

test("the private reference is written with verification and cleared on disconnect", async (t) => {
  const cartId = "gid://shopify/Cart/cart-token?key=cart-secret";
  const purchaseReference = `SP-REF-${newPassFlowValue()}`;
  const cart = { shop: STUDENT_PASS_DEV_SHOP, cartId, storefrontToken: "test-token" };
  let includeReference = true;
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    const { variables } = JSON.parse(body);
    if (variables.fields) {
      assert.deepEqual(variables.fields.map(({ key, value }) => [key, value]), [
        ["studyperks_verified_pilot", "verified"],
        ["studyperks_purchase_reference", purchaseReference],
      ]);
      assert.ok(variables.fields.every(({ ownerId }) => ownerId === cartId));
      const fields = includeReference ? variables.fields : variables.fields.slice(0, 1);
      return Response.json({ data: { cartMetafieldsSet: {
        metafields: fields.map((field) => ({ ...field, namespace: "app--123" })), userErrors: [],
      } } });
    }
    assert.deepEqual(variables, {
      input: { ownerId: cartId, key: "studyperks_verified_pilot" },
      reference: { ownerId: cartId, key: "studyperks_purchase_reference" },
    });
    return Response.json({ data: {
      cartMetafieldDelete: { userErrors: [] }, reference: { userErrors: [] },
    } });
  });
  assert.equal(await authorizeStudentCart({ ...cart, purchaseReference }), true);
  includeReference = false;
  assert.equal(await authorizeStudentCart({ ...cart, purchaseReference }), false);
  assert.equal(await removeStudentCartAuthorization(cart), true);
});
