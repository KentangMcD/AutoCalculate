/**
 * InputTemplateBuilder.gs
 * Bertanggung jawab membuat atau mereset tampilan template tab 'Input' dan 'PLU Master'
 * lengkap dengan tata letak header, data contoh, format angka/mata uang, dan styling visual.
 */

class InputTemplateBuilder {
  constructor(spreadsheet) {
    this.ss = spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
  }

  /**
   * Menentukan nama tab Input baru secara bertingkat ('Input - 1', 'Input - 2', dst.).
   */
  getNextInputSheetName() {
    const sheets = this.ss.getSheets ? this.ss.getSheets() : [];
    let maxNum = 0;
    const regex = /^Input\s*-\s*(\d+)$/i;

    for (const sheet of sheets) {
      const name = sheet.getName();
      const match = name.match(regex);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
    return `Input - ${maxNum + 1}`;
  }

  /**
   * Membuat tab Input baru ('Input - 1', 'Input - 2', dst.) dengan format dan data contoh yang siap pakai.
   */
  generateInputSheet() {
    const newSheetName = this.getNextInputSheetName();
    const sheet = this.ss.insertSheet(newSheetName);

    // 1. Bagian Atas: KODE PROMOSI INPUT
    sheet.getRange("A1").setValue("KODE PROMOSI INPUT").setFontWeight("bold").setFontSize(11);

    const promoHeaders = [
      "Tipe Promo", "Kode Promo", "Qty min", "Rp Min", "% Benefit", "Rp Benefit",
      "Poin/Stamp Benefit", "Item Target", "PLU Syarat", "Campur", "Kelipatan",
      "QTY Max", "RP Max", "Kode Mapping"
    ];

    sheet.getRange(2, 1, 1, promoHeaders.length)
      .setValues([promoHeaders])
      .setBackground("#D9D9D9")
      .setFontWeight("bold");

    const promoData = [
      // Harga Coret
      ["Harga Coret", "PLFCRT22", 1, "-", "-", 500, "-", "-", "10008825", "N", "Y", 12, "-", "-"],
      ["", "PLFCRT21", 1, "-", 0.05, "-", "-", "-", "20087542", "N", "Y", 16, "-", "-"],
      // Upsell
      ["Upsell", "PLFUPS14", 2, "-", "-", 2000, "-", "-", "10008825\n20087542", "N", "Y", 1000, "-", "-"],
      ["", "PLFUPS12", 2, "-", 0.05, "-", "-", "-", "10008825\n20087542", "N", "Y", 1000, "-", "-"],
      ["", "PLFUPS15", 2, "-", "-", 1000, "-", "-", "10008825\n20087542\n20085988", "Y", "Y", 9, "-", "-"],
      ["", "PLFUPS13", 2, "-", 0.1, "-", "-", "-", "10008825\n20087542\n20085988", "Y", "Y", 9, "-", "-"],
      // Bundling
      ["Bundling", "PLFBDL04", 3, "-", 0.25, "-", "-", "-", "10008095\n20085988\n10008825", "-", "-", "-", "-", "-"],
      ["", "PLFBDL05", 3, "-", "-", 3500, "-", "-", "20085988\n10008825\n20087542", "-", "-", "-", "-", "-"],
      // PHG
      ["PHG", "PLFPHD01", 2, "-", "-", "-", "-", "10008825", "10008825\n20087542", "Y", "Y", 3, "-", "-"],
      ["", "PLFPHD17", 3, "-", "-", "-", "-", "10008825/20087542", "10008825\n20087542", "N", "Y", 3, "-", "-"],
      // Fair Potal
      ["FAIR POTAL", "PLFPOT03", "-", 40000, "-", 4000, "-", "-", "10008825\n20087542", "Y", "Y", "-", 80000, "-"],
      ["", "PLFPOT07", "-", 50000, 0.05, "-", "-", "-", "10008095\n20085988\n10008825\n20087542", "Y", "Y", "-", 150000, "-"],
      // Fair TMH
      ["FAIR TMH", "PLFFTM01", "-", 30000, "-", 2000, "-", "10008825", "10008825\n20087542", "Y", "Y", "-", 90000, "-"],
      ["", "PLFFTM07", "-", 50000, "-", 3000, "-", "20087542", "10008095\n20085988\n10008825", "Y", "Y", "-", 600000, "-"],
      // Fair Hadiah
      ["FAIR HADIAH GRATIS", "PLFFTH02", "-", 30000, "-", "-", "-", "10008825", "10008825\n20087542", "Y", "Y", "-", 90000, "-"],
      ["", "PLFFTH05", "-", 50000, "-", "-", "-", "20087542", "20085988\n10008825", "Y", "Y", "-", 300000, "-"],
      // Fair DAB
      ["FAIR DAB", "PLFDAB02", "-", 40000, 0.25, "-", "-", "-", "10008095\n20085988\n10008825\n20087542", "Y", "Y", "-", 400000, "-"],
      // Base Poin & Stamp
      ["Base Poin", "HOKA090C", 2, "-", "-", "-", 150, "-", "20085988\n10008825\n20087542", "N", "Y", 1, "-", "-"],
      ["", "HOKA090E", 2, "-", "-", "-", 100, "-", "20085988\n10008095", "Y", "Y", 5, "-", "-"],
      ["Base STAMP", "HOKA090J", 2, "-", "-", "-", 150, "-", "20085988\n10008825\n20087542", "N", "Y", 1, "-", "-"],
      ["", "HOKA090L", 2, "-", "-", "-", 150, "-", "20085988\n10008825\n20087542", "Y", "Y", 6, "-", "-"],
      // Fair Poin & Stamp
      ["FAIR Poin", "HOKA0905", "-", 45000, "-", "-", 200, "-", "20085988\n10008825\n20087542", "Y", "Y", "-", 225000, "-"],
      ["FAIR STAMP", "HOKA090M", "-", 20000, "-", "-", 1, "-", "20085988\n10008825\n20087542", "Y", "Y", "-", 100000, "-"],
      // Cart Poin & Stamp
      ["CART Poin", "HOKA090F", "-", 1000, "-", "-", 1, "-", "All PLU", "Y", "Y", "-", 200000, "-"],
      ["CART STAMP", "HOKA0908", "-", 45000, "-", "-", 4, "-", "All PLU", "Y", "Y", "-", 225000, "-"]
    ];

    const promoTotalRows = promoData.length + 10;
    sheet.getRange(3, 1, promoData.length, promoHeaders.length).setValues(promoData);

    // Format kolom persentase
    sheet.getRange(3, 5, promoTotalRows, 1).setNumberFormat("0%");
    // Format kolom Rupiah
    sheet.getRange(3, 4, promoTotalRows, 1).setNumberFormat("Rp#,##0");
    sheet.getRange(3, 6, promoTotalRows, 1).setNumberFormat("Rp#,##0");
    sheet.getRange(3, 13, promoTotalRows, 1).setNumberFormat("Rp#,##0");
    // Format teks polos pada Kode Mapping agar kode kupon tidak terkonversi angka
    sheet.getRange(3, 14, promoTotalRows, 1).setNumberFormat("@");

    // Terapkan Dropdown (Data Validation) untuk Tipe Promo, Campur, dan Kelipatan
    this.applyDropdown(sheet.getRange(3, 1, promoTotalRows, 1), [
      "Harga Coret", "Upsell", "Bundling", "PHG", "TMH", "FAIR POTAL", "FAIR TMH",
      "FAIR HADIAH GRATIS", "FAIR DAB", "Base Poin", "Base STAMP",
      "FAIR Poin", "FAIR STAMP", "CART Poin", "CART STAMP"
    ]);
    this.applyDropdown(sheet.getRange(3, 10, promoTotalRows, 2), ["Y", "N", "-"]);

    // 2. Bagian Bawah: TRANSACTION & REFUND INPUT
    const txStartRow = 3 + promoTotalRows + 2;
    sheet.getRange(txStartRow, 2).setValue("TRANSACTION & REFUND INPUT").setFontWeight("bold").setFontSize(11);

    const txHeaders = ["Paket", "PLU", "Qty Beli", "Qty Aktual", "is kartonan"];
    sheet.getRange(txStartRow + 2, 2, 1, txHeaders.length)
      .setValues([txHeaders])
      .setBackground("#6AA84F")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const txData = [
      ["Non-Paket", "10008095", 50, 24, "N"],
      ["", "20085988", 12, 12, "Y"],
      ["", "10008825", 55, 40, "N"],
      ["", "20087542", 25, 24, "Y"],
      ["Bundling - PLFBDL04", "10008095", 1, 1, "N"],
      ["", "20085988", 1, 1, "N"],
      ["", "10008825", 1, 1, "N"],
      ["Bundling - PLFBDL05", "20085988", 1, 1, "N"],
      ["", "10008825", 1, 1, "N"],
      ["", "20087542", 1, 1, "N"],
      ["Hadiah PHG - PLFPHD01", "10008825", 3, 3, "N"],
      ["Hadiah PHG - PLFPHD17", "10008825", 3, 3, "N"],
      ["", "20087542", 3, 0, "N"],
      ["Fair Hadiah - PLFFTH02", "10008825", 3, 0, "N"],
      ["Fair Hadiah - PLFFTH05", "20087542", 4, 0, "N"],
      ["Fair Tebus Murah - PLFFTM01", "10008825", 3, 0, "N"],
      ["Fair Tebus Murah - PLFFTM07", "20087542", 10, 0, "N"]
    ];

    const txTotalRows = txData.length + 10;
    sheet.getRange(txStartRow + 3, 2, txData.length, txHeaders.length).setValues(txData);

    // Format Qty Beli & Qty Aktual
    sheet.getRange(txStartRow + 3, 4, txTotalRows, 2).setNumberFormat("#,##0");

    // Terapkan Dropdown (Data Validation) untuk is kartonan
    this.applyDropdown(sheet.getRange(txStartRow + 3, 6, txTotalRows, 1), ["Y", "N"]);

    // 3. Bagian Samping Kanan (Kolom H-I): API ORDER & REFUND INPUT + API EXECUTION RESULT
    const apiCol = 8; // Kolom H
    sheet.getRange(txStartRow, apiCol).setValue("API ORDER & REFUND INPUT").setFontWeight("bold").setFontSize(11);
    sheet.getRange(txStartRow + 2, apiCol, 1, 2)
      .setValues([["Parameter", "Value"]])
      .setBackground("#3D85C6")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const apiInputRows = [
      ["Phone Number", ""],
      ["Password", ""],
      ["Service", "Xpress"],
      ["Environment", "https://api-klik-dev.klikindomaret.net"],
      ["Payment Method", "OctoPay"]
    ];
    sheet.getRange(txStartRow + 3, apiCol, apiInputRows.length, 2).setValues(apiInputRows);
    // Format teks polos agar angka 0 di depan Phone Number & karakter Password tidak berubah
    sheet.getRange(txStartRow + 3, apiCol + 1, 2, 1).setNumberFormat("@");
    this.applyDropdown(sheet.getRange(txStartRow + 5, apiCol + 1, 1, 1), ["Xpress", "Xtra"]);
    this.applyDropdown(sheet.getRange(txStartRow + 6, apiCol + 1, 1, 1), [
      "https://api-klik-dev.klikindomaret.net",
      "https://api-klik-uat.klikindomaret.net",
      "https://api-klik-regresi.klikindomaret.net"
    ]);
    this.applyDropdown(sheet.getRange(txStartRow + 7, apiCol + 1, 1, 1), ["OctoPay", "VA Mandiri"]);

    const apiOutTitleRow = txStartRow + 9;
    sheet.getRange(apiOutTitleRow, apiCol).setValue("API EXECUTION RESULT").setFontWeight("bold").setFontSize(11);
    sheet.getRange(apiOutTitleRow + 1, apiCol, 1, 2)
      .setValues([["Output", "Value"]])
      .setBackground("#4A86E8")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const apiOutputRows = [
      ["Sales Order No", ""],
      ["Order ID", ""],
      ["Transaction Code", ""],
      ["VA Number", ""],
      ["Refund Amount", ""],
      ["Last Status", ""],
      ["Last Updated", ""]
    ];
    sheet.getRange(apiOutTitleRow + 2, apiCol, apiOutputRows.length, 2).setValues(apiOutputRows);
    sheet.getRange(apiOutTitleRow + 2, apiCol + 1, apiOutputRows.length, 1).setNumberFormat("@");

    // Border grid hitam solid agar jelas pada tab Input
    const borderStyle = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) ? SpreadsheetApp.BorderStyle.SOLID : null;
    sheet.getRange(2, 1, promoTotalRows + 1, promoHeaders.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);
    sheet.getRange(txStartRow + 2, 2, txTotalRows + 1, txHeaders.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);
    sheet.getRange(txStartRow + 2, apiCol, apiInputRows.length + 1, 2).setBorder(true, true, true, true, true, true, "#000000", borderStyle);
    sheet.getRange(apiOutTitleRow + 1, apiCol, apiOutputRows.length + 1, 2).setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    // Auto-fit kolom
    for (let c = 1; c <= promoHeaders.length; c++) {
      sheet.autoResizeColumn(c);
    }

    return sheet;
  }

