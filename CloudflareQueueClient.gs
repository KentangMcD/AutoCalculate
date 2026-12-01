/**
 * CloudflareQueueClient.gs
 * Mengirimkan job eksekusi Create Sales Order / Refund dari Google Sheets ke antrean FIFO
 * Cloudflare Worker (*.workers.dev) untuk dieksekusi secara berurutan (1 per 1) oleh
 * daemon Python di Server Ubuntu AWS (majid), memantau progres antrean secara live via toast,
 * menulis hasil ke tab Input & API Log, lalu mengembalikan hasil untuk pop-up ui.alert.
 */

class CloudflareQueueClient {
  constructor(spreadsheet) {
    this.ss = spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
  }

  resolveWorkerUrl(apiConfig) {
    const fromCfg = apiConfig && apiConfig.general && apiConfig.general.WORKER_QUEUE_URL
      ? String(apiConfig.general.WORKER_QUEUE_URL).trim()
      : '';
    if (fromCfg) return fromCfg.replace(/\/+$/, '');

    try {
      if (typeof PropertiesService !== 'undefined') {
        const saved = PropertiesService.getScriptProperties().getProperty('WORKER_QUEUE_URL') || '';
        return String(saved).trim().replace(/\/+$/, '');
      }
    } catch (e) {
      // Abaikan jika PropertiesService tidak tersedia
    }
    return '';
  }

  resolveBridgeToken(apiConfig) {
    if (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS && API_DEFAULT_CREDENTIALS.BRIDGE_TOKEN) {
      return String(API_DEFAULT_CREDENTIALS.BRIDGE_TOKEN).trim();
    }
    const fromGen = apiConfig && apiConfig.general && apiConfig.general.BRIDGE_TOKEN;
    const fromCred = apiConfig && apiConfig.credentials && apiConfig.credentials.BRIDGE_TOKEN;
    return String(fromGen || fromCred || '').trim();
  }

