"""
klik_api_client.py
Client Python lokal untuk mengeksekusi end-to-end API KlikIndomaret v2 (Xpress & Xtra):
  Login -> Address -> Delete Cart -> Search Store -> Add to Cart (+ Validasi Stok Real & Promo)
  -> Get Cart Detail -> Store Slot / Shipping List -> Checkout -> Payment Center (OctoPay / VA Mandiri)
  -> Get Order List -> Inquiry Refund & Edit Order / Available Qty -> Update Status -> Complete -> Logout
"""

import base64
import datetime
import hashlib
import hmac
import json
import os
import random
import re
import time
import urllib.parse
from typing import Any, Callable, Dict, List, Optional, Tuple

import requests
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

try:
    from local_secrets import DEFAULT_CREDENTIALS as LOCAL_DEFAULT_CREDENTIALS
except ImportError:
    LOCAL_DEFAULT_CREDENTIALS = {}

# Aktifkan dukungan warna ANSI di terminal Windows (PowerShell / CMD)
if os.name == "nt":
    os.system("")


class Colors:
    RESET = "\033[0m"
    BOLD = "\033[1m"
    DIM = "\033[2m"
    GREEN = "\033[92m"
    RED = "\033[91m"
    YELLOW = "\033[93m"
    CYAN = "\033[96m"
    BLUE = "\033[94m"
    MAGENTA = "\033[95m"


DEFAULT_APPS_HEADER = (
    '{"app_version":"2609100","device_class":"Phone","device_family":"samsung SMA546E",'
    '"device_id":"b77d41ac251ab131","os_name":"Android VANILLA_ICE_CREAM","os_version":"Android 15"}'
)


class KlikApiError(Exception):
    def __init__(self, step_name: str, message: str):
        self.step_name = step_name
        super().__init__(f"[Step: {step_name}] {message}")


def sort_object_keys(value: Any) -> Any:
    """Mengurutkan seluruh key dictionary secara alfabetis rekursif sesuai pre-request Postman."""
    if isinstance(value, list):
        return [sort_object_keys(item) for item in value]
    if isinstance(value, dict):
        return {k: sort_object_keys(value[k]) for k in sorted(value.keys())}
    return value


def extract_url_path(url: str) -> str:
    """Mengambil path URL tanpa query string (identik dengan pm.request.url.getPath())."""
    parsed = urllib.parse.urlsplit(url)
    path = parsed.path or "/"
    return path if path.startswith("/") else "/" + path


