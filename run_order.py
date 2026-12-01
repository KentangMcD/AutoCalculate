"""
run_order.py
CLI Interaktif Lokal untuk menjalankan Create Sales Order & Partial Refund KlikIndomaret v2:
  1. Membaca daftar tab Input & isi transaksi dari Google Sheet via Apps Script Web App Bridge
  2. Menembak seluruh API KlikIndomaret v2 langsung dari mesin/VPN lokal Python
  3. Menulis kembali Sales Order No, Order ID, Transaction Code, Refund Amount, Last Status, & API Log ke Google Sheet

Cara pakai:
  python run_order.py
  python run_order.py --sheet "Input - 1" --mode refund
  python run_order.py --sheet "Input - 1" --mode so
  python run_order.py --sheet "Input - 1" --mode refund --step
  python run_order.py --reset-url
"""

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import requests

from klik_api_client import Colors, KlikApiClient

try:
    from local_secrets import BRIDGE_TOKEN as DEFAULT_BRIDGE_TOKEN
except ImportError:
    DEFAULT_BRIDGE_TOKEN = ""

CONFIG_FILE = Path(__file__).resolve().parent / "bridge_config.json"


def load_bridge_config() -> Dict[str, str]:
    if CONFIG_FILE.exists():
        try:
            return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_bridge_config(cfg: Dict[str, str]) -> None:
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def ensure_webapp_url(
    cli_url: Optional[str], cli_token: Optional[str] = None, reset_url: bool = False
) -> Tuple[str, str]:
    cfg = load_bridge_config()
    url = (cli_url or os.environ.get("KLIK_WEBAPP_URL") or ("" if reset_url else cfg.get("webapp_url")) or "").strip()
    token = (
        cli_token
        or os.environ.get("KLIK_BRIDGE_TOKEN")
        or ("" if reset_url else cfg.get("bridge_token"))
        or DEFAULT_BRIDGE_TOKEN
        or ""
    ).strip()

    while not url or not url.startswith("http"):
        print(f"\n{Colors.BOLD}{Colors.CYAN}🔗 KONFIGURASI AWAL WEB APP GOOGLE SHEETS{Colors.RESET}")
        print("Masukkan URL Web App Apps Script (akhiran /exec).")
        print("Tip: Di Google Sheets klik menu '🐍 Info Bridge Python Lokal (Web App)' untuk melihat URL & BRIDGE_TOKEN.")
        url = input(f"{Colors.YELLOW}URL Web App (/exec): {Colors.RESET}").strip()

    if not token:
        token = input(f"{Colors.YELLOW}BRIDGE_TOKEN (lihat di menu Google Sheets): {Colors.RESET}").strip()

    cfg["webapp_url"] = url
    cfg["bridge_token"] = token
    save_bridge_config(cfg)
    return url, token


class SheetBridgeClient:
    def __init__(self, webapp_url: str, bridge_token: str, session: Optional[requests.Session] = None):
        self.webapp_url = webapp_url
        self.bridge_token = bridge_token
        self.session = session or requests.Session()

    def list_inputs(self) -> Dict[str, Any]:
        resp = self.session.get(
            self.webapp_url,
            params={"action": "list_inputs", "token": self.bridge_token},
            timeout=30,
            allow_redirects=True,
        )
        return self._parse_bridge_json(resp, "list_inputs")

    def load_input(self, sheet_name: str) -> Dict[str, Any]:
        resp = self.session.get(
            self.webapp_url,
            params={"action": "load_input", "sheet": sheet_name, "token": self.bridge_token},
            timeout=30,
            allow_redirects=True,
        )
        return self._parse_bridge_json(resp, f"load_input ({sheet_name})")

    def write_result(
        self,
        sheet_name: str,
        result: Dict[str, Any],
    ) -> Dict[str, Any]:
        payload = {
            "token": self.bridge_token,
            "action": "write_result",
            "sheet": sheet_name,
            "salesOrderNo": result.get("salesOrderNo", ""),
            "orderId": result.get("orderId", ""),
            "transactionCode": result.get("transactionCode", ""),
            "vaNumber": result.get("vaNumber", ""),
            "refundAmount": result.get("refundAmount", ""),
            "lastStatus": result.get("lastStatus", ""),
            "logs": result.get("logs", []),
        }
        resp = self.session.post(
            self.webapp_url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            timeout=45,
            allow_redirects=True,
        )
        return self._parse_bridge_json(resp, "write_result")

    @staticmethod
    def _parse_bridge_json(resp: requests.Response, label: str) -> Dict[str, Any]:
        if resp.status_code >= 400:
            raise RuntimeError(f"Bridge {label} gagal HTTP {resp.status_code}: {resp.text[:300]}")
        try:
            data = resp.json()
        except Exception:
            raise RuntimeError(
                f"Bridge {label} tidak mengembalikan JSON valid (pastikan URL berakhiran /exec dan akses 'Anyone'):\n"
                f"{resp.text[:300]}"
            )
        if data.get("status") != "ok":
            raise RuntimeError(f"Bridge {label} error: {data.get('message') or data}")
        return data


