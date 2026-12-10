import { authenticate } from "../shopify.server";
import { recordAffiliateOrder } from "../lib/affiliateOrder.server";
import { reconcileCommissionEvent } from "../lib/commissionOrder.server.js";

export const action = async ({ request }) => {
  const { shop, payload, topic } = await authenticate.webhook(request);
  await recordAffiliateOrder(shop, payload, { requirePaid: true });
  await reconcileCommissionEvent(shop, topic, payload);
  return new Response();
};
