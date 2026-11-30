# KlikIndomaret v2 — Apidog API Integration Knowledge Base

- **Source**: `https://klikindomaretv2.apidog.io/`
- **Scope**: 404 API endpoints across 23 top-level folders + 210 documentation pages (`Docs`)
- **Last Captured**: 2026-11-24

---

## 1. Authentication & Standard Headers

### Mobile / Customer Auth (`API > customer`)
| Endpoint | Method & Path | Headers | Required Body Fields | Notes |
|---|---|---|---|---|
| **Customer Login** | `POST /api/mobile/authentication/login` | `signature`, `apps` | `phoneNumber`, `password`, `deviceId`, `fcmId` | Returns `data.accessToken` (for `Authorization: Bearer {{accessToken}}`) and `data.refreshToken` |
| **Customer Refresh Token** | `POST /api/mobile/authentication/refresh-token` | `Authorization`, `signature`, `apps` | `accessToken`, `refreshToken` | Refreshes expired customer JWT token |
| **Verify Forgot SMS OTP** | `POST /api/mobile/otp/verify-forgot-sms` | — | — | Mobile OTP verification |

- **Standard Mobile Gateway Headers**:
  - `Authorization`: `Bearer {{accessToken}}`
  - `signature`: `{{headerSign}}`
  - `apps`: `{{headerApps}}` (JSON device metadata: `app_version`, `device_class`, `device_family`, `device_id`, `os_name`, `os_version`)

### Backoffice Auth (`API > user`)
- `POST /api/back-office/auth/login`
- `POST /api/back-office/auth/logout`

---

## 2. Core External & Third-Party Integration APIs

### A. Store Integration (`API > store-integration` — 1 endpoint)
| Endpoint | Method & Path | Key Request Fields | Purpose |
|---|---|---|---|
| **Check Stock Multiple** | `POST /api/internal/store/check-stock-multiple-store` | `clientId`, `password`, `addTime`, `stock` (`kodeToko`, `trxId`, `listProduct[{plu, qtyBeli, qtyStock}]`), `serverInventoryUrl` | Internal multi-store stock check via store integration service |

**Service Dependencies** (`Docs > BigPicture > Repo Services Dependencies > klikstoreintegration_dependencies`):
- **SD7**: `SALES`, `STOK2`, `TRXFIN`, SOAP `Receive_SOResend`
- **IPP SOAP**: `NewTransactionECommerce`, `ExpireTransaction`
- **Internal Services**: Catalog Food/Xpress internal APIs, Order Xpress/Food (`POST /api/internal/insert-inventory-status`), Auth Service
- **Messaging (Kafka / GCP PubSub)**: `create-order`, `create-order-pickup`, `resend-sales-order`, `update-awb-tries-express`, `update-awb-tries-food`, `retry-create-order*`

### B. Third-Party Services (`API > third-party` — 4 endpoints)
| Subfolder | Endpoint | Method & Path | Key Fields / Params | Purpose |
|---|---|---|---|---|
| `poinku` | **Poinku Get MemberId** | `GET /customer/api/open/get-member-id-by-phone-number` | Query: `phoneNumber*`, `apikey` | Look up Poinku `memberId` by phone number |
| `IPP` | **IPP XTRA - Regular** | `POST /ServiceExt.asmx/GetDeliveryServiceList` | Body: `Jenis`, `Parameter` | Fetch IPP regular delivery service options for Xtra |
| `IPP` | **IPP XTRA - Sameday** | `POST /ServiceExt.asmx/NewTransactionBestChoiceDraftECommerce` | Body: `Jenis`, `Parameter` | Create IPP sameday draft transaction for Xtra |
| `sd7` | **SD7 - Check Stock Multiple** | `POST /ecommerce_istore.asmx/ProcessByType` | Body: `Request`, `ProcessType`, `ProcessFileType` | Direct SD7 stock check call |

