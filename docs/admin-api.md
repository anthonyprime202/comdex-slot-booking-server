# COMDEX administrative API

Backend-only API, prefix `/api/admin`. No frontend or real financial operation is included.

## Deployment

1. Install dependencies with `bun install`.
2. Copy `.env.example` to your environment configuration; do not overwrite an existing `.env`.
3. Run `bun run admin:password` in an interactive terminal. Enter a password of 16–256 characters twice. Input is not echoed, accepted as an argument, or logged. Paste the generated `base64url_...` value directly into `ADMIN_PASSWORD_HASH` in `.env` or your deployment secret manager. No quotes or escaping are needed. The value encodes the full Argon2id hash, which the server decodes before verification. Existing raw Argon2id values remain supported. Treat the value as a secret and restart the server after changing its environment.
4. Set `ADMIN_ALLOWED_ORIGINS` to exact comma-separated frontend origins without paths or trailing slashes. Production requires HTTPS origins and `NODE_ENV=production`. Use a same-origin reverse proxy; `/admin` frontend and `/api` backend should share a site. Local development supports `http://localhost:5173` and `http://localhost:3000`; use the same hostname, not a mixture of localhost and 127.0.0.1.
5. Review migrations and back up the database, then run `bun run db:migrate` against the intended database. The implementation does not automatically apply migrations, reset data or seed products.
6. Run `bun run dev` for development; production can run `bun src/index.ts` behind an HTTPS reverse proxy. Restrict direct backend access, limit request sizes, and use a database role with only necessary privileges. The server listens on port 3000.

New migrations: `20261219035017_admin_api` and `20261219035158_admin_indexes`. The earlier `20261219025605_slow_impossible_man` migration already existed; it removes the old `free_item` enum value and must be reviewed separately before deployment if old records still use it.

Schema additions: `admin_session`, `admin_login_limit`, `admin_audit`, `refund`; product availability; item cancellation metadata, immutable fifth-reel selection and slot snapshots; payment refund amount and last reconciliation timestamp. Existing products default to active. Existing surviving slots are copied into item snapshots. Historical fifth-reel selection stays null. No historical prices or totals are rewritten. Indexes cover creation dates, order/business/item joins, expiry, booking month, sessions and audit lookup.

## Authentication and transport

All endpoints except login require a valid session cookie. OPTIONS preflight is permitted for allowed origins. All admin responses use `Cache-Control: no-store`.

Every POST/PATCH, including login, requires:

```http
Origin: https://booking.example.com
Content-Type: application/json
X-Admin-CSRF: 1
```

Browser requests must use `credentials: 'include'`. A custom header plus exact origin validation provides CSRF protection; the header value is not a secret. Never copy cookies into localStorage or sessionStorage. Cross-site deployments are intentionally unsupported. Production cookie: `__Host-comdex-admin`, Secure, HttpOnly, SameSite=Strict, Path=/, explicit eight-hour expiration, no Domain. Development cookie: `comdex-admin`, without Secure. Session tokens use 32 random bytes; only SHA-256 digests are stored. Changing the password hash invalidates existing sessions. Successful login rotates the supplied session; revoke-all invalidates every session including the caller.

Login uses one persistent, atomic account-wide bucket: at most 10 attempts per 15-minute window across all server instances, including successful logins. No untrusted forwarding header is used. This deliberately prioritizes brute-force protection for one administrator; an attacker can temporarily exhaust the shared budget. Reverse-proxy rate limiting can supplement it. Expired sessions are rejected immediately and pruned on login. There is no sliding expiration.

| Method / path | Body | Response example |
| --- | --- | --- |
| POST `/login` (public) | `{"password":"entered password"}` | `{"authenticated":true,"expiresAt":"2026-12-19T12:00:00.000Z"}` plus Set-Cookie |
| POST `/logout` | `{}` | `{"authenticated":false}` plus expired cookie |
| GET `/session` | none | `{"authenticated":true,"createdAt":"2026-12-19T04:00:00.000Z","expiresAt":"2026-12-19T12:00:00.000Z"}` |
| POST `/sessions/revoke-all` | `{}` | `{"authenticated":false}` plus expired cookie |

