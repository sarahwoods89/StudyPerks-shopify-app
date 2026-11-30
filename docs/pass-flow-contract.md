# Shopify student pass flow contract

Status: Proposed for review. This contract and rollout plan require implementation in both apps. The live issuer remains read-only during planning.

## Dev-store badge pilot

The badge pilot is limited to `sperks-devstore.myshopify.com`. Apply the `StudentPassFlow` migrations to a dev app database, activate the `student-pass-discount` Function in the dev preview, and set the following on the dev app backend.

- `SHOPIFY_APP_URL` is the dev app's HTTPS origin.
- `STUDYPERKS_STOREFRONT_PASS_PILOT=true` enables the endpoints.
- `STUDYPERKS_STOREFRONT_PASS_ISSUER` is the HTTPS origin of a separate test issuer.
- `STUDYPERKS_STOREFRONT_PASS_SECRET` is the issuer back-channel key. Configure the same value as `STUDYPERKS_SHOPIFY_FLOW_SECRET` on the test issuer, and set its `STUDYPERKS_SHOPIFY_FLOW_API_URL` to the dev app's HTTPS origin.
- `STUDYPERKS_STOREFRONT_PASS_CART_TOKEN` is the app-scoped development Storefront API credential. The backend uses it to write an app-owned metafield to the original cart after pass verification.

In the dev storefront's badge block, set **Student pass pilot API URL** to the dev app's origin. For the hosted development theme preview, add `studyperks_badge_pilot=1` to the product URL if Shopify drops the block setting. Start at the badge, sign in in the branded popup, and verify that the original cart retains its contents and checkout shows an automatic StudyPerks discount. The badge pilot issues no redeemable coupon. The Function uses the app-owned metafield and can recalculate at checkout; the test uses a separate issuer from the connector pilot.

For merchant rollout, set `STUDYPERKS_STOREFRONT_PASS_SHOPS` to the enabled canonical shop domains and store each shop's Storefront API credential in the server-only `STUDYPERKS_STOREFRONT_PASS_CART_TOKENS` JSON map. The original single-token setting is used only for the dev shop. Link each enabled shop's automatic discount to its existing `DiscountConfig` and set the owning app installation's boolean `studyperks.student_pass_enabled` metafield to surface the pass flow in the theme. Merchant Settings remains the source of the rate. The app copies supported active percentages through its existing discount sync.

## Issuer and challenge

- The issuer is `https://www.studyperks.me`. The proposed audience is the installed shop's canonical `*.myshopify.com` domain. The actual storefront origin is validated separately, including registered custom domains.
- The Shopify backend checks that the shop is installed and that the requested return URL uses HTTPS and exactly matches an approved storefront origin for that shop. Reject credentials, malformed URLs and off-origin redirects. Store the validated return URL server-side and use that stored value on return. The callback must land on a storefront page that can resume the badge flow.
- The backend creates a cryptographically random nonce and opaque flow ID, binds them to the shop, approved origin and initiating browser, and records a short expiry. The issuer resolves and validates that context server-to-server. Both navigation modes use the same flow ID and nonce, including a switch from popup to full-page redirect. If the challenge expires, the student can explicitly retry with a new one.
- On `www.studyperks.me`, the student uses a passkey such as Face ID where available or the student email-code flow. The issuer's `POST /api/pass` issues a 10-minute signed pass. Keep `iss`, `vct`, `student: true`, `aud`, `nonce`, `iat` and `exp`, and add a signed pairwise `sub` stable for the same verified student and shop and distinct across shops. It must be opaque and derived by the issuer from the authenticated account and shop. The current pass has no `sub`, and the current verifier returns validity only. Issuing the claim and exposing it to the Shopify server from the verified payload are prerequisites for launch.

## Popup and full-page redirect

1. **Popup.** Open a small window synchronously on the badge click. Navigate it to the issuer with the opaque flow ID. After issuing the pass, the issuer sends it with the flow ID via `postMessage` to the exact validated storefront origin. The badge checks the issuer origin, exact popup window, message type and pending flow before submitting the pass to the Shopify backend.
2. **Full-page redirect.** Use same-tab navigation in detected TikTok, Instagram, and Facebook webviews and when the popup is blocked or cannot complete its handoff. Offer an explicit “Continue in this tab” option because webview detection is imperfect. Before leaving, keep the browser-binding secret in storefront tab session storage. Navigate to the same issuer flow with the same challenge. After sign-in, the issuer delivers the pass to the Shopify backend through an authenticated back channel and redirects the browser to the stored approved storefront URL with only an opaque flow reference. The storefront exchanges that reference and the browser-binding secret with the Shopify backend to finish redemption. Strip the reference from the URL after resuming. If the webview loses session state or cannot complete authentication, show the retry message and offer a fresh start, including opening in the system browser where supported.
3. **Common completion.** Passes, discount codes and browser-binding secrets stay out of handoff URLs and logs. Either mode can complete the same flow. The storefront applies the returned code through Shopify's existing cart path and confirms applicability before showing success.

## Atomic redemption and code lifecycle

