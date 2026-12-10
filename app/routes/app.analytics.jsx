import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import {
  Page,
  Card,
  Text,
  BlockStack,
  InlineGrid,
  DataTable,
  Badge,
  Banner,
  Link,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getWooOrderDetails, WOO_SHOP } from "../lib/wooLivePassAnalytics.server.js";

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  const tracked = await db.affiliateTransaction.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const isWoo = shop === WOO_SHOP;
  let transactions = tracked.map(({ orderId, orderTotal, createdAt }) => ({ orderId, orderTotal, createdAt }));
  let livePassUnavailable = false;
  if (isWoo) {
    try {
      const orders = await getWooOrderDetails(admin);
      const byId = new Map(orders.map((order) => [order.orderId, order]));
      const rows = new Map(transactions.map((entry) => {
        const orderId = entry.orderId.split("/").at(-1);
        return [orderId, byId.get(orderId) ?? entry];
      }));
      for (const order of orders) {
        if (order.livePass && ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(order.paymentStatus)) {
          rows.set(order.orderId, order);
        }
      }
      transactions = [...rows.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    } catch (error) {
      console.error("Could not load Woo Live Pass analytics", { error: error.name });
      livePassUnavailable = true;
    }
  }
  const counted = transactions.filter((order) => !order.test && !order.cancelled
    && (!order.paymentStatus || ["PAID", "PARTIALLY_REFUNDED"].includes(order.paymentStatus)));
  const totalOrders = counted.length;
  const totalRevenue = counted.reduce((sum, t) => sum + t.orderTotal, 0);

  let currency = "USD";
  try {
    const currencyRes = await admin.graphql(`{ shop { currencyCode } }`);
    const currencyData = await currencyRes.json();
    currency = currencyData?.data?.shop?.currencyCode ?? "USD";
  } catch (_) {
    // fall back to USD if GraphQL fails
  }

  return json({ transactions, totalOrders, totalRevenue, currency, shop, isWoo, livePassUnavailable });
};

export default function Analytics() {
  const { transactions, totalOrders, totalRevenue, currency, shop, isWoo, livePassUnavailable } = useLoaderData();

  const fmt = (amount) => new Intl.NumberFormat("en", { style: "currency", currency }).format(amount);

  const rows = transactions.map((t) => [
    isWoo && /^\d+$/.test(t.orderId.split("/").at(-1)) ? (
      <Link url={`https://${shop}/admin/orders/${t.orderId.split("/").at(-1)}`} target="_top">
        {t.name ?? t.orderId}
      </Link>
    ) : t.orderId,
    fmt(t.orderTotal),
    new Date(t.createdAt).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }),
    <Badge tone={t.test || t.paymentStatus === "REFUNDED" ? "info" : "success"}>
      {t.test ? "Test order" : t.paymentStatus === "REFUNDED" ? "Refunded" : "Verified student"}
    </Badge>,
    ...(isWoo ? [t.purchaseReference ?? "—"] : []),
  ]);

  return (
    <Page>
      <TitleBar title="Student Analytics" />
      <BlockStack gap="500">
        {livePassUnavailable && <Banner tone="warning">Live Pass order details are temporarily unavailable.</Banner>}

        <InlineGrid columns={2} gap="400">
          <Card>
            <BlockStack gap="200">
              <Text variant="headingMd" as="h2">Student Orders</Text>
              <Text variant="heading2xl" as="p">{totalOrders}</Text>
              <Text as="p"  variant="bodySm">
                {isWoo ? "Recent paid StudyPerks orders, excluding test and fully refunded orders" : "Orders placed using StudyPerks discount codes"}
              </Text>
            </BlockStack>
          </Card>
          <Card>
            <BlockStack gap="200">
              <Text variant="headingMd" as="h2">Total Revenue</Text>
              <Text variant="heading2xl" as="p">{fmt(totalRevenue)}</Text>
              <Text as="p"  variant="bodySm">
                Driven by verified student purchases
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        {isWoo ? <Card>
          <Text as="p">Open an order number to view the purchase in Shopify. Live Pass references are for tracking.</Text>
        </Card> : <Card>
          <BlockStack gap="300">
            <Text variant="headingMd" as="h2">Track student purchases in Shopify</Text>
            <Text as="p" variant="bodyMd">
              Every successful student verification generates a unique, one-time discount
              code starting with <strong>SP-</strong>. Each code can be used for one purchase.
            </Text>
            <Text as="p" variant="bodyMd">
              Use the <strong>SP-</strong> prefix to identify StudyPerks discount codes in
              your Shopify orders and discount reports, so you can track student purchases
              in your own store analytics alongside this dashboard.
            </Text>
          </BlockStack>
        </Card>}

        <Card>
          <BlockStack gap="300">
            <Text variant="headingMd" as="h2">Recent Student Orders</Text>
            {rows.length === 0 ? (
              <Text as="p" >
                No student orders yet.
              </Text>
            ) : (
              <DataTable
                columnContentTypes={isWoo ? ["text", "numeric", "text", "text", "text"] : ["text", "numeric", "text", "text"]}
                headings={isWoo ? ["Order", "Net payment", "Date", "Status", "StudyPerks reference"] : ["Order ID", "Total", "Date", "Status"]}
                rows={rows}
              />
            )}
          </BlockStack>
        </Card>

      </BlockStack>
    </Page>
  );
}
