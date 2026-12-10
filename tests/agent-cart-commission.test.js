import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function load(path, imports, globals = {}) {
  const context = vm.createContext({ Response, Request, URL, Buffer, AbortSignal, Intl, Date, console, ...globals });
  const module = new vm.SourceTextModule(await readFile(new URL(`../${path}`, import.meta.url), "utf8"), { context });
  await module.link((specifier) => {
    const values = imports[specifier];
    return new vm.SyntheticModule(Object.keys(values), function assign() {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

test("authenticated cart retries return one private link and expiry rejects redirects", async () => {
  const crypto = await import("node:crypto");
  const shop = "sperks-devstore.myshopify.com";
  const secret = "test-key-not-for-production".repeat(2);
  const requests = new Map();
  const grants = new Set();
  let created = 0;
  let unblock;
  let notify;
  const started = new Promise((resolve) => { notify = resolve; });
  const blocked = new Promise((resolve) => { unblock = resolve; });
  const cart = {
    checkoutUrl: "https://checkout.example/checkouts/test",
    discountCodes: [],
    lines: { nodes: [{ merchandise: { id: "gid://shopify/ProductVariant/123" }, quantity: 1 }] },
    cost: { subtotalAmount: { currencyCode: "EUR", amount: "20.00" }, totalAmount: { currencyCode: "EUR", amount: "18.00" } },
    discountAllocations: [{ __typename: "CartAutomaticDiscountAllocation", title: "StudyPerks student discount",
      discountedAmount: { currencyCode: "EUR", amount: "2.00" } }],
  };
  const access = {
    findUnique: async ({ where }) => where.id
      ? [...requests.values()].find((row) => row.id === where.id)
      : requests.get(where.shop_requestId.requestId),
    create: ({ data }) => ({ kind: "cart", data }),
    update: async ({ where, data }) => Object.assign([...requests.values()].find(({ id }) => id === where.id), data),
  };
  const db = {
    agentStudentCart: access,
    redemptionAuthorization: { create: ({ data }) => ({ kind: "grant", data }) },
    $transaction: async ([grant, row]) => {
      if (grants.has(grant.data.jti) || requests.has(row.data.requestId)) throw Object.assign(new Error(), { code: "P2002" });
      grants.add(grant.data.jti);
      requests.set(row.data.requestId, row.data);
    },
  };
  const endpoint = await load("app/lib/agentStudentCart.server.js", {
    "node:crypto": crypto,
    "../db.server.js": { default: db },
    "./studentPassFlow.server.js": {
      getStudentPassPilot: () => ({ apiOrigin: "https://app.example", storefrontTokens: new Map([[shop, "test"]]) }),
      isPassIssuerRequest: (header, key) => header === `Bearer ${key}`,
      newPassFlowValue: () => crypto.randomBytes(32).toString("base64url"),
      passFlowDigest: (s) => crypto.createHash("sha256").update(s).digest("hex"),
      STUDENT_PASS_DEV_SHOP: shop,
    },
    "./studentPassCart.server.js": {
      authorizeStudentCart: async () => true,
      getOrderCartHash: () => "cart-hash",
      removeStudentCartAuthorization: async () => true,
      storefrontCartRequest: async (_shop, _token, query) => {
        if (!query.includes("mutation")) return { cart };
        created++;
        if (created === 1) { notify(); await blocked; }
        return { cartCreate: { cart: { id: "gid://shopify/Cart/test-cart?key=test-key" }, userErrors: [], warnings: [] } };
      },
    },
    "./redemptionAuthorization.server.js": { verifyRedemptionAuthorization: async () => ({ jti: "grant", identityHash: "a".repeat(64) }) },
    "./wooLivePassAnalytics.server.js": { WOO_SHOP: "the-woo-5021.myshopify.com" },
  }, { process: { env: { STUDYPERKS_AGENT_CART_SHOP: shop, STUDYPERKS_APP_AGENT_KEY: secret } } });

  const body = { shop, requestId: "test-request-0001", authorization: "example-authorization-for-mock", lines: [{ variantId: "123", quantity: 1 }] };
  const send = (payload, key = secret) => endpoint.createAgentStudentCart(new Request("https://app.example/agent/student-cart", {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(payload),
  }));
  assert.equal((await send(body, "wrong")).status, 401);
  assert.equal((await send({ ...body, lines: [{ variantId: "invalid", quantity: 1 }] })).status, 400);
  const first = send(body);
  await started;
  const processing = await send(body);
  assert.equal(processing.status, 202);
  assert.deepEqual(await processing.json(), { status: "processing", retryAfterSeconds: 2 });
  unblock();
  const success = await (await first).json();
  assert.equal(success.discountApplied, true);
  assert.equal(success.total, "18.00");
  assert.deepEqual(await (await send(body)).json(), success);
  assert.equal(created, 1);
  assert.equal((await send({ ...body, requestId: "another-request-0002" })).status, 409);
  assert.equal((await send({ ...body, lines: [{ variantId: "123", quantity: 2 }] })).status, 409);
  assert.doesNotMatch(JSON.stringify(success), /SP-REF|test-key|checkout\.example/);
  const id = new URL(success.checkoutUrl).pathname.split("/").at(-1);
  assert.equal((await endpoint.redirectAgentCheckout(id)).status, 303);
  requests.get(body.requestId).expiresAt = new Date(Date.now() - 1);
  assert.equal((await endpoint.redirectAgentCheckout(id)).status, 410);
});

test("commission preview converges across paid duplicates, cancellations and settled refunds", async () => {
  const shop = "sperks-devstore.myshopify.com";
  const id = "gid://shopify/Order/1047";
  const money = (amount) => ({ shopMoney: { amount, currencyCode: "EUR" } });
  let order = {
    id, test: false, createdAt: "2026-12-10T12:00:00Z", updatedAt: "2026-12-10T12:01:00Z",
    displayFinancialStatus: "PAID", cartToken: "test-cart",
    netPaymentSet: money("29.42"), currentShippingPriceSet: money("6.16"), currentSubtotalPriceSet: money("23.26"),
    currentTotalTaxSet: money("0.00"), transactions: [], discountApplications: { nodes: [{ title: "StudyPerks student discount" }] },
  };
  const rows = new Map();
  const billing = new Map();
  const commissionOrder = {
    findUnique: async ({ where }) => where.shop_orderId ? rows.get(where.shop_orderId.orderId)
      : [...rows.values()].find((row) => row.cartAttribution === where.shop_cartAttribution.cartAttribution),
    update: async ({ where, data }) => Object.assign(rows.get(where.shop_orderId.orderId), data),
    create: async ({ data }) => { assert.ok(!rows.has(data.orderId)); rows.set(data.orderId, data); },
  };
  const tx = {
    $executeRaw: async () => {},
    commissionOrder,
    affiliateTransaction: {
      findUnique: async ({ where }) => billing.get(where.shop_orderId.orderId),
      upsert: async ({ where, create, update }) => {
        const orderId = where.shop_orderId.orderId;
        billing.set(orderId, billing.has(orderId) ? { ...billing.get(orderId), ...update } : create);
      },
    },
    agentStudentCart: { findUnique: async () => ({
      status: "ready", approvedAt: new Date("2026-12-10T11:55:00Z"),
      expiresAt: new Date("2026-12-10T12:10:00Z"), purchaseReference: "SP-REF-example", billingTest: true,
    }) },
    studentPassFlow: { findFirst: async () => null },
    studentDiscountCode: { findUnique: async () => ({ code: "SP-ABC" }) },
    studentDiscountClaim: { findFirst: async () => ({ identityHash: "example" }) },
  };
  const ledger = await load("app/lib/commissionOrder.server.js", {
    "../db.server.js": { default: { $transaction: (fn) => fn(tx) } },
    "./tokenRefresh.server.js": { getValidAccessToken: async () => "test" },
    "./studentPassCart.server.js": { getOrderCartHash: (token) => token },
    "./affiliateOrder.server.js": { findStudyPerksCode: ({ discount_codes }) => discount_codes.some(({ code }) => code === "SP-ABC")
      ? { code: "SP-ABC", unique: true } : null },
    "./wooLivePassAnalytics.server.js": { isLivePassPurchase: (value) => value.discountApplications.nodes.some(({ title }) => !!title) },
  }, {
    process: { env: { STUDYPERKS_COMMISSION_PREVIEW_SHOP: shop, STUDYPERKS_COMMISSION_PREVIEW_FROM: "2026-12-10" } },
    fetch: async () => Response.json({ data: { order } }),
  });
  await ledger.reconcileCommissionEvent(shop, "ORDERS_PAID", { id: 1047 });
  await ledger.reconcileCommissionEvent(shop, "ORDERS_UPDATED", { admin_graphql_api_id: id });
  assert.equal(rows.size, 1);
  assert.equal(rows.get(id).commissionMinor, 116n);
  assert.equal(rows.get(id).source, "connector");
  assert.equal(billing.size, 1);
  assert.equal(billing.get("1047").commissionBase, 23.26);
  assert.equal(billing.get("1047").commissionDue, 1.16);
  assert.equal(billing.get("1047").billingExcluded, true);
  order = { ...order, updatedAt: "2026-12-10T12:03:00Z", displayFinancialStatus: "PARTIALLY_REFUNDED",
    netPaymentSet: money("24.42"), currentSubtotalPriceSet: money("18.26"), transactions: [{ kind: "REFUND", status: "SUCCESS" }] };
  await ledger.reconcileCommissionEvent(shop, "REFUNDS_CREATE", { order_id: 1047 });
  assert.equal(rows.get(id).commissionMinor, 91n);
  assert.equal(billing.get("1047").commissionDue, 0.91);
  order = { ...order, updatedAt: "2026-12-10T12:05:00Z", cancelledAt: "2026-12-10T12:05:00Z",
    transactions: [{ kind: "REFUND", status: "PENDING" }] };
  await ledger.reconcileCommissionEvent(shop, "ORDERS_CANCELLED", { id: 1047 });
  assert.equal(rows.get(id).status, "refund_pending");
  order = { ...order, updatedAt: "2026-12-10T12:06:00Z", displayFinancialStatus: "REFUNDED",
    netPaymentSet: money("0"), transactions: [{ kind: "REFUND", status: "SUCCESS" }] };
  await ledger.reconcileCommissionEvent(shop, "ORDER_TRANSACTIONS_CREATE", { order_id: 1047 });
  assert.equal(rows.get(id).status, "refunded");
  assert.equal(rows.get(id).commissionMinor, 0n);
  assert.equal(billing.get("1047").commissionDue, 0);
  assert.equal(billing.get("1047").billingExcluded, true);
  order = { ...order, test: true };
  await ledger.reconcileCommissionEvent(shop, "ORDERS_PAID", { id: 1048 });
  assert.equal(rows.size, 1);
  order = { ...order, id: "gid://shopify/Order/1049", test: false, cancelledAt: null, displayFinancialStatus: "PAID",
    netPaymentSet: money("29.42"), currentSubtotalPriceSet: money("23.26"), transactions: [],
    discountApplications: { nodes: [{ code: "SP-ABC" }] } };
  await ledger.reconcileCommissionEvent(shop, "ORDERS_PAID", { id: 1049 });
  assert.equal(rows.get(order.id).mechanism, "single_use_code");
  assert.equal(rows.get(order.id).commissionMinor, 116n);
});
