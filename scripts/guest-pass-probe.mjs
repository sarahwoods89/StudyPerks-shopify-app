import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { createStudentPassVerifier } from "../app/lib/studentPass.server.js";

// Deliberately limited to the isolated Shopify Function prototype.
const shop = "sperks-devstore.myshopify.com";
const issuer = process.env.STUDYPERKS_PROBE_ISSUER || "http://127.0.0.1:8080";
const storefrontToken = process.env.STUDYPERKS_PROBE_STOREFRONT_TOKEN;
const variant = process.env.STUDYPERKS_PROBE_VARIANT;
const suppliedLines = process.env.STUDYPERKS_PROBE_CART_LINES;
if (!storefrontToken || (!suppliedLines && !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variant || ""))) {
  throw new Error("Set the development Storefront token and test product variant in the probe environment.");
}
const lines = suppliedLines ? JSON.parse(suppliedLines) : [{ merchandiseId: variant, quantity: 1 }];

const verify = createStudentPassVerifier(issuer);
const suppliedNonce = process.env.STUDYPERKS_PROBE_NONCE;
const nonce = suppliedNonce || randomBytes(32).toString("base64url");
if (!suppliedNonce) console.log(JSON.stringify({ issuer, shop, nonce }));
// Read only piped input so the signed pass is never echoed or stored in shell history.
if (process.stdin.isTTY) throw new Error("Pipe the signed pass to standard input.");
const input = createInterface({ input: process.stdin, terminal: false });
const pass = await new Promise((resolve) => {
  input.once("line", (line) => { resolve(line.trim()); input.close(); });
  input.once("close", () => resolve(null));
});
if (!await verify(pass, { shop, nonce })) throw new Error("Pass rejected. No Shopify carts were created.");

const mutation = `mutation GuestProbe($input: CartInput!) {
  cartCreate(input: $input) {
    cart {
      checkoutUrl
      cost { totalAmount { amount currencyCode } }
      discountApplications { __typename }
    }
    userErrors { message }
  }
}`;

async function createGuestCart(authorized) {
  const cart = { lines };
  if (authorized) {
    cart.metafields = [{ key: "studyperks_guest_probe", type: "single_line_text_field", value: "approved" }];
  }
  const response = await fetch(`https://${shop}/api/2026-07/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Storefront-Access-Token": storefrontToken,
    },
    body: JSON.stringify({ query: mutation, variables: { input: cart } }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  const created = result.data?.cartCreate;
  if (!response.ok || result.errors?.length || created?.userErrors?.length || !created?.cart) {
    throw new Error(`Shopify did not create the ${authorized ? "authorized" : "control"} test cart.`);
  }
  return created.cart;
}

const authorized = await createGuestCart(true);
const control = await createGuestCart(false);
console.log(JSON.stringify({ authorized, control }, null, 2));
if (!authorized.discountApplications.some(({ __typename }) => __typename === "CartAutomaticDiscountApplication")
  || control.discountApplications.length || authorized.cost.totalAmount.currencyCode !== control.cost.totalAmount.currencyCode
  || Number(authorized.cost.totalAmount.amount) >= Number(control.cost.totalAmount.amount)) {
  throw new Error("The authorized and control carts did not show the expected discount difference.");
}