### C. Payment Center (PC), SD7, Warehouse & External Callbacks
| Folder | Endpoint | Method & Path | Key Fields / Params | Purpose |
|---|---|---|---|---|
| `cart > general / Xpress / xtra / Food` | **Cart Info / PC - Get Cart Info** | `POST /api/open/v1/cart-info` | `PublicKey`, `Signature`, `ShoppingCartID`, `Timestamp`, `DeviceID` | Payment Center fetches cart info before payment |
| `cart > general / Xpress / xtra / Food` | **Validate / PC - Validate** | `POST /api/open/v1/validate` | `PublicKey`, `Signature`, `ShoppingCartID`, `TotalAmount`, `SalesOrderNo`, `TransactionCode`, `PaymentTypeCode`, `PaymentAdminFee`, `AdminFeeList`, `PaymentAccountID`, `ExpDate`, `Longitude`, `Latitude`, `Source`, `Timestamp` | Payment Center validates cart & payment data |
| `order > xpress` | **SD7 - Update Order Status** | `POST /api/open/v1/store/update-order-status` | `TrxID`, `ClientID`, `Password`, `KodeToko`, `AddTime`, `ErrCode`, `Status`, `Deskripsi`, `UpdTime`, `TanggalCetakStruk`, `IsExpired`, `AlasanTerlambat`, `NamaPenerima` | SD7 store callback to update Xpress order status |
| `order > xpress` & `order > xtra` | **PC - Update Payment Status** | `POST /api/open/v1/update-status` | `URL`, `SalesOrderNo`, `TransactionCode`, `PaymentStatus`, `ResponseErrorCode`, `ResponseMessage`, `CC_CARD_NO_PARTIAL`, `CC_AUTH_ID`, `PaymentReff`, `PaymentAccountID`, `BillingReff`, `statusCashback` | Payment Center callback to update payment status |
| `order > xtra` | **WH - Update Status Order** | `POST /api/open/v1/update-order-status` | `ClientID`, `Password`, `NO_PESANAN`, `STATUS`, `STATUS_DESC`, `STATUS_NUMBER`, `Status_Date`, `NO_AWB`, `NAMA_EXPEDISI`, `SHIPPING_DATE`, `SHIPPING_TIME`, `Nama_Driver`, `Nomor_Telepon` | Warehouse callback to update Xtra order/shipping status |
| `order > xtra` | **Edit Order Warehouse** | `POST /api/open/v1/order/available-quantity` | `ClientID`, `Password`, `NO_PESANAN`, `STATUS`, `CONFIRM_ACTION`, `Products`, `REASON` | Warehouse updates available item quantities for Xtra |
| `quota > groceries > external` | **Poinku - Insert Coupon** | `POST /api/open/poinku/coupon` | Header: `x-api-key`; Body: `phoneNo`, `memberId`, `couponCode`, `promoId`, `status`, `validStartDate`, `expiredDate` | External Poinku coupon assignment into KlikIndomaret |
| `file-processor > open` | **MD File Sync** | `GET /api/open/scheduler/sync-master-data/md-file-sync` | Query: `date` | Trigger master data file sync |

### D. Refund Integration APIs (`API > refund` — 16 endpoints)
| Subfolder | Endpoint | Method & Path | Key Fields / Params | Purpose |
|---|---|---|---|---|
| `external Xpress` | **Inquiry Refund (Order Xpress Only)** | `GET /api/open/v1/store/inquiry-refund-amount` | `apiKey`, `apiPassword`, `orderNo`, `signature`, `rpBayar`, `refundReason`, `items` | Store inquiries partial refund amount |
| `external Xpress` | **Edit Order (Partial Refund)** | `POST /api/open/v1/store/edit-order` | `apiKey`, `apiPassword`, `signature`, `orderNo`, `amountEdited`, `refundReason`, `items` | Store submits edited Xpress order for partial refund |
| `external Xpress` | **Create Signature (For Edit Order)** | `POST /api/helper/get-edit-signature` | Query: `signatureString` | Helper to generate edit-order signature |
| `External Xtra` | **Edit Order (Order Xtra)** | `POST /api/open/v1/order/available-quantity` | `apiKey`, `apiPassword`, `signature`, `orderNo`, `amountEdited`, `refundReason`, `items` | External Xtra order edit/refund callback |
| `internal` | **Get Refund Calculation** | `POST /api/internal/get-refund-calculation` | `salesOrderNo`, `serviceType`, `customerSaldo`, `refundAdditional`, `adminFee`, `amountEdited`, `shippingCode`, `shipmentAmount`, `isProrate`, `orderPromoInfos`, `itemRefunds`, `payments`, `fairPromoInfos` | Core internal refund calculation engine (also used by `Test Calculate Carton`) |
| `internal` | **Kafka: `calculate-refund-request`** | Kafka message | Mirrors `Get Refund Calculation` payload | Async refund calculation trigger |
| `root` | **Kafka: `slack-push-notification`** | Kafka message | `topic`, `messageId`, `data` | Push refund alerts to Slack |
| `backoffice` | **Get List / Detail BA Refund**, **Get Detail Transaksi** | `GET /api/back-office/refunds`, `GET /api/back-office/refunds/{id}`, `GET /order-xpress-view/api/back-office/orders/{orderId}` | Headers: `authorization*`, `priority*`, `service-type*`, `x-correlation-id*` | Backoffice refund management |
| `helper` | **Trigger BA Refund Retry**, **Trigger Refund Request PC** | `POST /api/helper/refunds/retry`, `POST /api/helper/v1/refund/retry` | Header: `x-api-key*`; Body: `salesOrderNo` | Retry stuck BA refunds or Payment Center refund requests |
| `mobile` | **Order Cancellation / Detail Transaksi** | `GET /api/mobile/order/cancellation`, `GET /api/mobile/orders/{orderId}` | `Authorization`, `signature`, `apps` | Customer-facing order cancellation & detail |
| `automation` | **Create Order** | `POST /api/v1/order-flow/create` | — | Automated refund test order creation |