Errors: 401 `INVALID_CREDENTIALS` / `UNAUTHORIZED`, 403 `CSRF_REJECTED` / `ORIGIN_FORBIDDEN`, 415 `JSON_REQUIRED`, 429 `LOGIN_RATE_LIMITED`, 503 `ADMIN_NOT_CONFIGURED`. Authenticated session responses never expose token digests or credential versions.

## Common conventions

UUID path parameters are validated. All money is integer INR paise. Aggregate money is returned as decimal strings to avoid losing PostgreSQL bigint precision. Timestamps are ISO instants; `month` is `YYYY-MM-01`. SQL read records use snake_case fields; mutation records returned by Drizzle use camelCase. Response envelopes and computed fields are camelCase. This distinction is explicit for frontend integration.

List response:

```json
{"items":[],"total":0,"page":1,"pageSize":25,"totalPages":0}
```

Pagination: `page` 1–1,000,000, `pageSize` 1–100 (default 25). `from` and `to` are valid `YYYY-MM-DD`, interpreted as inclusive Asia/Kolkata calendar dates; internally queries use an inclusive start/exclusive next-day end. `direction=asc|desc`, default desc. Order `sort=date|value` defaults to date. Other lists sort by creation time, except bookings by recurring slot. `search` is at most 200 characters and uses literal substring matching, not wildcard input. Counts and pages share a repeatable-read snapshot. Invalid/inverted date ranges are rejected.

Error response: `{"code":"NOT_FOUND","message":"Resource not found."}`. Common statuses: 422 invalid body/query/UUID, 404 missing entity, 409 business conflict, 502 gateway problem, 500 unexpected failure. Responses do not expose database errors or stack traces. Required reasons are 3–500 characters, containing non-whitespace. Mutations reject unknown body fields.

## Dashboard

GET `/dashboard?from=2026-12-01&to=2026-12-31`, authenticated, no body.

Response schema/example:

```json
{
  "orders":{"total":3,"paid":1,"pending":1,"cancelled":1,"order_value_paise":"1500000","discounts_paise":"100000","surcharges_paise":"50000"},
  "revenue":{"captured_paise":"1000000","confirmed_refunds_paise":"500000","net_collected_paise":"500000","legacy_refunds_needing_reconciliation":0},
  "businesses":2,
  "productSales":[{"code":"weekly_promo","items":1,"orders":1}],
  "occupancy":[{"month":"2027-01-01T00:00:00.000Z","occupied":1,"confirmed":1,"available":20}],
  "upcomingBookings":[],"reconciliation":[],"recentOrders":[],
  "dateBasis":{"timezone":"Asia/Kolkata"}
}
```

`dateBasis` additionally describes every metric. Orders, discounts and surcharges use order creation date; discounts/surcharges are snapshots of paid orders, not allocated cashflow. Sales count placed items on paid orders and distinct orders, never payment attempts. Revenue uses the **payment creation cohort**, not capture or refund-event date: captured/refunded payment amounts less the latest gateway-confirmed cumulative `amount_refunded`. Failed, pending and authorized attempts contribute no captured revenue. Multiple actual captures are real cash collected and are flagged for review, not hidden. Refunded historical payments lacking reconciliation have unknown refund totals and are explicitly counted as needing reconciliation. Business counts use registration date. Occupancy uses booking month and current active reservations, capped at 120 months. Upcoming bookings show the first 21 recurring combinations from the current month onward; reconciliation warnings (25) and recent orders (10) are bounded. Upcoming/reconciliation are independent of date filters. Use the calendar endpoint for expanded reel dates; this dashboard is not a settlement or event-date accounting ledger.

## Orders

| Method / path | Input | Output |
| --- | --- | --- |
| GET `/orders` | Pagination, dates, search, status, paymentStatus, productId, businessId, month, sort, direction | Paginated OrderSummary |
| GET `/orders/:id` | UUID | OrderDetail |
| POST `/orders/:id/cancel` | `{"reason":"Customer requested cancellation"}` | `{"cancelled":true,"changed":true,"requiresRefund":true}` |
| POST `/orders/:id/items/:itemId/cancel` | Same reason body, UUIDs | Same cancellation response |

