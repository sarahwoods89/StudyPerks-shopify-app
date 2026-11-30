import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createStudentPassVerifier } from "./studentPass.server.js";

export const STUDENT_PASS_DEV_SHOP = "sperks-devstore.myshopify.com";
const opaqueValue = /^[A-Za-z0-9_-]{43}$/;
const flowLifetime = 10 * 60 * 1000;
const shopDomain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
let cachedIssuer;
let verifyPass;

export function getStudentPassPilot() {
  if (process.env.STUDYPERKS_STOREFRONT_PASS_PILOT !== "true") return null;
  const issuer = process.env.STUDYPERKS_STOREFRONT_PASS_ISSUER;
  const secret = process.env.STUDYPERKS_STOREFRONT_PASS_SECRET;
  if (!issuer || !secret || Buffer.byteLength(secret) < 32) return null;
  let origin, apiOrigin;
  try {
    origin = new URL(issuer);
    apiOrigin = new URL(process.env.SHOPIFY_APP_URL);
  }
  catch { return null; }
  if (origin.protocol !== "https:" || origin.origin !== issuer) return null;
  if (apiOrigin.protocol !== "https:" || apiOrigin.origin !== process.env.SHOPIFY_APP_URL) return null;
  if (issuer !== cachedIssuer) {
    verifyPass = createStudentPassVerifier(issuer);
    cachedIssuer = issuer;
  }
  const shops = (process.env.STUDYPERKS_STOREFRONT_PASS_SHOPS ?? STUDENT_PASS_DEV_SHOP)
    .split(",").map((shop) => shop.trim()).filter((shop) => shopDomain.test(shop));
  let tokens;
  try { tokens = JSON.parse(process.env.STUDYPERKS_STOREFRONT_PASS_CART_TOKENS || "{}"); }
  catch { return null; }
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return null;
  const storefrontTokens = new Map(shops.flatMap((shop) => {
    const token = tokens[shop] ?? (shop === STUDENT_PASS_DEV_SHOP
      ? process.env.STUDYPERKS_STOREFRONT_PASS_CART_TOKEN : undefined);
    return typeof token === "string" && token.trim() ? [[shop, token]] : [];
  }));
  if (!storefrontTokens.size) return null;
  return { issuer, secret, storefrontTokens, verifyPass, apiOrigin: apiOrigin.origin };
}

export function isPassFlowValue(value) {
  return typeof value === "string" && opaqueValue.test(value);
}

export function newPassFlowValue() {
  return randomBytes(32).toString("base64url");
}

export function passFlowDigest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function isPassIssuerRequest(authorization, secret) {
  const provided = Buffer.from(authorization || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function validatePassReturnUrl(value, origin, allowedOrigins) {
  if (typeof value !== "string" || value.length > 2048 || !origin || !allowedOrigins.has(origin)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) return null;
    url.searchParams.delete("studyperks_flow");
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function makePassFlow({ shop, origin, returnUrl, binding }) {
  return {
    id: newPassFlowValue(),
    nonce: newPassFlowValue(),
    shop,
    origin,
    returnUrl,
    bindingHash: passFlowDigest(binding),
    expiresAt: new Date(Date.now() + flowLifetime),
  };
}