def sign_rsa_sha256(private_key_pem: str, text_to_sign: str) -> str:
    """Generate header `signature` menggunakan RSA-SHA256 (PKCS#1 v1.5) Base64."""
    normalized_pem = (private_key_pem or "").replace("\\n", "\n").replace("\r\n", "\n").strip()
    private_key = serialization.load_pem_private_key(normalized_pem.encode("utf-8"), password=None)
    sig_bytes = private_key.sign(
        text_to_sign.encode("utf-8"),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
    return base64.b64encode(sig_bytes).decode("ascii")


def sign_hmac_sha256(secret_key: str, text_to_sign: str) -> str:
    """Generate header `x-signature` menggunakan HMAC-SHA256 Base64."""
    digest = hmac.new(
        secret_key.encode("utf-8"),
        text_to_sign.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return base64.b64encode(digest).decode("ascii")


def sanitize_for_log(raw_text: Optional[str]) -> str:
    if not raw_text:
        return ""
    pattern = re.compile(
        r'("(?:password|apiPassword|walletPassword|apiKey|apiUser|clientId|client_id|'
        r'accessToken|refreshToken|rsa_private_key\w*|get_secret_key\w*|secret_key\w*|'
        r'static_key\w*|hmac_\w*)"\s*:\s*)"[^"]*"',
        re.IGNORECASE,
    )
    return pattern.sub(r'\1"***"', str(raw_text))


def truncate_str(text: Optional[str], max_len: int = 45000) -> str:
    s = str(text or "")
    return s[:max_len] + "...(truncated)" if len(s) > max_len else s


def build_unfiltered_curl(
    method: str,
    url: str,
    headers: Optional[Dict[str, str]],
    cookie_str: str = "",
    payload: Optional[str] = None,
) -> str:
    """Membangun perintah curl lengkap (tanpa filter/masking) untuk debugging ketika hit API error."""
    def sh_quote(val: str) -> str:
        return "'" + str(val).replace("'", "'\\''") + "'"

    parts = [f"curl {sh_quote(url)}", f"-X {method.upper()}"]
    hdrs = headers or {}
    for k, v in hdrs.items():
        if v is not None and str(v) != "":
            parts.append(f"-H {sh_quote(f'{k}: {v}')}")
    if cookie_str and not any(k.lower() == "cookie" for k in hdrs):
        parts.append(f"--cookie {sh_quote(cookie_str)}")
    if payload is not None and payload != "":
        parts.append(f"--data-raw {sh_quote(payload)}")
    return " \\\n  ".join(parts)


class KlikApiClient:
    def __init__(
        self,
        step_by_step: bool = False,
        timeout_sec: int = 45,
        timestamp_fn: Optional[Callable[[], str]] = None,
        session: Optional[requests.Session] = None,
        progress_callback: Optional[Callable[[int, str, str], None]] = None,
    ):
        self.step_by_step = step_by_step
        self.timeout_sec = timeout_sec
        self.timestamp_fn = timestamp_fn or (lambda: str(int(time.time() * 1000)))
        self.mobile_session = session or requests.Session()
        self.pc_session = session or requests.Session()
        self.progress_callback = progress_callback
        self.log_rows: List[List[Any]] = []
        self.hit_counter = 0
        self.current_step = "Inisialisasi"
        self._last_hit_unfiltered: Optional[Dict[str, Any]] = None

    def _upgrade_last_hit_to_unfiltered_error(self) -> None:
        """Jika sebuah step gagal setelah menerima HTTP 200 (validasi bisnis/assert), pastikan baris API Log
        terakhir untuk step tersebut di-upgrade ke full curl request & full response tanpa filter."""
        if not self._last_hit_unfiltered or not self.log_rows:
            return
        idx = self._last_hit_unfiltered.get("rowIndex")
        if idx is None or idx < 0 or idx >= len(self.log_rows):
            return
        row = self.log_rows[idx]
        if str(row[8]).upper() == "OK":
            row[8] = f"ERR_{row[7]}"
        row[9] = truncate_str(self._last_hit_unfiltered["curl"], 45000)
        row[10] = truncate_str(self._last_hit_unfiltered["response"], 45000)

    # =========================================================================
    # ENTRY POINT UTAMA
    # =========================================================================

    def execute(self, payload_from_sheet: Dict[str, Any], with_refund: bool = True) -> Dict[str, Any]:
        input_sheet_name = payload_from_sheet.get("inputSheetName", "Input")
        api_input = payload_from_sheet.get("apiInput", {})
        transactions = payload_from_sheet.get("transactions", [])
        promo_rules = payload_from_sheet.get("promoRules", [])
        api_config = payload_from_sheet.get("apiConfig", {})

        base_url = str(api_input.get("environment", "")).rstrip("/")
        service = api_input.get("service", "Xpress")
        is_xpress = service.lower() != "xtra"
        svc_cfg = api_config.get("xpress" if is_xpress else "xtra", {}) or {}
        general_cfg = api_config.get("general", {}) or {}
        sheet_creds = api_config.get("sheetCredentials", {}) or {}

        creds = dict(LOCAL_DEFAULT_CREDENTIALS)
        for k, v in sheet_creds.items():
            if v is not None and str(v).strip() != "":
                creds[k] = str(v).strip()

        signing = self._resolve_signing_credentials(base_url, creds)
        self._validate_credentials(signing, is_xpress, with_refund, creds)

        delay_ms = int(general_cfg.get("DELAY_MS_BETWEEN_STEPS") or 1000)
        raw_pm = str(api_input.get("paymentMethod") or "OctoPay").strip()
        payment_method = (
            "VA Mandiri"
            if ("mandiri" in raw_pm.lower() or "vtbmri" in raw_pm.lower())
            else "OctoPay"
        )

        ctx: Dict[str, Any] = {
            "inputSheetName": input_sheet_name,
            "baseUrl": base_url,
            "service": "Xpress" if is_xpress else "Xtra",
            "isXpress": is_xpress,
            "paymentMethod": payment_method,
            "cartPrefix": "/cart-xpress" if is_xpress else "/cart",
            "orderPrefix": "/order-xpress" if is_xpress else "/order",
            "svcCfg": svc_cfg,
            "generalCfg": general_cfg,
            "creds": creds,
            "signing": signing,
            "delaySec": max(delay_ms, 0) / 1000.0,
            "address": {
                "customerAddressId": self._to_num_or_none(svc_cfg.get("CUSTOMER_ADDRESS_ID")),
                "districtId": self._to_num_or_none(svc_cfg.get("DISTRICT_ID")),
                "latitude": self._to_num_or_none(svc_cfg.get("LATITUDE")),
                "longitude": self._to_num_or_none(svc_cfg.get("LONGITUDE")),
            },
            "storeCode": svc_cfg.get("STORE_CODE") or ("TJKT" if is_xpress else "TBLJ"),
            "store0": "",
            "cartId": None,
            "physicalStoreCode": svc_cfg.get("KODE_TOKO") or "",
            "slotDate": "",
            "slotOption": "",
            "totalHarga": 0,
            "salesOrderNo": "",
            "orderId": "",
            "transactionCode": "",
            "vaNumber": "-",
            "refundAmount": "",
            "phoneNumber": str(api_input.get("phoneNumber") or ""),
            "deviceId": general_cfg.get("DEVICE_ID") or "WA175576336667864389",
            "fcmId": general_cfg.get("FCM_ID") or "a731e1c748dd74d0bb5ef95d9bffb56205c4694e",
            "accessToken": "",
            "refreshToken": "",
            "userId": None,
            "fairDabPromoId": "",
            "loggedOut": False,
            "warnings": [],
        }

        print(f"\n{Colors.BOLD}{Colors.CYAN}{'=' * 76}{Colors.RESET}")
        print(
            f"{Colors.BOLD}🚀 MULAI EKSEKUSI LOKAL: {ctx['service']} | "
            f"{'CREATE SO & REFUND' if with_refund else 'CREATE SO ONLY'}{Colors.RESET}"
        )
        print(f"   Tab Input   : {Colors.BOLD}{input_sheet_name}{Colors.RESET}")
        print(f"   Environment : {Colors.CYAN}{base_url}{Colors.RESET} (Key Profile: {signing['envSuffix']})")
        print(f"   Payment     : {Colors.BOLD}{payment_method}{Colors.RESET}")
        print(f"   Phone       : {api_input.get('phoneNumber')}")
        print(f"{Colors.BOLD}{Colors.CYAN}{'=' * 76}{Colors.RESET}")

        try:
            # 1. Login Mobile
            login_data = self._login(ctx, api_input.get("phoneNumber", ""), api_input.get("password", ""))
            token = login_data.get("accessToken")
            if not token:
                raise KlikApiError("1. Login Mobile", "Login berhasil namun accessToken kosong.")
            ctx["accessToken"] = token
            ctx["refreshToken"] = login_data.get("refreshToken") or ""
            ctx["userId"] = self._extract_user_id_from_jwt(token) or self._to_int_or_none(login_data.get("customerId") or login_data.get("userId"))

            # 2. Get Primary Address
            self._fetch_primary_address(ctx, token)

            # 3. Delete Cart
            self._delete_cart(ctx, token)

            # 4. Search Store (Xpress — tanpa Inject Dummy Stock, menggunakan stok real toko)
            if is_xpress:
                self._search_store_xpress(ctx, token)

            # 5. Add to Cart (Base/Bundling) + Validasi Stok Real + Promo Items
            atc_data = self._add_base_items_to_cart(ctx, token, transactions)
            if atc_data.get("cartId"):
                ctx["cartId"] = atc_data["cartId"]
            sel_store = atc_data.get("selectedStore") or {}
            if sel_store.get("physicalStoreCode"):
                ctx["physicalStoreCode"] = sel_store["physicalStoreCode"]

            cart_detail = self._get_cart_detail(ctx, token, "6A. Get Cart Detail (Cek Stok Real)")
            self._validate_real_stock(ctx, transactions, cart_detail, check_all_items=False)
            self._apply_promo_items_to_cart(ctx, token, transactions, promo_rules, cart_detail)

            # 7. Get Cart Detail Final
            cart_detail = self._get_cart_detail(ctx, token, "7. Get Cart Detail")
            self._validate_real_stock(ctx, transactions, cart_detail, check_all_items=True)
            mapped_products = self._map_cart_products_for_checkout(cart_detail, ctx["storeCode"])
            cart_total = int(float(cart_detail.get("totalAmount") or 0))
            shipping_fee_raw = cart_detail.get("shippingFee")
            if shipping_fee_raw is not None and float(shipping_fee_raw) > 0:
                price_delivery = int(float(shipping_fee_raw))
            else:
                price_delivery = 5000 if cart_total < 59999 else 0
            ctx["totalHarga"] = cart_total + price_delivery

            # 8. Store Slot (Xpress) / Shipping List (Xtra)
            shipping_id = self._to_num_or_none(svc_cfg.get("SHIPPING_ID"))
            if is_xpress:
                self._fetch_store_slot_xpress(ctx, token)
                if not shipping_id:
                    shipping_id = 1
            elif not shipping_id:
                shipping_id = self._fetch_shipping_id_xtra(ctx, token, mapped_products)

            # 9, 10, 11. Checkout -> Get Payment Center Page -> Submit Payment (Lunas)
            checkout_res = self._checkout_cart(ctx, token, mapped_products, shipping_id)
            ctx["transactionCode"] = checkout_res["sctpcid"]
            self._submit_payment_center(ctx, checkout_res)

            # 12. Get Order List
            if ctx["delaySec"] > 0:
                time.sleep(ctx["delaySec"])
            order_info = self._fetch_latest_order(ctx, token)
            ctx["salesOrderNo"] = order_info["salesOrderNo"]
            ctx["orderId"] = order_info["orderId"]

            if not with_refund:
                if ctx["delaySec"] > 0:
                    time.sleep(ctx["delaySec"])
                self._logout(ctx, "13. Logout Mobile", strict=True)
                return {
                    "ok": True,
                    "salesOrderNo": ctx["salesOrderNo"],
                    "orderId": ctx["orderId"],
                    "transactionCode": ctx["transactionCode"],
                    "vaNumber": ctx["vaNumber"],
                    "refundAmount": ctx["refundAmount"],
                    "lastStatus": "PAID (LUNAS)",
                    "warnings": ctx["warnings"],
                    "logs": self.log_rows,
                }

            # 13 & 14. Inquiry Refund Amount -> Edit Order (Xpress) / Available Qty (Xtra)
            if ctx["delaySec"] > 0:
                time.sleep(ctx["delaySec"])
            refund_info = self._refund_order(ctx, transactions)
            if refund_info.get("refundAmount") != "" and refund_info.get("refundAmount") is not None:
                ctx["refundAmount"] = refund_info["refundAmount"]

            if refund_info.get("isFullRefund"):
                ctx["warnings"].append(
                    "Semua Qty Aktual = 0 (Full Refund), step update status pengiriman sampai tiba dilewati."
                )
                if ctx["delaySec"] > 0:
                    time.sleep(ctx["delaySec"])
                self._logout(ctx, "15. Logout Mobile", strict=True)
                return {
                    "ok": True,
                    "salesOrderNo": ctx["salesOrderNo"],
                    "orderId": ctx["orderId"],
                    "transactionCode": ctx["transactionCode"],
                    "vaNumber": ctx["vaNumber"],
                    "refundAmount": ctx["refundAmount"],
                    "lastStatus": "FULL REFUNDED",
                    "warnings": ctx["warnings"],
                    "logs": self.log_rows,
                }

            # 15. Update Order Status sampai Tiba
            if ctx["delaySec"] > 0:
                time.sleep(ctx["delaySec"])
            final_status = self._update_status_until_delivered(ctx, api_config)

            # 16. Complete Order
            auto_complete = str(general_cfg.get("AUTO_COMPLETE_ORDER") or "Y").upper() != "N"
            if auto_complete and ctx["orderId"]:
                if ctx["delaySec"] > 0:
                    time.sleep(ctx["delaySec"])
                self._complete_order(ctx, token)
                final_status = f"{final_status} -> COMPLETED"

            # 17. Logout Mobile (akhir flow)
            if ctx["delaySec"] > 0:
                time.sleep(ctx["delaySec"])
            self._logout(ctx, "17. Logout Mobile", strict=True)

            return {
                "ok": True,
                "salesOrderNo": ctx["salesOrderNo"],
                "orderId": ctx["orderId"],
                "transactionCode": ctx["transactionCode"],
                "vaNumber": ctx["vaNumber"],
                "refundAmount": ctx["refundAmount"],
                "lastStatus": final_status,
                "warnings": ctx["warnings"],
                "logs": self.log_rows,
            }

        except Exception as exc:
            failed_step = self.current_step
            err_msg = str(exc)
            if failed_step and failed_step not in err_msg:
                err_msg = f"[Step: {failed_step}] {err_msg}"
            # Pastikan baris API terakhir yang memicu error tercatat dengan full curl & response tanpa filter
            self._upgrade_last_hit_to_unfiltered_error()
            # Best-effort Logout jika sesi Login sudah terbuka sebelum error terjadi
            if ctx.get("accessToken") and not ctx.get("loggedOut"):
                try:
                    self._logout(ctx, "Cleanup: Logout Mobile", strict=False)
                except Exception:
                    pass
            return {
                "ok": False,
                "error": err_msg,
                "salesOrderNo": ctx["salesOrderNo"],
                "orderId": ctx["orderId"],
                "transactionCode": ctx["transactionCode"],
                "vaNumber": ctx["vaNumber"],
                "refundAmount": ctx["refundAmount"],
                "lastStatus": f"ERROR: {err_msg}",
                "warnings": ctx["warnings"],
                "logs": self.log_rows,
            }

    # =========================================================================
    # CREDENTIALS & STEP IMPLEMENTATIONS
    # =========================================================================

    def _resolve_signing_credentials(self, base_url: str, creds: Dict[str, str]) -> Dict[str, Any]:
        is_uat = bool(re.search(r"\buat\b|api-klik-uat", base_url, re.IGNORECASE))
        sfx = "UAT" if is_uat else "STAGING"
        rsa_key = creds.get(f"RSA_PRIVATE_KEY_{sfx}") or creds.get("RSA_PRIVATE_KEY") or ""
        get_key = creds.get(f"GET_SECRET_KEY_{sfx}") or creds.get("GET_SECRET_KEY") or ""
        hmac_sec = creds.get(f"SECRET_KEY_{sfx}") or creds.get("HMAC_SECRET_KEY") or ""
        hmac_sta = creds.get(f"STATIC_KEY_{sfx}") or creds.get("HMAC_STATIC_KEY") or ""
        return {
            "isUat": is_uat,
            "envSuffix": sfx,
            "rsaPrivateKey": rsa_key,
            "getSecretKey": get_key,
            "hmacSecretKey": hmac_sec,
            "hmacStaticKey": hmac_sta,
        }

    def _validate_credentials(
        self, signing: Dict[str, Any], is_xpress: bool, with_refund: bool, creds: Dict[str, str]
    ) -> None:
        sfx = signing["envSuffix"]
        if not signing["rsaPrivateKey"]:
            raise KlikApiError("Validasi Kredensial", f"RSA_PRIVATE_KEY_{sfx} belum terisi.")
        if not signing["getSecretKey"]:
            raise KlikApiError("Validasi Kredensial", f"GET_SECRET_KEY_{sfx} belum terisi.")
        if not signing["hmacSecretKey"]:
            raise KlikApiError("Validasi Kredensial", f"SECRET_KEY_{sfx} belum terisi.")
        if not signing["hmacStaticKey"]:
            raise KlikApiError("Validasi Kredensial", f"STATIC_KEY_{sfx} belum terisi.")
        if with_refund:
            if is_xpress:
                if not creds.get("SD7_EDIT_API_KEY") or not creds.get("SD7_EDIT_API_PASSWORD"):
                    raise KlikApiError("Validasi Kredensial", "SD7_EDIT_API_KEY / SD7_EDIT_API_PASSWORD kosong.")
                if not creds.get("SD7_STATUS_CLIENT_ID") or not creds.get("SD7_STATUS_PASSWORD"):
                    raise KlikApiError("Validasi Kredensial", "SD7_STATUS_CLIENT_ID / SD7_STATUS_PASSWORD kosong.")
            else:
                if not creds.get("WH_CLIENT_ID") or not creds.get("WH_PASSWORD"):
                    raise KlikApiError("Validasi Kredensial", "WH_CLIENT_ID / WH_PASSWORD kosong.")

    def _login(self, ctx: Dict[str, Any], phone: str, password: str) -> Dict[str, Any]:
        body = {
            "phoneNumber": str(phone),
            "password": str(password),
            "deviceId": ctx["deviceId"],
            "fcmId": ctx["fcmId"],
        }
        resp = self._post_mobile(
            ctx, "1. Login Mobile", f"{ctx['baseUrl']}/customer/api/mobile/authentication/login", body, None
        )
        self._assert_mobile_ok("1. Login Mobile", resp)
        return (resp["json"] or {}).get("data") or {}

    def _logout(self, ctx: Dict[str, Any], step_label: str = "17. Logout Mobile", strict: bool = True) -> None:
        if ctx.get("loggedOut"):
            return
        refresh_token = str(ctx.get("refreshToken") or "").strip()
        if not refresh_token:
            ctx["warnings"].append(f"{step_label} dilewati karena refreshToken kosong dari response Login.")
            ctx["loggedOut"] = True
            return

        body = {
            "phoneNumber": str(ctx["phoneNumber"]),
            "deviceId": str(ctx["deviceId"]),
            "fcmId": str(ctx["fcmId"]),
            "refreshToken": refresh_token,
        }
        resp = self._post_mobile(
            ctx,
            step_label,
            f"{ctx['baseUrl']}/customer/api/mobile/authentication/logout",
            body,
            ctx.get("accessToken") or None,
        )
        ctx["loggedOut"] = True
        if strict:
            self._assert_mobile_ok(step_label, resp)

    def _fetch_primary_address(self, ctx: Dict[str, Any], token: str) -> None:
        svc_path = "XPRESS" if ctx["isXpress"] else "XTRA"
        url = f"{ctx['baseUrl']}/customer/api/mobile/v2/address/{svc_path}"
        resp = self._get_mobile(ctx, "2. Get Address Info", url, token)
        j = resp["json"] or {}
        if resp["code"] >= 400 or str(j.get("status")) != "00":
            addr = ctx["address"]
            if addr["districtId"] and addr["latitude"] and addr["longitude"] and addr["customerAddressId"]:
                ctx["warnings"].append(f"Get Address Info gagal ({resp['code']}), memakai fallback API Config.")
                return
            self._assert_mobile_ok("2. Get Address Info", resp)

        content = ((j.get("data") or {}).get("content")) or []
        primary = next((it for it in content if it.get("primary") is True), content[0] if content else None)
        if primary:
            ctx["address"]["customerAddressId"] = primary.get("id")
            ctx["address"]["districtId"] = primary.get("masterAddressDistrictId")
            ctx["address"]["latitude"] = primary.get("lat")
            ctx["address"]["longitude"] = primary.get("lon")
        elif not ctx["address"]["customerAddressId"]:
            raise KlikApiError(
                "2. Get Address Info", f"Akun tidak memiliki alamat tersimpan untuk {svc_path}."
            )

    def _delete_cart(self, ctx: Dict[str, Any], token: str) -> None:
        url = f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/delete-cart"
        if ctx["isXpress"]:
            body = {
                "mode": ctx["svcCfg"].get("MODE") or "DELIVERY",
                "products": [],
                "storeCode": ctx["storeCode"],
            }
        else:
            body = {
                "latitude": str(ctx["address"]["latitude"] or ""),
                "longitude": str(ctx["address"]["longitude"] or ""),
                "storeCode": ctx["storeCode"],
            }
        resp = self._post_mobile(ctx, "3. Delete Cart", url, body, token)
        j = resp["json"] or {}
        if resp["code"] >= 400 or (j.get("status") is not None and str(j.get("status")) != "00"):
            ctx["warnings"].append(f"Delete Cart mengembalikan non-00 ({resp['text'][:120]}), lanjut ATC.")

    def _search_store_xpress(self, ctx: Dict[str, Any], token: str) -> None:
        q = urllib.parse.urlencode(
            {
                "districtId": ctx["address"]["districtId"] or "",
                "latitude": ctx["address"]["latitude"] or "",
                "longitude": ctx["address"]["longitude"] or "",
            }
        )
        url = f"{ctx['baseUrl']}/catalog-xpress/api/mobile/stores/search?{q}"
        resp = self._get_mobile(ctx, "4. Search Store Xpress", url, token)
        self._assert_mobile_ok("4. Search Store Xpress", resp)
        stores = ((resp["json"] or {}).get("data") or {}).get("storeList") or []
        if stores:
            ctx["store0"] = stores[0]
            if not ctx["physicalStoreCode"]:
                ctx["physicalStoreCode"] = stores[0]

    def _validate_real_stock(
        self,
        ctx: Dict[str, Any],
        transactions: List[Dict[str, Any]],
        cart_detail: Dict[str, Any],
        check_all_items: bool = False,
    ) -> None:
        """Memastikan seluruh PLU yang dibeli tersedia dengan stok real >= Qty Beli di toko."""
        expected_by_plu: Dict[str, int] = {}
        for it in transactions:
            pkt = str(it.get("packet") or "")
            qty_beli = int(float(it.get("qtyBeli") or 0))
            if qty_beli <= 0:
                continue
            if not check_all_items and not (self._pkt_is_non_paket(pkt) or self._pkt_is_bundling(pkt)):
                continue
            plu = str(it.get("plu") or "").strip()
            if plu:
                expected_by_plu[plu] = expected_by_plu.get(plu, 0) + qty_beli

        cart_products = (cart_detail or {}).get("products") or []
        cart_by_plu: Dict[str, Dict[str, Any]] = {}
        for p in cart_products:
            plu = str(p.get("plu") or "").strip()
            if not plu:
                continue
            rec = cart_by_plu.setdefault(plu, {"qty": 0, "stock": None, "isAvailable": True, "name": p.get("productName") or ""})
            item_qty = p.get("qty") if (p.get("qty") is not None and float(p.get("qty") or 0) > 0) else (p.get("promoQty") or 0)
            rec["qty"] += int(float(item_qty or 0))
            if p.get("stock") is not None:
                rec["stock"] = int(float(p.get("stock")))
            if p.get("isAvailable") is False:
                rec["isAvailable"] = False

        shortages: List[str] = []
        # Catatan jagaan stok toko KlikIndomaret:
        # Field `stock` pada get-cart-detail disamarkan oleh backend menjadi:
        #   0 = stok habis, >= 1 (biasanya 1) = stok tersedia (angka asli toko disembunyikan).
        # Maka stok dianggap habis/kurang jika: produk gagal masuk cart, qty masuk cart < qty diminta,
        # isAvailable == False, atau stock <= 0.
        if not check_all_items:
            for plu, req_qty in expected_by_plu.items():
                c_info = cart_by_plu.get(plu)
                if not c_info:
                    shortages.append(f"PLU {plu} (Diminta: {req_qty}, Masuk Cart: 0 / Tidak tersedia di toko)")
                elif (
                    c_info["isAvailable"] is False
                    or c_info["qty"] < req_qty
                    or (c_info["stock"] is not None and c_info["stock"] <= 0)
                ):
                    stk_lbl = c_info["stock"] if c_info["stock"] is not None else "N/A"
                    shortages.append(
                        f"PLU {plu} (Diminta: {req_qty}, Masuk Cart: {c_info['qty']}, Flag Stok: {stk_lbl}, Available: {c_info['isAvailable']})"
                    )
        else:
            for plu, c_info in cart_by_plu.items():
                if (
                    c_info["isAvailable"] is False
                    or c_info["qty"] <= 0
                    or (c_info["stock"] is not None and c_info["stock"] <= 0)
                ):
                    stk_lbl = c_info["stock"] if c_info["stock"] is not None else "N/A"
                    shortages.append(
                        f"PLU {plu} (Qty Cart: {c_info['qty']}, Flag Stok: {stk_lbl}, Available: {c_info['isAvailable']})"
                    )

        if shortages:
            raise KlikApiError(
                "Validasi Stok Real",
                "Stok real toko tidak mencukupi / produk habis: " + "; ".join(shortages),
            )

    def _build_location_fields(self, ctx: Dict[str, Any]) -> Dict[str, Any]:
        fields: Dict[str, Any] = {
            "districtId": str(ctx["address"]["districtId"] or ""),
            "latitude": str(ctx["address"]["latitude"] or ""),
            "longitude": str(ctx["address"]["longitude"] or ""),
            "storeCode": ctx["storeCode"],
        }
        if ctx["isXpress"]:
            fields["mode"] = ctx["svcCfg"].get("MODE") or "DELIVERY"
        return fields

    @staticmethod
    def _pkt_is_non_paket(pkt: str) -> bool:
        p = (pkt or "").strip().lower()
        return p in ("", "-", "non-paket", "non paket") or "upsell" in p

    @staticmethod
    def _pkt_is_bundling(pkt: str) -> bool:
        return "bundling" in (pkt or "").lower()

    @staticmethod
    def _pkt_is_phg(pkt: str) -> bool:
        p = (pkt or "").lower()
        return "phg" in p or "produk hadiah" in p

    @staticmethod
    def _pkt_is_product_tmh(pkt: str) -> bool:
        p = (pkt or "").lower()
        return ("tmh" in p or "tebus murah" in p) and ("fair" not in p and "ftm" not in p)

    @staticmethod
    def _pkt_is_fair_hadiah(pkt: str) -> bool:
        p = (pkt or "").lower()
        return "fair hadiah" in p or "fth" in p

    @staticmethod
    def _pkt_is_fair_tmh(pkt: str) -> bool:
        p = (pkt or "").lower()
        return "fair tebus murah" in p or "fair tmh" in p or "ftm" in p

    @classmethod
    def _pkt_is_any_gift_or_tmh(cls, pkt: str) -> bool:
        return (
            cls._pkt_is_phg(pkt)
            or cls._pkt_is_product_tmh(pkt)
            or cls._pkt_is_fair_hadiah(pkt)
            or cls._pkt_is_fair_tmh(pkt)
        )

    def _add_base_items_to_cart(
        self, ctx: Dict[str, Any], token: str, transactions: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        qty_by_plu: Dict[str, int] = {}
        for it in transactions:
            pkt = str(it.get("packet") or "")
            qty_beli = int(float(it.get("qtyBeli") or 0))
            if (self._pkt_is_non_paket(pkt) or self._pkt_is_bundling(pkt)) and qty_beli > 0:
                plu = str(it.get("plu") or "").strip()
                qty_by_plu[plu] = qty_by_plu.get(plu, 0) + qty_beli

        if not qty_by_plu:
            raise KlikApiError(
                "6. Add to Cart",
                "Tidak ada item Non-Paket/Bundling dengan Qty Beli > 0 pada tab Input.",
            )

        products = [{"plu": plu, "qty": str(qty)} for plu, qty in qty_by_plu.items()]
        body = dict(self._build_location_fields(ctx))
        body["products"] = products
        if not ctx["isXpress"] and ctx["address"]["customerAddressId"]:
            body["customerAddressId"] = ctx["address"]["customerAddressId"]

        url = f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/add-to-cart"
        resp = self._post_mobile(ctx, "6. Add to Cart (Base/Bundling)", url, body, token)
        self._assert_mobile_ok("6. Add to Cart (Base/Bundling)", resp)
        return ((resp["json"] or {}).get("data")) or {}

    def _get_cart_detail(self, ctx: Dict[str, Any], token: str, label: str = "7. Get Cart Detail") -> Dict[str, Any]:
        if ctx.get("fairDabPromoId"):
            body: Dict[str, Any] = dict(self._build_promo_loc_body(ctx))
            body["fairDabPromoId"] = ctx["fairDabPromoId"]
            if ctx.get("userId") is not None:
                body["userId"] = ctx["userId"]
        else:
            body = self._build_location_fields(ctx)
        url = f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/get-cart-detail"
        resp = self._post_mobile(ctx, label, url, body, token)
        self._assert_mobile_ok(label, resp)
        return ((resp["json"] or {}).get("data")) or {}

    def _apply_promo_items_to_cart(
        self,
        ctx: Dict[str, Any],
        token: str,
        transactions: List[Dict[str, Any]],
        promo_rules: List[Dict[str, Any]],
        cart_detail: Dict[str, Any],
    ) -> None:
        # 1. Kelompokkan seluruh item PHG / TMH / Fair Hadiah / Fair Tebus Murah berdasarkan kode promo
        gift_tmh_groups: Dict[str, List[Dict[str, Any]]] = {}
        group_packet_map: Dict[str, str] = {}
        for it in transactions:
            pkt = str(it.get("packet") or "")
            if not self._pkt_is_any_gift_or_tmh(pkt):
                continue
            parts = pkt.split("-")
            code = parts[-1].strip().upper() if len(parts) >= 2 else str(it.get("plu") or "").strip().upper()
            if not code:
                continue
            gift_tmh_groups.setdefault(code, []).append(it)
            group_packet_map.setdefault(code, pkt)

        # Proses grup promo hadiah/tebus murah yang memiliki minimal 1 item Qty Beli > 0
        active_groups = {
            code: items
            for code, items in gift_tmh_groups.items()
            if any(float(x.get("qtyBeli") or 0) > 0 for x in items)
        }
        if active_groups:
            self._apply_all_gift_and_tmh_groups(
                ctx, token, active_groups, group_packet_map, promo_rules or [], cart_detail
            )

        # 2. Proses Promo DAB (Redeem Kode Mapping jika ada -> Apply Promo DAB di Cart)
        dab_rules = [
            r
            for r in (promo_rules or [])
            if ("dab" in str(r.get("type") or "").lower() or "alat bayar" in str(r.get("type") or "").lower())
            and str(r.get("code") or "").strip() not in ("", "-")
        ]
        for idx, dab_rule in enumerate(dab_rules):
            # Jika ada beberapa baris DAB dengan kode mapping, redeem semuanya; apply DAB terakhir/pertama yang aktif
            apply_in_cart = (idx == len(dab_rules) - 1)
            self._apply_dab_promo(ctx, token, dab_rule, apply_in_cart=apply_in_cart)

    def _build_promo_loc_body(self, ctx: Dict[str, Any]) -> Dict[str, Any]:
        loc: Dict[str, Any] = {
            "storeCode": ctx["storeCode"],
            "mode": ctx["svcCfg"].get("MODE") or "DELIVERY",
            "customerAddressId": self._to_int_or_raw(ctx["address"]["customerAddressId"]),
            "districtId": self._to_int_or_raw(ctx["address"]["districtId"]),
            "latitude": self._to_float_or_raw(ctx["address"]["latitude"]),
            "longitude": self._to_float_or_raw(ctx["address"]["longitude"]),
        }
        return loc

    def _apply_all_gift_and_tmh_groups(
        self,
        ctx: Dict[str, Any],
        token: str,
        active_groups: Dict[str, List[Dict[str, Any]]],
        group_packet_map: Dict[str, str],
        promo_rules: List[Dict[str, Any]],
        cart_detail: Dict[str, Any],
    ) -> None:
        loc = self._build_promo_loc_body(ctx)
        rule_type_by_code = {
            str(r.get("code") or "").strip().upper(): str(r.get("type") or "").lower()
            for r in promo_rules
            if r.get("code")
        }

        # Klasifikasikan apakah grup promo cenderung Product-level (PHG / Product TMH) atau Fair-level (Fair Hadiah / Fair TMH)
        need_product_list = False
        need_fair_list = False
        group_prefer_fair: Dict[str, bool] = {}

        for code in active_groups:
            pkt = group_packet_map.get(code, "")
            rtype = rule_type_by_code.get(code, "")
            is_fair = (
                self._pkt_is_fair_hadiah(pkt)
                or self._pkt_is_fair_tmh(pkt)
                or "fair" in rtype
            )
            group_prefer_fair[code] = is_fair
            if is_fair:
                need_fair_list = True
            else:
                need_product_list = True

        product_candidates: Optional[List[Dict[str, Any]]] = None
        fair_candidates: Optional[List[Dict[str, Any]]] = None

        def fetch_product_candidates() -> List[Dict[str, Any]]:
            nonlocal product_candidates
            if product_candidates is not None:
                return product_candidates
            resp = self._post_mobile(
                ctx,
                "6A. Get Promo Hadiah / TMH List",
                f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/get-promo-hadiah",
                loc,
                token,
            )
            self._assert_mobile_ok("6A. Get Promo Hadiah / TMH List", resp)
            product_candidates = self._flatten_promo_list(
                (resp["json"] or {}).get("data"), ["listHadiah", "listTebusMurah", "hadiah", "tebusMurah", "content"]
            )
            return product_candidates

        def fetch_fair_candidates() -> List[Dict[str, Any]]:
            nonlocal fair_candidates
            if fair_candidates is not None:
                return fair_candidates
            resp = self._post_mobile(
                ctx,
                "6B. Get Promo Fair Hadiah / Tebus Murah List",
                f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/get-promo-tebus-murah-hadiah",
                loc,
                token,
            )
            self._assert_mobile_ok("6B. Get Promo Fair Hadiah / Tebus Murah List", resp)
            fair_candidates = self._flatten_promo_list(
                (resp["json"] or {}).get("data"), ["hadiah", "tebusMurah", "listHadiah", "listTebusMurah", "content"]
            )
            return fair_candidates

        if need_product_list:
            fetch_product_candidates()
        if need_fair_list:
            fetch_fair_candidates()

        products_in_cart = (cart_detail or {}).get("products") or []
        fallback_cd_id = (
            (products_in_cart[0].get("cartDetailId") or products_in_cart[0].get("id") or 0)
            if products_in_cart
            else 0
        )

        for code, grp_items in active_groups.items():
            prefer_fair = group_prefer_fair[code]
            plus_wanted = [str(x.get("plu") or "").strip() for x in grp_items if float(x.get("qtyBeli") or 0) > 0]

            matched: Optional[Dict[str, Any]] = None
            use_fair_endpoint = prefer_fair

            if prefer_fair:
                matched = self._find_matching_promo(fetch_fair_candidates(), code, plus_wanted)
                if not matched:
                    matched = self._find_matching_promo(fetch_product_candidates(), code, plus_wanted)
                    if matched:
                        use_fair_endpoint = False
            else:
                matched = self._find_matching_promo(fetch_product_candidates(), code, plus_wanted)
                if not matched:
                    matched = self._find_matching_promo(fetch_fair_candidates(), code, plus_wanted)
                    if matched:
                        use_fair_endpoint = True

            step_tag = "6B. Fair Hadiah/TMH" if use_fair_endpoint else "6A. PHG/TMH"
            if not matched:
                raise KlikApiError(
                    f"{step_tag} ({code})",
                    f"Promo '{code}' tidak ditemukan / belum eligible di daftar promo server untuk isi keranjang saat ini.",
                )

            root_cd_id = matched.get("cartDetailId") if matched.get("cartDetailId") is not None else fallback_cd_id
            desired_by_plu: Dict[str, int] = {}
            for it in grp_items:
                plu = str(it.get("plu") or "").strip()
                if plu:
                    desired_by_plu[plu] = desired_by_plu.get(plu, 0) + int(float(it.get("qtyBeli") or 0))

            server_targets = (
                matched.get("listItemTarget")
                or matched.get("itemTarget")
                or matched.get("products")
                or []
            )
            server_plu_set = {str(t.get("plu") or t.get("productCode") or "").strip() for t in server_targets}
            missing_plus = [p for p, q in desired_by_plu.items() if q > 0 and p not in server_plu_set]
            if missing_plus:
                raise KlikApiError(
                    f"{step_tag} ({code})",
                    f"PLU target {missing_plus} untuk promo '{code}' tidak ada pada kandidat hadiah/tebus murah server (tersedia: {sorted(server_plu_set)}).",
                )

            # Untuk Fair Hadiah / Fair TMH: jika server sudah pre-select hadiah default yang tidak dipilih di Input, hapus dulu
            if use_fair_endpoint:
                for st in server_targets:
                    st_plu = str(st.get("plu") or st.get("productCode") or "").strip()
                    want_qty = desired_by_plu.get(st_plu, 0)
                    srv_qty = int(float(st.get("promoQty") or st.get("qty") or 0))
                    cd_plu_id = st.get("cartDetailPluId") if st.get("cartDetailPluId") is not None else st.get("id")
                    if want_qty == 0 and srv_qty > 0 and cd_plu_id is not None:
                        del_body = dict(loc)
                        del_body["cartDetailId"] = root_cd_id
                        del_body["cartDetailPluId"] = cd_plu_id
                        del_resp = self._post_mobile(
                            ctx,
                            f"6B. Ganti/Hapus Default Hadiah ({code} - PLU {st_plu})",
                            f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/delete-cart/tebus-murah-hadiah",
                            del_body,
                            token,
                        )
                        self._assert_mobile_ok(f"6B. Ganti/Hapus Default Hadiah ({code})", del_resp)

            targets = self._reconcile_promo_targets(server_targets, desired_by_plu, is_product_hadiah=(not use_fair_endpoint))
            if not targets:
                raise KlikApiError(
                    f"{step_tag} ({code})",
                    f"Tidak ada item target valid yang dapat di-ATC untuk promo '{code}'.",
                )

            atc_body = dict(loc)
            atc_body.update(
                {
                    "promoId": matched.get("promoId") or matched.get("id"),
                    "promoCode": matched.get("promoCode") or code,
                    "cartDetailId": root_cd_id,
                    "listItemTarget": targets,
                }
            )
            atc_ep = "tebus-murah-hadiah" if use_fair_endpoint else "product-hadiah"
            atc_label = f"{step_tag} ATC/Ganti Hadiah ({atc_body['promoCode']})"
            atc_resp = self._post_mobile(
                ctx,
                atc_label,
                f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/add-to-cart/{atc_ep}",
                atc_body,
                token,
            )
            self._assert_mobile_ok(atc_label, atc_resp)

    @staticmethod
    def _is_coupon_already_claimed_msg(msg: str) -> bool:
        m = (msg or "").lower()
        keywords = (
            "sudah pernah",
            "sudah diklaim",
            "sudah ditukar",
            "telah ditukar",
            "telah diklaim",
            "sudah dimiliki",
            "sudah ada",
            "already redeem",
            "already claimed",
            "already exist",
        )
        return any(k in m for k in keywords)

    def _apply_dab_promo(
        self, ctx: Dict[str, Any], token: str, dab_rule: Dict[str, Any], apply_in_cart: bool = True
    ) -> None:
        raw_code = str(dab_rule.get("code") or "").strip()
        raw_mapping = str(dab_rule.get("kodeMapping") or "").strip()
        kode_mapping = "" if raw_mapping in ("-", "–", "—", "null", "None") else raw_mapping
        redeemed_promo_id: Optional[str] = None

        # 1. Jika ada Kode Mapping, tukarkan (redeem) lebih dulu di service /quota
        if kode_mapping:
            redeem_label = f"6C. Redeem Kode Mapping DAB ({kode_mapping})"
            redeem_body: Dict[str, Any] = {
                "couponCode": kode_mapping,
                "districtId": self._to_int_or_raw(ctx["address"]["districtId"]),
                "latitude": self._to_float_or_raw(ctx["address"]["latitude"]),
                "longitude": self._to_float_or_raw(ctx["address"]["longitude"]),
                "mode": ctx["svcCfg"].get("MODE") or "DELIVERY",
                "serviceType": "XPRESS" if ctx["isXpress"] else "XTRA",
                "storeCode": ctx["storeCode"],
            }
            redeem_resp = self._post_mobile(
                ctx,
                redeem_label,
                f"{ctx['baseUrl']}/quota/api/mobile/coupon/redeem",
                redeem_body,
                token,
            )
            rj = redeem_resp.get("json") or {}
            r_status = str(rj.get("status") or "")
            r_msg = str(rj.get("message") or redeem_resp.get("text") or "")

            if 200 <= redeem_resp["code"] < 400 and r_status == "00":
                rdata = rj.get("data")
                if isinstance(rdata, dict):
                    redeemed_promo_id = (
                        rdata.get("promoId")
                        or rdata.get("fairDabPromoId")
                        or rdata.get("fairPromoId")
                    )
            elif self._is_coupon_already_claimed_msg(r_msg):
                if self.log_rows:
                    self.log_rows[-1][8] = "OK_ALREADY_CLAIMED"
                    self.log_rows[-1][9] = truncate_str(sanitize_for_log(json.dumps(redeem_body)), 1500)
                self._last_hit_unfiltered = None
                ctx["warnings"].append(
                    f"Kode Mapping DAB '{kode_mapping}' sudah pernah diklaim di akun ini, lanjut Apply DAB."
                )
            else:
                self._assert_mobile_ok(redeem_label, redeem_resp)

        if not apply_in_cart:
            return

        # 2. Tentukan fairDabPromoId (dari hasil redeem -> cek list Non-Coupon -> konvensi FAIR + Kode Promo)
        loc = self._build_promo_loc_body(ctx)
        fair_dab_id = str(redeemed_promo_id or "").strip()

        if not fair_dab_id and not kode_mapping:
            list_body = {
                "fairDabPromoId": None,
                "fairExclusivePromoId": None,
                "districtId": loc["districtId"],
                "latitude": loc["latitude"],
                "longitude": loc["longitude"],
                "mode": loc["mode"],
                "storeCode": loc["storeCode"],
            }
            list_resp = self._post_mobile(
                ctx,
                "6C. List DAB (Non-Coupon)",
                f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/get-promo-diskon-alat-bayar?claimType=NON_COUPON",
                list_body,
                token,
            )
            lj = list_resp.get("json") or {}
            if 200 <= list_resp["code"] < 400 and str(lj.get("status")) == "00":
                candidates = self._flatten_promo_list(lj.get("data"), ["content", "fairDab", "listDab"])
                target_upper = raw_code.upper()
                matched = next(
                    (
                        p
                        for p in candidates
                        if str(p.get("promoCode") or p.get("code") or "").upper() == target_upper
                        or str(p.get("promoId") or p.get("id") or "").upper() in (target_upper, f"FAIR{target_upper}")
                    ),
                    None,
                )
                if matched:
                    fair_dab_id = str(matched.get("promoId") or matched.get("id") or "").strip()

        if not fair_dab_id:
            upper_code = raw_code.upper()
            fair_dab_id = upper_code if upper_code.startswith("FAIR") else f"FAIR{upper_code}"

        # 3. Apply Promo DAB ke Cart
        use_body: Dict[str, Any] = {
            "customerAddressId": loc["customerAddressId"],
            "districtId": loc["districtId"],
            "fairDabPromoId": fair_dab_id,
            "latitude": loc["latitude"],
            "longitude": loc["longitude"],
            "mode": loc["mode"],
            "storeCode": loc["storeCode"],
        }
        use_label = f"6C. Apply Promo DAB ({fair_dab_id})"
        use_resp = self._post_mobile(
            ctx,
            use_label,
            f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/use-promo-diskon-alat-bayar",
            use_body,
            token,
        )
        self._assert_mobile_ok(use_label, use_resp)
        ctx["fairDabPromoId"] = fair_dab_id

    def _fetch_store_slot_xpress(self, ctx: Dict[str, Any], token: str) -> None:
        phys = ctx["physicalStoreCode"] or ctx["store0"] or ctx["svcCfg"].get("KODE_TOKO") or "TREH"
        url = f"{ctx['baseUrl']}/catalog-xpress/api/mobile/stores/slot/{urllib.parse.quote(str(phys))}"
        resp = self._get_mobile(ctx, "8. Get Store Slot Xpress", url, token)
        self._assert_mobile_ok("8. Get Store Slot Xpress", resp)
        slots = (((resp["json"] or {}).get("data")) or {}).get("regularShippingSlots") or []
        if slots:
            ctx["slotDate"] = slots[0].get("date") or datetime.date.today().strftime("%Y-%m-%d")
            opts = slots[0].get("timeOptions") or []
            active_opt = next((t for t in opts if t.get("active") is True), opts[0] if opts else None)
            if active_opt:
                ctx["slotOption"] = active_opt.get("type") or ""

    def _fetch_shipping_id_xtra(
        self, ctx: Dict[str, Any], token: str, mapped_products: List[Dict[str, Any]]
    ) -> Any:
        body = {
            "storeCode": ctx["storeCode"],
            "customerAddressId": ctx["address"]["customerAddressId"],
            "latitude": ctx["address"]["latitude"],
            "longitude": ctx["address"]["longitude"],
            "products": mapped_products,
        }
        resp = self._post_mobile(
            ctx, "8. Get Shipping List Xtra", f"{ctx['baseUrl']}/cart/api/mobile/cart/shipping-list", body, token
        )
        self._assert_mobile_ok("8. Get Shipping List Xtra", resp)
        s_list = (((resp["json"] or {}).get("data")) or {}).get("shippingList") or []
        if s_list:
            return s_list[0].get("shippingId") or s_list[0].get("id") or 1
        return 1

    def _checkout_cart(
        self, ctx: Dict[str, Any], token: str, mapped_products: List[Dict[str, Any]], shipping_id: Any
    ) -> Dict[str, str]:
        if ctx["isXpress"]:
            body = {
                "customerAddressId": str(ctx["address"]["customerAddressId"] or ""),
                "districtId": str(ctx["address"]["districtId"] or ""),
                "latitude": str(ctx["address"]["latitude"] or ""),
                "longitude": str(ctx["address"]["longitude"] or ""),
                "mode": ctx["svcCfg"].get("MODE") or "DELIVERY",
                "products": mapped_products,
                "shippingId": str(shipping_id or "1"),
                "slotDate": ctx["slotDate"] or datetime.date.today().strftime("%Y-%m-%d"),
                "slotOption": ctx["slotOption"] or "",
                "storeCode": ctx["storeCode"],
            }
        else:
            body = {
                "customerAddressId": ctx["address"]["customerAddressId"],
                "lastDabStatus": "DEFAULT",
                "latitude": ctx["address"]["latitude"],
                "longitude": ctx["address"]["longitude"],
                "products": mapped_products,
                "shippingId": shipping_id or 1,
                "storeCode": ctx["storeCode"],
            }

        url = f"{ctx['baseUrl']}{ctx['cartPrefix']}/api/mobile/cart/checkout"
        resp = self._post_mobile(ctx, "9. Cart Checkout", url, body, token)
        self._assert_mobile_ok("9. Cart Checkout", resp)

        data = ((resp["json"] or {}).get("data")) or {}
        for amt_key in ("totalAmount", "grandTotal", "totalPayment", "totalBayar"):
            parsed_co_amt = self._parse_idr_amount(data.get(amt_key))
            if parsed_co_amt:
                ctx["totalHarga"] = parsed_co_amt
                break

        payment_url = data.get("urlPaymentMobileSiteView") or data.get("urlPaymentWebView") or ""
        q = {k.lower(): v for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(payment_url).query).items()}
        sctpcid = (q.get("sctpcid", [""])[0]) or data.get("transactionCode") or ""
        pcid = (q.get("pcid", [""])[0]) or "klikidmuat"

        if not payment_url or not sctpcid:
            raise KlikApiError(
                "9. Cart Checkout", f"urlPaymentMobileSiteView/SCTPCID tidak ditemukan: {resp['text'][:250]}"
            )

        m = re.match(r"^(https?://[^?]+?)/Payments", payment_url, re.IGNORECASE)
        pc_base = m.group(1) if m else payment_url.split("?")[0].rstrip("/")
        return {"paymentUrl": payment_url, "pcBaseUrl": pc_base, "sctpcid": sctpcid, "pcid": pcid}

    @staticmethod
    def _parse_idr_amount(raw: Any) -> Optional[int]:
        if raw is None or isinstance(raw, bool):
            return None
        if isinstance(raw, (int, float)):
            val = int(round(raw))
            return val if 100 <= val <= 500_000_000 else None
        s = str(raw).strip()
        if not s:
            return None
        s = re.sub(r"^(?:rp\.?|idr)\s*", "", s, flags=re.IGNORECASE).strip()
        val_opt: Optional[int] = None
        if re.fullmatch(r"\d+", s):
            val_opt = int(s)
        elif re.fullmatch(r"\d+[.,]\d{1,2}", s):
            val_opt = int(re.split(r"[.,]", s)[0])
        elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?", s):
            val_opt = int(s.split(",")[0].replace(".", ""))
        elif re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?", s):
            val_opt = int(s.split(".")[0].replace(",", ""))
        if val_opt is not None and 100 <= val_opt <= 500_000_000:
            return val_opt
        return None

    @classmethod
    def _extract_total_amount_from_pc_page(cls, html_text: str) -> Optional[Tuple[int, str]]:
        if not html_text:
            return None

        # 1. Cek elemen <input> hidden/text dengan id atau name TotalAmount / TotalBayar / GrandTotal
        primary_names = {"totalamount", "hdntotalamount", "txttotalamount", "total_amount", "hdn_total_amount"}
        secondary_names = {
            "totalbayar",
            "hdntotalbayar",
            "grandtotal",
            "hdngrandtotal",
            "totalpayment",
            "hdntotalpayment",
            "amounttopay",
        }
        secondary_match: Optional[Tuple[int, str]] = None
        for tag in re.findall(r"<input\b[^>]*>", html_text, flags=re.IGNORECASE):
            id_m = re.search(r'\bid\s*=\s*["\']([^"\']+)["\']', tag, flags=re.IGNORECASE)
            name_m = re.search(r'\bname\s*=\s*["\']([^"\']+)["\']', tag, flags=re.IGNORECASE)
            val_m = re.search(r'\bvalue\s*=\s*["\']([^"\']+)["\']', tag, flags=re.IGNORECASE)
            if not val_m:
                continue
            amt = cls._parse_idr_amount(val_m.group(1))
            if not amt:
                continue
            ident_id = (id_m.group(1).strip().lower() if id_m else "")
            ident_name = (name_m.group(1).strip().lower() if name_m else "")
            if ident_id in primary_names or ident_name in primary_names:
                return amt, f"input#{ident_id or ident_name}"
            if secondary_match is None and (ident_id in secondary_names or ident_name in secondary_names):
                secondary_match = (amt, f"input#{ident_id or ident_name}")
        if secondary_match:
            return secondary_match

        # 2. Cek variabel JS / JSON model di dalam halaman (mis. TotalAmount: "292700" / "TotalAmount": 292700)
        js_patterns = [
            (r'["\']?TotalAmount["\']?\s*[:=]\s*["\']?([0-9][0-9.,]*)["\']?', "js:TotalAmount"),
            (
                r'\b(?:totalAmount|grandTotal|GrandTotal|totalBayar|TotalBayar|totalPayment|TotalPayment)\b\s*[:=]\s*["\']?([0-9][0-9.,]*)["\']?',
                "js:totalVar",
            ),
            (
                r'\bdata-(?:total-?amount|grand-?total|total-?bayar|amount)\s*=\s*["\']([0-9][0-9.,]*)["\']',
                "attr:data-amount",
            ),
        ]
        for pat, src in js_patterns:
            for m in re.finditer(pat, html_text):
                amt = cls._parse_idr_amount(m.group(1))
                if amt:
                    return amt, src

        # 3. Cek teks tampilan ringkasan tagihan di HTML (mis. "Total Pembayaran Rp 292.700" / "Total Tagihan Rp292.700")
        visible = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", " ", html_text, flags=re.IGNORECASE | re.DOTALL)
        visible = re.sub(r"&nbsp;|&#160;", " ", visible, flags=re.IGNORECASE)
        visible = re.sub(r"<[^>]+>", " ", visible)
        visible = re.sub(r"\s+", " ", visible)
        vis_patterns = [
            r"(?:total\s*(?:pembayaran|tagihan|bayar)|grand\s*total)[^0-9]{0,45}?(?:rp\.?|idr)\s*([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{3,}(?:[.,][0-9]{1,2})?)",
            r"(?:total\s*(?:pembayaran|tagihan|bayar)|grand\s*total)\s*:?\s*([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{4,})",
        ]
        for pat in vis_patterns:
            m = re.search(pat, visible, flags=re.IGNORECASE)
            if m:
                amt = cls._parse_idr_amount(m.group(1))
                if amt:
                    return amt, "html:TotalPembayaran"

        return None

    def _submit_payment_center(self, ctx: Dict[str, Any], checkout_res: Dict[str, str]) -> None:
        page_resp = self._fetch_raw(
            ctx,
            "10. Get Payment Center Page",
            "GET",
            checkout_res["paymentUrl"],
            None,
            {},
            use_pc_session=True,
        )
        if page_resp["code"] >= 400:
            raise KlikApiError(
                "10. Get Payment Center Page", f"HTTP {page_resp['code']}: {page_resp['text'][:200]}"
            )

        extracted_pc = self._extract_total_amount_from_pc_page(page_resp.get("text") or "")
        if extracted_pc:
            pc_amt, pc_src = extracted_pc
            prev_amt = ctx["totalHarga"]
            ctx["totalHarga"] = pc_amt
            print(
                f"  {Colors.GREEN}💰 TotalAmount dari Payment Center Page ({pc_src}): Rp {pc_amt:,} "
                f"(estimasi cart sebelumnya: Rp {prev_amt:,}){Colors.RESET}"
            )
            if self.log_rows:
                self.log_rows[-1][10] = f"[TotalAmount PaymentCenter={pc_amt} via {pc_src}] " + str(
                    self.log_rows[-1][10]
                )[:1650]
        else:
            ctx["warnings"].append(
                f"TotalAmount tidak terdeteksi di HTML Payment Center Page, memakai fallback cart ({ctx['totalHarga']})."
            )
            if self.log_rows:
                self.log_rows[-1][10] = f"[TotalAmount Fallback={ctx['totalHarga']}] " + str(
                    self.log_rows[-1][10]
                )[:1650]

        g = ctx["generalCfg"]
        is_mandiri = "mandiri" in ctx["paymentMethod"].lower() or "vtbmri" in ctx["paymentMethod"].lower()
        va_prefix = str(g.get("MANDIRI_VA_PREFIX") or "70001").strip()

        if is_mandiri:
            pay_code = g.get("MANDIRI_PAYMENT_TYPE_CODE") or "VTBMRI"
            pay_name = g.get("MANDIRI_PAYMENT_TYPE_NAME") or "Mandiri VA"
            ctx["vaNumber"] = f"{va_prefix}{ctx['phoneNumber']}"
            submit_step_label = "11A. Submit Payment (Generate VA Mandiri)"
        else:
            pay_code = g.get("PAYMENT_TYPE_CODE") or "RKPON"
            pay_name = g.get("PAYMENT_TYPE_NAME") or "CIMB Niaga Rekening Ponsel (Octo Pay)"
            ctx["vaNumber"] = "-"
            submit_step_label = "11. Submit Payment (OctoPay Lunas)"

        # Delay wajib minimal 3 detik sebelum hit API ke-11 Submit Payment agar sesi Payment Center siap
        pre_submit_delay = max(3.0, float(ctx.get("delaySec") or 0))
        print(f"  {Colors.DIM}⏳ Menunggu {pre_submit_delay:.0f} detik sebelum hit {submit_step_label}...{Colors.RESET}")
        if self.progress_callback:
            try:
                self.progress_callback(
                    self.hit_counter,
                    f"Menunggu {int(pre_submit_delay)}s sebelum {submit_step_label}",
                    str(ctx.get("salesOrderNo") or ""),
                )
            except Exception:
                pass
        time.sleep(pre_submit_delay)

        submit_url = f"{checkout_res['pcBaseUrl']}/Payments/SubmitPayment?SCTPCID={urllib.parse.quote(checkout_res['sctpcid'])}"
        submit_body = {
            "PaymentTypeCode": pay_code,
            "TotalAmount": str(ctx["totalHarga"]),
            "Token": "",
            "IsCoupon": "0",
            "IsPaymentPartial": 0,
            "WalletAmmount": "0",
            "WalletPassword": "",
            "IsVA": False,
            "PaymentTypeName": pay_name,
            "IsFlashSale": "False",
            "emailCustomer": g.get("PAYMENT_EMAIL") or "m.andreansyahtesting@gmail.com",
            "CashTag": "",
            "useCoin": False,
            "usePoint": False,
            "partialPointOVO": "0",
            "partialGopaySaldo": "0",
            "PartialGopayLaterSaldo": "0",
            "potentialCoinShopee": "0",
            "Source": g.get("PAYMENT_SOURCE") or "MobileSite-Ios",
            "Client": checkout_res["pcid"] or "klikidmuat",
            "isTenorFullPayment": True,
        }
        submit_resp = self._fetch_raw(
            ctx,
            submit_step_label,
            "POST",
            submit_url,
            json.dumps(submit_body, separators=(",", ":"), ensure_ascii=False),
            {"Content-Type": "application/json"},
            use_pc_session=True,
        )
        sj = submit_resp["json"] or {}
        if submit_resp["code"] >= 400 or (
            sj.get("ResponseMessage") and str(sj.get("ResponseMessage")).lower() != "success"
        ):
            raise KlikApiError(
                submit_step_label,
                f"HTTP {submit_resp['code']}: {sj.get('ResponseMessage') or submit_resp['text'][:250]}",
            )

        if not is_mandiri:
            return

        # Jika response SubmitPayment mengembalikan nomor VA eksplisit, gunakan; jika tidak tetap '70001' + phoneNumber
        for k in ("VANumber", "vaNumber", "PaymentCode", "paymentCode"):
            val = sj.get(k) or ((sj.get("Data") or sj.get("data") or {}) if isinstance(sj.get("Data") or sj.get("data"), dict) else {}).get(k)
            if val and str(val).strip().isdigit():
                ctx["vaNumber"] = str(val).strip()
                break

        mandiri_base = str(
            g.get("MANDIRI_BASE_URL") or "https://payment-beta-uat.klikindomaret.net"
        ).rstrip("/")

        if ctx["delaySec"] > 0:
            time.sleep(ctx["delaySec"])

        # Step 11B: Mandiri VA Inquiry
        inq_dt = datetime.datetime.now().strftime("%m%d%H%M%S")
        inquiry_body = {
            "InquiryRequest": {
                "language": "00",
                "trxDateTime": inq_dt,
                "transmissionDateTime": inq_dt,
                "companyCode": va_prefix,
                "channelID": "11",
                "billKey1": ctx["vaNumber"],
                "billKey2": str(ctx["totalHarga"]),
                "billKey3": "",
                "reference1": "BEIIIDJA",
                "reference2": "",
                "reference3": "",
            }
        }
        inq_resp = self._post_json(
            ctx,
            f"11B. Mandiri VA Inquiry ({ctx['vaNumber']})",
            f"{mandiri_base}/payment-center-mandiri/api/Mandiri/Inquiry",
            inquiry_body,
        )
        self._assert_mandiri_ok("11B. Mandiri VA Inquiry", inq_resp)

        resolved_amount = self._extract_mandiri_bill_amount(inq_resp["json"], str(ctx["totalHarga"]))

        if ctx["delaySec"] > 0:
            time.sleep(ctx["delaySec"])

        # Step 11C: Mandiri VA Payment (Lunas)
        pay_dt = datetime.datetime.now().strftime("%m%d%H%M%S")
        rand_trx_id = str(random.randint(100000000, 999999999))
        rand_ref1 = str(random.randint(1, 9)) + "".join(random.choices("0123456789", k=29))
        payment_body = {
            "paymentRequest": {
                "language": "01",
                "trxDateTime": pay_dt,
                "transmissionDateTime": pay_dt,
                "companyCode": va_prefix,
                "channelID": "11",
                "billKey1": ctx["vaNumber"],
                "billKey2": "1234567890",
                "billKey3": "",
                "paidBills": {
                    "string": ["01"]
                },
                "paymentAmount": str(resolved_amount),
                "currency": "360",
                "transactionID": rand_trx_id,
                "reference1": rand_ref1,
                "reference2": "582ac67e4db5363c1df98e83b7d2cde9",
                "reference3": "",
            }
        }
        pay_resp = self._post_json(
            ctx,
            f"11C. Mandiri VA Payments ({ctx['vaNumber']})",
            f"{mandiri_base}/payment-center-mandiri/api/Mandiri/Payments",
            payment_body,
        )
        self._assert_mandiri_ok("11C. Mandiri VA Payments", pay_resp)

    @staticmethod
    def _extract_mandiri_bill_amount(inq_json: Any, fallback_amount: str) -> str:
        """Mengambil nominal tagihan aktual (termasuk biaya admin VA jika ada) dari response Mandiri Inquiry."""
        if not isinstance(inq_json, dict):
            return fallback_amount

        def _clean_amt(raw_val: Any) -> Optional[str]:
            if raw_val is None:
                return None
            s = str(raw_val).strip()
            if not s:
                return None
            # Jika dikembalikan dalam format '50000.00', ambil bagian bulat Rupiah-nya
            if re.match(r"^\d+\.0+$", s):
                s = s.split(".")[0]
            if s.isdigit() and int(s) > 0:
                return str(int(s))
            return None

        # Telusuri struktur umum InquiryResponse Mandiri H2H
        containers = [
            inq_json,
            inq_json.get("InquiryResponse"),
            inq_json.get("inquiryResponse"),
            inq_json.get("data"),
        ]
        for c in containers:
            if not isinstance(c, dict):
                continue
            for key in ("billAmount", "BillAmount", "totalAmount", "TotalAmount", "amount", "Amount"):
                cleaned = _clean_amt(c.get(key))
                if cleaned:
                    return cleaned
            bill_details = c.get("billDetails") or c.get("BillDetails")
            if isinstance(bill_details, dict):
                bd_list = bill_details.get("BillDetail") or bill_details.get("billDetail") or []
                if isinstance(bd_list, dict):
                    bd_list = [bd_list]
                if isinstance(bd_list, list):
                    for bd in bd_list:
                        if isinstance(bd, dict):
                            cleaned = _clean_amt(bd.get("billAmount") or bd.get("BillAmount"))
                            if cleaned:
                                return cleaned
        return fallback_amount

    @staticmethod
    def _assert_mandiri_ok(step_name: str, resp: Dict[str, Any]) -> None:
        if resp["code"] >= 400:
            raise KlikApiError(step_name, f"HTTP {resp['code']}: {resp['text'][:300]}")
        j = resp["json"]
        if isinstance(j, dict):
            root = (
                j.get("InquiryResponse")
                or j.get("inquiryResponse")
                or j.get("paymentResponse")
                or j.get("PaymentResponse")
                or j
            )
            if isinstance(root, dict):
                st = root.get("status") or root.get("Status")
                if isinstance(st, dict):
                    is_err = st.get("isError")
                    err_code = st.get("errorCode")
                    desc = st.get("statusDescription") or st.get("errorMessage") or ""
                    if is_err is True or (err_code is not None and str(err_code) not in ("00", "0", "")):
                        raise KlikApiError(step_name, f"Mandiri Error ({err_code}): {desc or resp['text'][:250]}")

    def _fetch_latest_order(self, ctx: Dict[str, Any], token: str) -> Dict[str, str]:
        until_date = ctx["slotDate"] or datetime.date.today().strftime("%Y-%m-%d")
        body = {
            "from": "1970-01-01",
            "orderType": "XPRESS" if ctx["isXpress"] else "XTRA",
            "page": 0,
            "size": 100,
            "status": [],
            "until": until_date,
        }
        url = f"{ctx['baseUrl']}/order-es/api/mobile/get-order-list"
        resp = self._post_mobile(ctx, "12. Get Order List", url, body, token)
        self._assert_mobile_ok("12. Get Order List", resp)
        content = ((((resp["json"] or {}).get("data")) or {}).get("orderBeanList") or {}).get("content") or []

        if not content:
            time.sleep(2.0)
            resp = self._post_mobile(ctx, "12. Get Order List (Retry)", url, body, token)
            self._assert_mobile_ok("12. Get Order List (Retry)", resp)
            content = ((((resp["json"] or {}).get("data")) or {}).get("orderBeanList") or {}).get("content") or []

        if not content:
            raise KlikApiError("12. Get Order List", "Order tidak ditemukan setelah Submit Payment.")

        return {
            "salesOrderNo": content[0].get("salesOrderNo") or "",
            "orderId": content[0].get("orderId") or "",
        }

    def _refund_order(self, ctx: Dict[str, Any], transactions: List[Dict[str, Any]]) -> Dict[str, Any]:
        agg: Dict[str, Dict[str, Any]] = {}
        for it in transactions:
            plu = str(it.get("plu") or "").strip()
            if not plu:
                continue
            entry = agg.setdefault(plu, {"plu": plu, "qtyBefore": 0, "qtyAfter": 0})
            entry["qtyBefore"] += int(float(it.get("qtyBeli") or 0))
            entry["qtyAfter"] += int(float(it.get("qtyAktual") or 0))

        aggregated = list(agg.values())
        total_after = sum(x["qtyAfter"] for x in aggregated)
        is_full_refund = total_after == 0
        diff_items = [x for x in aggregated if x["qtyAfter"] < x["qtyBefore"]]
        reason = ctx["generalCfg"].get("REFUND_REASON") or "Expired Product"

        if not diff_items:
            ctx["warnings"].append("Semua Qty Aktual == Qty Beli, step Refund dilewati.")
            return {"isFullRefund": False, "skipped": True, "refundAmount": 0}

        if ctx["isXpress"]:
            items_payload = [
                {
                    "PLU": it["plu"],
                    "PromoCode": "string",
                    "QtyAfter": it["qtyAfter"],
                    "QtyBefore": it["qtyBefore"],
                    "QtyAfterKonversi": None,
                    "QtyBeforeKonversi": None,
                }
                for it in diff_items
            ]
            inq_body = {
                "ApiKey": ctx["creds"]["SD7_EDIT_API_KEY"],
                "ApiPassword": ctx["creds"]["SD7_EDIT_API_PASSWORD"],
                "OrderNo": ctx["salesOrderNo"],
                "RpBayar": str(ctx["totalHarga"]),
                "Items": items_payload,
            }
            inq_resp = self._post_json(
                ctx,
                "13. Inquiry Refund Amount",
                f"{ctx['baseUrl']}/order-xpress/api/open/v1/store/inquiry-refund-amount",
                inq_body,
            )
            ij = inq_resp["json"] or {}
            if (
                inq_resp["code"] >= 400
                or not ij
                or (ij.get("RespCode") is not None and str(ij.get("RespCode")) != "00")
                or ij.get("IsSuccess") is False
            ):
                raise KlikApiError(
                    "13. Inquiry Refund Amount", f"HTTP {inq_resp['code']}: {inq_resp['text'][:300]}"
                )

            raw_detail = ij.get("RespDetail")
            if isinstance(raw_detail, str):
                res_detail = json.loads(raw_detail)
            elif isinstance(raw_detail, dict):
                res_detail = raw_detail
            else:
                res_detail = ij.get("data") or ij

            refund_sig = res_detail.get("signature") or ""
            refund_amt = res_detail.get("refund", 0)
            refund_order_no = res_detail.get("trxId") or ctx["salesOrderNo"]

            edit_body = {
                "APIKey": ctx["creds"]["SD7_EDIT_API_KEY"],
                "APIPassword": ctx["creds"]["SD7_EDIT_API_PASSWORD"],
                "OrderNo": refund_order_no,
                "Signature": refund_sig,
                "AmountEdited": refund_amt,
                "RefundReason": reason,
                "Items": items_payload,
            }
            edit_resp = self._post_json(
                ctx,
                "14. Edit Order (Partial Refund)",
                f"{ctx['baseUrl']}/order-xpress/api/open/v1/store/edit-order",
                edit_body,
            )
            ej = edit_resp["json"] or {}
            if edit_resp["code"] >= 400 or ej.get("IsSuccess") is False or (
                ej.get("RespCode") is not None and str(ej.get("RespCode")) != "00"
            ):
                raise KlikApiError(
                    "14. Edit Order (Partial Refund)", f"HTTP {edit_resp['code']}: {edit_resp['text'][:300]}"
                )
            return {"isFullRefund": is_full_refund, "skipped": False, "refundAmount": refund_amt}

        # Xtra Available Quantity
        avail_body = {
            "ClientID": ctx["creds"]["WH_CLIENT_ID"],
            "Password": ctx["creds"]["WH_PASSWORD"],
            "NO_PESANAN": ctx["salesOrderNo"],
            "STATUS": "01",
            "CONFIRM_ACTION": reason,
            "Products": [
                {
                    "KODE_PLU": it["plu"],
                    "QTY": it["qtyAfter"],
                    "KETERANGAN": "Stok tidak mencukupi" if it["qtyAfter"] < it["qtyBefore"] else "",
                }
                for it in aggregated
            ],
            "REASON": reason,
        }
        avail_resp = self._post_json(
            ctx,
            "14. Xtra Edit Order (Available Qty)",
            f"{ctx['baseUrl']}/order/api/open/v1/order/available-quantity",
            avail_body,
        )
        aj = avail_resp["json"] or {}
        if avail_resp["code"] >= 400 or aj.get("IsSuccess") is False:
            raise KlikApiError(
                "14. Xtra Edit Order (Available Qty)", f"HTTP {avail_resp['code']}: {avail_resp['text'][:300]}"
            )
        return {"isFullRefund": is_full_refund, "skipped": False, "refundAmount": ""}

    def _update_status_until_delivered(self, ctx: Dict[str, Any], api_config: Dict[str, Any]) -> str:
        now_dt = datetime.datetime.now()
        add_time = now_dt.strftime("%d%m%Y")

        if ctx["isXpress"]:
            steps = api_config.get("xpressStatuses") or [
                {"status": "1.2", "deskripsi": "Pesanan diproses"},
                {"status": "1.2.3", "deskripsi": "Pesanan siap diantar"},
                {"status": "1.2.3.0", "deskripsi": "Driver Assigned (Menuju lokasi jemput)"},
                {"status": "1.2.3.0.1", "deskripsi": "Pesanan dalam perjalanan"},
                {"status": "1.2.3.3", "deskripsi": "Driver sudah tiba di tujuan"},
            ]
            kode_toko = ctx["physicalStoreCode"] or ctx["store0"] or ctx["svcCfg"].get("KODE_TOKO") or "TREH"
            last_label = ""
            for idx, st in enumerate(steps):
                ts = datetime.datetime.now().strftime("%Y/%m/%d %H:%M:%S")
                body = {
                    "TrxID": ctx["salesOrderNo"],
                    "ClientID": ctx["creds"]["SD7_STATUS_CLIENT_ID"],
                    "Password": ctx["creds"]["SD7_STATUS_PASSWORD"],
                    "KodeToko": kode_toko,
                    "AddTime": add_time,
                    "ErrCode": "",
                    "ErrDetail": "",
                    "Status": str(st["status"]),
                    "Deskripsi": st.get("deskripsi") or "",
                    "Keterangan": "",
                    "UpdTime": ts,
                    "TanggalCetakStruk": ts,
                    "IsExpired": False,
                    "AlasanTerlambat": None,
                    "NamaPenerima": "",
                    "Sumber": None,
                    "VerificationPin": "",
                    "MaxPickUpDate": None,
                    "AmountCancel": 0.0,
                    "SignatureCancelOrder": "",
                    "DeliveryCancelReason": "",
                    "FinalAmount": None,
                    "Nama_Driver": "",
                    "Nomor_Telepon": "",
                    "Plat_Nomor_Kendaraan": "",
                    "Nama_Toko": "",
                }
                step_name = f"15.{idx + 1} Xpress Status {st['status']} ({st.get('deskripsi', '')})"
                resp = self._post_json(
                    ctx, step_name, f"{ctx['baseUrl']}/order-xpress/api/open/v1/store/update-order-status", body
                )
                rj = resp["json"] or {}
                if resp["code"] >= 400 or rj.get("IsSuccess") is False or (
                    rj.get("RespCode") is not None and str(rj.get("RespCode")) != "00"
                ):
                    raise KlikApiError(step_name, f"HTTP {resp['code']}: {resp['text'][:250]}")
                last_label = f"{st['status']} - {st.get('deskripsi', '')}"
                if idx < len(steps) - 1 and ctx["delaySec"] > 0:
                    time.sleep(ctx["delaySec"])
            return last_label

        # Xtra Status Sequence
        steps = api_config.get("xtraStatuses") or [
            {
                "action": "PROSES",
                "statusNumber": "3.1",
                "statusDesc": "Pesanan sedang diproses",
                "statusDescDetail": "Cetak stiker pesanan",
            },
            {"action": "LIVE_TRACKING", "statusNumber": None, "statusDesc": "Update Live Tracking IPP", "statusDescDetail": ""},
            {
                "action": "PDK",
                "statusNumber": None,
                "statusDesc": "Pesanan diterima kurir (No. AWB: {{NO_AWB}})",
                "statusDescDetail": "Pesanan diterima Expedisi (No. AWB: {{NO_AWB}})",
            },
            {
                "action": "CDS",
                "statusNumber": None,
                "statusDesc": "Pesanan sudah tiba di tujuan, diterima yang bersangkutan",
                "statusDescDetail": "Driver sudah tiba ditujuan",
            },
        ]
        no_awb = ctx["svcCfg"].get("NO_AWB") or "AWB178883958518021394"
        last_label = ""
        for idx, st in enumerate(steps):
            ts = datetime.datetime.now().strftime("%Y/%m/%d %H:%M:%S")
            action_up = str(st.get("action") or "").upper()
            if action_up == "LIVE_TRACKING":
                track_body = {
                    "ApiUser": ctx["creds"].get("IPP_TRACKING_API_USER") or "IPP",
                    "ApiKey": ctx["creds"].get("IPP_TRACKING_API_KEY") or "",
                    "OrderNo": ctx["salesOrderNo"],
                    "TrackNum": ctx["svcCfg"].get("TRACK_NUM") or "36625361",
                    "TrackingUrl": ctx["svcCfg"].get("TRACKING_URL") or "",
                    "UpdateTime": ts,
                }
                step_name = f"15.{idx + 1} Xtra Live Tracking"
                resp = self._post_json(ctx, step_name, f"{ctx['baseUrl']}/order/api/open/v1/live-tracking", track_body)
                if resp["code"] >= 400 or (resp["json"] or {}).get("IsSuccess") is False:
                    raise KlikApiError(step_name, f"HTTP {resp['code']}: {resp['text'][:250]}")
                last_label = "LIVE_TRACKING"
            else:
                is_courier = action_up in ("PDK", "CDS")
                desc = str(st.get("statusDesc") or "").replace("{{NO_AWB}}", no_awb)
                detail = str(st.get("statusDescDetail") or "").replace("{{NO_AWB}}", no_awb)
                body = {
                    "ClientID": ctx["creds"]["WH_CLIENT_ID"],
                    "Password": ctx["creds"]["WH_PASSWORD"],
                    "NO_PESANAN": ctx["salesOrderNo"],
                    "STATUS": st.get("action"),
                    "STATUS_DESC": desc,
                    "STATUS_NUMBER": st.get("statusNumber") or None,
                    "Status_Desc_Detail": detail,
                    "Status_Date": ts,
                    "NO_AWB": no_awb if is_courier else None,
                    "NAMA_EXPEDISI": ctx["svcCfg"].get("NAMA_EXPEDISI") or "INDOPAKET",
                    "SHIPPING_DATE": "" if is_courier else None,
                    "SHIPPING_TIME": "" if is_courier else None,
                    "KETERANGAN": "" if is_courier else None,
                    "Nama_Driver": (ctx["svcCfg"].get("NAMA_DRIVER") or "QA Driver") if is_courier else None,
                    "Nomor_Telepon": (ctx["svcCfg"].get("NOMOR_TELEPON") or "0805531005") if is_courier else None,
                    "Plat_Nomor_Kendaraan": (ctx["svcCfg"].get("PLAT_NOMOR_KENDARAAN") or "B 2023 QA") if is_courier else None,
                    "Kode_Toko": (ctx["svcCfg"].get("KODE_TOKO") or "TRST") if is_courier else None,
                    "Nama_Toko": (ctx["svcCfg"].get("NAMA_TOKO") or "Sudirman") if is_courier else None,
                }
                step_name = f"15.{idx + 1} Xtra Status {st.get('action')}"
                resp = self._post_json(
                    ctx, step_name, f"{ctx['baseUrl']}/order/api/open/v1/update-order-status", body
                )
                if resp["code"] >= 400 or (resp["json"] or {}).get("IsSuccess") is False:
                    raise KlikApiError(step_name, f"HTTP {resp['code']}: {resp['text'][:250]}")
                last_label = f"{st.get('action')} - {desc}"

            if idx < len(steps) - 1 and ctx["delaySec"] > 0:
                time.sleep(ctx["delaySec"])
        return last_label

    def _complete_order(self, ctx: Dict[str, Any], token: str) -> None:
        body = {"orderId": ctx["orderId"], "orderMasterId": ctx["orderId"]}
        url = f"{ctx['baseUrl']}{ctx['orderPrefix']}/api/mobile/order/complete"
        resp = self._post_mobile(ctx, "16. Complete Order", url, body, token)
        self._assert_mobile_ok("16. Complete Order", resp)

    # =========================================================================
    # HTTP TRANSPORT + SIGNING + REAL-TIME TERMINAL LOGGING
    # =========================================================================

    def _get_mobile(self, ctx: Dict[str, Any], step_name: str, url: str, token: Optional[str]) -> Dict[str, Any]:
        self.current_step = step_name
        path = extract_url_path(url)
        x_ts = self.timestamp_fn()
        sig = sign_rsa_sha256(ctx["signing"]["rsaPrivateKey"], ctx["signing"]["getSecretKey"])
        x_sig = sign_hmac_sha256(ctx["signing"]["hmacSecretKey"], ctx["signing"]["hmacStaticKey"] + path + x_ts)
        headers = {
            "Content-Type": "application/json",
            "apps": ctx["generalCfg"].get("APPS_HEADER_JSON") or DEFAULT_APPS_HEADER,
            "signature": sig,
            "x-signature": x_sig,
            "x-timestamp": x_ts,
            "User-Agent": "Mozilla/5.0",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return self._fetch_raw(ctx, step_name, "GET", url, None, headers)

    def _post_mobile(
        self, ctx: Dict[str, Any], step_name: str, url: str, body_obj: Dict[str, Any], token: Optional[str]
    ) -> Dict[str, Any]:
        self.current_step = step_name
        path = extract_url_path(url)
        x_ts = self.timestamp_fn()
        sorted_obj = sort_object_keys(body_obj or {})
        minified_body = json.dumps(sorted_obj, separators=(",", ":"), ensure_ascii=False)
        sig = sign_rsa_sha256(ctx["signing"]["rsaPrivateKey"], minified_body)
        x_sig = sign_hmac_sha256(ctx["signing"]["hmacSecretKey"], minified_body + path + x_ts)
        headers = {
            "Content-Type": "application/json",
            "apps": ctx["generalCfg"].get("APPS_HEADER_JSON") or DEFAULT_APPS_HEADER,
            "signature": sig,
            "x-signature": x_sig,
            "x-timestamp": x_ts,
            "User-Agent": "Mozilla/5.0",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return self._fetch_raw(ctx, step_name, "POST", url, minified_body, headers)

    def _post_json(
        self, ctx: Dict[str, Any], step_name: str, url: str, body_obj: Dict[str, Any]
    ) -> Dict[str, Any]:
        self.current_step = step_name
        raw_body = json.dumps(body_obj, separators=(",", ":"), ensure_ascii=False)
        headers = {"Content-Type": "application/json", "accept": "*/*", "User-Agent": "Mozilla/5.0"}
        return self._fetch_raw(ctx, step_name, "POST", url, raw_body, headers)

    def _fetch_raw(
        self,
        ctx: Dict[str, Any],
        step_name: str,
        method: str,
        url: str,
        payload: Optional[str],
        headers: Dict[str, str],
        use_pc_session: bool = False,
    ) -> Dict[str, Any]:
        self.current_step = step_name
        self.hit_counter += 1
        hit_no = self.hit_counter
        sess = self.pc_session if use_pc_session else self.mobile_session
        try:
            sess_cookies = "; ".join(f"{c.name}={c.value}" for c in sess.cookies) if sess and sess.cookies else ""
        except Exception:
            sess_cookies = ""
        full_curl_unfiltered = build_unfiltered_curl(method, url, headers, sess_cookies, payload)

        if self.progress_callback:
            try:
                self.progress_callback(hit_no, step_name, str(ctx.get("salesOrderNo") or ""))
            except Exception:
                pass

        print(f"\n{Colors.DIM}{'─' * 76}{Colors.RESET}")
        print(f"{Colors.BOLD}[Hit #{hit_no}] {step_name}{Colors.RESET}")
        print(f"  {Colors.CYAN}→ {method.upper()} {url}{Colors.RESET}")
        if "x-timestamp" in headers:
            print(
                f"  {Colors.DIM}→ x-timestamp: {headers['x-timestamp']} | "
                f"x-signature: {headers.get('x-signature', '')[:20]}...{Colors.RESET}"
            )
        if payload:
            print(f"  {Colors.DIM}→ Req : {truncate_str(sanitize_for_log(payload), 260)}{Colors.RESET}")

        t0 = time.time()
        try:
            resp = sess.request(
                method=method.upper(),
                url=url,
                data=payload.encode("utf-8") if payload is not None else None,
                headers=headers,
                timeout=self.timeout_sec,
            )
        except Exception as net_exc:
            elapsed_ms = int((time.time() - t0) * 1000)
            err_str = str(net_exc)
            self.log_rows.append(
                [
                    datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    ctx["inputSheetName"],
                    ctx["service"],
                    ctx["salesOrderNo"] or "-",
                    step_name,
                    method.upper(),
                    url,
                    "NET_ERR",
                    "FETCH_EXCEPTION",
                    truncate_str(full_curl_unfiltered, 45000),
                    truncate_str(err_str, 45000),
                ]
            )
            self._last_hit_unfiltered = {
                "rowIndex": len(self.log_rows) - 1,
                "curl": full_curl_unfiltered,
                "response": err_str,
            }
            print(f"  {Colors.RED}{Colors.BOLD}← ❌ NETWORK ERROR ({elapsed_ms} ms): {err_str}{Colors.RESET}")
            raise KlikApiError(step_name, f"Gagal terhubung ke {url}: {err_str}")

        elapsed_ms = int((time.time() - t0) * 1000)
        code = resp.status_code
        text = resp.text or ""
        try:
            parsed_json = resp.json() if text else None
        except Exception:
            parsed_json = None

        is_err, summary = self._evaluate_status(code, parsed_json)
        self.log_rows.append(
            [
                datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                ctx["inputSheetName"],
                ctx["service"],
                ctx["salesOrderNo"] or "-",
                step_name,
                method.upper(),
                url,
                code,
                f"ERR_{code}" if is_err else "OK",
                truncate_str(full_curl_unfiltered, 45000) if is_err else truncate_str(sanitize_for_log(payload), 1500),
                truncate_str(text, 45000) if is_err else truncate_str(sanitize_for_log(text), 1500),
            ]
        )
        self._last_hit_unfiltered = {
            "rowIndex": len(self.log_rows) - 1,
            "curl": full_curl_unfiltered,
            "response": text,
        }

        is_html = bool(re.match(r"^\s*<!doctype html|^\s*<html", text, re.IGNORECASE))
        resp_preview = (
            f"(HTML Page {len(text)} chars)" if is_html else truncate_str(sanitize_for_log(text), 300)
        )

        if is_err:
            print(
                f"  {Colors.RED}{Colors.BOLD}← ❌ HTTP {code} ({elapsed_ms} ms) | {summary}{Colors.RESET}"
            )
            print(f"  {Colors.RED}← Detail Request : {sanitize_for_log(payload) or '(empty)'}{Colors.RESET}")
            print(f"  {Colors.RED}← Detail Response: {sanitize_for_log(text) or '(empty)'}{Colors.RESET}")
        else:
            print(f"  {Colors.GREEN}← ✅ HTTP {code} ({elapsed_ms} ms) | {summary}{Colors.RESET}")
            print(f"  {Colors.DIM}← Resp: {resp_preview}{Colors.RESET}")

        if self.step_by_step:
            ans = input(
                f"  {Colors.YELLOW}[Step-by-Step] Tekan Enter untuk lanjut, atau ketik 'q' lalu Enter untuk batal: {Colors.RESET}"
            ).strip()
            if ans.lower() == "q":
                raise KlikApiError(step_name, f"Dihentikan manual oleh user pada Hit #{hit_no}.")

        return {"code": code, "text": text, "json": parsed_json}

    @staticmethod
    def _evaluate_status(code: int, parsed_json: Any) -> Tuple[bool, str]:
        is_error = code < 200 or code >= 400
        parts: List[str] = []
        if isinstance(parsed_json, dict):
            # Cek struktur Mandiri H2H (InquiryResponse / paymentResponse -> status: {isError, errorCode, statusDescription})
            m_root = (
                parsed_json.get("InquiryResponse")
                or parsed_json.get("inquiryResponse")
                or parsed_json.get("paymentResponse")
                or parsed_json.get("PaymentResponse")
            )
            if isinstance(m_root, dict) and isinstance(m_root.get("status"), dict):
                mst = m_root["status"]
                ec = mst.get("errorCode", "")
                ed = mst.get("statusDescription", "")
                parts.append(f"errorCode={ec}")
                if ed:
                    parts.append(f'desc="{ed}"')
                if mst.get("isError") is True or (ec is not None and str(ec) not in ("00", "0", "")):
                    is_error = True
            elif "status" in parsed_json and not isinstance(parsed_json["status"], dict):
                parts.append(f"status={parsed_json['status']}")
                if str(parsed_json["status"]) != "00":
                    is_error = True
            if "RespCode" in parsed_json:
                parts.append(f"RespCode={parsed_json['RespCode']}")
                if str(parsed_json["RespCode"]) != "00":
                    is_error = True
            if "IsSuccess" in parsed_json:
                parts.append(f"IsSuccess={parsed_json['IsSuccess']}")
                if parsed_json["IsSuccess"] is False:
                    is_error = True
            if "ResponseMessage" in parsed_json:
                parts.append(f"ResponseMessage={parsed_json['ResponseMessage']}")
                if str(parsed_json["ResponseMessage"]).lower() != "success":
                    is_error = True
            msg = (
                parsed_json.get("message")
                or parsed_json.get("RespMessage")
                or parsed_json.get("ErrDetail")
                or parsed_json.get("error")
                or ""
            )
            if msg:
                parts.append(f'msg="{str(msg)[:120]}"')
        return is_error, (" | ".join(parts) if parts else ("ERROR" if is_error else "OK"))

    @staticmethod
    def _assert_mobile_ok(step_name: str, resp: Dict[str, Any]) -> None:
        if resp["code"] >= 400:
            raise KlikApiError(step_name, f"Gagal HTTP {resp['code']}: {resp['text'][:300]}")
        j = resp["json"]
        if isinstance(j, dict) and j.get("status") is not None and str(j.get("status")) != "00":
            raise KlikApiError(
                step_name, f"Ditolak server (status={j.get('status')}): {j.get('message') or resp['text'][:300]}"
            )

    @staticmethod
    def _map_cart_products_for_checkout(cart_detail: Dict[str, Any], store_code: str) -> List[Dict[str, Any]]:
        products = (cart_detail or {}).get("products") or []
        fallback_uid = (cart_detail or {}).get("customerId") or (cart_detail or {}).get("userId") or 0
        mapped = []
        for item in products:
            entry: Dict[str, Any] = {
                "additionalMessageSpecialReq": "",
                "atcQty": item.get("atcQty", 0) if item.get("atcQty") is not None else 0,
                "availableQtyStruk": item.get("availableQtyStruk", 0) if item.get("availableQtyStruk") is not None else 0,
                "cartDetailId": item.get("cartDetailId"),
                "descriptionList": [],
                "hasSpecialRequest": False,
                "hidePrice": item.get("hidePrice", False) if item.get("hidePrice") is not None else False,
                "imageUrl": str(item.get("imageUrl") or "").replace('"', "'"),
                "isAvailable": item.get("isAvailable", True) if item.get("isAvailable") is not None else True,
                "isModified": False,
                "isOrderDetailVariantExpanded": True,
                "isQtyAdded": True,
                "isSelected": item.get("isSelected", True) if item.get("isSelected") is not None else True,
                "isVariant": item.get("isVariant", False) if item.get("isVariant") is not None else False,
                "minQty": item.get("minQty", 1) if item.get("minQty") is not None else 1,
                "normalQty": item.get("normalQty", 0) if item.get("normalQty") is not None else 0,
                "otherPromo": item.get("otherPromo", 0) if item.get("otherPromo") is not None else 0,
                "parentPlu": item.get("parentPlu", "0") if item.get("parentPlu") is not None else "0",
                "plu": item.get("plu"),
                "price": item.get("price"),
                "productAdditionals": item.get("productAdditionals") or [],
                "productDescription": "",
                "productId": item.get("productId"),
                "productName": item.get("productName"),
                "promoQty": item.get("promoQty", 0) if item.get("promoQty") is not None else 0,
                "promoQtyDiff": item.get("promoQtyDiff", 0) if item.get("promoQtyDiff") is not None else 0,
                "qty": item.get("qty"),
                "specialRequestList": [],
                "stock": item.get("stock"),
                "stockDiff": item.get("stockDiff", 0) if item.get("stockDiff") is not None else 0,
                "storeCode": item.get("storeCode") or store_code,
                "thumbnail": item.get("thumbnail") or "",
                "userId": item.get("userId") or fallback_uid,
                "withSr": False,
            }
            for opt_key in ("discountText", "discountValue", "finalPrice", "promoCode", "promoType"):
                if opt_key in item and item[opt_key] is not None:
                    entry[opt_key] = item[opt_key]
            mapped.append(entry)
        return mapped

    @staticmethod
    def _flatten_promo_list(data: Any, keys: List[str]) -> List[Dict[str, Any]]:
        if not data:
            return []
        if isinstance(data, list):
            return data
        out: List[Dict[str, Any]] = []
        if isinstance(data, dict):
            for k in keys:
                arr = data.get(k)
                if isinstance(arr, list):
                    out.extend(arr)
        return out

    @staticmethod
    def _find_matching_promo(
        candidates: List[Dict[str, Any]], promo_code: str, plus: List[str]
    ) -> Optional[Dict[str, Any]]:
        target = (promo_code or "").strip().upper()
        if target:
            by_code = next(
                (
                    p
                    for p in candidates
                    if str(p.get("promoCode") or p.get("code") or "").strip().upper() == target
                    or str(p.get("promoId") or p.get("id") or "").strip().upper() in (target, f"FAIR{target}")
                ),
                None,
            )
            if by_code:
                return by_code
        if not target:
            for p in candidates:
                targets = p.get("listItemTarget") or p.get("itemTarget") or p.get("products") or []
                if any(str(t.get("plu") or t.get("productCode") or "") in plus for t in targets):
                    return p
        return None

    @staticmethod
    def _reconcile_promo_targets(
        server_targets: List[Dict[str, Any]],
        desired_by_plu: Dict[str, int],
        is_product_hadiah: bool,
    ) -> List[Dict[str, Any]]:
        """Menyusun listItemTarget untuk ATC / pergantian hadiah:
        - PLU yang dipilih user dikirim dengan promoQty sesuai Qty Beli (> 0).
        - Untuk product-hadiah (PHG / Product TMH), PLU default server yang tidak dipilih user
          (srv_qty > 0 atau sudah punya cartDetailPluId) di-set promoQty = 0 agar tergantikan."""
        results: List[Dict[str, Any]] = []
        for st in server_targets:
            st_plu = str(st.get("plu") or st.get("productCode") or "").strip()
            if not st_plu:
                continue
            want_qty = int(desired_by_plu.get(st_plu, 0))
            srv_qty = int(float(st.get("promoQty") or st.get("qty") or 0))
            cd_plu_id = st.get("cartDetailPluId") if st.get("cartDetailPluId") is not None else st.get("id")

            if is_product_hadiah:
                include = want_qty > 0 or srv_qty > 0 or (cd_plu_id is not None and st_plu in desired_by_plu)
                if include:
                    results.append(
                        {
                            "cartDetailPluId": cd_plu_id,
                            "plu": st_plu,
                            "promoQty": want_qty,
                            "qtyPerStepper": int(st.get("qtyPerStepper") or 1),
                        }
                    )
            else:
                if want_qty > 0:
                    raw_fp = st["finalPrice"] if st.get("finalPrice") is not None else (st.get("price") or 0)
                    results.append(
                        {
                            "cartDetailPluId": cd_plu_id,
                            "plu": st_plu,
                            "promoQty": want_qty,
                            "finalPrice": int(float(raw_fp)),
                        }
                    )
        return results

    @staticmethod
    def _extract_user_id_from_jwt(token: str) -> Optional[int]:
        if not token or "." not in token:
            return None
        try:
            parts = token.split(".")
            if len(parts) < 2:
                return None
            b64 = parts[1].replace("-", "+").replace("_", "/")
            b64 += "=" * ((4 - len(b64) % 4) % 4)
            payload_json = json.loads(base64.b64decode(b64).decode("utf-8"))
            raw_uid = payload_json.get("customerId") or payload_json.get("userId")
            if raw_uid is not None and str(raw_uid).strip().isdigit():
                return int(str(raw_uid).strip())
        except Exception:
            return None
        return None

    @staticmethod
    def _to_int_or_none(val: Any) -> Optional[int]:
        if val is None or str(val).strip() == "":
            return None
        try:
            return int(float(str(val).strip()))
        except ValueError:
            return None

    @staticmethod
    def _to_int_or_raw(val: Any) -> Any:
        if val is None or str(val).strip() == "":
            return val
        try:
            return int(float(str(val).strip()))
        except ValueError:
            return val

    @staticmethod
    def _to_float_or_raw(val: Any) -> Any:
        if val is None or str(val).strip() == "":
            return val
        try:
            return float(str(val).strip())
        except ValueError:
            return val

    @staticmethod
    def _to_num_or_none(val: Any) -> Optional[Any]:
        if val is None or str(val).strip() == "":
            return None
        s = str(val).strip()
        try:
            return int(s) if "." not in s else float(s)
        except ValueError:
            return s