OrderSummary includes all order fields (`id`, `business_id`, `created_at`, `expires_at`, cancellation fields, `subtotal_amount`, `discount_amount`, `total_amount`, `status`, `razorpay_order_id`), `firm_name`, `gstin`, `item_count`, `captured_paise`, `refunded_paise`. Search covers order UUID, gateway order ID and business name/GSTIN/email/WhatsApp. Status values: pending/paid/cancelled; paymentStatus: pending/authorized/captured/failed/refunded. Product/month filters use EXISTS and do not multiply rows. Month filters include stored historical snapshots where available.

OrderDetail example shape: `{"order":{"id":"UUID","status":"paid","total_amount":500000},"business":{"id":"UUID","firm_name":"Example"},"items":[{"id":"UUID","product_code":"weekly_promo","unit_price":500000,"discount_amount":0,"surcharge_amount":0,"total_amount":500000,"status":"placed","include_fifth_reel":false,"booking_snapshot":[]}],"slots":[],"payments":[],"warnings":[]}`. Records include the other stored non-secret columns; payments include cached refunds. Warnings include MULTIPLE_CAPTURES, CAPTURE_AFTER_CANCELLATION, AMOUNT_MISMATCH, RECONCILIATION_REQUIRED, CANCELLED_ITEMS_REVIEW_REFUND and HISTORICAL_DAILY_TIME_UNKNOWN.

New daily items store seven `{month,day,time}` entries in `booking_snapshot`, one per weekday at the chosen time. Their `include_fifth_reel` is null and their `surcharge_amount` is zero. The snapshot survives cancellation and expiry. Legacy daily items retain their original booking and monetary snapshots.

Cancellation locks the order, preserves all financial snapshots, records reason/time, releases only affected inventory and writes an audit entry in the same transaction. Repeated cancellation returns `changed:false` without duplicate audit entries. Item cancellation is supported for paid orders; pending orders return 409 `CANCEL_WHOLE_PENDING_ORDER` because their gateway amount cannot safely change. Cancelling the last placed item cancels the order. Cancellation never issues a refund or changes payment status. Captures after cancellation/expiry require reconciliation and never restore slots. Expiry and payment reconciliation serialize on the order row. Existing slot uniqueness continues to protect concurrent checkout.

## Bookings

| Method / path | Query / input | Output |
| --- | --- | --- |
| GET `/bookings` | Pagination, from/to (booking-month basis), month, day, time, businessId, productId, status=pending/confirmed, direction | Paginated Booking |
| GET `/bookings/:id` | Slot UUID | Booking or 404 |
| GET `/bookings/calendar` | Required month=YYYY-MM-01 | `{month,slots,reels,warnings}` |

Booking example: `{"id":"UUID","order_item_id":"UUID","order_id":"UUID","month":"2027-03-01","day":"monday","time":"morning","product_code":"weekly_promo","product_id":"UUID","business_id":"UUID","firm_name":"Example","whatsapp":"9999999999","email":"office@example.com","status":"confirmed","expires_at":"2026-12-19T04:10:00Z","include_fifth_reel":false}`.

`day`: monday through sunday. `time`: morning/afternoon/evening. Lists show current inventory only. Expired holds are cleared and excluded; cancelled reservations are no longer addressable as slots. Historical combinations survive on order-item `booking_snapshot` for new orders and pre-existing surviving slots. Reservations deleted before this migration cannot be recovered.

Calendar `slots` always contains 21 entries of shape `{month,day,time,booking:null|Booking}`. Null means available. The booking status distinguishes pending and confirmed. `reels` contains `{date,...Booking}` records sorted by date. A daily promotion occupies seven entries and expands to one reel per calendar date at the selected time. Weekly promotions include the fifth occurrence when the stored selection is true. For a null historical weekly selection, the calendar omits uncertain fifth dates and returns `HISTORICAL_FIFTH_REEL_UNKNOWN`.

