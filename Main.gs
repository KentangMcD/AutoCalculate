/**
 * Main.gs
 * Entry point untuk Google Sheets Custom Menu dan orkestrator proses perhitungan.
 */

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu("🌟 Simulasi Promo & Refund 🌟")
    .addItem("🧮 Hitung & Buat Tab Result Baru", "calculateAndGenerateResult")
    .addItem("🖨️ Generate Template Tab Input", "generateInputTemplate")
    .addSeparator()
    .addItem("🛒 Create Sales Order (ATC → Checkout → Paid)", "createSalesOrderFromInput")
    .addItem("🔄 Create Sales Order & Refund (+ Status Tiba)", "createSalesOrderAndRefundFromInput")
    .addItem("☁️ Set URL Cloudflare Worker (Server AWS)", "configureCloudflareWorkerUrl")
    .addItem("⚙️ Generate / Reset Tab API Config", "generateApiConfigTemplate")
    .addItem("🐍 Info Bridge Python Lokal (Web App)", "showPythonBridgeInfo")
    .addToUi();
}

/**
 * Menjalankan validasi, kalkulasi distribusi, dan membuat tab Result baru lengkap dengan formula.
 */
function calculateAndGenerateResult() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    // 1. Inisialisasi Service Modular OOP
    const tmhService = new FairTMHService();
    const services = {
      kartonan: new KartonanService(),
      bundling: new BundlingService(),
      phg: new PHGService(),
      hargaCoret: new HargaCoretService(),
      upsell: new UpsellService(),
      fairPotal: new FairPotalService(),
      fairTMH: tmhService,
      fairTmh: tmhService,
      fairHadiah: new FairHadiahService(),
      dab: new DABService(),
      pointStamp: new PointStampService(),
      distribution: new QtyDistributionService()
    };

    // 2. Muat dan Validasi Data dari tab aktif yang sedang dibuka user
    const activeSheet = ss.getActiveSheet ? ss.getActiveSheet() : null;
    const loader = new DataLoader(ss, activeSheet);
    const { productsMap, promoRules, transactions } = loader.loadAll();

    // 3. Bangun Ringkasan Edit Order per PLU
    const editOrderSummary = services.distribution.buildEditOrderSummary(transactions, productsMap);

    // 4. Bangun Sheet Result Baru dengan Formula Lengkap
    const builder = new ResultSheetBuilder(ss, services);
    const newSheet = builder.build(promoRules, transactions, editOrderSummary);

    // Aktifkan tab baru
    ss.setActiveSheet(newSheet);

    ui.alert(
      "Kalkulasi Berhasil",
      `Tab baru '${newSheet.getName()}' berhasil dibuat!\n\nSeluruh tabel SALES, FULFILLMENT, REFUND, dan Detail Transaksi telah diisi dengan formula Google Sheets aktif step-by-step.`,
      ui.ButtonSet.OK
    );

    ui.alert(
      "WARNING!",
      `Pastikan kembali perhitungan yang sudah di generate secara manual! `,
      ui.ButtonSet.OK
    );

  } catch (error) {
    ui.alert(
      "Gagal Memproses Input",
      `Terjadi kesalahan:\n\n${error.message}`,
      ui.ButtonSet.OK
    );
  }
}

/**
 * Helper opsional: Mendistribusikan total Qty Aktual ke kolom Qty Aktual pada tab Input aktif
 */
function autoDistributeQtyToInput() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    const activeSheet = ss.getActiveSheet ? ss.getActiveSheet() : null;
    const loader = new DataLoader(ss, activeSheet);
    const { productsMap, transactions } = loader.loadAll();
    const distributionService = new QtyDistributionService();

    // Ambil data stok per PLU yang saat ini ada
    const stockMap = new Map();
    for (const item of transactions) {
      if (!stockMap.has(item.plu)) {
        // Ambil stok dari item jika sudah ada, atau default ke qtyBeli
        stockMap.set(item.plu, item.qtyAktual > 0 ? item.qtyAktual : item.qtyBeli);
      }
    }

    // Ambil sheet Input yang sedang aktif
    const inputSheet = loader.resolveInputSheet();
    if (!inputSheet) {
      throw new Error("Tab Input tidak ditemukan.");
    }
    const lastRow = inputSheet.getLastRow();
    const data = inputSheet.getRange(1, 1, lastRow, 10).getValues();

    // Cari letak baris tabel transaksi
    let txHeaderRow = -1;
    let colQtyAktual = -1;
    let colPlu = -1;

    for (let r = 0; r < data.length; r++) {
      for (let c = 0; c < data[r].length; c++) {
        if (String(data[r][c] || '').toLowerCase() === 'qty aktual') {
          colQtyAktual = c + 1;
        }
        if (String(data[r][c] || '').toLowerCase() === 'plu') {
          colPlu = c + 1;
          txHeaderRow = r + 1;
        }
      }
      if (colQtyAktual !== -1 && colPlu !== -1) break;
    }

    if (colQtyAktual === -1 || colPlu === -1) {
      throw new Error("Kolom 'Qty Aktual' atau 'PLU' tidak ditemukan pada tabel Input.");
    }

    // Jalankan distribusi
    distributionService.distributeStock(transactions, stockMap);

    // Tulis kembali ke kolom Qty Aktual di tab Input
    let txIdx = 0;
    for (let r = txHeaderRow + 1; r <= lastRow; r++) {
      const cellPlu = String(inputSheet.getRange(r, colPlu).getValue() || '').trim();
      if (cellPlu && txIdx < transactions.length && transactions[txIdx].plu === cellPlu) {
        inputSheet.getRange(r, colQtyAktual).setValue(transactions[txIdx].qtyAktual);
        txIdx++;
      }
    }

    ui.alert(
      "Distribusi Berhasil",
      "Kolom 'Qty Aktual' pada tab 'Input' telah diperbarui sesuai prioritas alokasi stok.",
      ui.ButtonSet.OK
    );

  } catch (error) {
    ui.alert("Kesalahan", error.message, ui.ButtonSet.OK);
  }
}