- The server calls `verifyPass` with the fixed issuer and the expected audience and nonce from the stored challenge. The verified payload must include the agreed pairwise subject. Persist a shop-scoped key derived from that verified subject. During dual operation, resolve the legacy identity to the same claim key through an authenticated issuer mapping so switching methods preserves the active code. Keep legacy verification available for students without a pass account. Establish the linking and existing-claim migration rules before enabling both methods for the same students.
- In one PostgreSQL transaction, lock or conditionally reserve the unexpired challenge, serialize claims for the same shop and student, reuse the active code or atomically assign one confirmed unused code, and persist the redemption result with the consumed challenge. Enforce uniqueness on the challenge and the shop/student claim. A browser-bound retry returns the committed result while it is valid. A competing request cannot allocate a second code for the challenge or student. Roll back all writes together on failure. Replenishment and Shopify API calls run outside this transaction.
- Every `SP-` code must be enforceably single-use in Shopify. Merchant Settings sets `usageLimit: 1` when creating the discount. Shopify defines that limit per redeem code across customers. The existing update path leaves that setting alone, so audit existing parent discounts and confirm the setting before issuing from each pool. Test two distinct codes on the same discount and verify Shopify rejects a second order using either code. The paid-order webhook updates local claim state.
- **Current expiry:** The pool schema has no per-code expiry, and the merchant settings create path specifies a start date without an end date. A merchant-configured end date on the parent discount can still end all its codes. Live merchant settings were outside this audit.
- **Proposed expiry:** Expire an unused assigned code seven days after issuance. The shared parent end date would affect the entire pool. Queue removal of the individual redeem code in Shopify at expiry, reconcile completion and retry failures. Shopify can still accept the code while deletion is pending. Block replacement until Shopify confirms removal or redemption, and monitor the expiry lag. Keep retired codes out of the available pool. If checkout must enforce an exact seven-day deadline, validate a Shopify-native per-code expiry design before promising that guarantee.

[Shopify discount usage limits](https://shopify.dev/docs/api/admin-graphql/latest/objects/DiscountCodeBasic)

## Friendly failure and pool alerts

- When the issuer is unreachable, the popup closes without completing, verification fails, or redemption cannot finish, show **“Couldn't verify right now, please try again”**. Reset the disabled/loading state, make retry available, and keep the legacy option visible during rollout. Release the pending UI state on timeout in both modes. Record a server-side reason such as issuer timeout, invalid pass, expired challenge, or pool unavailable, with a request correlation ID. For browser-observed failures, send a limited reason code to the Shopify backend when reachable. Exclude student identifiers, emails, wallets, passes, nonces, discount codes and request bodies from logs.
- **Current top-up:** The claim path already requests batches of 50 at or below 10 unused rows. Shopify bulk-add is asynchronous, and the current implementation inserts rows before confirming Shopify has activated them.
- **Proposed alert:** When confirmed, available codes for a shop drop below a configurable threshold (start at 10), send a Resend email to the configured StudyPerks operator address, including the shop, remaining count and top-up status. Deduplicate per low-stock episode, retry failed sends, and reset the alert when stock recovers. Count confirmed Shopify-ready codes only. Confirm bulk-job success before making new codes claimable.

## Merchant briefing on stacking

Review the StudyPerks discount's **Combinations** settings and those of each overlapping manual or automatic product, order, and shipping promotion. Both discounts must permit the relevant combination. The app settings path leaves `combinesWith` unspecified, so inspect each merchant's actual settings. Shopify can omit or replace the StudyPerks code when a better incompatible promotion applies. Same-item product rules, code count limits, and third-party checkout rules can also affect the result. Test a qualifying cart with the code alone and with each live promotion, including automatic discounts and free shipping. Tell shoppers when checkout cannot combine their discounts.

[Shopify discount combinations](https://help.shopify.com/en/manual/discounts/discount-combinations)

## Rollout and rollback plan

| Step | Change and release gate | Risk and rollback |
| --- | --- | --- |
| 1 | Agree on the issuer routes, pairwise subject, legacy account linking, and validated storefront return contract. Keep issuer and Shopify pass entry points behind flags. | Unlinked accounts or mismatched audiences can block students. Keep legacy sign-in available and leave pass flags off until the contract works end to end. |
| 2 | Deploy an additive database migration and the atomic redemption path. Check shop discount limits, bulk-job confirmation, expiry removal, and Resend delivery. | A failed assignment can strand a challenge or exhaust stock. Disable new pass starts and preserve additive records for in-flight retries and reconciliation. |
| 3 | Deploy the Railway backend before releasing the Shopify badge update. Pilot the popup and redirect on a test shop, then enable per shop. Keep both verification paths available through the switch-over. | Browser handoff or checkout conflicts can strand shoppers. Switch affected shops to the legacy default, allow in-flight work to finish where safe, and revert the extension or Railway release if needed. Disable affected codes in Shopify when rollback requires revocation. |
| 4 | Expand only after the checkout tests and alerts pass for the pilot cohort. Keep existing scopes `read_discounts`, `write_discounts`, `read_orders`, and `read_products`. The design uses existing discount APIs and has no identified scope change. | Scope drift can trigger merchant reauthorization. Check both deployment configuration and installed access before rollout. Release the theme extension through Shopify's normal process. |

## Acceptance tests

- Start independent concurrent requests against real PostgreSQL with two or more ready codes. Submit the same valid challenge simultaneously, including popup and redirect completion, and assert one consumed challenge, one committed assignment, and at most one newly issued code. Same-browser retries should recover the same result. A different browser must not receive it.
- Race two distinct valid challenges for the same shop and pairwise subject, including a legacy claim linked to that subject. Assert one active code. Race different students against one remaining pool code and assert only one assignment. Inject a failure between database writes and verify both the challenge and code remain available for retry. Simulate a lost response after commit and verify the retry recovers the existing assignment.
- Verify Face ID or another passkey, email code, popup blocking, TikTok/Instagram/Facebook webviews, custom domains, and rejected off-origin returns. Cover invalid or missing subjects, wrong shop or nonce, expired passes, issuer outages, and stale browser state. Confirm the badge recovers and logs contain only approved fields.
- Complete Shopify checkout on both verification paths. Verify each issued code stops working after one paid order and that another pool code still works. Confirm expiry removal and replacement behavior, threshold alerts and deduplication, refill failures, and checkout outcomes with the merchant's competing discounts.