Legacy daily orders may occupy the full 21 slots. The calendar keeps those reservations visible and omits reel dates for daily items whose slots do not identify one complete time. The calendar and order detail return `HISTORICAL_DAILY_TIME_UNKNOWN` for ambiguous daily items so staff can review the original booking. Existing reservations and monetary snapshots are preserved. The daily model uses the existing database schema.

## Businesses

| Method / path | Input | Output |
| --- | --- | --- |
| GET `/businesses` | Pagination, search, dates, direction | Paginated Business |
| GET `/businesses/:id` | UUID | Business with totals, membership and first history pages |
| PATCH `/businesses/:id` | At least one of firmName (1–200), email (valid, <=254), whatsapp (10–15 digits, optional +) | Updated Business (camelCase) |
| GET `/businesses/:id/orders` | Same filters as orders, business scope enforced | Paginated OrderSummary |
| GET `/businesses/:id/bookings` | Same filters as bookings, business scope enforced | Paginated current Booking |

Business read record: `{id,gstin,firm_name,whatsapp,email,contact_person,products_dealt_in,created_at}`. Detail adds string `captured_paise`, `refunded_paise`, boolean `hasMembership`, paginated `orders` (first 10), and `bookings` (first 21). Historical cancelled bookings are visible through order item snapshots, not the live booking list. Membership uses the existing paid-order/placed-item purchase-history utility. GSTIN cannot be changed. No deletion API. Audit records contain changed field names rather than duplicating contact information. Example PATCH: `{"firmName":"Example Traders","email":"accounts@example.com"}`. Missing business: 404. Public GSTIN lookup remains firm-name-only.

## Products

GET `/products` returns Product[]; GET `/products/:id` returns Product. Product: `{id,code,price,is_active,sales_count}`. Sales count uses placed items on paid orders. PATCH `/products/:id` accepts `{"price":550000,"isActive":true}` (either field required) and returns `{id,code,price,isActive}`. Prices are integer paise, 1–100,000,000. Codes remain `weekly_promo`, `daily_promo`, `group_membership`; no create/delete endpoints.

New quotations reject disabled selected products with 409 PRODUCT_DISABLED. Disabled group membership must be removed from the selection, including bundled selections. Product changes leave existing pending order amounts and every historical price unchanged. Membership uses ordinary best-rule pricing, including paid bundles.

Public addition: GET `/api/products`, no admin session, returns `[{id,code,price,isActive}]`, including disabled flags. No sales statistics or internal configuration. Existing public endpoint paths and request shapes are unchanged; quotes additionally return immutable `includeFifthReel` on promotion items. Expired holds no longer block public availability.

## Discounts

GET `/discounts` returns up to 500 Discount records; GET `/discounts/:id` returns one. POST `/discounts` creates; PATCH `/discounts/:id` atomically replaces the complete configuration. Both mutation bodies:

```json
{"code":"INTRO","once":false,"expiresAt":null,"isActive":true,"requirements":["PRODUCT_UUID"],"rules":[{"productId":"GROUP_UUID","type":"percentage","value":100,"maxQuantity":1}]}
```

Read record: `{id,code,once,expires_at,is_active,requirements:string[],rules:{productId,type,value,maxQuantity}[]}`. Mutation response: `{id,...requestBody}`. Creation returns 200. Code is 1–100 ASCII letters/digits/underscore/hyphen. Requirements and rules each contain 1–3 supported existing products, no duplicates. Percentages: integer 0–100; fixed values: integer paise 0–100,000,000. maxQuantity: null or integer 1–100. expiresAt: null or ISO timestamp with timezone. A 100% rule represents a free product.

Qualifying products have **ANY** semantics: a weekly OR monthly promotion can qualify the same membership offer. The existing engine applies the best applicable rule per item, without coupon entry or stacking; max quantities are per rule. Once-per-business eligibility uses existing purchase history. Existing code and `once` are immutable (409 DISCOUNT_IDENTITY_IMMUTABLE), preserving offer identity. The proposed purchase offer is repeatable (`once:false`). Duplicate code: 409 DISCOUNT_CODE_EXISTS; missing product: 422 UNKNOWN_PRODUCT; invalid/duplicate rule: 422. All requirement/rule writes and audit insertion are transactional. Old item monetary snapshots and discount IDs remain unchanged. No hard delete; deactivate instead. Preview is intentionally not implemented.