/**
 * Menu Action: Membuat tab Input baru ('Input - 1', 'Input - 2', dst.) dengan format dan data siap pakai.
 */
function generateInputTemplate() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    const builder = new InputTemplateBuilder(ss);
    const sheet = builder.generateInputSheet();
    ss.setActiveSheet(sheet);

    ui.alert(
      "Berhasil",
      `Tab input baru '${sheet.getName()}' telah berhasil dibuat dengan format dan data contoh yang siap digunakan.`,
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert("Gagal", err.message, ui.ButtonSet.OK);
  }
}

/**
 * Menu Action: Membuat atau menimpa template tab 'PLU Master' dengan format master produk siap pakai.
 */
function generatePluMasterTemplate() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const response = ui.alert(
    "Konfirmasi Generate Template PLU Master",
    "Apakah Anda yakin ingin membuat/mereset tab 'PLU Master'?\n\nJika tab 'PLU Master' sudah ada, isinya akan ditimpa dengan format dan contoh data master baru.",
    ui.ButtonSet.YES_NO
  );

  if (response !== ui.Button.YES) return;

  try {
    const builder = new InputTemplateBuilder(ss);
    const sheet = builder.generatePluMasterSheet();
    ss.setActiveSheet(sheet);

    ui.alert(
      "Berhasil",
      "Template tab 'PLU Master' telah berhasil dibuat dengan daftar produk dan formula kartonan yang siap digunakan.",
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert("Gagal", err.message, ui.ButtonSet.OK);
  }
}

/**
 * Menu Action: Membuat atau mereset tab 'API Config' (store, alamat, payment, credentials, dan urutan status).
 */
function generateApiConfigTemplate() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const response = ui.alert(
    "Konfirmasi Generate Tab API Config",
    "Apakah Anda yakin ingin membuat/mereset tab 'API Config'?\n\nJika tab 'API Config' sudah ada, isinya akan ditimpa dengan template default (kolom kredensial dikosongkan untuk diisi manual).",
    ui.ButtonSet.YES_NO
  );

  if (response !== ui.Button.YES) return;

  try {
    const builder = new InputTemplateBuilder(ss);
    const sheet = builder.generateApiConfigSheet();
    ss.setActiveSheet(sheet);

    ui.alert(
      "Berhasil",
      "Tab 'API Config' berhasil dibuat.\n\nSilakan lengkapi kolom Value pada bagian CREDENTIALS:\n- RSA_PRIVATE_KEY_STAGING / UAT & GET_SECRET_KEY_STAGING / UAT\n- SECRET_KEY_STAGING / UAT & STATIC_KEY_STAGING / UAT (untuk x-signature)\n- SD7/WH/IPP credentials sesuai service sebelum menjalankan Create Sales Order.",
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert("Gagal", err.message, ui.ButtonSet.OK);
  }
}

/**
 * Menu Action: Create Sales Order (Login -> Clear Cart -> ATC -> Checkout -> Paid) dari tab Input aktif.
 */
function createSalesOrderFromInput() {
  _runApiOrderFlow(false);
}

/**
 * Menu Action: Create Sales Order & Refund (Login -> Clear Cart -> ATC -> Checkout -> Paid -> Refund -> Update Status Tiba).
 */
function createSalesOrderAndRefundFromInput() {
  _runApiOrderFlow(true);
}

/**
 * Helper orkestrator eksekusi Create SO / Create SO & Refund via ApiOrderService.
 */
function _runApiOrderFlow(withRefundAndStatus) {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    const activeSheet = ss.getActiveSheet ? ss.getActiveSheet() : null;
    const loader = new DataLoader(ss, activeSheet);
    const loaded = loader.loadForApiOrder();

    const queueClient = (typeof CloudflareQueueClient !== 'undefined')
      ? new CloudflareQueueClient(ss)
      : null;
    const workerUrl = queueClient ? queueClient.resolveWorkerUrl(loaded.apiConfig) : '';

    const result = workerUrl
      ? queueClient.executeViaQueue(loaded, withRefundAndStatus, workerUrl)
      : new ApiOrderService(ss).execute(loaded, withRefundAndStatus);

    const warnSection = result.warnings && result.warnings.length > 0
      ? `\n\nCatatan/Warning:\n- ${result.warnings.join('\n- ')}`
      : "";

    const vaLine = (result.vaNumber && result.vaNumber !== '-')
      ? `\nVA Number: ${result.vaNumber}`
      : "";
    const refundLine = (result.refundAmount !== undefined && result.refundAmount !== null && result.refundAmount !== '')
      ? `\nRefund Amount: ${result.refundAmount}`
      : "";

    ui.alert(
      withRefundAndStatus ? "Create SO & Refund Berhasil" : "Create Sales Order Berhasil",
      `Service: ${loaded.apiInput.service}\nEnvironment: ${loaded.apiInput.environment}\nPayment: ${loaded.apiInput.paymentMethod || 'OctoPay'}\nSales Order No: ${result.salesOrderNo}\nOrder ID: ${result.orderId || '-'}\nTransaction Code: ${result.transactionCode}${vaLine}${refundLine}\nStatus Terakhir: ${result.lastStatus}\n\nDetail request & response tiap step telah dicatat di tab 'API Log'.${warnSection}`,
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert(
      "Gagal Eksekusi API Order",
      `Terjadi kesalahan:\n\n${err.message}\n\nCek detail request & response pada tab 'API Log'.`,
      ui.ButtonSet.OK
    );
  }
}
