# Folder 2/23: `customer` (10 Endpoints)

- **Apidog Path**: `API > customer` (root, `internal`, `mobile > otp`)
- **Base URL (Dev Env)**: `https://api-klik-dev.klikindomaret.net`
- **Services Involved**: `klik-customer` (profiles, wishlists, OTP, Poinku mapping, fraud user block) and `klik-authentication-service` (JWT RS256 issuance/refresh/JWK).

---

## Common Mobile Headers

- `Authorization`: `Bearer <access-token>` (JWT RS256 with `sub`, `customerId`, `username`, `scope: "mobile"`, `sid`, `isEmployee`, `isDraft`, `nbf`, `exp`)
- `signature`: `<signature>` (RSA request signature)
- `apps`: JSON device metadata (`app_version`, `device_class`, `device_family`, `device_id`, `os_name`, `os_version`)

---

## Subfolder 1: `customer` (root — 3 Endpoints)

### 1. Customer Login
- **Endpoint**: `POST /api/mobile/authentication/login`
- **Apidog Slug**: `customer-login-12927368e0` (`released`)
- **Purpose**: Authenticates a mobile customer with phone number and password, issuing RS256 JWT `accessToken` and `refreshToken`.
- **Headers**: `signature` (optional in schema), `apps` (optional in schema)
- **Request Body** (`application/json`):
  - `phoneNumber` (`string`, **required**)
  - `password` (`string`, **required**)
  - `deviceId` (`string`, **required**)
  - `fcmId` (`string`, **required**)
- **Response (`200 OK`)**: `status`, `message`, `timestamp`, `data`: `{ accessToken, refreshToken, phoneNumber, otpRequired, error, remaining, forgotPassword, externalId }`.
- **Dependencies**:
  - **Upstream / Prerequisites**: Entry point for customer sessions (requires valid customer credentials, device info, request signature).
  - **Downstream**: `klik-customer` → `klik-authentication-service` (`klik_auth` DB, RSA JWK signing), `klik_customer` PostgreSQL + Redis, Saas Notif (FCM binding), FDS (fraud check), Kafka/PubSub `push-notification-login`. Produces `accessToken` required by all authenticated `/api/mobile/*` endpoints.

