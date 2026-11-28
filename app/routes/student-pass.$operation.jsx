import { json } from "@remix-run/node";
import db from "../db.server.js";
import { claimPooledPassCode } from "../lib/discountCodes.server.js";
import {
  getStudentPassPilot, isPassFlowValue, isPassIssuerRequest, makePassFlow,
  newPassFlowValue, passFlowDigest, STUDENT_PASS_DEV_SHOP, validatePassReturnUrl,
} from "../lib/studentPassFlow.server.js";

const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const shop = STUDENT_PASS_DEV_SHOP;
const reply = (body, status = 200) => json(body, { status, headers });
const unavailable = () => reply({ error: "Student pass verification is unavailable right now." }, 503);
const expired = () => reply({ error: "This verification link has expired. Start again from the badge." }, 404);

async function start(body, origin, issuer) {
  if (body?.shop !== shop || !isPassFlowValue(body.binding)) return expired();
  if (!await db.discountConfig.findUnique({ where: { shop }, select: { shop: true } })) return expired();
  const allowed = new Set([`https://${shop}`]);
  const returnUrl = validatePassReturnUrl(body.returnUrl, origin, allowed);
  if (!returnUrl) return reply({ error: "This storefront is not registered for the pilot." }, 403);
  const flow = makePassFlow({ shop, origin, returnUrl, binding: body.binding });
  await db.studentPassFlow.create({ data: flow });
  const url = new URL("/get-verified", issuer);
  url.searchParams.set("flowId", flow.id);
  return reply({ url: url.href, expiresAt: flow.expiresAt }, 201);
}

async function issuerAction(operation, body, pilot) {
  if (!isPassFlowValue(body?.flowId)) return expired();
  const flow = await db.studentPassFlow.findUnique({ where: { id: body.flowId } });
  if (!flow || flow.shop !== shop || flow.expiresAt <= new Date() || flow.reference) return expired();
  // The issuer returns to this app first. Only the app can resolve the
  // original storefront page recorded at flow creation.
  const context = {
    flowId: flow.id,
    approvedOrigin: pilot.apiOrigin,
    returnUrl: new URL("/", pilot.apiOrigin).href,
  };
  if (operation === "resolve") {
    return reply({
      ...context, mode: "redirect", audience: flow.shop, nonce: flow.nonce, expiresAt: flow.expiresAt,
    });
  }

  const verified = await pilot.verifyPass(body.pass, { shop: flow.shop, nonce: flow.nonce });
  if (!verified) return reply({ error: "Student pass could not be verified." }, 403);
  const reference = newPassFlowValue();
  const updated = await db.studentPassFlow.updateMany({
    where: { id: flow.id, reference: null, expiresAt: { gt: new Date() } },
    data: { reference, subject: verified.subject },
  });
  return updated.count ? reply({ ...context, flowReference: reference }) : expired();
}

async function resume(body, origin) {
  if (!isPassFlowValue(body?.reference) || !isPassFlowValue(body.binding)) return expired();
  const bindingHash = passFlowDigest(body.binding);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await db.$transaction(async (tx) => {
        const flow = await tx.studentPassFlow.findFirst({
          where: { reference: body.reference, shop, origin, bindingHash, expiresAt: { gt: new Date() } },
        });
        if (!flow?.subject) return null;
        if (flow.code) return { code: flow.code };
        const identityHash = passFlowDigest(`studyperks-pass:${flow.subject}`);
        const code = await claimPooledPassCode(tx, shop, identityHash);
        if (!code) return { code: null };
        await tx.studentPassFlow.update({ where: { id: flow.id }, data: { code } });
        return { code };
      }, { isolationLevel: "Serializable" });
      if (!result) return expired();
      return result.code ? reply(result) : unavailable();
    } catch (error) {
      if (error?.code !== "P2034" && error?.code !== "P2002") throw error;
    }
  }
  return unavailable();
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
    if (operation === "start") return await start(body, origin, pilot.issuer);
    if (operation === "resume") return await resume(body, origin);
    return expired();
  } catch {
    console.error("Storefront student pass request failed", { operation });
    return unavailable();
  }
}

export function loader() {
  return reply({}, 405);
}