---

## 3. Add to Cart Flow & Prerequisite APIs

*(Note: In `Docs > BigPicture > Transaction > Poin Check Stock SD7`, the user flow is `PDP -> Add to Cart -> [backend stock check] -> Berhasil ATC -> Load Cart`. Checkout diagrams begin at Open Cart Detail or `/cart/checkout`.)*

### A. Mobile Add to Cart — `POST /api/mobile/cart/add-to-cart` (`Xpress`, `xtra`, `Food`)
- **Headers**: `Authorization: Bearer {{accessToken}}`, `signature`, `apps`
- **Body (required in schema)**:
  - `storeCode` (`string`, e.g. `"TJKT"` for Xpress/Food, `"TBLJ"` for Xtra)
  - `products` (`array[{plu*, qty}]`)
- **Body (optional / service-specific)**:
  - Location: `customerAddressId`, `latitude`, `longitude`, `districtId`, `mode` (`"DELIVERY"` / `"PICKUP"`), `selectedStoreCode`
  - Xpress item extras: `promoType`, `discountText`, `discountValue`, `price`, `finalPrice`, `minQty`, `isSelected`
  - Xtra variant promo extras: `isVariantPromo`, `minQty`, `promoId`, `promoType`, `promoKindId`, `promoQty`, `withSr`, `variant[{plu, qty, basePrice}]`
  - Food item extras: `productAdditionals[{id, pluReference, name, price, singkatanSr}]`, `price`, `finalPrice`, `minQty`, `promoQty`, `cartDetailId`

**Prerequisite APIs Before Mobile Add to Cart**:
1. **Authentication (Mandatory)**:
   - `POST /api/mobile/authentication/login` *(or `POST /api/mobile/authentication/refresh-token`)*
2. **Location / Store Discovery** *(if `storeCode`, `selectedStoreCode`, `districtId`, `latitude`, `longitude` are not already known)*:
   - `GET /api/mobile/area-auto-complete` + `POST /api/nearest`
   - Xpress: `GET /api/mobile/stores/search` *(or `POST /api/mobile/cart/get-available-store`)*
   - Food: `GET /api/mobile/stores/search-nearest/`
3. **Product Discovery / PDP** *(if `plu`, `price`/`finalPrice`, `variant`, or Food `productAdditionals` are not already known)*:
   - `POST /api/mobile/search/result` and/or `POST /api/mobile/product/detail-page`

> **QA / API Testing Shortcut**: If you already know valid `storeCode`, `plu`, `qty` (and address/coords), only **Login / Refresh Token** must be called before `POST /api/mobile/cart/add-to-cart`.

### B. Promo Add to Cart — Tebus Murah / Hadiah Gratis / Product Hadiah (`API > cart > Xpress`)
- **Endpoints**:
  - `POST /api/mobile/cart/add-to-cart/tebus-murah-hadiah`
  - `POST /api/mobile/cart/add-to-cart/product-hadiah`