  /**
   * Menerapkan Data Validation dropdown secara aman ke suatu range Google Sheets.
   */
  applyDropdown(range, options) {
    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.newDataValidation && range.setDataValidation) {
      const rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(options, true)
        .setAllowInvalid(true)
        .build();
      range.setDataValidation(rule);
    }
  }

  /**
   * Membuat atau menimpa tab 'PLU Master' dengan daftar produk master dan formula karton.
   */
  generatePluMasterSheet() {
    let sheet = this.ss.getSheetByName("PLU Master");
    if (!sheet) {
      sheet = this.ss.insertSheet("PLU Master");
    } else {
      sheet.clear();
    }

    const headers = ["No", "PLU", "Nama Produk", "Harga", "FRAC_KRT", "PRICE_KRT", "Harga per pcs", "Benefit Rp", "Benefit %"];
    sheet.getRange(1, 1, 1, headers.length)
      .setValues([headers])
      .setBackground("#3D85C6")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const sampleProducts = [
      [1, "10008095", "Ultra Slim Straw 200", 5900, 24, 133400],
      [2, "20085988", "Le Minerale 1500Ml", 6800, 12, 67000],
      [3, "10008825", "Ultra Uht Coklat 125", 4100, 40, 141600],
      [4, "20087542", "Golda Coff.Dolce 200", 4000, 24, 82800],
      [5, "10003814", "Aqua Air Mineral 600", 4000, 24, 77900],
      [6, "20090527", "Crystalin Btl 600Ml", 3000, 24, 64800],
      [7, "10000652", "Indomi Ayam Bwng 69G", 3100, 40, 124000]
    ];

    const staticRows = [];
    const formulaRows = [];
    for (let i = 0; i < sampleProducts.length; i++) {
      const r = i + 2;
      const [no, plu, name, price, frac, priceKrt] = sampleProducts[i];
      staticRows.push([no, plu, name, price, frac, priceKrt]);
      formulaRows.push([
        `=F${r}/E${r}`,
        `=(D${r}*E${r})-F${r}`,
        `=(D${r}-G${r})/D${r}`
      ]);
    }

    // Tulis kolom statis A-F (kolom 1 s/d 6) dan kolom formula G-I (kolom 7 s/d 9) secara terpisah
    sheet.getRange(2, 1, staticRows.length, 6).setValues(staticRows);
    sheet.getRange(2, 7, formulaRows.length, 3).setFormulas(formulaRows);

    // Number formats
    sheet.getRange(2, 4, sampleProducts.length, 1).setNumberFormat("Rp#,##0"); // Harga
    sheet.getRange(2, 5, sampleProducts.length, 1).setNumberFormat("#,##0");   // FRAC
    sheet.getRange(2, 6, sampleProducts.length, 1).setNumberFormat("Rp#,##0"); // PRICE_KRT
    sheet.getRange(2, 7, sampleProducts.length, 1).setNumberFormat("Rp#,##0"); // Harga per pcs
    sheet.getRange(2, 8, sampleProducts.length, 1).setNumberFormat("Rp#,##0"); // Benefit Rp
    sheet.getRange(2, 9, sampleProducts.length, 1).setNumberFormat("0.00%");   // Benefit %

    const borderStyle = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) ? SpreadsheetApp.BorderStyle.SOLID : null;
    sheet.getRange(1, 1, sampleProducts.length + 1, headers.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    for (let c = 1; c <= headers.length; c++) {
      sheet.autoResizeColumn(c);
    }

    return sheet;
  }

  /**
   * Membuat atau mereset tab 'API Config' yang menyimpan konfigurasi Store, Address, Payment,
   * Credentials integrasi, serta urutan status Update Order untuk Xpress dan Xtra.
   */
  generateApiConfigSheet() {
    let sheet = this.ss.getSheetByName("API Config");
    if (!sheet) {
      sheet = this.ss.insertSheet("API Config");
    } else {
      sheet.clear();
    }

    const borderStyle = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) ? SpreadsheetApp.BorderStyle.SOLID : null;

    // 1. Tabel Konfigurasi Umum, Store/Address, Payment, dan Credentials
    sheet.getRange("A1").setValue("API CONFIGURATION (XPRESS & XTRA)").setFontWeight("bold").setFontSize(11);
    const cfgHeaders = ["Section", "Key", "Value", "Keterangan"];
    sheet.getRange(2, 1, 1, cfgHeaders.length)
      .setValues([cfgHeaders])
      .setBackground("#3D85C6")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const defCreds = (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS)
      ? API_DEFAULT_CREDENTIALS
      : {};

    const cfgRows = [
      // GENERAL
      ["GENERAL", "WORKER_QUEUE_URL", "", "Opsional: URL Cloudflare Worker (*.workers.dev) agar tombol menu dieksekusi berurutan via Server Ubuntu AWS"],
      ["GENERAL", "DEVICE_ID", "WA175576336667864389", "Device ID untuk Customer Login"],
      ["GENERAL", "FCM_ID", "a731e1c748dd74d0bb5ef95d9bffb56205c4694e", "FCM token untuk Customer Login (opsional)"],
      ["GENERAL", "APPS_HEADER_JSON", '{"app_version":"2609100","device_class":"Phone","device_family":"samsung SMA546E","device_id":"b77d41ac251ab131","os_name":"Android VANILLA_ICE_CREAM","os_version":"Android 15"}', "Header apps (JSON device metadata sesuai curl Android)"],
      ["GENERAL", "PAYMENT_TYPE_CODE", "RKPON", "PaymentTypeCode saat memilih OctoPay (default: RKPON)"],
      ["GENERAL", "PAYMENT_TYPE_NAME", "CIMB Niaga Rekening Ponsel (Octo Pay)", "PaymentTypeName saat memilih OctoPay"],
      ["GENERAL", "MANDIRI_PAYMENT_TYPE_CODE", "VTBMRI", "PaymentTypeCode saat memilih VA Mandiri (default: VTBMRI)"],
      ["GENERAL", "MANDIRI_PAYMENT_TYPE_NAME", "Mandiri VA", "PaymentTypeName saat memilih VA Mandiri"],
      ["GENERAL", "MANDIRI_VA_PREFIX", "70001", "Company Code / Prefix Nomor VA Mandiri ('70001' + Nomor HP)"],
      ["GENERAL", "MANDIRI_BASE_URL", "https://payment-beta-uat.klikindomaret.net", "Base URL endpoint /payment-center-mandiri/api/Mandiri/Inquiry & Payments"],
      ["GENERAL", "PAYMENT_EMAIL", "m.andreansyahtesting@gmail.com", "emailCustomer untuk SubmitPayment Payment Center"],
      ["GENERAL", "PAYMENT_SOURCE", "MobileSite-Ios", "Source untuk SubmitPayment Payment Center"],
      ["GENERAL", "REFUND_REASON", "Expired Product", "RefundReason saat Edit Order / Available Qty"],
      ["GENERAL", "AUTO_COMPLETE_ORDER", "Y", "Y = Otomatis panggil /api/mobile/order/complete setelah status tiba"],
      ["GENERAL", "SHOW_STEP_ALERT", "Y", "Y = Tampilkan popup ui.alert setiap hit endpoint (ERROR_ONLY = hanya saat error, N = matikan)"],
      ["GENERAL", "DELAY_MS_BETWEEN_STEPS", "1000", "Jeda antar request (ms)"],

      // XPRESS CONFIG
      ["XPRESS", "STORE_CODE", "TJKT", "Store code virtual/hub Xpress (contoh: TJKT)"],
      ["XPRESS", "MODE", "DELIVERY", "Mode Xpress: DELIVERY atau PICKUP"],
      ["XPRESS", "SHIPPING_ID", "1", "shippingId Xpress untuk Cart Checkout (default: 1)"],
      ["XPRESS", "KODE_TOKO", "TREH", "Fallback KodeToko SD7 (otomatis diambil dari physicalStoreCode hasil ATC jika tersedia)"],
      ["XPRESS", "CUSTOMER_ADDRESS_ID", "", "Opsional fallback (otomatis diambil dari GET /customer/api/mobile/v2/address/XPRESS)"],
      ["XPRESS", "DISTRICT_ID", "", "Opsional fallback (otomatis diambil dari primary address)"],
      ["XPRESS", "LATITUDE", "", "Opsional fallback (otomatis diambil dari primary address)"],
      ["XPRESS", "LONGITUDE", "", "Opsional fallback (otomatis diambil dari primary address)"],

      // XTRA CONFIG
      ["XTRA", "STORE_CODE", "TBLJ", "Store/Warehouse code Xtra (contoh: TBLJ)"],
      ["XTRA", "MODE", "DELIVERY", "Mode Xtra: DELIVERY atau PICKUP"],
      ["XTRA", "SHIPPING_ID", "", "Opsional: shippingId Xtra (kosong = ambil otomatis dari Shipping List)"],
      ["XTRA", "CUSTOMER_ADDRESS_ID", "", "Opsional fallback (otomatis diambil dari GET /customer/api/mobile/v2/address/XTRA)"],
      ["XTRA", "DISTRICT_ID", "", "Opsional fallback (otomatis diambil dari primary address)"],
      ["XTRA", "LATITUDE", "", "Opsional fallback (otomatis diambil dari primary address)"],
      ["XTRA", "LONGITUDE", "", "Opsional fallback (otomatis diambil dari primary address)"],
      ["XTRA", "NAMA_EXPEDISI", "INDOPAKET", "Nama ekspedisi untuk Xtra WH Update Status"],
      ["XTRA", "NO_AWB", "AWB178883958518021394", "Nomor AWB untuk status PDK & CDS Xtra"],
      ["XTRA", "TRACK_NUM", "36625361", "TrackNum untuk Xtra Live Tracking"],
      ["XTRA", "TRACKING_URL", "https://stg-tracking.indopaket.co.id/tracker?orderTrackingId=9b89f0bd-65f6-4b40-9f9e-54b7f9cf1b8c", "TrackingUrl untuk Xtra Live Tracking"],
      ["XTRA", "KODE_TOKO", "TRST", "Kode_Toko untuk status PDK & CDS Xtra"],
      ["XTRA", "NAMA_TOKO", "Sudirman", "Nama_Toko untuk status PDK & CDS Xtra"],
      ["XTRA", "NAMA_DRIVER", "QA Driver", "Nama_Driver untuk status PDK & CDS Xtra"],
      ["XTRA", "NOMOR_TELEPON", "0805531005", "Nomor_Telepon driver Xtra"],
      ["XTRA", "PLAT_NOMOR_KENDARAAN", "B 2023 QA", "Plat_Nomor_Kendaraan driver Xtra"],

      // CREDENTIALS (otomatis terisi dari ApiSecrets.gs lokal jika tersedia; kosong pada repo publik)
      ["CREDENTIALS", "RSA_PRIVATE_KEY_STAGING", defCreds.RSA_PRIVATE_KEY_STAGING || "", "RSA_KEYS.staging.privateKey (-----BEGIN PRIVATE KEY-----...) untuk header signature Dev/Regresi"],
      ["CREDENTIALS", "GET_SECRET_KEY_STAGING", defCreds.GET_SECRET_KEY_STAGING || "", "RSA_KEYS.staging.getKey untuk header signature method GET Dev/Regresi"],
      ["CREDENTIALS", "SECRET_KEY_STAGING", defCreds.SECRET_KEY_STAGING || "", "secret_key_staging dari Postman Environment untuk HMAC x-signature Dev/Regresi"],
      ["CREDENTIALS", "STATIC_KEY_STAGING", defCreds.STATIC_KEY_STAGING || "", "static_key_staging dari Postman Environment untuk HMAC x-signature GET/DELETE Dev/Regresi"],
      ["CREDENTIALS", "RSA_PRIVATE_KEY_UAT", defCreds.RSA_PRIVATE_KEY_UAT || "", "RSA_KEYS.uat.privateKey (-----BEGIN PRIVATE KEY-----...) untuk header signature UAT"],
      ["CREDENTIALS", "GET_SECRET_KEY_UAT", defCreds.GET_SECRET_KEY_UAT || "", "RSA_KEYS.uat.getKey untuk header signature method GET UAT"],
      ["CREDENTIALS", "SECRET_KEY_UAT", defCreds.SECRET_KEY_UAT || "", "secret_key_uat dari Postman Environment untuk HMAC x-signature UAT"],
      ["CREDENTIALS", "STATIC_KEY_UAT", defCreds.STATIC_KEY_UAT || "", "static_key_uat dari Postman Environment untuk HMAC x-signature GET/DELETE UAT"],
      ["CREDENTIALS", "SD7_EDIT_API_KEY", defCreds.SD7_EDIT_API_KEY || "", "ApiKey Xpress Refund untuk inquiry-refund-amount & edit-order"],
      ["CREDENTIALS", "SD7_EDIT_API_PASSWORD", defCreds.SD7_EDIT_API_PASSWORD || "", "ApiPassword Xpress Refund untuk inquiry-refund-amount & edit-order"],
      ["CREDENTIALS", "SD7_STATUS_CLIENT_ID", defCreds.SD7_STATUS_CLIENT_ID || "", "ClientID Xpress Status untuk /order-xpress/api/open/v1/store/update-order-status"],
      ["CREDENTIALS", "SD7_STATUS_PASSWORD", defCreds.SD7_STATUS_PASSWORD || "", "Password Xpress Status untuk /order-xpress/api/open/v1/store/update-order-status"],
      ["CREDENTIALS", "WH_CLIENT_ID", defCreds.WH_CLIENT_ID || "", "ClientID Warehouse Xtra untuk /order/api/open/v1/..."],
      ["CREDENTIALS", "WH_PASSWORD", defCreds.WH_PASSWORD || "", "Password Warehouse Xtra untuk /order/api/open/v1/..."],
      ["CREDENTIALS", "IPP_TRACKING_API_USER", defCreds.IPP_TRACKING_API_USER || "", "ApiUser Live Tracking Xtra untuk /order/api/open/v1/live-tracking"],
      ["CREDENTIALS", "IPP_TRACKING_API_KEY", defCreds.IPP_TRACKING_API_KEY || "", "ApiKey Live Tracking Xtra untuk /order/api/open/v1/live-tracking"]
    ];

    sheet.getRange(3, 1, cfgRows.length, cfgHeaders.length).setValues(cfgRows);
    sheet.getRange(3, 3, cfgRows.length, 1).setNumberFormat("@");
    sheet.getRange(2, 1, cfgRows.length + 1, cfgHeaders.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    // 2. Tabel Urutan Status Xpress (sampai pesanan tiba)
    const xpressStatusTitleRow = 3 + cfgRows.length + 2;
    sheet.getRange(xpressStatusTitleRow, 1).setValue("XPRESS STATUS SEQUENCE").setFontWeight("bold").setFontSize(11);
    const xpressStatusHeaders = ["Step", "Status", "Deskripsi"];
    sheet.getRange(xpressStatusTitleRow + 1, 1, 1, xpressStatusHeaders.length)
      .setValues([xpressStatusHeaders])
      .setBackground("#6AA84F")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const xpressStatuses = [
      [1, "1.2", "Pesanan diproses"],
      [2, "1.2.3", "Pesanan siap diantar"],
      [3, "1.2.3.0", "Driver Assigned (Menuju lokasi jemput)"],
      [4, "1.2.3.0.1", "Pesanan dalam perjalanan"],
      [5, "1.2.3.3", "Driver sudah tiba di tujuan"]
    ];
    sheet.getRange(xpressStatusTitleRow + 2, 1, xpressStatuses.length, xpressStatusHeaders.length).setValues(xpressStatuses);
    sheet.getRange(xpressStatusTitleRow + 2, 2, xpressStatuses.length, 1).setNumberFormat("@");
    sheet.getRange(xpressStatusTitleRow + 1, 1, xpressStatuses.length + 1, xpressStatusHeaders.length)
      .setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    // 3. Tabel Urutan Status Xtra (sampai pesanan tiba)
    const xtraStatusTitleRow = xpressStatusTitleRow + 2 + xpressStatuses.length + 2;
    sheet.getRange(xtraStatusTitleRow, 1).setValue("XTRA STATUS SEQUENCE").setFontWeight("bold").setFontSize(11);
    const xtraStatusHeaders = ["Step", "Action / STATUS", "STATUS_NUMBER", "STATUS_DESC", "Status_Desc_Detail"];
    sheet.getRange(xtraStatusTitleRow + 1, 1, 1, xtraStatusHeaders.length)
      .setValues([xtraStatusHeaders])
      .setBackground("#E69138")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");

    const xtraStatuses = [
      [1, "PROSES", "3.1", "Pesanan sedang diproses", "Cetak stiker pesanan"],
      [2, "LIVE_TRACKING", "", "Update Live Tracking IPP", "Hit /order/api/open/v1/live-tracking"],
      [3, "PDK", "", "Pesanan diterima kurir (No. AWB: {{NO_AWB}})", "Pesanan diterima Expedisi (No. AWB: {{NO_AWB}})"],
      [4, "CDS", "", "Pesanan sudah tiba di tujuan, diterima yang bersangkutan", "Driver sudah tiba ditujuan"]
    ];
    sheet.getRange(xtraStatusTitleRow + 2, 1, xtraStatuses.length, xtraStatusHeaders.length).setValues(xtraStatuses);
    sheet.getRange(xtraStatusTitleRow + 2, 2, xtraStatuses.length, 2).setNumberFormat("@");
    sheet.getRange(xtraStatusTitleRow + 1, 1, xtraStatuses.length + 1, xtraStatusHeaders.length)
      .setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    if (sheet.setColumnWidth) {
      sheet.setColumnWidth(1, 130);
      sheet.setColumnWidth(2, 220);
      sheet.setColumnWidth(3, 300);
      sheet.setColumnWidth(4, 380);
      sheet.setColumnWidth(5, 320);
    }

    return sheet;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { InputTemplateBuilder };
}
