import { unauthenticated } from "../shopify.server.js";

// The student discount Function reads the "verified" cart metafield from this app's own
// reserved namespace. Only a Storefront token owned by this app writes there, so cart
// metafields must use it, never a Headless channel token. The app looks up (or creates)
// its own token through its installed Admin session, so the value never has to be copied.
const cache = new Map();
const title = "StudyPerks student pass";

export async function getAppStorefrontToken(shop) {
  const cached = cache.get(shop);
  if (cached && cached.expires > Date.now()) return cached.token;
  try {
    const { admin } = await unauthenticated.admin(shop);
    const listed = await (await admin.graphql(`#graphql
      query AppStorefrontTokens { shop { storefrontAccessTokens(first: 10) { nodes { accessToken title } } } }`)).json();
    const nodes = listed?.data?.shop?.storefrontAccessTokens?.nodes ?? [];
    let token = (nodes.find((node) => node.title === title) ?? nodes[0])?.accessToken;
    if (!token) {
      const created = await (await admin.graphql(`#graphql
        mutation CreateAppStorefrontToken($input: StorefrontAccessTokenInput!) {
          storefrontAccessTokenCreate(input: $input) { storefrontAccessToken { accessToken } userErrors { message } }
        }`, { variables: { input: { title } } })).json();
      token = created?.data?.storefrontAccessTokenCreate?.storefrontAccessToken?.accessToken;
    }
    if (typeof token !== "string" || !token) {
      console.error(`App storefront token unavailable for ${shop}`);
      return null;
    }
    cache.set(shop, { token, expires: Date.now() + 60 * 60 * 1000 });
    return token;
  } catch (error) {
    console.error(`App storefront token lookup failed for ${shop}:`, String(error?.message ?? error).slice(0, 300));
    return null;
  }
}
