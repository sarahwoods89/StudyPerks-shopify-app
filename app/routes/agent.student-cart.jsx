import { createAgentStudentCart } from "../lib/agentStudentCart.server.js";

export async function action({ request }) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  try {
    return await createAgentStudentCart(request);
  } catch {
    return Response.json({ error: "discount_not_confirmed" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
