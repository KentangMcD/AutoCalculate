"""
local_secrets.example.py
Opsional: Contoh template kredensial lokal jika tidak mengambil kredensial dari Google Sheet Bridge.
Catatan: Jika Anda terhubung ke Web App Bridge menggunakan BRIDGE_TOKEN yang valid, kredensial API
otomatis disuplai oleh Bridge sehingga Anda TIDAK wajib membuat file local_secrets.py di laptop Anda.
"""

BRIDGE_TOKEN = ""

DEFAULT_CREDENTIALS = {
    "GET_SECRET_KEY_STAGING": "",
    "SECRET_KEY_STAGING": "",
    "STATIC_KEY_STAGING": "",
    "RSA_PRIVATE_KEY_STAGING": "",
    "GET_SECRET_KEY_UAT": "",
    "SECRET_KEY_UAT": "",
    "STATIC_KEY_UAT": "",
    "RSA_PRIVATE_KEY_UAT": "",
    "SD7_EDIT_API_KEY": "",
    "SD7_EDIT_API_PASSWORD": "",
    "SD7_STATUS_CLIENT_ID": "",
    "SD7_STATUS_PASSWORD": "",
    "WH_CLIENT_ID": "",
    "WH_PASSWORD": "",
    "IPP_TRACKING_API_USER": "",
    "IPP_TRACKING_API_KEY": "",
}
