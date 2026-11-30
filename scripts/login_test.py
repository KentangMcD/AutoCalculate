#!/usr/bin/env python3
"""
Local KlikIndomaret Mobile Login & Logout Tester (Zero External Dependencies - Pure Python 3 Stdlib)

Cara pakai:
  # Default: Login lalu lanjut Logout otomatis
  python scripts/login_test.py

  # Ganti akun / environment (dev | regresi | uat)
  python scripts/login_test.py --phone 08111222333 --password "<PASSWORD>" --env dev
  python scripts/login_test.py --phone 08111222333 --password "<PASSWORD>" --env regresi
  python scripts/login_test.py --phone 08111222333 --password "<PASSWORD>" --env uat

  # Hanya Login tanpa Logout
  python scripts/login_test.py --login-only

  # Hanya Logout menggunakan refreshToken yang sudah ada
  python scripts/login_test.py --logout-only --refresh-token "<REFRESH_TOKEN>"

  # Dry-run (tanpa kirim HTTP request)
  python scripts/login_test.py --dry-run
"""

import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.request

ENV_URLS = {
    "dev": "https://api-klik-dev.klikindomaret.net",
    "regresi": "https://api-klik-regresi.klikindomaret.net",
    "staging": "https://api-klik-dev.klikindomaret.net",
    "uat": "https://api-klik-uat.klikindomaret.net",
}

DEFAULT_APPS_HEADER = json.dumps(
    {
        "app_version": "2609100",
        "device_class": "Phone",
        "device_family": "samsung SMA546E",
        "device_id": "b77d41ac251ab131",
        "os_name": "Android VANILLA_ICE_CREAM",
        "os_version": "Android 15",
    },
    separators=(",", ":"),
)

# ASN.1 DigestInfo prefix untuk SHA-256 (RFC 8017 Section 9.2)
SHA256_DIGEST_INFO_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def sort_object_keys(value):
    """Urutkan key JSON secara alfabetis rekursif (identik dengan Postman Pre-request Script)."""
    if isinstance(value, list):
        return [sort_object_keys(item) for item in value]
    if isinstance(value, dict):
        return {k: sort_object_keys(value[k]) for k in sorted(value.keys()) if value[k] is not None}
    return value


def _read_asn1_tlv(data: bytes, offset: int):
    """Minimal ASN.1 DER TLV reader untuk mengekstrak modulus (n) dan privateExponent (d) dari PEM PKCS#8/PKCS#1."""
    tag = data[offset]
    offset += 1
    length = data[offset]
    offset += 1
    if length & 0x80:
        num_bytes = length & 0x7F
        length = int.from_bytes(data[offset : offset + num_bytes], "big")
        offset += num_bytes
    value = data[offset : offset + length]
    return tag, value, offset + length


def _parse_rsa_private_key_pem(pem_text: str):
    """Parse PEM RSA Private Key (PKCS#8 atau PKCS#1) menjadi tuple (n, d)."""
    b64_lines = [
        line.strip()
        for line in pem_text.strip().splitlines()
        if line.strip() and not line.strip().startswith("-----")
    ]
    der = base64.b64decode("".join(b64_lines))

    tag, seq_val, _ = _read_asn1_tlv(der, 0)
    if tag != 0x30:
        raise ValueError("Invalid DER sequence in RSA private key.")

    pos = 0
    _, _, pos = _read_asn1_tlv(seq_val, pos)  # version
    tag2, _, pos2 = _read_asn1_tlv(seq_val, pos)
    if tag2 == 0x30:
        tag3, pkcs1_der, _ = _read_asn1_tlv(seq_val, pos2)
        if tag3 != 0x04:
            raise ValueError("Expected OCTET STRING inside PKCS#8 PrivateKeyInfo.")
        _, rsa_seq, _ = _read_asn1_tlv(pkcs1_der, 0)
    else:
        rsa_seq = seq_val

    rpos = 0
    _, _, rpos = _read_asn1_tlv(rsa_seq, rpos)  # version
    _, n_bytes, rpos = _read_asn1_tlv(rsa_seq, rpos)  # modulus n
    _, _, rpos = _read_asn1_tlv(rsa_seq, rpos)  # publicExponent e
    _, d_bytes, _ = _read_asn1_tlv(rsa_seq, rpos)  # privateExponent d

    n = int.from_bytes(n_bytes, "big")
    d = int.from_bytes(d_bytes, "big")
    return n, d


