import { getValidAccessToken } from "./tokenRefresh.server.js";

export async function syncStudentPassPercentage(config, offer) {
  const discountId = config.studentPassDiscountId;
  if (!discountId) return;
  if (!/^gid:\/\/shopify\/DiscountAutomaticNode\/\d+$/.test(discountId)) {
    throw new Error("Invalid automatic student discount ID");
  }

  const { active, discountType, discountValue, appliesTo } = offer;
  const percentage = active && discountType === "percentage" && appliesTo === "all"
    && Number.isFinite(discountValue) && discountValue > 0 && discountValue <= 100
    ? discountValue : 0;
  const token = await getValidAccessToken(config.shop);
  if (!token) throw new Error("Missing installed Shopify session for student discount sync");
  const response = await fetch(`https://${config.shop}/admin/api/2026-01/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    body: JSON.stringify({
      query: `#graphql
        mutation SyncStudentPassPercentage($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) {
            metafields { key value }
            userErrors { code }
          }
        }`,
      variables: { metafields: [{
        ownerId: discountId,
        key: "student_pass_percentage",
        type: "number_decimal",
        value: String(percentage),
      }] },
    }),
  });
  if (!response.ok) throw new Error(`Automatic student discount sync HTTP ${response.status}`);
  const result = await response.json();
  const saved = result.data?.metafieldsSet;
  if (result.errors?.length || saved?.userErrors?.length
    || !saved?.metafields?.some(({ key, value }) => key === "student_pass_percentage"
      && typeof value === "string" && value.trim() && Number(value) === percentage)) {
    throw new Error("Shopify did not confirm the automatic student discount percentage");
  }
}
