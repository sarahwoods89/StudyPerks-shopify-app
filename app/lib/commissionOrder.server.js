import db from "../db.server.js";
import { getValidAccessToken } from "./tokenRefresh.server.js";
import { getOrderCartHash } from "./studentPassCart.server.js";
import { findStudyPerksCode } from "./affiliateOrder.server.js";
import { isLivePassPurchase } from "./wooLivePassAnalytics.server.js";

const emptyAmounts = { baseMinor: 0n, commissionMinor: 0n };
const paidStates = new Set(["PAID", "PARTIALLY_REFUNDED"]);

function minorUnits(money, currency) {
  if (!money || money.currencyCode !== currency || !/^-?\d+(?:\.\d+)?$/.test(money.amount)) {
    throw new Error("Missing or inconsistent order money");
  }
  const places = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  const [whole, fraction = ""] = money.amount.replace(/^-/, "").split(".");
  if (/[1-9]/.test(fraction.slice(places))) throw new Error("Unsupported money precision");
  const minor = BigInt(whole + fraction.slice(0, places).padEnd(places, "0"));
  return money.amount.startsWith("-") ? -minor : minor;
}

export function calculateCommission(order) {
  const payment = order.netPaymentSet.shopMoney;
  const currencyCode = payment.currencyCode;
  const net = minorUnits(payment, currencyCode);
  const outcome = (status) => ({ status, currencyCode, ...emptyAmounts });
  if (order.test) return outcome("test_excluded");
  if (order.displayFinancialStatus === "REFUNDED" && net <= 0n) return outcome("refunded");
  const refunds = order.transactions.filter(({ kind }) => kind === "REFUND");
  if (refunds.some(({ status }) => ["PENDING", "AWAITING_RESPONSE"].includes(status))) return outcome("refund_pending");
  if (order.cancelledAt) return outcome(net > 0n ? "cancellation_review" : "cancelled");
  if (!paidStates.has(order.displayFinancialStatus) || net <= 0n) return outcome("unpaid");
  if (refunds.some(({ status }) => status !== "SUCCESS")) return outcome("refund_review");
  if (minorUnits(order.currentTotalTaxSet.shopMoney, currencyCode) !== 0n) return outcome("tax_review");
  const shipping = minorUnits(order.currentShippingPriceSet.shopMoney, currencyCode);
  const subtotal = minorUnits(order.currentSubtotalPriceSet.shopMoney, currencyCode);
  if (shipping < 0n || subtotal < 0n || net < shipping) return outcome("amount_review");
  const remaining = net - shipping;
  const baseMinor = remaining < subtotal ? remaining : subtotal;
  return { status: "accrued", currencyCode, baseMinor, commissionMinor: (baseMinor * 5n + 50n) / 100n };
}

function orderIdFromEvent(topic, payload) {
  const related = ["REFUNDS_CREATE", "ORDER_TRANSACTIONS_CREATE"].includes(topic);
  const value = related ? payload?.order_id : payload?.admin_graphql_api_id ?? payload?.id;
  const id = /^(?:gid:\/\/shopify\/Order\/)?(\d{1,20})$/.exec(String(value ?? ""))?.[1];
  return id ? `gid://shopify/Order/${id}` : null;
}