def sign_rsa_sha256_base64(private_key_pem: str, text_to_sign: str) -> str:
    """Hitung RSASSA-PKCS1-v1_5 SHA-256 signature dalam Base64."""
    n, d = _parse_rsa_private_key_pem(private_key_pem)
    key_len = (n.bit_length() + 7) // 8

    digest = hashlib.sha256(text_to_sign.encode("utf-8")).digest()
    t = SHA256_DIGEST_INFO_PREFIX + digest
    ps_len = key_len - len(t) - 3
    if ps_len < 8:
        raise ValueError("RSA key size terlalu kecil untuk SHA-256.")

    em = b"\x00\x01" + (b"\xff" * ps_len) + b"\x00" + t
    sig_int = pow(int.from_bytes(em, "big"), d, n)
    sig_bytes = sig_int.to_bytes(key_len, "big")
    return base64.b64encode(sig_bytes).decode("ascii")


def sign_hmac_sha256_base64(secret_key: str, text_to_sign: str) -> str:
    """Hitung HMAC-SHA256 dalam Base64 untuk header x-signature."""
    mac = hmac.new(secret_key.encode("utf-8"), text_to_sign.encode("utf-8"), hashlib.sha256).digest()
    return base64.b64encode(mac).decode("ascii")


def load_credentials_from_api_secrets(project_root: str) -> dict:
    """Membaca kredensial lokal dari ApiSecrets.gs tanpa menduplikasi secret di file lain."""
    secrets_path = os.path.join(project_root, "ApiSecrets.gs")
    if not os.path.exists(secrets_path):
        raise FileNotFoundError(f"File ApiSecrets.gs tidak ditemukan di {secrets_path}.")

    content = open(secrets_path, "r", encoding="utf-8").read()
    creds = {}
    for m in re.finditer(r"(\w+)\s*:\s*'([^']*)'", content):
        creds[m.group(1)] = m.group(2)
    for m in re.finditer(r"(\w+)\s*:\s*`([^`]*)`", content, re.DOTALL):
        creds[m.group(1)] = m.group(2).strip()
    return creds


def extract_cookie_pairs(set_cookie_headers: list) -> str:
    """Ambil pasangan key=value dari daftar header Set-Cookie."""
    pairs = []
    for raw in set_cookie_headers or []:
        first_part = raw.split(";", 1)[0].strip()
        if "=" in first_part:
            pairs.append(first_part)
    return "; ".join(pairs)