  executeViaQueue(loaded, withRefundAndStatus, workerUrl) {
    const cleanUrl = String(workerUrl || '').replace(/\/+$/, '');
    const token = this.resolveBridgeToken(loaded.apiConfig);
    if (!token) {
      throw new Error("BRIDGE_TOKEN kosong. Pastikan ApiSecrets.gs terpasang atau isi BRIDGE_TOKEN di API Config.");
    }

    const mergedCreds = Object.assign(
      {},
      (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS) ? API_DEFAULT_CREDENTIALS : {}
    );
    const rawSheetCreds = (loaded.apiConfig && loaded.apiConfig.credentials) || {};
    Object.keys(rawSheetCreds).forEach(k => {
      if (rawSheetCreds[k] !== null && rawSheetCreds[k] !== undefined && String(rawSheetCreds[k]).trim() !== '') {
        mergedCreds[k] = rawSheetCreds[k];
      }
    });
    delete mergedCreds.BRIDGE_TOKEN;

    let userEmail = 'SheetUser';
    try {
      if (typeof Session !== 'undefined' && Session.getActiveUser) {
        userEmail = Session.getActiveUser().getEmail() || 'SheetUser';
      }
    } catch (e) {
      userEmail = 'SheetUser';
    }

    const inputPayload = {
      inputSheetName: loaded.inputSheetName,
      apiInput: {
        phoneNumber: loaded.apiInput.phoneNumber,
        password: loaded.apiInput.password,
        service: loaded.apiInput.service,
        environment: loaded.apiInput.environment,
        paymentMethod: loaded.apiInput.paymentMethod || 'OctoPay'
      },
      transactions: loaded.transactions.map(t => ({
        id: t.id,
        packet: t.packet,
        plu: t.plu,
        name: t.name || '',
        price: t.price || 0,
        qtyBeli: t.qtyBeli,
        qtyAktual: t.qtyAktual,
        isKarton: t.isKarton
      })),
      promoRules: loaded.promoRules || [],
      apiConfig: {
        general: (loaded.apiConfig && loaded.apiConfig.general) || {},
        xpress: (loaded.apiConfig && loaded.apiConfig.xpress) || {},
        xtra: (loaded.apiConfig && loaded.apiConfig.xtra) || {},
        xpressStatuses: (loaded.apiConfig && loaded.apiConfig.xpressStatuses) || [],
        xtraStatuses: (loaded.apiConfig && loaded.apiConfig.xtraStatuses) || [],
        sheetCredentials: mergedCreds
      }
    };

    // 1. Kirim Job ke FIFO Queue di Cloudflare Worker
    const enqueueResp = this._fetchJson(`${cleanUrl}/jobs`, 'post', token, {
      withRefund: Boolean(withRefundAndStatus),
      requestedBy: userEmail,
      inputPayload: inputPayload
    });

    if (!enqueueResp || enqueueResp.status !== 'ok' || !enqueueResp.jobId) {
      throw new Error(`Gagal mendaftarkan job ke Cloudflare Worker: ${JSON.stringify(enqueueResp)}`);
    }

    const jobId = enqueueResp.jobId;
    const initPos = Number(enqueueResp.queuePosition || 1);
    const initAhead = Number(enqueueResp.aheadCount || 0);

    if (initAhead > 0) {
      this._toast(`Masuk antrean #${initPos} (menunggu ${initAhead} proses di depan Anda selesai)...`, "⏳ Antrean Server", 8);
      this._writeLiveStatusCell(loaded, `QUEUED (#${initPos} - menunggu ${initAhead} antrean)`);
    } else {
      this._toast("Mengirim instruksi ke Server Ubuntu AWS...", "🚀 Diproses Server", 6);
      this._writeLiveStatusCell(loaded, "QUEUED (Menunggu diambil Server AWS...)");
    }

    // 2. Polling status hingga selesai (maksimal ~5.5 menit agar di bawah batas 6 menit Apps Script)
    const maxWaitMs = 330 * 1000;
    const pollIntervalMs = 2000;
    const startTime = Date.now();
    let lastToastKey = '';

    while (Date.now() - startTime < maxWaitMs) {
      if (typeof Utilities !== 'undefined' && Utilities.sleep) {
        Utilities.sleep(pollIntervalMs);
      }

      const pollData = this._fetchJson(`${cleanUrl}/jobs/${encodeURIComponent(jobId)}`, 'get', token, null);
      if (!pollData || pollData.status !== 'ok' || !pollData.job) {
        throw new Error(`Gagal membaca status antrean '${jobId}': ${JSON.stringify(pollData)}`);
      }

      const job = pollData.job;
      const state = job.state;

      if (state === 'queued') {
        const pos = job.queuePosition || 1;
        const workerUp = Boolean(pollData.workerOnline);
        const toastKey = `Q_${pos}_${workerUp}`;
        if (toastKey !== lastToastKey) {
          lastToastKey = toastKey;
          if (!workerUp && (Date.now() - startTime > 10000)) {
            this._toast(
              "Server Ubuntu Worker belum terdeteksi online. Pastikan klik-order-worker berjalan di SSH majid.",
              "⚠️ Menunggu Worker Server",
              10
            );
          } else if (pos > 1) {
            this._toast(`Antrean #${pos} — menunggu proses sebelumnya selesai...`, "⏳ Antrean Server", 8);
          }
          this._writeLiveStatusCell(loaded, `QUEUED (#${pos})`);
        }
        continue;
      }

      if (state === 'running') {
        const stepInfo = job.currentStep || 'Sedang diproses...';
        if (stepInfo !== lastToastKey) {
          lastToastKey = stepInfo;
          const soHint = job.salesOrderNo ? ` | SO: ${job.salesOrderNo}` : '';
          this._toast(`${stepInfo}${soHint}`, "🚀 Eksekusi Server AWS", 8);
          this._writeLiveStatusCell(loaded, `RUNNING: ${stepInfo}`);
        }
        continue;
      }

      if (state === 'completed' || state === 'failed') {
        const res = job.result || {};
        this._writeFinalOutputsAndLogs(loaded, res);

        if (state === 'failed' || res.ok === false) {
          this._toast("Eksekusi berhenti karena error.", "❌ Gagal", 5);
          throw new Error(res.error || res.lastStatus || "Eksekusi gagal di server.");
        }

        this._toast(`Selesai! SO: ${res.salesOrderNo || '-'}`, "✅ Berhasil", 5);
        return {
          salesOrderNo: res.salesOrderNo || '',
          orderId: res.orderId || '',
          transactionCode: res.transactionCode || '',
          vaNumber: res.vaNumber || '-',
          refundAmount: res.refundAmount !== undefined ? res.refundAmount : '',
          lastStatus: res.lastStatus || '',
          warnings: res.warnings || []
        };
      }
    }

    throw new Error(`Waktu tunggu di Google Sheets habis (>5.5 menit) untuk Job '${jobId}'. Cek status worker di server Ubuntu.`);
  }

