import { authenticate } from "../shopify.server";
import { reconcileCommissionEvent } from "../lib/commissionOrder.server.js";

export async function action({ request }) {
  const { shop, topic, payload } = await authenticate.webhook(request);
  if (["ORDERS_CANCELLED", "REFUNDS_CREATE", "ORDER_TRANSACTIONS_CREATE"].includes(topic)) {
    await reconcileCommissionEvent(shop, topic, payload);
  }
  return new Response();
}