def post_mobile_api(
    step_title: str,
    base_url: str,
    endpoint_path: str,
    raw_payload: dict,
    rsa_private_key: str,
    hmac_secret_key: str,
    ssl_ctx,
    access_token: str = "",
    cookie_header: str = "",
    override_timestamp: str = "",
    dry_run: bool = False,
):
    """Helper generik untuk POST ke endpoint Mobile KlikIndomaret dengan signature & x-signature."""
    full_url = f"{base_url}{endpoint_path}"
    sorted_payload = sort_object_keys(raw_payload)
    minified_json = json.dumps(sorted_payload, separators=(",", ":"), ensure_ascii=False)

    x_timestamp = override_timestamp or str(int(time.time() * 1000))
    signature = sign_rsa_sha256_base64(rsa_private_key, minified_json)
    x_signature = sign_hmac_sha256_base64(hmac_secret_key, minified_json + endpoint_path + x_timestamp)

    headers = {
        "Content-Type": "application/json",
        "apps": DEFAULT_APPS_HEADER,
        "signature": signature,
        "x-signature": x_signature,
        "x-timestamp": x_timestamp,
        "User-Agent": "Mozilla/5.0",
    }
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    if cookie_header:
        headers["Cookie"] = cookie_header

    # Sensor field sensitif saat print ke layar
    safe_preview = dict(sorted_payload)
    if "password" in safe_preview:
        safe_preview["password"] = "***"
    if "refreshToken" in safe_preview and safe_preview["refreshToken"]:
        rt = safe_preview["refreshToken"]
        safe_preview["refreshToken"] = f"{rt[:20]}...({len(rt)} chars)"

    print("\n" + "=" * 72)
    print(f"STEP          : {step_title}")
    print(f"POST URL      : {full_url}")
    print(f"x-timestamp   : {x_timestamp}")
    print(f"x-signature   : {x_signature}")
    print(f"signature     : {signature[:48]}...{signature[-16:]}")
    print(f"Request Body  : {json.dumps(safe_preview, separators=(',', ':'))}")
    print("=" * 72)

    if dry_run:
        print(f"[DRY-RUN] {step_title} selesai tanpa mengirim HTTP request.")
        return 200, {}, ""

    req = urllib.request.Request(
        full_url,
        data=minified_json.encode("utf-8"),
        headers=headers,
        method="POST",
    )

    start_t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=20, context=ssl_ctx) as resp:
            elapsed_ms = int((time.time() - start_t) * 1000)
            status_code = resp.getcode()
            resp_body = resp.read().decode("utf-8", errors="replace")
            set_cookies = resp.headers.get_all("Set-Cookie") or []
    except urllib.error.HTTPError as http_err:
        elapsed_ms = int((time.time() - start_t) * 1000)
        status_code = http_err.code
        resp_body = http_err.read().decode("utf-8", errors="replace")
        set_cookies = http_err.headers.get_all("Set-Cookie") or [] if http_err.headers else []
    except Exception as exc:
        print(f"\n[NETWORK ERROR] Gagal menghubungi {full_url}: {exc}", file=sys.stderr)
        sys.exit(2)

    print(f"HTTP Status   : {status_code} ({elapsed_ms} ms)")
    new_cookie = extract_cookie_pairs(set_cookies)
    if set_cookies:
        cookie_names = [c.split("=", 1)[0] for c in set_cookies]
        print(f"Set-Cookie    : {', '.join(cookie_names)}")

    parsed_resp = {}
    try:
        parsed_resp = json.loads(resp_body)
        print("Response JSON :")
        print(json.dumps(parsed_resp, indent=2, ensure_ascii=False))
    except json.JSONDecodeError:
        print("Response Raw  :")
        print(resp_body[:1500])

    return status_code, parsed_resp, new_cookie