  _fetchJson(url, method, token, bodyObj) {
    const opts = {
      method: method,
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": token
      },
      muteHttpExceptions: true
    };
    if (bodyObj !== null && bodyObj !== undefined) {
      opts.payload = JSON.stringify(bodyObj);
    }

    const resp = UrlFetchApp.fetch(url, opts);
    const code = resp.getResponseCode();
    const text = resp.getContentText() || '';
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch (e) {
      throw new Error(`Cloudflare Worker mengembalikan response non-JSON (HTTP ${code}): ${text.slice(0, 250)}`);
    }

    if (code >= 400) {
      throw new Error(`Cloudflare Worker HTTP ${code}: ${(parsed && parsed.message) || text.slice(0, 250)}`);
    }
    return parsed;
  }

  _writeLiveStatusCell(loaded, statusText) {
    const sheet = loaded.inputSheet;
    const cells = loaded.apiInput && loaded.apiInput.outputCells;
    if (!sheet || !cells || !cells.lastStatus) return;
    sheet.getRange(cells.lastStatus.row, cells.lastStatus.col).setValue(statusText);
    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
      SpreadsheetApp.flush();
    }
  }

  _writeFinalOutputsAndLogs(loaded, res) {
    const sheet = loaded.inputSheet;
    const cells = loaded.apiInput && loaded.apiInput.outputCells;
    const ts = (typeof _formatBridgeTimestamp === 'function')
      ? _formatBridgeTimestamp(new Date())
      : new Date().toISOString().replace('T', ' ').slice(0, 19);

    if (sheet && cells) {
      if (cells.salesOrderNo && res.salesOrderNo) {
        sheet.getRange(cells.salesOrderNo.row, cells.salesOrderNo.col).setValue(res.salesOrderNo);
      }
      if (cells.orderId && res.orderId) {
        sheet.getRange(cells.orderId.row, cells.orderId.col).setValue(res.orderId);
      }
      if (cells.transactionCode && res.transactionCode) {
        sheet.getRange(cells.transactionCode.row, cells.transactionCode.col).setValue(res.transactionCode);
      }
      if (cells.vaNumber && res.vaNumber) {
        sheet.getRange(cells.vaNumber.row, cells.vaNumber.col).setValue(res.vaNumber);
      }
      if (cells.refundAmount && res.refundAmount !== undefined && res.refundAmount !== '') {
        sheet.getRange(cells.refundAmount.row, cells.refundAmount.col).setValue(res.refundAmount);
      }
      if (cells.lastStatus && res.lastStatus) {
        sheet.getRange(cells.lastStatus.row, cells.lastStatus.col).setValue(res.lastStatus);
      }
      if (cells.lastUpdated) {
        sheet.getRange(cells.lastUpdated.row, cells.lastUpdated.col).setValue(ts);
      }
    }

    if (Array.isArray(res.logs) && res.logs.length > 0 && typeof _appendBridgeLogs === 'function') {
      _appendBridgeLogs(this.ss, res.logs);
    }

    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
      SpreadsheetApp.flush();
    }
  }

  _toast(msg, title, sec) {
    if (this.ss && this.ss.toast) {
      this.ss.toast(msg, title, sec || 5);
    }
  }
}