async function loadOrder(shop, id) {
  const token = await getValidAccessToken(shop);
  if (!token) throw new Error("Shop session unavailable");
  const response = await fetch(`https://${shop}/admin/api/2026-07/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    signal: AbortSignal.timeout(10000), redirect: "error",
    body: JSON.stringify({
      query: `query CommissionOrder($id: ID!) {
        order(id: $id) {
          id createdAt updatedAt test cancelledAt displayFinancialStatus cartToken
          netPaymentSet { shopMoney { amount currencyCode } }
          currentShippingPriceSet { shopMoney { amount currencyCode } }
          currentSubtotalPriceSet { shopMoney { amount currencyCode } }
          currentTotalTaxSet { shopMoney { amount currencyCode } }
          transactions(first: 100) { kind status }
          discountApplications(first: 50) { nodes {
            ... on AutomaticDiscountApplication { title }
            ... on DiscountCodeApplication { code }
          } }
        }
      }`,
      variables: { id },
    }),
  });
  const data = await response.json();
  if (!response.ok || data.errors?.length || !data.data?.order) throw new Error("Shopify order unavailable");
  return data.data.order;
}

async function identify(tx, shop, order) {
  const hash = getOrderCartHash(order.cartToken);
  const createdAt = new Date(order.createdAt);
  if (hash && isLivePassPurchase(order)) {
    const agent = await tx.agentStudentCart.findUnique({ where: { shop_orderCartHash: { shop, orderCartHash: hash } } });
    if (agent?.status === "ready" && agent.approvedAt && agent.approvedAt <= createdAt && createdAt < agent.expiresAt
      && (!agent.revokedAt || createdAt < agent.revokedAt)) {
      return { mechanism: "automatic", source: "connector", reference: agent.purchaseReference, cartAttribution: hash };
    }
    const badge = await tx.studentPassFlow.findFirst({
      where: { shop, orderCartHash: hash, subject: { not: null }, code: { startsWith: "SP-REF-" },
        expiresAt: { lte: new Date(createdAt.getTime() + 10 * 60 * 1000) } },
      orderBy: { expiresAt: "desc" },
    });
    if (badge) return { mechanism: "automatic", source: "badge", reference: badge.code, cartAttribution: hash };
  }
  const discount = findStudyPerksCode({ discount_codes: order.discountApplications.nodes });
  if (!discount) return null;
  if (!discount.unique) return { mechanism: "shared_code", source: null, reference: null, cartAttribution: null };
  const issued = await tx.studentDiscountCode.findUnique({ where: { shop_code: { shop, code: discount.code } } });
  if (!issued) return null;
  const numericId = order.id.split("/").at(-1);
  const mappedOrder = issued.redeemedOrderId;
  if (mappedOrder && mappedOrder !== numericId && mappedOrder !== order.id) return null;
  if (!mappedOrder) {
    const claim = await tx.studentDiscountClaim.findFirst({ where: { shop, activeCode: issued.code }, select: { identityHash: true } });
    if (!claim?.identityHash) return null;
  }
  return { mechanism: "single_use_code", source: null, reference: null, cartAttribution: null };
}

async function syncAutomaticBilling(tx, shop, order, proof, amounts) {
  if (proof.mechanism !== "automatic") return;
  const orderId = order.id.split("/").at(-1);
  const where = { shop_orderId: { shop, orderId } };
  const existing = await tx.affiliateTransaction.findUnique({ where });
  if (existing?.invoiceId || (existing && existing.commissionBase === null)) return;
  const agent = proof.source === "connector"
    ? await tx.agentStudentCart.findUnique({ where: { shop_orderCartHash: { shop, orderCartHash: proof.cartAttribution } } })
    : null;
  const places = new Intl.NumberFormat("en", { style: "currency", currency: amounts.currencyCode }).resolvedOptions().maximumFractionDigits;
  const commissionBase = Number(amounts.baseMinor) / 10 ** places;
  const values = {
    orderTotal: Number(order.netPaymentSet.shopMoney.amount),
    commissionBase,
    commissionDue: Number(amounts.commissionMinor) / 10 ** places,
    billingExcluded: amounts.status !== "accrued"
      || (proof.source === "connector" && agent?.billingTest !== false)
      || process.env.STUDYPERKS_AUTOMATIC_BILLING_SHOP !== shop,
    currencyCode: amounts.currencyCode,
  };
  await tx.affiliateTransaction.upsert({
    where, update: values,
    create: { shop, orderId, discountCode: "StudyPerks student pass", ...values },
  });
}

export async function reconcileCommissionEvent(shop, topic, payload) {
  const start = Date.parse(process.env.STUDYPERKS_COMMISSION_PREVIEW_FROM ?? "");
  if (process.env.STUDYPERKS_COMMISSION_PREVIEW_SHOP !== shop || !Number.isFinite(start)) return;
  const orderId = orderIdFromEvent(topic, payload);
  if (!orderId) return;
  const observedAt = new Date();
  const order = await loadOrder(shop, orderId);
  if (order.test || Date.parse(order.createdAt) < start) return;
  const shopifyUpdatedAt = new Date(order.updatedAt);
  const amounts = calculateCommission(order);
  await db.$transaction(async (tx) => {
    // Serialize writes per shop so concurrent deliveries cannot claim one cart twice.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${shop}), 715423)`;
    const where = { shop_orderId: { shop, orderId } };
    const existing = await tx.commissionOrder.findUnique({ where });
    if (existing && (existing.shopifyUpdatedAt > shopifyUpdatedAt
      || (+existing.shopifyUpdatedAt === +shopifyUpdatedAt && existing.observedAt >= observedAt))) return;
    if (existing) {
      await tx.commissionOrder.update({ where, data: { ...amounts, observedAt, shopifyUpdatedAt } });
      await syncAutomaticBilling(tx, shop, order, existing, amounts);
      return;
    }
    const proof = await identify(tx, shop, order);
    if (!proof) return;
    if (proof.cartAttribution && await tx.commissionOrder.findUnique({
      where: { shop_cartAttribution: { shop, cartAttribution: proof.cartAttribution } },
    })) return;
    await tx.commissionOrder.create({ data: { shop, orderId, ...proof, ...amounts, observedAt, shopifyUpdatedAt } });
    await syncAutomaticBilling(tx, shop, order, proof, amounts);
  });
}
