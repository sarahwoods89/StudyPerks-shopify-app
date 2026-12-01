import { redirect } from "@remix-run/node";
import db from "../../db.server.js";
import { getStudentPassPilot, isPassFlowValue } from "../../lib/studentPassFlow.server.js";

export const loader = async ({ request }) => {
  const url = new URL(request.url);
  const reference = url.searchParams.get("studyperks_flow");
  const pilot = reference && getStudentPassPilot();
  if (pilot) {
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    if (!isPassFlowValue(reference)) return new Response(null, { status: 404, headers });
    const flow = await db.studentPassFlow.findFirst({
      where: { reference, expiresAt: { gt: new Date() } },
      select: { shop: true, returnUrl: true, origin: true, popup: true },
    });
    if (!flow || !pilot.storefrontTokens.has(flow.shop)) return new Response(null, { status: 404, headers });
    const storefront = new URL(flow.returnUrl);
    if (storefront.protocol !== "https:" || storefront.origin !== flow.origin) {
      return new Response(null, { status: 404, headers });
    }
    storefront.searchParams.set("studyperks_flow", reference);
    if (flow.popup) {
      const destination = JSON.stringify(storefront.href).replace(/</g, "\\u003c");
      return new Response(`<!doctype html><meta charset="utf-8"><title>Return to checkout</title>
        <p>Returning to the store…</p><script>
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage({type:"studyperks_student_verified",reference:${JSON.stringify(reference)}},${JSON.stringify(flow.origin)});
            window.close();
          } else {
            window.location.replace(${destination});
          }
        </script>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
    }
    return redirect(storefront.href, { status: 303, headers });
  }
  const params = url.searchParams.toString();
  return redirect(`/app${params ? `?${params}` : ""}`);
};