/**
 * Menu Action: Set / Cek URL Cloudflare Worker (*.workers.dev) langsung dari Google Sheets.
 */
function configureCloudflareWorkerUrl() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let currentUrl = '';
  try {
    currentUrl = PropertiesService.getScriptProperties().getProperty('WORKER_QUEUE_URL') || '';
  } catch (e) {
    currentUrl = '';
  }

  const promptRes = ui.prompt(
    "☁️ Konfigurasi URL Cloudflare Worker (Server AWS Queue)",
    `URL saat ini: ${currentUrl || '(belum diset)'}\n\nMasukkan URL Cloudflare Worker Anda (contoh: https://autocalculate.namaakun.workers.dev).\nKosongkan lalu klik OK jika ingin menghapus pengaturan ini:`,
    ui.ButtonSet.OK_CANCEL
  );

  if (promptRes.getSelectedButton() !== ui.Button.OK) return;

  const inputUrl = String(promptRes.getResponseText() || '').trim().replace(/\/+$/, '');
  if (!inputUrl) {
    PropertiesService.getScriptProperties().deleteProperty('WORKER_QUEUE_URL');
    ui.alert("Info", "URL Cloudflare Worker telah dikosongkan.", ui.ButtonSet.OK);
    return;
  }

  if (!/^https?:\/\//i.test(inputUrl)) {
    ui.alert("Format URL Tidak Valid", "URL harus diawali https:// (contoh: https://autocalculate.namaakun.workers.dev)", ui.ButtonSet.OK);
    return;
  }

  // Simpan di ScriptProperties dan sinkronkan ke tab API Config jika ada
  PropertiesService.getScriptProperties().setProperty('WORKER_QUEUE_URL', inputUrl);
  const cfgSheet = ss.getSheetByName('API Config');
  if (cfgSheet) {
    const vals = cfgSheet.getDataRange().getValues();
    for (let r = 0; r < vals.length; r++) {
      if (String(vals[r][1]).trim().toUpperCase() === 'WORKER_QUEUE_URL') {
        cfgSheet.getRange(r + 1, 3).setValue(inputUrl);
        break;
      }
    }
  }

  // Tes koneksi ke endpoint /health Worker
  try {
    const healthResp = UrlFetchApp.fetch(`${inputUrl}/health`, { muteHttpExceptions: true });
    const code = healthResp.getResponseCode();
    const healthJson = JSON.parse(healthResp.getContentText() || '{}');
    if (code === 200 && healthJson.status === 'ok') {
      const daemonStatus = healthJson.workerOnline
        ? "✅ ONLINE (Server Ubuntu siap mengeksekusi antrean!)"
        : "⚠️ BELUM ONLINE (Jalankan bash install_ubuntu_worker.sh di SSH Ubuntu majid)";
      ui.alert(
        "✅ Berhasil Terhubung ke Cloudflare Worker!",
        `URL tersimpan: ${inputUrl}\nStatus Daemon Ubuntu: ${daemonStatus}\nAntrean aktif saat ini: ${healthJson.queuedCount || 0}`,
        ui.ButtonSet.OK
      );
    } else {
      ui.alert(
        "⚠️ URL Tersimpan, Namun Health Check Gagal",
        `URL disimpan ke ${inputUrl}, tetapi response HTTP ${code}: ${healthResp.getContentText().slice(0, 200)}`,
        ui.ButtonSet.OK
      );
    }
  } catch (err) {
    ui.alert(
      "⚠️ URL Tersimpan, Namun Belum Dapat Dihubungi",
      `URL disimpan ke ${inputUrl}.\nPastikan deploy Cloudflare Worker sudah selesai.\nDetail: ${err.message}`,
      ui.ButtonSet.OK
    );
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CloudflareQueueClient, configureCloudflareWorkerUrl };
}
