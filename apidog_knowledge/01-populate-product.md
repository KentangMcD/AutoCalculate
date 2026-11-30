# Folder 1/23: `Populate Product` (8 Endpoints)

- **Apidog Path**: `API > Populate Product` (`Xtra`, `Xpress`, `Food`)
- **Base URL (Dev Env)**: `https://api-klik-dev.klikindomaret.net`
- **Status**: `released` (all 8 endpoints)
- **Category Purpose**: Open Helper endpoints (authenticated via static `x-api-key`) used operationally to trigger indexing/re-indexing of product and store master data from PostgreSQL (`klik_catalog`) into **Elasticsearch** for **Xtra**, **Xpress**, and **Food**.

---

## Common Specification (All 8 Endpoints)

- **Required Header**: `x-api-key: <static-api-key>` (`string`, required)
- **Query / Path Params**: None
- **Response**: `200 OK` (`application/json`, `{}` in OpenAPI schema)

---

## Subfolder 1: `Xtra` (2 Endpoints)

### 1. Populate to elastic by plu (`Xtra`)
- **Endpoint**: `POST /catalog-xtra/api/open/helper/populate-to-elastic`
- **Apidog Slug**: `populate-to-elastic-by-plu-15100923e0`
- **Purpose**: Re-index specific Xtra PLUs into Elasticsearch (e.g., when a product or promo already exists in DB but is missing/stale on PDP or listing).
- **Request Body** (`application/json`, required): `array[string]` — e.g. `["20100813", "20092719", "20055356"]`
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; PLU master/price/promo records already synced in PostgreSQL `klik_catalog`.
  - **Downstream**: `klik-catalog-xtra` reads `klik_catalog` + calls Promo Service (`/api/internal/promo-master/best-promo`, `/api/internal/promo-master/promo-coupon`) → Kafka/PubSub topic `klik-product-populate` → upserts into Xtra Elasticsearch index (`klik-product-*`).

### 2. Populate all product to elastic (`Xtra`)
- **Endpoint**: `GET /catalog-xtra/api/open/helper/populate-all-product-to-elastic`
- **Apidog Slug**: `populate-all-product-to-elastic-15100924e0`
- **Purpose**: Trigger full re-index of all Xtra products into Elasticsearch.
- **Request Body**: None
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; full master data sync in `klik_catalog`.
  - **Downstream**: Same as #1 at full-catalog scale (`klik-catalog-xtra` → `klik_catalog` DB, Promo Service, Kafka/PubSub `klik-product-populate` / `populate-all-product`, Xtra ES index). Internal counterpart: `catalog-xtra > scheduler > Populate product to elastic parallel`.

---

## Subfolder 2: `Xpress` (3 Endpoints)

### 3. Populate to elastic by plu (`Xpress`)
- **Endpoint**: `POST /catalog-xpress/api/open/helper/populate-to-elastic`
- **Apidog Slug**: `populate-to-elastic-by-plu-15100925e0`
- **Purpose**: Re-index specific Xpress PLUs into Elasticsearch.
- **Request Body** (`application/json`, required): `array[string]` — e.g. `["20100813", "20092719", "20055356"]`
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; PLU & `promo_xpress` records already in `klik_catalog` DB.
  - **Downstream**: `klik-catalog-xpress` reads `klik_catalog` (`app.product`, `product_price`, `category`, `promo_xpress`, `product_page_active_xpress`, `purchase_limit`) + Promo Service (`/api/internal/promo-master/best-promo`, `/api/internal/promo-master/promo-coupon`) + ES `prdtk_final` → Kafka/PubSub `klik-product-xpress-populate-v1` / `klik-product-xpress-trigger-elastic` → Elasticsearch index `klik-product-xpress`.

### 4. Populate all product to elastic (`Xpress`)
- **Endpoint**: `GET /catalog-xpress/api/open/helper/populate-all-product-to-elastic`
- **Apidog Slug**: `populate-all-product-to-elastic-15100926e0`
- **Purpose**: Trigger full re-index of all Xpress products into Elasticsearch.
- **Request Body**: None
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; master product & `prdtk_final` sync completed.
  - **Downstream**: Same as #3 at full-catalog scale (`klik-catalog-xpress` → `klik_catalog`, Promo Service, Kafka/PubSub `klik-product-xpress-populate-v1` & `klik-product-xpress-trigger-elastic`, ES index `klik-product-xpress`). Internal counterpart: `catalog-xpress > scheduler > Populate Product Parallel to Elastic`.

