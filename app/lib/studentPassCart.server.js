import { createHash } from "node:crypto";

const cartTokenFormat = /^[A-Za-z0-9_=-]{8,256}\?key=[A-Za-z0-9_-]{8,128}$/;
const metafieldKey = "studyperks_verified_pilot";
const purchaseReferenceKey = "studyperks_purchase_reference";

export function getStorefrontCartId(token) {
  if (typeof token !== "string" || !cartTokenFormat.test(token)) return null;
  return `gid://shopify/Cart/${token}`;
}

export function getOrderCartHash(token) {
  const cartToken = typeof token === "string" && token.split("?key=")[0];
  if (!cartToken || !/^[A-Za-z0-9_=-]{8,256}$/.test(cartToken)) return null;
  return createHash("sha256").update(cartToken).digest("hex");
}

export async function storefrontCartRequest(shop, storefrontToken, query, variables) {
  const response = await fetch(`https://${shop}/api/2026-07/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Storefront-Access-Token": storefrontToken,
    },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ query, variables }),
  });
  const result = await response.json();
  if (!response.ok || result.errors?.length) {
    // Shopify's own error text only (no token, no cart ID), so failures can be diagnosed.
    console.error(`Storefront request failed for ${shop}: HTTP ${response.status}`,
      (result.errors ?? []).map((e) => `${e.extensions?.code ?? ""} ${e.message ?? ""}`.trim()).join("; ").slice(0, 500));
  }
  return response.ok && !result.errors?.length ? result.data : null;
}

export async function authorizeStudentCart({ shop, cartId, storefrontToken, purchaseReference }) {
  const values = { [metafieldKey]: "verified" };
  if (/^SP-REF-[A-Za-z0-9_-]{43}$/.test(purchaseReference ?? "")) {
    values[purchaseReferenceKey] = purchaseReference;
  }
  const fields = Object.entries(values).map(([key, value]) => ({
    ownerId: cartId, key, type: "single_line_text_field", value,
  }));
  const data = await storefrontCartRequest(shop, storefrontToken,
      `mutation ApproveStudentCart($fields: [CartMetafieldsSetInput!]!) {
        cartMetafieldsSet(metafields: $fields) {
          metafields { namespace key value }
          userErrors { code }
        }
      }`,
      { fields });
  const updated = data?.cartMetafieldsSet;
  return !updated?.userErrors?.length
    && fields.every(({ key, value }) => updated?.metafields?.some((field) => (
      /^app--\d+$/.test(field.namespace) && field.key === key && field.value === value
    )) === true);
}

export async function removeStudentCartAuthorization({ shop, cartId, storefrontToken }) {
  const inputs = {
    input: { ownerId: cartId, key: metafieldKey },
    reference: { ownerId: cartId, key: purchaseReferenceKey },
  };
  const data = await storefrontCartRequest(shop, storefrontToken,
    `mutation ClearStudentCart($input: CartMetafieldDeleteInput!, $reference: CartMetafieldDeleteInput!) {
      cartMetafieldDelete(input: $input) { deletedId userErrors { code } }
      reference: cartMetafieldDelete(input: $reference) { userErrors { code } }
    }`, inputs);
  const removed = data?.cartMetafieldDelete;
  return removed?.userErrors?.length === 0 && data?.reference?.userErrors?.length === 0;
}