## Payments and refunds

| Method / path | Input | Output |
| --- | --- | --- |
| GET `/payments` | Pagination, search (gateway payment ID/order UUID), status, dates, direction | Paginated PaymentSummary |
| GET `/payments/:id` | Internal payment UUID | PaymentDetail |
| POST `/payments/:id/reconcile` | `{}` | `{orderId,paymentStatus,requiresRefund,refunds}` |
| GET `/payments/:id/refunds` | Internal payment UUID | Cached Refund[] |

PaymentSummary: `{id,order_id,razorpay_payment_id,amount,amount_refunded,status,created_at,reconciled_at,order_status,razorpay_order_id,requires_review}`. PaymentDetail includes `total_amount` and `refunds`. Refund: `{id,payment_id,amount,status,gateway_created_at,reconciled_at}`; id is the gateway refund ID, payment_id is internal UUID. Refund statuses are pending/processed/failed. Example refund: `{"id":"rfnd_example","payment_id":"UUID","amount":500000,"status":"processed","gateway_created_at":"2026-12-19T04:00:00Z","reconciled_at":"2026-12-19T04:01:00Z"}`.

Reconciliation fetches authoritative gateway payment data, checks relationship and amount/currency, reuses payment reconciliation, then fetches refund pages (up to 1,000 refunds) and upserts by gateway ID. No financial status is accepted from the client. Missing gateway ID: 409 NO_GATEWAY_PAYMENT; mismatch: 409 PAYMENT_MISMATCH; invalid/excess gateway data: 502. Network failure leaves retry-safe cached state; payment synchronization may have succeeded before refund synchronization fails. Audit records distinguish successful/failed attempts. Database transactions never span these network calls.

Refund visibility supports Razorpay Dashboard-initiated refunds. Subscribe to refund.processed plus payment events. The signed webhook retrieves authoritative state and synchronizes refund records; repeated delivery does not duplicate them. GET refunds is cached; use POST reconcile to refresh pending/failed Dashboard operations. Only processed gateway results and authoritative payment cumulative refunds count as confirmed. Refund list timestamps are gateway creation and local reconciliation, not a fabricated processing timestamp.

**No POST refund endpoint.** Safe direct refunds need durable operation intents, supported gateway idempotency and ambiguous-timeout recovery before they can be exposed. This implementation deliberately performs no outbound refund mutations, so there is no admin refund retry that can issue duplicate refunds. Use the Razorpay Dashboard, then reconcile. No partial-refund allocation, manual paid switch or payment bypass is provided.

## Audit and exports

GET `/audit-logs`: pagination, from/to, action, entityType, entityId. Returns paginated `{id,actor,action,entity_type,entity_id,changes,reason,outcome,created_at}`. Actor is always admin. Actions: login/logout/sessions.revoke-all, product.update, business.update, discount.create/update, order.cancel, order.item.cancel, payment.reconcile. Failure outcomes are recorded for invalid login and reconciliation failures. Product audits include old/new price and active state; discount audits include new configuration; business audits only name changed fields. Cancellation reasons must not include payment secrets. No update/delete endpoint exists. Ordinary database mutations and successful audits are atomic; external reconciliation audit follows gateway synchronization.

Authenticated GET `/reports/orders.csv`, `/reports/businesses.csv`, `/reports/bookings.csv`, `/reports/payments.csv` reuse their list filters. They ignore page/pageSize and export all matching rows up to 10,000, otherwise 422 EXPORT_TOO_LARGE. Responses use text/csv UTF-8 with BOM, attachment filename and no-store. Header names explicitly mark paise amounts; timestamps are ISO instants. Quotes/newlines are escaped and formula-like cells are prefixed with an apostrophe. Order exports include business name/GSTIN and financial summaries; business exports include contacts; bookings include recurring schedule and business name; payments include gateway identifiers and reconciliation flags. No credentials, session data or payment instrument data is exported.

