#!/usr/bin/env bash
# ==============================================================================
# install_ubuntu_worker.sh
# Installer Otomatis 1-Perintah untuk Server Ubuntu 22.04 (majid@ip-172-1-1-235)
# Menyiapkan Python venv, menguji koneksi ke Cloudflare Worker (*.workers.dev),
# dan mengaktifkan service systemd klik-order-worker agar berjalan 24/7.
# ==============================================================================

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${PROJECT_DIR}/.venv"
ENV_FILE="${PROJECT_DIR}/.worker.env"
SERVICE_NAME="klik-order-worker"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
CURRENT_USER="$(whoami)"

echo "======================================================================"
echo " 🚀 Setup KlikIndomaret Order & Refund Worker (Ubuntu systemd 24/7)"
echo " 📂 Lokasi Project : ${PROJECT_DIR}"
echo " 👤 Linux User     : ${CURRENT_USER}"
echo "======================================================================"

# 1. Pastikan python3-venv & python3-pip tersedia di Ubuntu
if ! python3 -m venv --help >/dev/null 2>&1; then
  echo "📦 Meng-install paket python3-venv & python3-pip..."
  sudo apt-get update -y
  sudo apt-get install -y python3-venv python3-pip curl
fi

# 2. Buat Virtual Environment & Install requirements.txt
echo "🐍 Menyiapkan Python virtual environment (.venv)..."
python3 -m venv "${VENV_DIR}"
"${VENV_DIR}/bin/pip" install --upgrade pip --quiet
"${VENV_DIR}/bin/pip" install -r "${PROJECT_DIR}/requirements.txt" --quiet
echo "✅ Dependencies Python (requests & cryptography) siap!"

# 3. Input URL Cloudflare Worker & BRIDGE_TOKEN
EXISTING_URL=""
EXISTING_TOKEN=""
if [[ -f "${ENV_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${ENV_FILE}" || true
  EXISTING_URL="${KLIK_WORKER_URL:-}"
  EXISTING_TOKEN="${KLIK_BRIDGE_TOKEN:-}"
fi

echo ""
echo "Masukkan URL Cloudflare Worker Anda (contoh: https://autocalculate.namaakun.workers.dev)"
if [[ -n "${EXISTING_URL}" ]]; then
  read -r -p "URL Cloudflare Worker [Enter = ${EXISTING_URL}]: " INPUT_URL
  WORKER_URL="${INPUT_URL:-${EXISTING_URL}}"
else
  read -r -p "URL Cloudflare Worker: " WORKER_URL
fi
WORKER_URL="${WORKER_URL%/}"

echo ""
echo "Masukkan BRIDGE_TOKEN (bisa dilihat di Google Sheet menu '🐍 Info Bridge Python Lokal')"
if [[ -n "${EXISTING_TOKEN}" ]]; then
  read -r -p "BRIDGE_TOKEN [Enter = pakai token tersimpan]: " INPUT_TOKEN
  BRIDGE_TOKEN="${INPUT_TOKEN:-${EXISTING_TOKEN}}"
else
  read -r -p "BRIDGE_TOKEN: " BRIDGE_TOKEN
fi

if [[ -z "${WORKER_URL}" || -z "${BRIDGE_TOKEN}" ]]; then
  echo "❌ ERROR: URL Cloudflare Worker dan BRIDGE_TOKEN tidak boleh kosong!"
  exit 1
fi

# 4. Verifikasi koneksi ke Cloudflare Worker
echo ""
echo "🔍 Menguji koneksi & autentikasi ke ${WORKER_URL} ..."
HTTP_CODE=$(curl -s -o /tmp/klik_worker_check.json -w "%{http_code}" \
  -X POST "${WORKER_URL}/worker/claim" \
  -H "Content-Type: application/json" \
  -H "X-Bridge-Token: ${BRIDGE_TOKEN}" \
  -d '{}' || true)

if [[ "${HTTP_CODE}" != "200" ]]; then
  echo "❌ Gagal terhubung ke Cloudflare Worker (HTTP ${HTTP_CODE}):"
  cat /tmp/klik_worker_check.json || true
  echo ""
  echo "Pastikan URL *.workers.dev sudah benar dan BRIDGE_TOKEN sesuai!"
  exit 1
fi
rm -f /tmp/klik_worker_check.json
echo "✅ Koneksi & autentikasi ke Cloudflare Worker BERHASIL!"

# 5. Simpan konfigurasi ke .worker.env (chmod 600)
cat > "${ENV_FILE}" <<EOF
KLIK_WORKER_URL=${WORKER_URL}
KLIK_BRIDGE_TOKEN=${BRIDGE_TOKEN}
EOF
chmod 600 "${ENV_FILE}"

# 6. Pasang & aktifkan systemd service 24/7
echo "⚙️  Mendaftarkan systemd service (${SERVICE_NAME}.service)..."
sudo tee "${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=KlikIndomaret Order & Refund FIFO Queue Worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${CURRENT_USER}
WorkingDirectory=${PROJECT_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${VENV_DIR}/bin/python ${PROJECT_DIR}/aws_worker_daemon.py
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

echo ""
echo "======================================================================"
echo " 🎉 INSTALASI SELESAI! Worker berjalan otomatis 24/7 di background."
echo "----------------------------------------------------------------------"
echo " • Cek status service : sudo systemctl status ${SERVICE_NAME}"
echo " • Lihat log live     : journalctl -u ${SERVICE_NAME} -f"
echo " • Restart service    : sudo systemctl restart ${SERVICE_NAME}"
echo "======================================================================"
