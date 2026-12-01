#!/usr/bin/env python3
"""
aws_worker_daemon.py
Daemon Worker 24/7 untuk dijalankan di Server Ubuntu AWS (majid@ip-172-1-1-235).
Menarik 1 job antrean per waktu secara berurutan (FIFO) dari Cloudflare Worker (*.workers.dev),
mengeksekusi API KlikIndomaret v2 menggunakan jaringan internal server, melaporkan progres live,
dan mengembalikan hasil ke Cloudflare Worker untuk ditampilkan ke Google Sheets.
"""

import argparse
import datetime
import json
import os
import signal
import sys
import time
from typing import Any, Dict, Optional

import requests

from klik_api_client import KlikApiClient

try:
    from local_secrets import BRIDGE_TOKEN as LOCAL_BRIDGE_TOKEN
except ImportError:
    LOCAL_BRIDGE_TOKEN = ""

RUNNING = True


def _handle_signal(signum, frame):
    global RUNNING
    print(f"\n[DAEMON] Menerima sinyal berhenti ({signum}), menyelesaikan siklus saat ini...", flush=True)
    RUNNING = False


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def log_info(msg: str) -> None:
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


class CloudflareQueueWorker:
    def __init__(self, worker_url: str, bridge_token: str, poll_interval_sec: float = 2.0):
        self.worker_url = worker_url.rstrip("/")
        self.bridge_token = bridge_token.strip()
        self.poll_interval_sec = poll_interval_sec
        self.http = requests.Session()
        self.http.headers.update(
            {
                "Content-Type": "application/json",
                "X-Bridge-Token": self.bridge_token,
                "User-Agent": "KlikOrderUbuntuWorker/1.0",
            }
        )

    def claim_next_job(self) -> Optional[Dict[str, Any]]:
        resp = self.http.post(f"{self.worker_url}/worker/claim", json={}, timeout=20)
        if resp.status_code == 401:
            raise RuntimeError("Unauthorized (401): BRIDGE_TOKEN tidak cocok dengan Cloudflare Worker!")
        resp.raise_for_status()
        data = resp.json()
        return data.get("job")

    def report_progress(self, job_id: str, hit_no: int, step_name: str, sales_order_no: str) -> None:
        try:
            self.http.post(
                f"{self.worker_url}/worker/progress",
                json={
                    "jobId": job_id,
                    "hitCount": hit_no,
                    "currentStep": f"[Hit #{hit_no}] {step_name}",
                    "salesOrderNo": sales_order_no,
                },
                timeout=8,
            )
        except Exception:
            pass

    def complete_job(self, job_id: str, ok: bool, result: Dict[str, Any]) -> None:
        payload = {
            "jobId": job_id,
            "ok": bool(ok),
            "result": result,
        }
        for attempt in range(3):
            try:
                resp = self.http.post(
                    f"{self.worker_url}/worker/complete",
                    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    timeout=30,
                )
                resp.raise_for_status()
                return
            except Exception as exc:
                log_info(f"⚠️ Gagal kirim complete_job (percobaan {attempt + 1}/3): {exc}")
                time.sleep(2)

    def run_forever(self, once: bool = False) -> int:
        log_info(f"🚀 KlikOrder Ubuntu Worker aktif! Memantau antrean: {self.worker_url}")
        backoff = self.poll_interval_sec

        while RUNNING:
            try:
                job = self.claim_next_job()
                backoff = self.poll_interval_sec

                if not job:
                    if once:
                        log_info("Tidak ada antrean saat ini (--once selesai).")
                        return 0
                    time.sleep(self.poll_interval_sec)
                    continue

                job_id = job["jobId"]
                with_refund = bool(job.get("withRefund"))
                input_payload = job.get("inputPayload") or {}
                sheet_name = input_payload.get("inputSheetName", "Input")
                requested_by = job.get("requestedBy") or "GoogleSheetUser"

                log_info(
                    f"📥 Menjalankan Job '{job_id}' | Sheet: '{sheet_name}' | "
                    f"Mode: {'SO+Refund' if with_refund else 'SO Only'} | Oleh: {requested_by}"
                )

                client = KlikApiClient(
                    step_by_step=False,
                    progress_callback=lambda hit_no, step_name, so_no: self.report_progress(
                        job_id, hit_no, step_name, so_no
                    ),
                )
                result = client.execute(input_payload, with_refund=with_refund)
                ok = bool(result.get("ok"))

                self.complete_job(job_id, ok=ok, result=result)
                log_info(
                    f"{'✅ SUKSES' if ok else '❌ GAGAL'} Job '{job_id}' | "
                    f"SO: {result.get('salesOrderNo') or '-'} | Status: {result.get('lastStatus')}"
                )

                if once:
                    return 0 if ok else 1

            except KeyboardInterrupt:
                break
            except Exception as exc:
                log_info(f"⚠️ Error siklus polling worker: {exc}")
                if once:
                    return 1
                time.sleep(min(backoff, 15.0))
                backoff = min(backoff * 1.5, 15.0)

        log_info("🛑 Worker berhenti dengan bersih.")
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Daemon Worker KlikIndomaret untuk Server Ubuntu AWS")
    parser.add_argument("--worker-url", default=os.environ.get("KLIK_WORKER_URL", ""), help="URL Cloudflare Worker (*.workers.dev)")
    parser.add_argument("--token", default=os.environ.get("KLIK_BRIDGE_TOKEN", LOCAL_BRIDGE_TOKEN), help="BRIDGE_TOKEN autentikasi")
    parser.add_argument("--interval", type=float, default=2.0, help="Interval cek antrean dalam detik (default: 2.0)")
    parser.add_argument("--once", action="store_true", help="Proses maksimal 1 job lalu keluar (untuk testing)")
    args = parser.parse_args()

    if not args.worker_url:
        print("ERROR: KLIK_WORKER_URL / --worker-url wajib diisi (contoh: https://autocalculate.akun.workers.dev)", file=sys.stderr)
        return 1
    if not args.token:
        print("ERROR: KLIK_BRIDGE_TOKEN / --token wajib diisi.", file=sys.stderr)
        return 1

    worker = CloudflareQueueWorker(
        worker_url=args.worker_url,
        bridge_token=args.token,
        poll_interval_sec=args.interval,
    )
    return worker.run_forever(once=args.once)


if __name__ == "__main__":
    sys.exit(main())
