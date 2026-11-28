import { redirect } from "@remix-run/node";
import db from "../../db.server.js";
import { getStudentPassPilot, isPassFlowValue, STUDENT_PASS_DEV_SHOP } from "../../lib/studentPassFlow.server.js";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const reference = url.searchParams.get("studyperks_flow");
  if (reference && getStudentPassPilot()) {
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    if (!isPassFlowValue(reference)) return new Response(null, { status: 404, headers });
    const flow = await db.studentPassFlow.findFirst({
      where: { reference, shop: STUDENT_PASS_DEV_SHOP, expiresAt: { gt: new Date() } },
      select: { returnUrl: true, origin: true },
    });
    if (!flow) return new Response(null, { status: 404, headers });
    const storefront = new URL(flow.returnUrl);
    if (storefront.protocol !== "https:" || storefront.origin !== flow.origin) {
      return new Response(null, { status: 404, headers });
    }
    storefront.searchParams.set("studyperks_flow", reference);
    return redirect(storefront.href, { status: 303, headers });
  }
  const params = url.searchParams.toString();
  return redirect(`/app${params ? `?${params}` : ""}`);
};