def choose_sheet_interactively(info: Dict[str, Any]) -> str:
    sheets = info.get("inputSheets") or []
    active = info.get("activeSheetName") or ""
    if not sheets:
        raise RuntimeError("Tidak ditemukan tab diawali 'Input' pada Google Sheet.")

    default_idx = 0
    for idx, s in enumerate(sheets):
        if s == active:
            default_idx = idx
            break

    print(f"\n{Colors.BOLD}📄 Spreadsheet: {Colors.CYAN}{info.get('spreadsheetName')}{Colors.RESET}")
    print("Daftar Tab Input:")
    for idx, name in enumerate(sheets):
        marker = f" {Colors.GREEN}(Aktif / Default){Colors.RESET}" if idx == default_idx else ""
        print(f"  [{idx + 1}] {name}{marker}")

    raw = input(
        f"\n{Colors.YELLOW}Pilih nomor tab Input [Enter = {sheets[default_idx]}]: {Colors.RESET}"
    ).strip()
    if not raw:
        return sheets[default_idx]
    if raw.isdigit():
        choice = int(raw)
        if 1 <= choice <= len(sheets):
            return sheets[choice - 1]
    if raw in sheets:
        return raw
    raise ValueError(f"Pilihan tab '{raw}' tidak valid.")


def choose_mode_interactively() -> tuple:
    print(f"\n{Colors.BOLD}⚙️  Pilih Mode Eksekusi:{Colors.RESET}")
    print(f"  [1] 🔄 Create Sales Order & Refund + Update Status s/d Completed {Colors.GREEN}(Default){Colors.RESET}")
    print("  [2] 🛒 Create Sales Order Saja (Berhenti di PAID / Lunas)")
    print("  [3] 🔍 Mode Debug Step-by-Step (Create SO & Refund + Pause tiap endpoint)")

    raw = input(f"\n{Colors.YELLOW}Pilih nomor mode [Enter = 1]: {Colors.RESET}").strip()
    if raw in ("", "1"):
        return True, False
    if raw == "2":
        return False, False
    if raw == "3":
        return True, True
    raise ValueError(f"Pilihan mode '{raw}' tidak valid.")


def print_input_preview(loaded: Dict[str, Any]) -> None:
    api_in = loaded.get("apiInput") or {}
    txs = loaded.get("transactions") or []
    total_beli = sum(int(float(t.get("qtyBeli") or 0)) for t in txs)
    total_aktual = sum(int(float(t.get("qtyAktual") or 0)) for t in txs)

    print(f"\n{Colors.BOLD}📋 Ringkasan Data '{loaded.get('inputSheetName')}':{Colors.RESET}")
    print(f"   Service     : {Colors.BOLD}{api_in.get('service')}{Colors.RESET}")
    print(f"   Environment : {Colors.CYAN}{api_in.get('environment')}{Colors.RESET}")
    print(f"   Payment     : {Colors.BOLD}{api_in.get('paymentMethod') or 'OctoPay'}{Colors.RESET}")
    print(f"   Phone       : {api_in.get('phoneNumber')}")
    print(f"   Item Baris  : {len(txs)} baris (Total Qty Beli: {total_beli} | Total Qty Aktual: {total_aktual})")