def main():
    parser = argparse.ArgumentParser(description="Local KlikIndomaret Mobile Login & Logout API Tester")
    parser.add_argument("--env", choices=["dev", "regresi", "staging", "uat"], default="dev", help="Target environment (default: dev)")
    parser.add_argument("--url", default="", help="Override base URL (opsional)")
    parser.add_argument("--phone", default="", help="Nomor HP akun KlikIndomaret")
    parser.add_argument("--password", default="", help="Password akun KlikIndomaret")
    parser.add_argument("--device-id", default="WA175576336667864389", help="deviceId pada body login/logout")
    parser.add_argument("--fcm-id", default="a731e1c748dd74d0bb5ef95d9bffb56205c4694e", help="fcmId pada body login/logout")
    parser.add_argument("--login-only", action="store_true", help="Hanya jalankan API Login tanpa Logout")
    parser.add_argument("--logout-only", action="store_true", help="Hanya jalankan API Logout (wajib isi --refresh-token)")
    parser.add_argument("--refresh-token", default="", help="refreshToken untuk mode --logout-only")
    parser.add_argument("--access-token", default="", help="accessToken opsional untuk header Authorization pada --logout-only")
    parser.add_argument("--timestamp", default="", help="Override x-timestamp tertentu untuk verifikasi signature")
    parser.add_argument("--dry-run", action="store_true", help="Hanya tampilkan URL, headers, signature, dan payload tanpa kirim HTTP request")
    parser.add_argument("--insecure", action="store_true", help="Abaikan verifikasi sertifikat SSL lokal jika menggunakan proxy/VPN kantor")
    args = parser.parse_args()

    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    creds = load_credentials_from_api_secrets(project_root)

    base_url = (args.url or ENV_URLS[args.env]).rstrip("/")
    is_uat = args.env == "uat" or "uat" in base_url.lower()
    key_label = "UAT" if is_uat else "STAGING"

    rsa_private_key = creds.get("RSA_PRIVATE_KEY_UAT" if is_uat else "RSA_PRIVATE_KEY_STAGING", "")
    hmac_secret_key = creds.get("SECRET_KEY_UAT" if is_uat else "SECRET_KEY_STAGING", "")

    if not rsa_private_key or not hmac_secret_key:
        print(f"[ERROR] Kredensial {key_label} tidak lengkap di ApiSecrets.gs", file=sys.stderr)
        sys.exit(1)

    ssl_ctx = ssl._create_unverified_context() if args.insecure else ssl.create_default_context()
    print(f"Target Env    : {args.env.upper()} ({key_label} keys) -> {base_url}")

    access_token = args.access_token
    refresh_token = args.refresh_token
    gateway_cookie = ""

    # -------------------------------------------------------------------------
    # STEP 1: LOGIN
    # -------------------------------------------------------------------------
    if not args.logout_only:
        login_payload = {
            "phoneNumber": args.phone,
            "password": args.password,
            "deviceId": args.device_id,
            "fcmId": args.fcm_id,
        }
        code, login_resp, new_cookie = post_mobile_api(
            step_title="1. LOGIN MOBILE",
            base_url=base_url,
            endpoint_path="/customer/api/mobile/authentication/login",
            raw_payload=login_payload,
            rsa_private_key=rsa_private_key,
            hmac_secret_key=hmac_secret_key,
            ssl_ctx=ssl_ctx,
            override_timestamp=args.timestamp,
            dry_run=args.dry_run,
        )
        if new_cookie:
            gateway_cookie = new_cookie

        if args.dry_run:
            refresh_token = refresh_token or "DRY_RUN_REFRESH_TOKEN"
        else:
            data = login_resp.get("data") or {}
            access_token = data.get("accessToken") or ""
            refresh_token = data.get("refreshToken") or ""
            if str(login_resp.get("status")) == "00" and access_token:
                print(f"\n[SUCCESS] Login berhasil! accessToken ({len(access_token)} chars) & refreshToken ({len(refresh_token)} chars) diterima.")
            else:
                print(f"\n[FAILED] Login gagal (HTTP {code}, status={login_resp.get('status')}). Proses dihentikan.")
                sys.exit(1)

    if args.login_only:
        return

    # -------------------------------------------------------------------------
    # STEP 2: LOGOUT
    # -------------------------------------------------------------------------
    if not refresh_token:
        print("[ERROR] refreshToken kosong. Untuk --logout-only wajib menyertakan --refresh-token.", file=sys.stderr)
        sys.exit(1)

    logout_payload = {
        "phoneNumber": args.phone,
        "deviceId": args.device_id,
        "fcmId": args.fcm_id,
        "refreshToken": refresh_token,
    }
    code, logout_resp, _ = post_mobile_api(
        step_title="2. LOGOUT MOBILE",
        base_url=base_url,
        endpoint_path="/customer/api/mobile/authentication/logout",
        raw_payload=logout_payload,
        rsa_private_key=rsa_private_key,
        hmac_secret_key=hmac_secret_key,
        ssl_ctx=ssl_ctx,
        access_token=access_token,
        cookie_header=gateway_cookie,
        dry_run=args.dry_run,
    )

    if not args.dry_run:
        if 200 <= code < 300 and str(logout_resp.get("status", "00")) == "00":
            print("\n[SUCCESS] Logout berhasil! Sesi token telah diakhiri.")
        else:
            print(f"\n[FAILED] Logout gagal (HTTP {code}, status={logout_resp.get('status')}, message={logout_resp.get('message')}).")
            sys.exit(1)


if __name__ == "__main__":
    main()
