const cartTokenFormat = /^[A-Za-z0-9_=-]{8,256}\?key=[A-Za-z0-9_-]{8,128}$/;
const metafieldKey = "studyperks_verified_pilot";

export function getStorefrontCartId(token) {
  if (typeof token !== "string" || !cartTokenFormat.test(token)) return null;
  return `gid://shopify/Cart/${token}`;
}

async function storefrontMutation(shop, storefrontToken, query, variables) {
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
  return response.ok && !result.errors?.length ? result.data : null;
}

export async function authorizeStudentCart({ shop, cartId, storefrontToken }) {
  const data = await storefrontMutation(shop, storefrontToken,
      `mutation ApproveStudentCart($fields: [CartMetafieldsSetInput!]!) {
        cartMetafieldsSet(metafields: $fields) {
          metafields { namespace key value }
          userErrors { code }
        }
      }`,
      { fields: [{
        ownerId: cartId, key: metafieldKey, type: "single_line_text_field", value: "verified",
      }] });
  const updated = data?.cartMetafieldsSet;
  return !updated?.userErrors?.length
    && updated?.metafields?.some((field) => (
      /^app--\d+$/.test(field.namespace) && field.key === metafieldKey && field.value === "verified"
    )) === true;
}

export async function removeStudentCartAuthorization({ shop, cartId, storefrontToken }) {
  const data = await storefrontMutation(shop, storefrontToken,
    `mutation ClearStudentCart($input: CartMetafieldDeleteInput!) {
      cartMetafieldDelete(input: $input) { deletedId userErrors { code } }
    }`, { input: { ownerId: cartId, key: metafieldKey } });
  const removed = data?.cartMetafieldDelete;
  return Boolean(removed && removed.userErrors.length === 0);
}
