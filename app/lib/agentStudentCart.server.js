import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import db from "../db.server.js";
import { getStudentPassPilot, isPassIssuerRequest, newPassFlowValue, passFlowDigest, STUDENT_PASS_DEV_SHOP } from "./studentPassFlow.server.js";
import { authorizeStudentCart, getOrderCartHash, removeStudentCartAuthorization, storefrontCartRequest } from "./studentPassCart.server.js";
import { verifyRedemptionAuthorization } from "./redemptionAuthorization.server.js";
import { WOO_SHOP } from "./wooLivePassAnalytics.server.js";
import { getAppStorefrontToken } from "./appStorefrontToken.server.js";

const lifetimeMs = 15 * 60 * 1000;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const reply = (data, status = 200) => Response.json(data, { status, headers });
const failed = () => reply({ error: "discount_not_confirmed" }, 503);
const expired = () => new Response("This checkout link has expired. Go back to your chat and ask for the cart again.", { status: 410, headers });

function config(shop, { allowDisabled = false } = {}) {
  const secret = process.env.STUDYPERKS_APP_AGENT_KEY;
  const pilot = getStudentPassPilot();
  const storefrontToken = pilot?.storefrontTokens.get(shop);
  const enabled = (allowDisabled || process.env.STUDYPERKS_AGENT_CART_SHOP === shop)
    && (shop === WOO_SHOP || shop === STUDENT_PASS_DEV_SHOP);
  if (!secret || Buffer.byteLength(secret) < 32 || !storefrontToken || !enabled) return null;
  return { secret, key: createHash("sha256").update(secret).digest(), storefrontToken, origin: pilot.apiOrigin };
}

