# Dev-store connector checkout

This pilot lives in the Shopify app repository. It targets only `sperks-devstore.myshopify.com` and uses the temporary automatic discount function from the Shopify development preview. The issuer supplies its existing email/passkey page, signed passes, and public key set. The connector never receives a student pass or a raw Shopify checkout URL.

Use a reachable HTTPS origin for both the checkout service and issuer for a Railway or phone test. The localhost setup is for desktop development. The pilot keeps flow state in memory and must run as a single process. Restarting it expires outstanding links.

## Connector API

Send both requests as JSON over HTTPS with `Authorization: Bearer <connector key>`. The checkout service reads this key from `STUDYPERKS_PROBE_CONNECTOR_KEY`. Use a random secret of at least 32 bytes, separate from the issuer back-channel key. Keep both keys server-side. The connector should store the handoff ID privately and associate it with the initiating chat cart.

### Start verification

`POST /connector/start`

```json
{
  "shop": "sperks-devstore.myshopify.com",
  "lines": [{"variantId": "45980006613157", "quantity": 1}]
}
```

HTTP 201

```json
{
  "handoffId": "<opaque value>",
  "verificationUrl": "https://<checkout-host>/?handoff=<opaque value>",
  "expiresAt": "<ISO-8601 timestamp>"
}
```

Open only the verification URL for the shopper. The site binds the handoff to that browser when the shopper starts sign-in. StudyPerks issues a pass for the shop and challenge, then the checkout service verifies it and asks Shopify to build the discounted and control carts. The handoff lasts ten minutes. Start a new handoff for an expired or failed attempt.

### Check status

`POST /connector/status`

```json
{"handoffId":"<opaque value>"}
```

HTTP 200 while pending

```json
{"status":"pending"}
```

HTTP 200 when verified and priced

```json
{
  "status": "verified",
  "discountApplied": true,
  "total": {"amount": "854.96", "currencyCode": "USD"},
  "checkoutUrl": "https://<checkout-host>/checkout?handoff=<opaque value>"
}
```

Show the actual Shopify total and use `checkoutUrl` for **Checkout at the brand**. The link redirects only in the browser that completed verification. If the chat host opens a different browser profile, restart verification from that profile. HTTP 200 with `status: "failed"` means Shopify could not confirm the discount. HTTP 404 with `status: "expired"` means a new attempt is required. Invalid or missing connector credentials return 401.

## Service configuration

- `STUDYPERKS_PROBE_ORIGIN` is the checkout service's HTTPS origin. The local default is `http://localhost:8787`.
- `STUDYPERKS_PROBE_ISSUER` is the issuer origin. The issuer must expose `/get-verified`, its pass and auth routes, and `/.well-known/jwks.json`.
- Set `STUDYPERKS_SHOPIFY_FLOW_API_URL` on the issuer to the checkout origin and give both services the same `STUDYPERKS_SHOPIFY_FLOW_SECRET`. This key is used only for the issuer's `POST /resolve` and `POST /complete`.
- Set `STUDYPERKS_PROBE_STOREFRONT_TOKEN` to the dev shop's Storefront API token and `STUDYPERKS_PROBE_VARIANT` to a dev product variant GID for the standalone browser probe. Connector requests supply their own lines.
- Start `node scripts/guest-pass-browser.mjs` locally. For a hosted pilot, create a separate service from this branch with `Dockerfile.dev-checkout`, a single replica, and `/health` as the health check. Set `STUDYPERKS_PROBE_ORIGIN` to the service's HTTPS origin and `STUDYPERKS_PROBE_ISSUER` to the separate HTTPS test issuer. The container binds to the hosting platform's `PORT` and rejects a loopback HTTP issuer when listening externally. This prototype is separate from the production Shopify app.
