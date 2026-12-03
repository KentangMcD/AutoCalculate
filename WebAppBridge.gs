/**
 * WebAppBridge.gs
 * Endpoint Web App (doGet & doPost) sebagai jembatan antara Python Script Lokal
 * dengan Google Sheets (membaca tab Input/API Config & menulis balik hasil Sales Order, Refund, dan API Log).
 * Seluruh pemanggilan API KlikIndomaret dieksekusi langsung dari mesin/VPN lokal Python.
 */

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const ss = _getBridgeSpreadsheet();
    _verifyBridgeToken(ss, params.token);

    const action = String(params.action || 'list_inputs').toLowerCase();

    if (action === 'ping' || action === 'list_inputs') {
      const sheets = ss.getSheets();
      const inputSheets = [];
      for (let i = 0; i < sheets.length; i++) {
        const name = sheets[i].getName();
        if (/^input/i.test(name.trim())) {
          inputSheets.push(name);
        }
      }
      const activeSheet = ss.getActiveSheet ? ss.getActiveSheet() : null;
      return _jsonOutput({
        status: 'ok',
        spreadsheetName: ss.getName ? ss.getName() : 'Spreadsheet',
        activeSheetName: activeSheet ? activeSheet.getName() : (inputSheets[0] || ''),
        inputSheets: inputSheets
      });
    }

    if (action === 'load_input') {
      const targetName = String(params.sheet || '').trim();
      let targetSheet = targetName ? ss.getSheetByName(targetName) : null;
      if (!targetSheet) {
        const allSheets = ss.getSheets();
        targetSheet = allSheets.find(s => /^input/i.test(s.getName().trim())) || null;
      }
      if (!targetSheet) {
        throw new Error(`Tab Input '${targetName}' tidak ditemukan pada Google Sheet.`);
      }

      const loader = new DataLoader(ss, targetSheet);
      const loaded = loader.loadForApiOrder();

      const mergedCreds = Object.assign(
        {},
        (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS) ? API_DEFAULT_CREDENTIALS : {}
      );
      const rawSheetCreds = loaded.apiConfig.credentials || {};
      Object.keys(rawSheetCreds).forEach(k => {
        if (rawSheetCreds[k] !== null && rawSheetCreds[k] !== undefined && String(rawSheetCreds[k]).trim() !== '') {
          mergedCreds[k] = rawSheetCreds[k];
        }
      });
      delete mergedCreds.BRIDGE_TOKEN;

      return _jsonOutput({
        status: 'ok',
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
        promoRules: loaded.promoRules,
        apiConfig: {
          general: loaded.apiConfig.general || {},
          xpress: loaded.apiConfig.xpress || {},
          xtra: loaded.apiConfig.xtra || {},
          xpressStatuses: loaded.apiConfig.xpressStatuses || [],
          xtraStatuses: loaded.apiConfig.xtraStatuses || [],
          sheetCredentials: mergedCreds
        }
      });
    }

    throw new Error(`Action GET tidak dikenali: '${action}'`);
  } catch (err) {
    return _jsonOutput({
      status: 'error',
      message: err && err.message ? err.message : String(err)
    });
  }
}

function doPost(e) {
  try {
    const rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(rawBody);
    const ss = _getBridgeSpreadsheet();
    _verifyBridgeToken(ss, body.token);

    const action = String(body.action || 'write_result').toLowerCase();

    if (action === 'write_result') {
      const sheetName = String(body.sheet || '').trim();
      const targetSheet = sheetName ? ss.getSheetByName(sheetName) : null;
      if (!targetSheet) {
        throw new Error(`Tab Input '${sheetName}' tidak ditemukan saat menyimpan hasil.`);
      }

      const loader = new DataLoader(ss, targetSheet);
      const apiInput = loader.loadApiInputConfig();
      const cells = apiInput.outputCells || {};
      const ts = _formatBridgeTimestamp(new Date());

      if (cells.salesOrderNo && body.salesOrderNo !== undefined && body.salesOrderNo !== '') {
        targetSheet.getRange(cells.salesOrderNo.row, cells.salesOrderNo.col).setValue(body.salesOrderNo);
      }
      if (cells.orderId && body.orderId !== undefined && body.orderId !== '') {
        targetSheet.getRange(cells.orderId.row, cells.orderId.col).setValue(body.orderId);
      }
      if (cells.transactionCode && body.transactionCode !== undefined && body.transactionCode !== '') {
        targetSheet.getRange(cells.transactionCode.row, cells.transactionCode.col).setValue(body.transactionCode);
      }
      if (cells.vaNumber && body.vaNumber !== undefined && body.vaNumber !== '') {
        targetSheet.getRange(cells.vaNumber.row, cells.vaNumber.col).setValue(body.vaNumber);
      }
      if (cells.refundAmount && body.refundAmount !== undefined && body.refundAmount !== '') {
        targetSheet.getRange(cells.refundAmount.row, cells.refundAmount.col).setValue(body.refundAmount);
      }
      if (cells.lastStatus && body.lastStatus !== undefined && body.lastStatus !== '') {
        targetSheet.getRange(cells.lastStatus.row, cells.lastStatus.col).setValue(body.lastStatus);
      }
      if (cells.lastUpdated) {
        targetSheet.getRange(cells.lastUpdated.row, cells.lastUpdated.col).setValue(ts);
      }

      const logs = Array.isArray(body.logs) ? body.logs : [];
      if (logs.length > 0) {
        _appendBridgeLogs(ss, logs);
      }

      if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
        SpreadsheetApp.flush();
      }

      return _jsonOutput({
        status: 'ok',
        updatedSheet: sheetName,
        loggedRows: logs.length,
        updatedAt: ts
      });
    }

    throw new Error(`Action POST tidak dikenali: '${action}'`);
  } catch (err) {
    return _jsonOutput({
      status: 'error',
      message: err && err.message ? err.message : String(err)
    });
  }
}