## Verification and operational limits

`bun run typecheck`, `bun test tests/admin.test.ts`, and `bun build src/index.ts --target bun --outdir build` run without an application database connection. `bun test tests` skips integration tests unless ADMIN_TEST_DATABASE_URI is set.

Integration: create a fresh **empty** PostgreSQL database whose name ends in `_test`, set ADMIN_TEST_DATABASE_URI to it, and run `bun test tests/admin.integration.test.ts` in a separate process. The suite rejects non-empty databases, applies migration SQL only to that test database, creates synthetic fixtures and mocks Razorpay HTTP. It does not drop/reset databases or call the live gateway. Use a new empty test database for each run. Do not combine integration and unit suites in one process because they configure separate environment/module state.

Verified scenarios include shared throttling, rotation/logout/expiration, CSRF and anonymous rejection, read filters and pagination, price changes/disabled products, immutable totals, discount rollback and validation, item/order cancellation and retries, late capture reconciliation, duplicate refund webhooks, concurrent checkout slot uniqueness and captured-versus-refunded dashboard amounts. The original repository had no automated public checkout tests; new integration tests directly exercise its quotation, order creation and webhook functions.

Implementation verification: 17 standalone tests passed; 9 integration scenarios passed separately against a fresh isolated PostgreSQL instance with mocked Razorpay. TypeScript checking, Bun bundling and whitespace checks passed. Default test execution skips the database suite intentionally. The temporary database server was stopped after verification. Production migrations and real financial operations were not executed.

Historical deleted reservations and unknown fifth selections cannot be reconstructed. Pre-migration refund amounts need manual reconciliation. Mismatched gateway amounts are rejected rather than stored as successful attempts; operators should investigate failed reconciliation alongside Razorpay records. No scheduled background reconciler or expiry worker was added: requests perform expiry cleanup, and live booking filters exclude stale holds. Dashboard reports are current-state cohort summaries, not financial settlement reports. Substring searches are parameterized but may require trigram indexing if business volume grows. Direct refunds, optional discount preview and the admin frontend are deferred.

Implementation references: [Bun password API](https://bun.sh/reference/globals/bun/password), [Elysia lifecycle](https://elysiajs.com/essential/life-cycle), [Razorpay refund APIs](https://github.com/razorpay/razorpay-python/blob/master/documents/refund.md).

## Commercial rollout

1. Run `bun run db:migrate` before deploying the new code. Migration `20261220164909_business_details` adds nullable text columns without backfilling existing rows.
2. Confirm the prices, repeatability, offer replacement and surcharge policy. Check the target DATABASE_URI and review other active offers. After approval only, run `bun run db:commercial --confirm` (seed.ts). Startup and migration never run this transaction.
3. Check products, discounts and a fresh quote. The script upserts weekly_promo at 500000, daily_promo at 1800000 and group_membership at 49900 paise. Existing product IDs and enabled flags remain intact. It disables introductory and free_membership, retains their records, and configures purchase_savings with weekly or daily as ANY requirements, uncapped 10% promotion rules and a 100% membership rule capped at one, without expiry. Rerunning resets those settings. Other offers can still win per item. Historical and pending orders keep their stored amounts.

Prices and rules remain editable through the product and discount APIs. Percentage savings round per unit before summing. Fifth-reel surcharges remain excluded pending approval. Membership is free when selected with either promotion and costs 49900 paise alone, subject to paid, placed ownership history. Checkout requires a positive payable total.

Business PATCH accepts optional nonblank `contactPerson` and `productsDealtIn`, trims them and returns camelCase fields. Omitted fields retain their values. Business list and detail, the order detail's `business` object and business CSV include `contact_person` and `products_dealt_in` (null for older profiles, empty CSV cells). These reflect the current business profile. Public lookup remains firm-name-only. See [public contracts](public-api.md#offer-display-and-checkout-handoff) for offer metadata and checkout types.