### 5. Populate store to elastic (`Xpress`)
- **Endpoint**: `GET /catalog-xpress/api/open/helper/populate-store-to-elastic`
- **Apidog Slug**: `populate-store-to-elastic-15100927e0`
- **Purpose**: Re-index all Xpress stores into Elasticsearch.
- **Request Body**: None
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; store/warehouse & shipment config synced in `klik_catalog` (`warehouse`, `warehouse_detail`, `store_shipment`, `cluster_group`, `kelurahan`).
  - **Downstream**: `klik-catalog-xpress` → Kafka/PubSub `klik-store-xpress-populate-v1` → Elasticsearch store indices `klik-store-xpress` and `klik-allstore-xpress`. Internal single-store counterpart: `catalog-xpress > internal > store > Populate store by code`.

---

## Subfolder 3: `Food` (3 Endpoints)

### 6. Populate to elastic by plu (`Food`)
- **Endpoint**: `POST /catalog-food/api/open/helper/populate-to-elastic`
- **Apidog Slug**: `populate-to-elastic-by-plu-15100928e0`
- **Purpose**: Re-index specific Food PLUs into Elasticsearch.
- **Request Body** (`application/json`, required): `array[string]` — e.g. `["20068991"]`
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; Food product & `promo_food` records in `klik_catalog` DB (via daily MD sync or Flagship sync).
  - **Downstream**: `klik-catalog-food` reads `klik_catalog` DB + Promo Food service → Kafka/PubSub `klik-product-food-populate-v1` / `klik-product-food-trigger-elastic-v1` → Food product Elasticsearch index.

### 7. Populate all product to elastic (`Food`)
- **Endpoint**: `GET /catalog-food/api/open/helper/populate-all-product-to-elastic`
- **Apidog Slug**: `populate-all-product-to-elastic-15100929e0`
- **Purpose**: Trigger full re-index of all Food products into Elasticsearch.
- **Request Body**: None
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; Food master product data synced in `klik_catalog` DB.
  - **Downstream**: Same as #6 at full-catalog scale (`klik-catalog-food` → `klik_catalog`, Kafka/PubSub `klik-product-food-populate-v1` & `klik-product-food-trigger-elastic-v1`, Food product ES index). Internal counterpart: `catalog-food > internal > scheduler > Populate all product to Elastic`.

### 8. Populate store to elastic (`Food`)
- **Endpoint**: `GET /catalog-food/api/open/helper/populate-store-to-elastic`
- **Apidog Slug**: `populate-store-to-elastic-15100930e0`
- **Purpose**: Re-index all Food stores into Elasticsearch (including `special_slot_food`, `special_slot_food_start_hour`, `special_slot_food_end_hour` via `StoreFoodService.toStoreDoc`).
- **Request Body**: None
- **Dependencies**:
  - **Upstream / Prerequisites**: Static `x-api-key`; Food store records synced in `klik_catalog` (`app.store`).
  - **Downstream**: `klik-catalog-food` → reads `app.store` in `klik_catalog` → populates Food store Elasticsearch index. Internal counterparts: `catalog-food > internal > store > Populate by Store Code` and `scheduler > Populate all store to Elastic`.

---

## Architecture & Pipeline Context (from `Docs > BigPicture`)

### Daily Master Data Sync Pipeline (`Sync Grocery & Food Daily`)
1. **Temp Tables**: IT ECO uploads CSV to FTP (AWS S3) → calls `klik-file-processor` (`GET /api/open/scheduler/sync-master-data/md-file-sync`) → unzips per KTV → Kafka `sd4-process-upload-files` → `klik-sync-data-processor` writes `_temp` tables in `klik_catalog`.
2. **Master Tables & Elasticsearch**: IT ECO calls `klik-catalog-xtra` (`/api/open/klikidm/master-data-sync`) → Kafka `sync-catalog-init` → `klik-catalog-sync-md` updates master tables in `klik_catalog` → Kafka `sync-catalog-prdtk` → `klik-prdtk` populates `prdtk_final` in ES → Kafka `populate-all-product` → `klik-catalog-xtra` triggers ES population for **XTRA, XPRESS, and FOOD** products & stores.
3. **Food Flagship**: Seller Center uploads CSV to FTP/S3 → `klik-food-flagship-sync` writes temp → master tables in `klik_catalog` → triggers `klik-catalog-food-flagship` async populate to ES.

### Operational Monitoring & Consumers
- **DB Logs (`klik_catalog`)**: `master_sync_log`, `log_consumer` (`populate-all-product`, `klik-product-populate`, `klik-product-xpress-trigger-elastic`, `klik-product-xpress-populate-v1`, `klik-product-food-trigger-elastic-v1`, `klik-product-food-populate-v1`), `activity_log` (`type = 'MPSR-FOOD'`).
- **Downstream Consumers**: All Elasticsearch-backed search, PDP, category, store locator, home content, and cart `product-check` endpoints across Xtra, Xpress, and Food.
