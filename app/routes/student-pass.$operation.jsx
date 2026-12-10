import { json } from "@remix-run/node";
import db from "../db.server.js";
import { authorizeStudentCart, getOrderCartHash, getStorefrontCartId, removeStudentCartAuthorization } from "../lib/studentPassCart.server.js";
import { getAppStorefrontToken } from "../lib/appStorefrontToken.server.js";
import {
  getStudentPassPilot, isPassFlowValue, isPassIssuerRequest, makePassFlow,
  newPassFlowValue, passFlowDigest, STUDENT_PASS_DEV_SHOP, validatePassReturnUrl,
} from "../lib/studentPassFlow.server.js";
import { getAllowedStorefrontOrigins } from "../lib/storefrontOrigins.server.js";
import { WOO_SHOP } from "../lib/wooLivePassAnalytics.server.js";

const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const reply = (body, status = 200) => json(body, { status, headers });
const unavailable = () => reply({ error: "Student pass verification is unavailable right now." }, 503);
const expired = () => reply({ error: "This verification link has expired. Start again from the badge." }, 404);

async function start(body, origin, pilot) {
  const shop = body?.shop;
  if (!pilot.storefrontTokens.has(shop) || !isPassFlowValue(body.binding)) return expired();
  const cartId = getStorefrontCartId(body.cartToken);
  if (body.cartToken != null && !cartId) return reply({ error: "Could not identify your Shopify cart." }, 400);
  let allowed = new Set([`https://${shop}`]);
  if (shop !== STUDENT_PASS_DEV_SHOP) {
    const config = await db.discountConfig.findUnique({ where: { shop }, select: { studentPassDiscountId: true } });
    if (!config?.studentPassDiscountId) return expired();
    allowed = await getAllowedStorefrontOrigins(shop);
  }
  const returnUrl = validatePassReturnUrl(body.returnUrl, origin, allowed);
  if (!returnUrl) return reply({ error: "This storefront is not registered for the pilot." }, 403);
  const flow = makePassFlow({ shop, origin, returnUrl, binding: body.binding });
  await db.studentPassFlow.create({
    data: { ...flow, cartHash: cartId ? passFlowDigest(cartId) : null, popup: body.popup === true },
  });
  const url = new URL("/get-verified", pilot.issuer);
  url.searchParams.set("flowId", flow.id);
  return reply({ url: url.href, expiresAt: flow.expiresAt }, 201);
}

async function issuerAction(operation, body, pilot) {
  if (!isPassFlowValue(body?.flowId)) return expired();
  const flow = await db.studentPassFlow.findUnique({ where: { id: body.flowId } });
  if (!flow || !pilot.storefrontTokens.has(flow.shop) || flow.expiresAt <= new Date() || flow.reference) return expired();
  // The issuer returns to this app first. Only the app can resolve the
  // original storefront page recorded at flow creation.
  const context = {
    flowId: flow.id,
    approvedOrigin: pilot.apiOrigin,
    returnUrl: new URL("/", pilot.apiOrigin).href,
  };
  if (operation === "resolve") {
    return reply({
      ...context, storefrontOrigin: flow.origin, mode: "redirect", audience: flow.shop,
      nonce: flow.nonce, expiresAt: flow.expiresAt,
    });
  }

  const verified = await pilot.verifyPass(body.pass, { shop: flow.shop, nonce: flow.nonce });
  if (!verified) return reply({ error: "Student pass could not be verified." }, 403);
  const reference = newPassFlowValue();
  const purchaseReference = flow.shop === WOO_SHOP ? `SP-REF-${newPassFlowValue()}` : null;
  const updated = await db.studentPassFlow.updateMany({
    where: { id: flow.id, reference: null, expiresAt: { gt: new Date() } },
    data: { reference, subject: verified.subject, code: purchaseReference },
  });
  return updated.count ? reply({ ...context, flowReference: reference }) : expired();
}

async function resume(body, origin, pilot) {
  if (!isPassFlowValue(body?.reference) || !isPassFlowValue(body.binding)) return expired();
  const cartId = getStorefrontCartId(body.cartToken);
  if (!cartId) return expired();
  const { shop, code } = await db.studentPassFlow.findUnique({
    where: { reference: body.reference }, select: { shop: true, code: true },
  }) ?? {};
  // Cart metafields must be written with the app's own token (see appStorefrontToken.server.js).
  const storefrontToken = pilot.storefrontTokens.has(shop)
    ? await getAppStorefrontToken(shop) ?? pilot.storefrontTokens.get(shop) : null;
  if (!storefrontToken) return expired();
  const cartHash = passFlowDigest(cartId);
  // Reserve the first cart when the shopper verified before adding a product.
  // An existing flow can only be resumed from its bound browser and cart.
  const matched = await db.studentPassFlow.updateMany({
    where: {
      reference: body.reference, shop, origin, bindingHash: passFlowDigest(body.binding),
      subject: { not: null }, OR: [{ cartHash: null }, { cartHash }], expiresAt: { gt: new Date() },
    },
    data: { cartHash, orderCartHash: code ? getOrderCartHash(body.cartToken) : null },
  });
  if (!matched.count) return expired();
  if (!await authorizeStudentCart({ shop, cartId, storefrontToken, purchaseReference: code })) return unavailable();
  return reply({ authorized: true });
}

async function disconnect(body, origin, pilot) {
  const cartId = getStorefrontCartId(body?.cartToken);
  if (!cartId || !isPassFlowValue(body.reference) || !isPassFlowValue(body.binding)) return expired();
  const { shop } = await db.studentPassFlow.findUnique({
    where: { reference: body.reference }, select: { shop: true },
  }) ?? {};
  // Cart metafields must be written with the app's own token (see appStorefrontToken.server.js).
  const storefrontToken = pilot.storefrontTokens.has(shop)
    ? await getAppStorefrontToken(shop) ?? pilot.storefrontTokens.get(shop) : null;
  if (!storefrontToken) return expired();
  const matched = await db.studentPassFlow.updateMany({
    where: {
      reference: body.reference, shop, origin, bindingHash: passFlowDigest(body.binding),
      cartHash: passFlowDigest(cartId),
    },
    data: { subject: null },
  });
  if (!matched.count) return expired();
  if (!await removeStudentCartAuthorization({ shop, cartId, storefrontToken })) return unavailable();
  return reply({ disconnected: true });
}

export async function action({ request, params }) {
  if (request.method !== "POST") return reply({}, 405);
  const pilot = getStudentPassPilot();
  if (!pilot) return expired();
  const { operation } = params;
  const issuerOnly = operation === "resolve" || operation === "complete";
  if (issuerOnly && !isPassIssuerRequest(request.headers.get("Authorization"), pilot.secret)) {
    return reply({}, 401);
  }
  const origin = request.headers.get("Origin");
  if (!issuerOnly && !origin) return reply({}, 403);
  let body;
  try { body = await request.json(); }
  catch { return reply({ error: "Invalid request." }, 400); }
  try {
    if (issuerOnly) return await issuerAction(operation, body, pilot);
    if (operation === "start") return await start(body, origin, pilot);
    if (operation === "resume") return await resume(body, origin, pilot);
    if (operation === "disconnect") return await disconnect(body, origin, pilot);
    return expired();
  } catch {
    console.error("Storefront student pass request failed", { operation });
    return unavailable();
  }
}

export function loader() {
  return reply({}, 405);
}