def main() -> int:
    parser = argparse.ArgumentParser(description="Runner Lokal API KlikIndomaret v2 (terhubung ke Google Sheets)")
    parser.add_argument("--url", help="Override URL Web App Apps Script (/exec)")
    parser.add_argument("--token", help="Override BRIDGE_TOKEN")
    parser.add_argument("--reset-url", action="store_true", help="Input ulang URL Web App & BRIDGE_TOKEN")
    parser.add_argument("--sheet", help="Nama tab Input (contoh: 'Input - 1')")
    parser.add_argument("--mode", choices=["refund", "so"], help="refund = Create SO & Refund, so = Create SO saja")
    parser.add_argument(
        "--payment",
        choices=["octopay", "vamandiri"],
        help="Override Payment Method dari CLI (octopay atau vamandiri)",
    )
    parser.add_argument("--step", action="store_true", help="Pause konfirmasi Enter di setiap endpoint")
    args = parser.parse_args()

    try:
        webapp_url, bridge_token = ensure_webapp_url(args.url, cli_token=args.token, reset_url=args.reset_url)
        bridge = SheetBridgeClient(webapp_url, bridge_token)

        if args.sheet:
            selected_sheet = args.sheet
        else:
            print(f"\n{Colors.DIM}Menghubungi Google Sheet via Web App Bridge...{Colors.RESET}")
            info = bridge.list_inputs()
            selected_sheet = choose_sheet_interactively(info)

        print(f"{Colors.DIM}Memuat data transaksi dari tab '{selected_sheet}'...{Colors.RESET}")
        loaded = bridge.load_input(selected_sheet)
        if args.payment:
            loaded.setdefault("apiInput", {})["paymentMethod"] = (
                "VA Mandiri" if args.payment == "vamandiri" else "OctoPay"
            )
        print_input_preview(loaded)

        if args.mode:
            with_refund = args.mode == "refund"
            step_by_step = bool(args.step)
        else:
            with_refund, step_from_menu = choose_mode_interactively()
            step_by_step = bool(args.step or step_from_menu)

        client = KlikApiClient(step_by_step=step_by_step)
        result = client.execute(loaded, with_refund=with_refund)

        # Selalu tulis hasil & API Log kembali ke Google Sheet (baik sukses maupun error)
        print(f"\n{Colors.DIM}Menyimpan hasil & {len(result.get('logs', []))} baris log ke Google Sheet...{Colors.RESET}")
        try:
            sync_res = bridge.write_result(loaded["inputSheetName"], result)
            print(
                f"{Colors.GREEN}✓ Tersinkron ke tab '{sync_res.get('updatedSheet')}' "
                f"& 'API Log' ({sync_res.get('loggedRows')} baris) pada {sync_res.get('updatedAt')}{Colors.RESET}"
            )
        except Exception as sync_err:
            print(f"{Colors.YELLOW}⚠️ Gagal menulis balik ke Google Sheet: {sync_err}{Colors.RESET}")

        # Ringkasan Akhir di Terminal
        print(f"\n{Colors.BOLD}{'=' * 76}{Colors.RESET}")
        if result.get("ok"):
            print(f"{Colors.GREEN}{Colors.BOLD}🎉 EKSEKUSI BERHASIL!{Colors.RESET}")
            print(f"   Sales Order No   : {Colors.BOLD}{result.get('salesOrderNo') or '-'}{Colors.RESET}")
            print(f"   Order ID         : {result.get('orderId') or '-'}")
            print(f"   Transaction Code : {result.get('transactionCode') or '-'}")
            if result.get("vaNumber") and result.get("vaNumber") != "-":
                print(f"   VA Number        : {Colors.BOLD}{result.get('vaNumber')}{Colors.RESET}")
            if result.get("refundAmount") != "":
                print(f"   Refund Amount    : {Colors.BOLD}{result.get('refundAmount')}{Colors.RESET}")
            print(f"   Last Status      : {Colors.GREEN}{result.get('lastStatus')}{Colors.RESET}")
            for w in result.get("warnings") or []:
                print(f"   {Colors.YELLOW}⚠️ Warning: {w}{Colors.RESET}")
            print(f"{Colors.BOLD}{'=' * 76}{Colors.RESET}\n")
            return 0
        else:
            print(f"{Colors.RED}{Colors.BOLD}❌ EKSEKUSI GAGAL!{Colors.RESET}")
            print(f"   Penyebab Error   : {Colors.RED}{result.get('error')}{Colors.RESET}")
            if result.get("salesOrderNo"):
                print(f"   Sales Order No   : {result.get('salesOrderNo')}")
            print(f"{Colors.BOLD}{'=' * 76}{Colors.RESET}\n")
            return 1

    except KeyboardInterrupt:
        print(f"\n{Colors.YELLOW}Dibatalkan oleh user (Ctrl+C).{Colors.RESET}")
        return 130
    except Exception as exc:
        print(f"\n{Colors.RED}{Colors.BOLD}❌ Error: {exc}{Colors.RESET}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