### 2. Customer Refresh Token
- **Endpoint**: `POST /api/mobile/authentication/refresh-token`
- **Apidog Slug**: `customer-refresh-token-12952562e0` (`released`)
- **Purpose**: Exchanges an existing `accessToken` and `refreshToken` for a new token pair.
- **Headers**: `Authorization` (`Bearer <access-token>`), `signature`, `apps`
- **Request Body** (`application/json`):
  - `accessToken` (`string`, **required**)
  - `refreshToken` (`string`, **required**)
  - *(Note: Apidog's raw example body has a copy-paste artifact showing login fields, while the formal schema requires `accessToken` and `refreshToken`.)*
- **Response (`200 OK`)**: `data`: `{ accessToken, expiresIn, refreshExpiresIn, refreshToken, tokenType, sessionState, scope }`.
- **Dependencies**:
  - **Upstream / Prerequisites**: Must call `POST /api/mobile/authentication/login` first.
  - **Downstream**: `klik-customer` → `klik-authentication-service` (`klik_auth` DB, RSA JWK signing) + Redis/session store.

### 3. Get Wishlist
- **Endpoint**: `GET /api/mobile/wishlist`
- **Apidog Slug**: `get-wishlist-14482560e0` (`developing`)
- **Purpose**: Retrieves paginated wishlist items for the logged-in customer in a given service (`xpress`/`xtra`/`food`), enriched with live pricing, stock/availability, promo tags, and Kartonan bulk pricing fields.
- **Headers**: `Authorization` (**required**), `signature` (**required**), `apps` (**required**)
- **Query Params** (all 10 **required**): `keyword`, `serviceType` (e.g. `xpress`), `latitude`, `longitude`, `districtId`, `mode` (`DELIVERY`/`PICKUP`), `storeCode`, `unpaged`, `page`, `size`.
- **Response (`200 OK`)**: Spring Page object (`content[]` with `productId`, `plu`, `parentPlu`, `productName`, `stock`, `price`, `finalPrice`, `discountValue`, `discountText`, `isVariant`, `promoType`, `minQty`, `isAvailable`, `minStrukQty`, `maxStrukQty`, `availableQtyStruk`, `promoTagList[]`, and Kartonan fields `bulkQty`, `bulkUom`, `bulkPrice`, `bulkFinalPrice`, `singleProductAvailable`, `bulkProductAvailable`).
- **Dependencies**:
  - **Upstream / Prerequisites**: `Customer Login` (JWT) + location/store context (`storeCode`, `districtId`, `latitude`, `longitude`).
  - **Downstream**: `klik-customer` PostgreSQL + Redis + **Catalog Service** (`catalog-xpress` / `catalog-xtra` / `catalog-food` Elasticsearch product enrichment) + `klik-authentication-service` (`/internal/jwk`).

---

## Subfolder 2: `customer > internal` (6 Endpoints)

### 4. Status Block User
- **Endpoint**: `POST /api/internal/customer/status-block`
- **Apidog Slug**: `status-block-user-17168347e0` (`released`)
- **Purpose**: Checks whether a customer is blocked/restricted (e.g. from coupon fraud) and returns restriction level (`"1"` = 1 hr, `"2"` = until 00:00, `"3"` = permanent/deleted) and `updateAt`.
- **Headers**: `signature` (optional), `apps` (optional)
- **Request Body**: `{ "customerId": "2525" }` (`customerId` **required**)
- **Response (`200 OK`)**: `data`: `{ status, updateAt }`
- **Dependencies**:
  - **Upstream Callers**: `klik-quota` during `Redeem Coupon Code` (`64714 - Case Coupon Block User`).
  - **Downstream**: `klik_customer` PostgreSQL (`app.restricted_customers`).

### 5. Unblock User
- **Endpoint**: `POST /api/internal/customer/unblock`
- **Apidog Slug**: `unblock-user-17169335e0` (`released`)
- **Purpose**: Removes a customer from `app.restricted_customers` (or clears Level 1 & Level 2 blocks when triggered by the daily midnight scheduler).
- **Headers**: `signature` (optional), `apps` (optional)
- **Request Body**: `{ "customerId": "2525" }` (`customerId` **required** in schema)
- **Response (`200 OK`)**: `data`: `{ status, updateAt }`
- **Dependencies**:
  - **Upstream Callers**: (1) `klik-quota` / Order services when a user completes a **PAID** fair coupon order; (2) `klik-scheduler` daily at `00:00`.
  - **Downstream**: `klik_customer` PostgreSQL (`app.restricted_customers`).

### 6. Block User
- **Endpoint**: `POST /api/internal/customer/block`
- **Apidog Slug**: `block-user-17169336e0` (`released`)
- **Purpose**: Restricts a customer for a specific activity (e.g. `REDEEM_COUPON`) and logs block history. Escalates Level 1 (1 hr) → Level 2 (until 00:00) → Level 3 (permanent soft-delete: `customer.is_deleted = true`, `delete_reason_code = "c05"`).
- **Headers**: `signature` (optional), `apps` (optional)
- **Request Body**: `{ "customerId": "2525", "restrictedType": "REDEEM_COUPON", "reason": "Fraud coupon" }` (all 3 **required**)
- **Response (`200 OK`)**: `status`, `message`, `data` (`null`/`{}`), `timestamp`
- **Dependencies**:
  - **Upstream Callers**: `klik-quota` during `Redeem Coupon Code` when `UNBOOK` count in the last 1 hour reaches the fraud threshold (e.g. 3).
  - **Downstream**: `klik_customer` PostgreSQL (`app.restricted_customers`, `app.restricted_customers_history`, `app.customer`) + Order services (Level 3 checks 40-day paid order history).

### 7. Customer Member
- **Endpoint**: `GET /api/internal/master/{customerId}`
- **Apidog Slug**: `customer-member-18329829e0` (`released`)
- **Path Param**: `customerId` (`integer`, **required**)
- **Purpose**: Returns internal master customer profile by `customerId`.
- **Dependencies**:
  - **Upstream Callers**: `klik-cart`, `klik-cart-xpress`, `klik-quota`, `klik-order`, and other internal services.
  - **Downstream**: `klik_customer` PostgreSQL + Redis cache.

### 8. Customer Member With Poinku
- **Endpoint**: `GET /api/internal/master/poinku/{customerId}`
- **Apidog Slug**: `customer-member-with-poinku-18329831e0` (`released`)
- **Path Param**: `customerId` (`integer`, **required**)
- **Purpose**: Same as `Customer Member`, plus returns `memberPoinkuId`. Reads `app.customer_member_poinku`; on cache miss, fetches from Poinku third-party API and persists it (`67253`).
- **Dependencies**:
  - **Upstream Callers**: `klik-quota` during single-use coupon Redeem & Book flows (feeds `external_customer_id` downstream to `klik-promo-cashback` → SD7).
  - **Downstream**: `klik_customer` PostgreSQL (`app.customer_member_poinku`) + **Poinku Third-Party API** (`GET /customer/api/open/get-member-id-by-phone-number`).

### 9. Customer Member By PhoneNumber
- **Endpoint**: `GET /api/internal/customer/phone-number/{phoneNumber}`
- **Apidog Slug**: `customer-member-by-phonenumber-38274848e0` (`released`)
- **Path Param**: `phoneNumber` (`string`, **required**)
- **Purpose**: Internal lookup of customer record by phone number.
- **Dependencies**:
  - **Upstream Callers**: `klik-quota` during background Poinku coupon assignment (Poinku calls `POST /api/open/poinku/coupon` → Kafka `PROCESS_POINKU_COUPON` → Quota validates promo ISP → resolves `phoneNo` via this endpoint before inserting into `customer_coupon`).
  - **Downstream**: `klik_customer` PostgreSQL.

---

## Subfolder 3: `customer > mobile > otp` (1 Endpoint)

### 10. Verify Forget Sms
- **Endpoint**: `POST /api/mobile/otp/verify-forgot-sms`
- **Apidog Slug**: `verify-forget-sms-19726219e0` (`released`)
- **Purpose**: Verifies the SMS OTP code during the mobile Forgot Password flow.
- **Headers**: `apps` (`string`, **required**)
- **Request Body** (example fields): `phoneNumber`, `deviceId`, `otp`
- **Response (`200 OK`)**: `{}` in OpenAPI schema
- **Dependencies**:
  - **Upstream / Prerequisites**: Forgot-password SMS OTP must have been triggered first (sent via Nexmo/IMS SMS gateways).
  - **Downstream**: `klik_customer` PostgreSQL + Redis (OTP state/expiry) + `klik-authentication-service`.

---

## Architecture & Infrastructure Summary (`Docs > BigPicture`)

- **`klik-customer`**: PostgreSQL (`klik_customer`) + Redis; produces Kafka/PubSub topics (`create-email`, `create-email-otp`, `push-notification`, `push-notification-login`, `klik_bo_activity_log`) and consumes (`register-customer`, `sync-customer-push-notif`); integrates with Auth, Poinku/Wallet, Catalog (Xtra/Xpress/Food/Flagship), Order View/Refund, Payment Center, Saas Notif (FCM), Klik1.0 Sync, Coverage Area, FDS, OTP providers (WhatsApp/Missed Call/Nexmo/IMS/SMTP), and GCS.
- **`klik-authentication-service`**: PostgreSQL (`klik_auth`) + RSA `keystore.jks`; no outgoing API calls or message brokers; exposes `/internal/jwk` for JWT verification across all microservices.
