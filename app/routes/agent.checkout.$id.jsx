import { redirectAgentCheckout } from "../lib/agentStudentCart.server.js";

export async function loader({ params }) {
  try {
    return await redirectAgentCheckout(params.id);
  } catch {
    return new Response("Checkout is temporarily unavailable. Go back to your chat and try again.", {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}
