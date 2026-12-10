import db from "../db.server.js";
import { getOrderCartHash } from "./studentPassCart.server.js";

export const WOO_SHOP = "the-woo-5021.myshopify.com";

export function isLivePassPurchase(order) {
  return order.discountApplications.nodes.some(
    ({ title }) => title === "StudyPerks student pass" || title === "StudyPerks student discount",
  );
}

export async function getWooOrderDetails(admin) {
  const response = await admin.graphql(`{
    orders(first: 50, sortKey: CREATED_AT, reverse: true) {
      nodes {
        legacyResourceId name cartToken createdAt test displayFinancialStatus
        cancelledAt netPaymentSet { shopMoney { amount currencyCode } }
        discountApplications(first: 25) {
          nodes { ... on AutomaticDiscountApplication { title } }
        }
      }
    }
  }`, { apiVersion: "2026-07" });
  const result = await response.json();
  if (!response.ok || result.errors?.length || !result.data?.orders) {
    throw new Error("Unable to read Woo orders");
  }
  const orders = result.data.orders.nodes;
  const livePassOrders = orders.filter(isLivePassPurchase);
  const hashes = [...new Set(livePassOrders.map((order) => getOrderCartHash(order.cartToken)).filter(Boolean))];
  const flows = hashes.length ? await db.studentPassFlow.findMany({
    where: { shop: WOO_SHOP, orderCartHash: { in: hashes }, subject: { not: null }, code: { startsWith: "SP-REF-" } },
    select: { orderCartHash: true, code: true, expiresAt: true },
    orderBy: { expiresAt: "desc" },
  }) : [];
  const connectorCarts = hashes.length ? await db.agentStudentCart.findMany({
    where: { shop: WOO_SHOP, orderCartHash: { in: hashes }, status: "ready" },
    select: { orderCartHash: true, purchaseReference: true, approvedAt: true, expiresAt: true, revokedAt: true },
  }) : [];
  return orders.map((order) => {
    const livePass = livePassOrders.includes(order);
    const hash = getOrderCartHash(order.cartToken);
    const createdAt = new Date(order.createdAt);
    const connectorCart = livePass && connectorCarts.find((cart) => cart.orderCartHash === hash
      && cart.approvedAt && cart.approvedAt <= createdAt && createdAt < cart.expiresAt
      && (!cart.revokedAt || createdAt < cart.revokedAt));
    const reference = livePass && flows.find((flow) => (
      flow.orderCartHash === hash
      && flow.expiresAt.getTime() - 10 * 60 * 1000 <= +createdAt
    ))?.code;
    return {
      orderId: String(order.legacyResourceId), name: order.name, createdAt: order.createdAt,
      orderTotal: Number(order.netPaymentSet.shopMoney.amount),
      test: order.test, paymentStatus: order.displayFinancialStatus, cancelled: Boolean(order.cancelledAt),
      livePass, purchaseReference: connectorCart?.purchaseReference || reference || null,
    };
  });
}