function showPythonBridgeInfo() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  try {
    if (typeof PropertiesService !== 'undefined' && ss && ss.getId) {
      PropertiesService.getScriptProperties().setProperty('BOUND_SPREADSHEET_ID', ss.getId());
    }
  } catch (e) {
    // Abaikan jika PropertiesService tidak tersedia
  }

  let webAppUrl = '';
  try {
    if (typeof ScriptApp !== 'undefined' && ScriptApp.getService) {
      webAppUrl = ScriptApp.getService().getUrl() || '';
    }
  } catch (e) {
    webAppUrl = '';
  }

  const bridgeToken = _resolveExpectedBridgeToken(ss) || '(tidak diset)';
  const urlInfo = webAppUrl
    ? `URL Web App Aktif:\n${webAppUrl}`
    : `Web App belum di-deploy.\nBuka Extensions > Apps Script > Deploy > New deployment > pilih type 'Web app' (Execute as: Me, Who has access: Anyone) lalu salin URL /exec-nya.`;

  ui.alert(
    "🐍 Bridge Python Lokal (KlikIndomaret API)",
    `ID Spreadsheet berhasil diikat ke Web App Bridge!\n\n${urlInfo}\n\nBRIDGE_TOKEN (untuk setup pertama kali di laptop rekan tim):\n${bridgeToken}\n\nCara menjalankan dari terminal lokal:\n  python run_order.py`,
    ui.ButtonSet.OK
  );
}

function _getBridgeSpreadsheet() {
  let ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss && typeof PropertiesService !== 'undefined') {
    const savedId = PropertiesService.getScriptProperties().getProperty('BOUND_SPREADSHEET_ID');
    if (savedId) {
      ss = SpreadsheetApp.openById(savedId);
    }
  }
  if (!ss) {
    throw new Error("Spreadsheet belum terikat. Buka Google Sheet lalu klik menu '🐍 Info Bridge Python Lokal (Web App)' satu kali.");
  }
  return ss;
}

function _resolveExpectedBridgeToken(ss) {
  let expected = (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS && API_DEFAULT_CREDENTIALS.BRIDGE_TOKEN)
    ? String(API_DEFAULT_CREDENTIALS.BRIDGE_TOKEN).trim()
    : '';

  if (!expected) {
    try {
      const cfgSheet = ss.getSheetByName('API Config');
      if (cfgSheet) {
        const loader = new DataLoader(ss, null);
        const cfg = loader.loadApiConfigSheet();
        expected = String((cfg.general && cfg.general.BRIDGE_TOKEN) || (cfg.credentials && cfg.credentials.BRIDGE_TOKEN) || '').trim();
      }
    } catch (e) {
      expected = '';
    }
  }
  return expected;
}

function _verifyBridgeToken(ss, providedToken) {
  const expected = _resolveExpectedBridgeToken(ss);
  if (expected && String(providedToken || '').trim() !== expected) {
    throw new Error("Unauthorized: BRIDGE_TOKEN tidak cocok.");
  }
}

function _appendBridgeLogs(ss, rows) {
  const headers = [
    "Timestamp", "Input Tab", "Service", "Sales Order No", "Step",
    "Method", "URL", "HTTP Code", "Result", "Request Body", "Response Body"
  ];
  let logSheet = ss.getSheetByName("API Log");
  if (!logSheet) {
    const prevActive = ss.getActiveSheet ? ss.getActiveSheet() : null;
    logSheet = ss.insertSheet("API Log");
    logSheet.getRange(1, 1, 1, headers.length)
      .setValues([headers])
      .setBackground("#4A86E8")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold");
    if (prevActive && ss.setActiveSheet) {
      ss.setActiveSheet(prevActive);
    }
  }

  const normalizedRows = rows.map(r => {
    const arr = Array.isArray(r) ? r.slice(0, headers.length) : [];
    while (arr.length < headers.length) arr.push('');
    // Pastikan tidak melebihi batas keras 50.000 karakter per sel Google Sheets
    return arr.map(cell => {
      const s = (cell === null || cell === undefined) ? '' : String(cell);
      return s.length > 49000 ? s.slice(0, 49000) + '...(batas 50k karakter sel Google Sheets)' : s;
    });
  });

  const startRow = Math.max(logSheet.getLastRow() + 1, 2);
  logSheet.getRange(startRow, 1, normalizedRows.length, headers.length).setValues(normalizedRows);
  const borderStyle = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) ? SpreadsheetApp.BorderStyle.SOLID : null;
  logSheet.getRange(startRow, 1, normalizedRows.length, headers.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);
}

function _formatBridgeTimestamp(date) {
  if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
    return Utilities.formatDate(date, "Asia/Jakarta", "yyyy-MM-dd HH:mm:ss");
  }
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function _jsonOutput(obj) {
  const payload = JSON.stringify(obj);
  if (typeof ContentService !== 'undefined' && ContentService.createTextOutput) {
    return ContentService.createTextOutput(payload).setMimeType(ContentService.MimeType.JSON);
  }
  return { getContent: () => payload };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { doGet, doPost, showPythonBridgeInfo };
}