- **Required Body Fields**: `storeCode`, `customerAddressId`, `mode`, `districtId`, `latitude`, `longitude`, `promoId`, `promoCode`, `cartDetailId`, `listItemTarget[{cartDetailPluId, plu, promoQty, finalPrice / qtyPerStepper}]`
- **Required Sequence**:
  1. `POST /api/mobile/authentication/login` *(or `refresh-token`)*
  2. `POST /api/mobile/cart/add-to-cart` *(add qualifying base items)*
  3. `POST /api/mobile/cart/get-cart-detail` *(evaluates cart & produces `cartDetailId`)*
  4. `POST /api/mobile/cart/get-promo-tebus-murah-hadiah` *(for Fair TMH/Hadiah)* or `POST /api/mobile/cart/get-promo-hadiah` *(for PHG)* → supplies `promoId`, `promoCode`, `cartDetailId`, and `listItemTarget`
  5. Hit the promo ATC endpoint above

### C. Internal Add to Cart — `POST /api/internal/cart/add-to-cart` (`Xpress`, `xtra`, `Food`)
- **Purpose**: Service-to-service call used during **Reorder** (`POST /api/mobile/orders/reorder` → `order-view` calls `cart`'s `POST /api/internal/cart/add-to-cart`).
- **Body**:
  - Required: `storeCode`, `products[{plu*, qty}]`
  - Examples include: `customerId`, `selectedStoreCode` (Xpress/Food), `isConfirm` / `isConfirmPromoMessage` (Xtra), `promoQty` / `cartDetailId` / `productAdditionals[]` (Food)
- **Prerequisites**: No mandatory pre-call if `customerId`, `storeCode`, `selectedStoreCode`, and `products` are already known. Optionally look up `customerId` via `GET /api/internal/customer/phone-number/{phoneNumber}`.

### D. Internal Downstream Calls Executed Automatically During Add to Cart
*(Handled internally by `klik-cart` / `klik-cart-xpress`; not called manually by clients):*
- **Auth**: `GET /internal/jwk`
- **Customer**: `/api/internal/master/`, `/api/internal/address/`
- **Catalog**: `/api/internal/validate-plu`, `/api/internal/elastic/product-check` (or `/api/internal/elastic/product/product-check`), `/api/internal/purchase-limit/by-plu-list`, `/api/internal/store-detail` / `/api/internal/store/find-store-selected`
- **Store Integration / SD7**: `POST /api/internal/store/check-stock-multiple-store` → SD7 `/ecommerce_istore.asmx/ProcessByType`
- **Promo**: `POST /api/internal/promo-master/order-validation` (and `fair-validation` / `promo-hadiah`)
- **Cart General**: `/api/internal/cart-configuration`

---

## 4. Complete Directory of All 23 API Categories (404 Endpoints)

| # | Folder | Count | Summary of Endpoints |
|---|---|---|---|
| 1 | `Populate Product` | 8 | `POST /catalog-{xtra\|xpress\|food}/api/open/helper/populate-to-elastic` (`x-api-key*`) — populate products/stores to Elasticsearch by PLU or full sync |
| 2 | `customer` | 10 | Login, refresh-token, wishlist, OTP verify, internal block/unblock/status-block, customer master & Poinku lookup by `customerId`/`phoneNumber` |
| 3 | `cart` | 57 | `general` (5), `xtra` (15), `Xpress` (28), `Food` (9) — add/update/delete cart, cart detail/lite, checkout, stock check by cart state, PC `cart-info`/`validate`, TMH/Hadiah/DAB/Fair V2/use-promo/calculate-use-promo |
| 4 | `order` | 25 | Internal `POST /api/internal/order/create` (xpress/xtra/food), SD7/PC/WH callbacks, order list/detail, payment-info, reorder/validate reorder, complete, cancel payment, live tracking |
| 5 | `notification` | 3 | Mobile/WebApp notification list; internal `POST /api/internal/create-email` |
| 6 | `microsite` | 9 | Mudik coupon verify/form/email repush; CSV reports (`GET /api/open/csv/order/complete`, cancel partial/full); `GET /api/internal/promo/compare-promo-base` |
| 7 | `quota` | 31 | Internal quota deduct, `fair/promo-running-v2`, single-use coupon validate, unbook, cache clear; mobile fair/event/coupon redeem & list; BO quota & fair setup; external Poinku coupon |
| 8 | `promo` | 91 | Groceries (64), Virtual (8), Food (19) — `order-validation`, `fair-validation`, `coupon-validation`, `coupon-product-validation`, `deduct`, `best-promo`, `valid-promo-isp`, TRPR/BRIS/TRMA/ISP batch processing (`process-trpr` v1/v2), cache get/clear, BO promo CRUD/publish/cancel/export, mobile promo tray/base/hadiah/coupon |
| 9 | `promo-cashback` | 9 | Internal coupon `check-quota`, `book`, `book-v2`, `un-book`, `use`; consumer & debug endpoints (`GET /api/debug/process-promo-cashback/{promoCashbackId}/{serviceType}`) |
| 10 | `user` | 2 | Backoffice auth login & logout |
| 11 | `catalog` | 11 | Product get-by-promo-ids, update, detail, branch price, purchase limit; warehouse detail/update & sameday holiday upload/validation |
| 12 | `home` | 11 | BO product page CRUD/permalink/scheduler; mobile Xtra & Xpress home sections/event/product pages |
| 13 | `catalog-food` | 22 | Internal master product, elastic search/check, store, elastic populate schedulers; mobile store slot v1/v2, search nearest, store page, category, PDP |
| 14 | `catalog-xtra` | 15 | Schedulers; internal store detail, elastic/master product check/search/non-blacklist/validate PLU, populate to Elasticsearch |
| 15 | `mobile` | 2 | Product Detail Page, Search Result |
| 16 | `catalog-xpress` | 43 | Schedulers; internal `product-check`, master product, product pair/pasangan, purchase limit by PLU, store populate/find; mobile & webapp store slot v1/v2 (`GET /api/v2/mobile/stores/slot/{storeCode}/{mode}`), PDP, recommendations, search, category |
| 17 | `coverage-area` | 2 | `GET /api/mobile/area-auto-complete`, `POST /api/nearest` |
| 18 | `file-processor` | 1 | `GET /api/open/scheduler/sync-master-data/md-file-sync` |
| 19 | `refund` | 16 | External Xpress/Xtra inquiry & edit-order, edit signature helper, internal `get-refund-calculation`, Kafka topics, BO refunds, retry helpers, mobile cancel/detail, automation |
| 20 | `store-integration` | 1 | `POST /api/internal/store/check-stock-multiple-store` |
| 21 | `third-party` | 4 | Poinku `get-member-id-by-phone-number`, IPP Regular & Sameday, SD7 `ProcessByType` |
| 22 | `order-elastic` | 1 | `GET /api/general/back-office/order-cancel-status-constant` |
| 23 | `temp` | 29 | Feature flags (4), observability/redis/mongo tests (22), loadtest (2), `Calculate Promo Coupon Product` (1) |

---

## 5. Key Architecture & Flow Documentation Pages (`Docs`)

- **`BigPicture > Repo Services Dependencies > klikstoreintegration_dependencies`** — Full dependency map for `klik-store-integration` (PostgreSQL, PubSub/Kafka, SD7, IPP, Catalog, Order, Auth).
- **`BigPicture > Catalog Grocery`** — `OHC Services Integration`, `Promo - Catalog Integration`, `Home Content - Catalog Integration`, `Sync Grocery & Food Daily`, `Populate to Elasticsearch`.
- **`BigPicture > Transaction`** — Checkout flows (Xpress/Food, Xtra, COD, Flagship Food), `Poin Check Stock SD7`, `Flow Reversal`, `Flow Resend Sales Order`, `Kartonan`.
- **`BigPicture > Platform > Refund` & `Refund - Flow`** — Sequence diagrams (Xpress/Food/Xtra inquiry, partial edit, full cancel), `Payment Center-Refund Flow`, `Calculation Request/Response`.
- **`Sprint`** — `61874 - Coupon Integration` (Squad Promo), `63702 - [BE] Integration calculation converts PCS to CTN` (Squad Platform), `61040 Stockout Report` (Squad Core — Reorder / internal ATC).