function encryptCart(cartId, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(cartId, "utf8"), cipher.final()]);
  // URL-safe base64 by hand: the production runtime rejects the "base64url" encoding name.
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decryptCart(value, key) {
  const bytes = Buffer.from(String(value).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

function validateLines(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 20) return null;
  const seen = new Set();
  const result = [];
  for (const { variantId, quantity } of lines.filter(Boolean)) {
    if (typeof variantId !== "string" || !/^\d{1,20}$/.test(variantId)
      || seen.has(variantId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) return null;
    seen.add(variantId);
    result.push({ merchandiseId: `gid://shopify/ProductVariant/${variantId}`, quantity });
  }
  if (result.length !== lines.length) return null;
  return result.sort((a, b) => a.merchandiseId.localeCompare(b.merchandiseId));
}

function existingReply(row, hash, origin) {
  if (row.requestHash !== hash) return reply({ error: "conflicting_reuse" }, 409);
  if (row.expiresAt <= new Date() || row.revokedAt) return reply({ error: "checkout_expired" }, 410);
  if (row.status === "processing") {
    return Response.json({ status: "processing", retryAfterSeconds: 2 }, { status: 202, headers: { ...headers, "Retry-After": "2" } });
  }
  if (row.status === "unavailable") return reply({ error: "line_unavailable" }, 422);
  if (row.status !== "ready") return failed();
  return reply({
    checkoutUrl: new URL(`/agent/checkout/${row.id}`, origin).href,
    discountApplied: true,
    ...row.quote,
    expiresAt: row.expiresAt.toISOString(),
  });
}

async function readCart(shop, token, id) {
  return storefrontCartRequest(shop, token, `query AgentCart($id: ID!) {
    cart(id: $id) {
      checkoutUrl
      discountCodes { code }
      lines(first: 20) { nodes { quantity merchandise { ... on ProductVariant { id } } } }
      cost { subtotalAmount { amount currencyCode } totalAmount { amount currencyCode } }
      discountAllocations {
        __typename
        ... on CartAutomaticDiscountAllocation { title discountedAmount { amount currencyCode } }
      }
    }
  }`, { id });
}

export function getAgentCartQuote(cart) {
  const allocations = cart?.discountAllocations;
  const discount = allocations?.length === 1 && allocations[0];
  if (cart?.discountCodes?.length || discount?.__typename !== "CartAutomaticDiscountAllocation"
    || !["StudyPerks student discount", "StudyPerks student pass"].includes(discount.title)) return null;
  const subtotal = cart.cost.subtotalAmount;
  const total = cart.cost.totalAmount;
  const amount = discount.discountedAmount;
  if (!subtotal || !total || !amount || subtotal.currencyCode !== total.currencyCode
    || amount.currencyCode !== total.currencyCode || Number(amount.amount) <= 0
    || ![subtotal.amount, total.amount, amount.amount].every((value) => /^\d+(?:\.\d+)?$/.test(value))) return null;
  // No delivery address or shipping selection is supplied at cart creation.
  return { currency: total.currencyCode, subtotal: subtotal.amount, discountAmount: amount.amount, total: total.amount };
}

export async function createAgentStudentCart(request) {
  const key = process.env.STUDYPERKS_APP_AGENT_KEY;
  if (!key || Buffer.byteLength(key) < 32 || !isPassIssuerRequest(request.headers.get("Authorization"), key)) {
    return reply({ error: "unauthorized" }, 401);
  }
  const input = await request.json().catch(() => null);
  const { shop, requestId, authorization, source } = input ?? {};
  const options = config(shop);
  if (!options) return reply({ error: "shop_unavailable" }, 403);
  const lines = validateLines(input.lines);
  if (!lines || typeof requestId !== "string" || !/^[\w-]{16,100}$/.test(requestId)
    || (source !== undefined && source !== "connector")) return reply({ error: "invalid_cart_request" }, 400);
  if (typeof authorization !== "string" || authorization.length < 20 || authorization.length > 4096) {
    return reply({ error: "invalid_authorization" }, 401);
  }
  const requestHash = passFlowDigest(JSON.stringify({ lines, authorization }));
  const where = { shop_requestId: { shop, requestId } };
  const existing = await db.agentStudentCart.findUnique({ where });
  if (existing) return existingReply(existing, requestHash, options.origin);
  const verified = await verifyRedemptionAuthorization({ shop, authorization });
  if (!verified || !/^[a-f0-9]{64}$/.test(verified.identityHash ?? "")) return reply({ error: "invalid_authorization" }, 401);
  const billingTest = shop === WOO_SHOP;
  // STUDYPERKS_WOO_PILOT_IDENTITY_HASH: one student's identity hash limits the Woo to that student;
  // "*" opens it to every verified student; unset keeps it closed.
  const wooPilot = process.env.STUDYPERKS_WOO_PILOT_IDENTITY_HASH;
  if (billingTest && wooPilot !== "*" && verified.identityHash !== wooPilot) {
    return reply({ error: "shop_unavailable" }, 403);
  }

  const id = newPassFlowValue();
  const purchaseReference = `SP-REF-${newPassFlowValue()}`;
  try {
    await db.$transaction([
      db.redemptionAuthorization.create({ data: { jti: verified.jti, shop } }),
      db.agentStudentCart.create({ data: {
        id, shop, requestId, requestHash, status: "processing", identityHash: verified.identityHash,
        purchaseReference, billingTest, expiresAt: new Date(Date.now() + lifetimeMs),
      } }),
    ]);
  } catch (error) {
    if (error.code !== "P2002") throw error;
    const row = await db.agentStudentCart.findUnique({ where });
    return row ? existingReply(row, requestHash, options.origin) : reply({ error: "authorization_used" }, 409);
  }

  try {
    // Build the cart as the StudyPerks app itself, like a storefront cart the badge verifies.
    // The configured (Headless) token is only a fallback if the app's token cannot create carts.
    const ownToken = await getAppStorefrontToken(shop);
    // Shopify works out automatic discounts when the cart is created or its lines change, not when
    // a metafield is added later. So the app's "verified" metafield goes in at creation.
    const verifiedFields = [{ key: "studyperks_verified_pilot", type: "single_line_text_field", value: "verified" }];
    if (/^SP-REF-[A-Za-z0-9_-]{43}$/.test(purchaseReference)) {
      verifiedFields.push({ key: "studyperks_purchase_reference", type: "single_line_text_field", value: purchaseReference });
    }
    const createQuery = `mutation AgentCartCreate($lines: [CartLineInput!]!, $metafields: [CartInputMetafieldInput!]) {
      cartCreate(input: { lines: $lines, metafields: $metafields }) {
        cart { id }
        userErrors { code field }
        warnings { code }
      }
    }`;
    let cartToken = ownToken ?? options.storefrontToken;
    let data = await storefrontCartRequest(shop, cartToken, createQuery,
      { lines, metafields: ownToken ? verifiedFields : [] });
    if (!data?.cartCreate?.cart?.id && ownToken && options.storefrontToken !== ownToken) {
      cartToken = options.storefrontToken;
      data = await storefrontCartRequest(shop, cartToken, createQuery, { lines, metafields: [] });
    }
    if (!data?.cartCreate || !data.cartCreate.cart?.id && !data.cartCreate.userErrors.length) {
      throw new Error("Missing created cart");
    }
    if (data.cartCreate.userErrors.length || data.cartCreate.warnings.length) {
      await db.agentStudentCart.update({ where: { id }, data: { status: "unavailable" } });
      return reply({ error: "line_unavailable", fields: data.cartCreate.userErrors.map(({ field }) => field) }, 422);
    }
    const cartId = data.cartCreate.cart.id;
    const orderCartHash = getOrderCartHash(cartId.replace(/^gid:\/\/shopify\/Cart\//, ""));
    if (!orderCartHash) throw new Error("Missing cart identity");
    await db.agentStudentCart.update({ where: { id }, data: {
      orderCartHash, privateCart: encryptCart(cartId, options.key),
    } });
    const appToken = ownToken ?? options.storefrontToken;
    if (!appToken) throw new Error("App storefront token unavailable");
    if (!await authorizeStudentCart({ shop, cartId, storefrontToken: appToken, purchaseReference })) {
      throw new Error("Cart verification failed");
    }
    let cart, quote, actual;
    for (let attempt = 0; attempt < 3 && !quote; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
      ({ cart } = await readCart(shop, cartToken, cartId) ?? {});
      actual = cart?.lines.nodes.map(({ merchandise, quantity }) => ({ merchandiseId: merchandise.id, quantity }))
        .sort((a, b) => a.merchandiseId.localeCompare(b.merchandiseId));
      quote = getAgentCartQuote(cart);
    }
    if (!quote || JSON.stringify(actual) !== JSON.stringify(lines)) {
      // Diagnostics only: discount shape and line match, no IDs or tokens.
      console.error("Agent cart quote check:", JSON.stringify({
        tokenSource: ownToken ? "app" : "configured",
        cartBuiltWith: cartToken === ownToken ? "app" : "configured",
        cartRead: Boolean(cart),
        linesMatch: JSON.stringify(actual) === JSON.stringify(lines),
        discountCodes: cart?.discountCodes?.length ?? null,
        allocations: (cart?.discountAllocations ?? []).map((a) => ({ type: a.__typename, title: a.title ?? null, amount: a.discountedAmount?.amount ?? null })),
      }));
      throw new Error("Cart or discount changed");
    }
    const ready = await db.agentStudentCart.update({
      where: { id }, data: { status: "ready", approvedAt: new Date(), quote },
    });
    return existingReply(ready, requestHash, options.origin);
  } catch (error) {
    console.error("Agent student cart failed:", String(error?.message ?? error).slice(0, 300));
    await db.agentStudentCart.update({ where: { id }, data: { status: "failed" } });
    return failed();
  }
}

export async function redirectAgentCheckout(id) {
  if (!/^[\w-]{43}$/.test(id ?? "")) return expired();
  const row = await db.agentStudentCart.findUnique({ where: { id } });
  if (!row || row.status !== "ready" || !row.privateCart || row.revokedAt || row.expiresAt <= new Date()) return expired();
  const options = config(row.shop);
  if (!options) return expired();
  const { cart } = await readCart(row.shop, options.storefrontToken, decryptCart(row.privateCart, options.key)) ?? {};
  if (!cart?.checkoutUrl || !getAgentCartQuote(cart) || row.expiresAt <= new Date()) return expired();
  const url = new URL(cart.checkoutUrl);
  if (url.protocol !== "https:" || url.username || url.password) return expired();
  return new Response(null, { status: 303, headers: { ...headers, Location: url.href } });
}

let workerStarted = false;
let revoking = false;
export function startAgentCartExpiryWorker() {
  if (workerStarted || process.env.NODE_ENV !== "production") return;
  workerStarted = true;
  setInterval(async () => {
    if (revoking) return;
    const shops = [WOO_SHOP, STUDENT_PASS_DEV_SHOP].filter((shop) => config(shop, { allowDisabled: true }));
    if (!shops.length) return;
    revoking = true;
    try {
      const rows = await db.agentStudentCart.findMany({
        where: { shop: { in: shops }, privateCart: { not: null }, revokedAt: null, OR: [{ expiresAt: { lte: new Date() } }, { status: "failed" }] },
        orderBy: { expiresAt: "asc" }, take: 20,
      });
      for (const row of rows) {
        try {
          const options = config(row.shop, { allowDisabled: true });
          if (!options) continue;
          const cartId = decryptCart(row.privateCart, options.key);
          const data = await readCart(row.shop, options.storefrontToken, cartId);
          const removed = data && (data.cart === null || await removeStudentCartAuthorization({
            shop: row.shop, cartId, storefrontToken: await getAppStorefrontToken(row.shop) ?? options.storefrontToken,
          }));
          if (removed) await db.agentStudentCart.update({
            where: { id: row.id }, data: { revokedAt: new Date(), privateCart: null },
          });
        } catch {
          console.error("Could not revoke an agent cart");
        }
      }
    } catch {
      console.error("Agent cart expiry worker could not run");
    } finally {
      revoking = false;
    }
  }, 15000).unref();
}
