# Panduan Menjalankan Create Sales Order

Panduan ini menjelaskan dua cara menjalankan workflow KlikIndomaret dari project ini:

1. **Apps Script langsung dari Google Sheets**.
2. **Python lokal** melalui Web App Bridge Google Sheets.

Workflow yang dijalankan adalah login, ambil alamat, bersihkan cart, tambah produk dan promo, checkout, pembayaran, lalu logout. Mode refund menambahkan inquiry/edit order dan update status pesanan.

## 1. File penting

- `Main.gs`: menu dan orkestrasi Apps Script.
- `DataLoader.gs`: membaca tab `Input`, `PLU Master`, dan `API Config`.
- `ApiOrderService.gs`: eksekusi API langsung dari Apps Script.
- `WebAppBridge.gs`: endpoint Web App untuk Python lokal.
- `run_order.py`: CLI Python lokal.
- `klik_api_client.py`: client API KlikIndomaret versi Python.
- `ApiSecrets.gs`: kredensial Apps Script, jangan commit atau bagikan.
- `local_secrets.py`: kredensial Python lokal, jangan commit atau bagikan.

## 2. Menyiapkan Google Sheets dan Apps Script

1. Buka Google Spreadsheet.
2. Pilih **Extensions > Apps Script**.
3. Salin file `.gs` dari folder project ke Apps Script. Minimal untuk simulasi adalah `Main.gs`, `Models.gs`, `DataLoader.gs`, seluruh `*Service.gs`, `InputTemplateBuilder.gs`, dan `ResultSheetBuilder.gs`.
4. Untuk order API, sertakan juga `ApiOrderService.gs`, `ApiSecrets.gs`, dan file bridge/queue jika memakai mode tersebut.
5. Pastikan `appsscript.json` memakai runtime **V8**.
6. Simpan project lalu reload spreadsheet.

Jalankan menu **Simulasi Promo & Refund > Generate Template Tab Input**. Setelah itu jalankan **Generate / Reset Tab API Config**. Isi tab berikut:

- `PLU Master`: PLU, nama, harga, dan data kartonan.
- `Input - 1` (atau tab Input aktif): promo, transaksi, nomor telepon, password, service (`Xpress`/`Xtra`), environment, dan payment method.
- `API Config`: store/address, status sequence, dan credential API.

Jangan menaruh private key atau password di repository. Gunakan `ApiSecrets.gs` untuk Apps Script dan `local_secrets.py` untuk Python lokal.

## 3. Menjalankan Create SO langsung dari spreadsheet

1. Buka tab `Input` yang akan diproses. Tab aktif harus merupakan tab Input, bukan `PLU Master`, `API Config`, atau `Result`.
2. Pastikan `Qty Beli` dan `Qty Aktual` sudah benar. `Qty Aktual` tidak boleh lebih besar dari `Qty Beli`.
3. Untuk membuat kalkulasi promo/refund, pilih **Simulasi Promo & Refund > Hitung & Buat Tab Result Baru**.
4. Untuk membuat order tanpa refund, pilih **Create Sales Order (ATC → Checkout → Paid)**.
5. Untuk membuat order dan menjalankan refund/status delivery, pilih **Create Sales Order & Refund (+ Status Tiba)**.

Apps Script akan menulis `Sales Order No`, `Order ID`, `Transaction Code`, `VA Number`, `Refund Amount`, dan `Last Status` kembali ke tab Input. Detail request/response ditulis ke tab `API Log`.

Jika `WORKER_QUEUE_URL` di `API Config` tersedia, order dikirim ke Cloudflare FIFO Queue dan dikerjakan daemon AWS. Jika kosong, Apps Script menjalankan `ApiOrderService` langsung; Apps Script memiliki batas waktu eksekusi sehingga queue disarankan untuk proses yang panjang.

## 4. Menjalankan Python lokal di Windows

Buka PowerShell pada folder project:

```powershell
cd "C:\Users\Muhammad Andreansyah\Documents\Project\Calculate"
py -3.10 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

Salin `local_secrets.example.py` menjadi `local_secrets.py`, lalu isi credential lokal dan token bridge. File `local_secrets.py` sudah di-ignore Git.

Deploy `WebAppBridge.gs` sebagai Web App:

1. Di Apps Script pilih **Deploy > New deployment**.
2. Type: **Web app**.
3. Execute as: akun pemilik/deployer.
4. Who has access: **Anyone** (atau sesuai kebijakan organisasi).
5. Salin URL yang berakhiran `/exec`.

Jalankan runner:

```powershell
python run_order.py
```

Runner akan meminta URL Web App, `BRIDGE_TOKEN`, tab Input, dan mode. URL/token disimpan ke `bridge_config.json` lokal.

Mode non-interaktif:

```powershell
python run_order.py --url "https://script.google.com/macros/s/DEPLOYMENT_ID/exec" --token "BRIDGE_TOKEN" --sheet "Input - 1" --mode so
python run_order.py --sheet "Input - 1" --mode refund
python run_order.py --sheet "Input - 1" --mode refund --payment vamandiri
python run_order.py --sheet "Input - 1" --mode refund --step
```

Arti mode:

- `--mode so`: Create Sales Order sampai status PAID.
- `--mode refund`: Create Sales Order, refund/edit order, update status, dan complete order.
- `--payment octopay` atau `--payment vamandiri`: override metode pembayaran.
- `--step`: berhenti setelah setiap endpoint untuk debugging.

Python membaca data dari spreadsheet melalui `WebAppBridge.gs`, menjalankan API dari mesin lokal, lalu menulis hasil dan `API Log` kembali ke spreadsheet. Pastikan mesin lokal memiliki akses jaringan/VPN yang dibutuhkan API.

## 5. Menjalankan Python lokal di Linux/macOS

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python run_order.py --sheet "Input - 1" --mode so
```

## 6. Pemeriksaan sebelum Create SO

- Tab yang dipilih diawali `Input`.
- PLU transaksi ada di `PLU Master`.
- Nomor telepon dan password terisi.
- Environment diawali `https://`.
- `API Config` memiliki store/address dan credential yang diperlukan.
- `BRIDGE_TOKEN` sama antara Apps Script, `local_secrets.py`, dan Cloudflare Worker jika queue digunakan.
- Untuk Xpress, credential SD7/refund harus tersedia bila menjalankan mode refund.
- Untuk Xtra, credential warehouse harus tersedia bila menjalankan mode refund.

## 7. Troubleshooting singkat

- **Bridge unauthorized**: cocokkan `BRIDGE_TOKEN`, lalu gunakan `--reset-url` untuk menyimpan ulang konfigurasi.
- **Tab Input tidak ditemukan**: buka tab Input di spreadsheet atau gunakan `--sheet "Input - 1"`.
- **Credential kosong**: lengkapi `API Config`, `ApiSecrets.gs`, atau `local_secrets.py` sesuai jalur eksekusi.
- **Order berhenti di satu step**: gunakan `--step`, lihat `API Log`, dan periksa full curl/response pada baris error.
- **Queue menunggu terus**: periksa `WORKER_QUEUE_URL`, token, dan service `klik-order-worker` di server AWS.

## 8. Uji lokal tanpa memanggil API

Perintah berikut hanya menguji formula service dan builder sheet dengan mock object:

```powershell
node scratch/test_services.js
node scratch/test_full_spreadsheet_data.js
```

Perintah ini tidak membuat order dan tidak menghubungi API KlikIndomaret.
