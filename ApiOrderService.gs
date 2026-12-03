/**
 * ApiOrderService.gs
 * Mengorkestrasi pemanggilan API KlikIndomaret v2 (Xpress & Xtra) sesuai alur end-to-end Postman Automation:
 * 1. Create Sales Order:
 *    Login -> Get Address Info -> Delete Cart -> Search Store & Dummy Stock (Xpress) -> Add to Cart
 *    (Base/Bundling + PHG + Fair Hadiah/TMH + DAB) -> Get Cart Detail -> Get Store Slot / Shipping List
 *    -> Checkout -> Get Payment Center Page -> Submit Payment (Lunas) -> Get Order List
 * 2. Create Sales Order & Refund:
 *    Flow (1) -> Inquiry Refund Amount & Edit Order (Xpress) / Available Qty (Xtra)
 *    -> Update Status sampai pesanan tiba -> Complete Order
 */

class ApiOrderService {
  constructor(spreadsheet) {
    this.ss = spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
    this.logBuffer = [];
    this._lastHitUnfiltered = null;
  }

  _buildUnfilteredCurl(method, url, headers, payload) {
    const shQuote = val => "'" + String(val).replace(/'/g, "'\\''") + "'";
    const parts = [`curl ${shQuote(url)}`, `-X ${String(method || 'GET').toUpperCase()}`];
    const hdrs = headers || {};
    Object.keys(hdrs).forEach(k => {
      if (hdrs[k] !== null && hdrs[k] !== undefined && String(hdrs[k]) !== '') {
        parts.push(`-H ${shQuote(`${k}: ${hdrs[k]}`)}`);
      }
    });
    if (payload !== null && payload !== undefined && String(payload) !== '') {
      parts.push(`--data-raw ${shQuote(payload)}`);
    }
    return parts.join(' \\\n  ');
  }

  _upgradeLastHitToUnfilteredError() {
    if (!this._lastHitUnfiltered || this.logBuffer.length === 0) return;
    const idx = this._lastHitUnfiltered.rowIndex;
    if (idx === undefined || idx < 0 || idx >= this.logBuffer.length) return;
    const row = this.logBuffer[idx];
    if (String(row[8] || '').toUpperCase() === 'OK') {
      row[8] = `ERR_${row[7]}`;
    }
    row[9] = this._truncate(this._lastHitUnfiltered.curl, 48000);
    row[10] = this._truncate(this._lastHitUnfiltered.response, 48000);
  }

  /**
   * Entry point utama: menjalankan Create Sales Order (dan opsional Refund + Update Status + Complete Order).
   */
  execute(loaded, withRefundAndStatus = false) {
    const { inputSheetName, inputSheet, promoRules, transactions, apiInput, apiConfig } = loaded;
    const baseUrl = apiInput.environment;
    const service = apiInput.service; // 'Xpress' | 'Xtra'
    const isXpress = service === 'Xpress';
    const svcCfg = isXpress ? apiConfig.xpress : apiConfig.xtra;
    const generalCfg = apiConfig.general || {};
    const rawCreds = apiConfig.credentials || {};
    const defCreds = (typeof API_DEFAULT_CREDENTIALS !== 'undefined' && API_DEFAULT_CREDENTIALS)
      ? API_DEFAULT_CREDENTIALS
      : {};
    const creds = Object.assign({}, defCreds);
    Object.keys(rawCreds).forEach(k => {
      if (rawCreds[k] !== null && rawCreds[k] !== undefined && String(rawCreds[k]).trim() !== '') {
        creds[k] = rawCreds[k];
      }
    });
    const delayMs = parseInt(generalCfg.DELAY_MS_BETWEEN_STEPS || '1000', 10) || 0;

    const signing = this._resolveSigningCredentials(baseUrl, creds);
    this._validateCredentials(signing, isXpress, withRefundAndStatus, creds);

    const ctx = {
      inputSheetName,
      inputSheet,
      outputCells: apiInput.outputCells,
      baseUrl,
      service,
      isXpress,
      cartPrefix: isXpress ? '/cart-xpress' : '/cart',
      orderPrefix: isXpress ? '/order-xpress' : '/order',
      svcCfg,
      generalCfg,
      creds,
      signing,
      gatewayCookie: '',
      delayMs,
      address: {
        customerAddressId: this._toNumberOrNull(svcCfg.CUSTOMER_ADDRESS_ID),
        districtId: this._toNumberOrNull(svcCfg.DISTRICT_ID),
        latitude: this._toNumberOrNull(svcCfg.LATITUDE),
        longitude: this._toNumberOrNull(svcCfg.LONGITUDE)
      },
      storeCode: svcCfg.STORE_CODE || (isXpress ? "TJKT" : "TBLJ"),
      store0: '',
      cartId: null,
      physicalStoreCode: svcCfg.KODE_TOKO || '',
      slotDate: '',
      slotOption: '',
      totalHarga: 0,
      salesOrderNo: '',
      orderId: '',
      transactionCode: '',
      vaNumber: '-',
      paymentMethod: apiInput.paymentMethod || 'OctoPay',
      refundAmount: '',
      phoneNumber: String(apiInput.phoneNumber || ''),
      deviceId: generalCfg.DEVICE_ID || "WA175576336667864389",
      fcmId: generalCfg.FCM_ID || "a731e1c748dd74d0bb5ef95d9bffb56205c4694e",
      accessToken: '',
      refreshToken: '',
      userId: null,
      fairDabPromoId: '',
      loggedOut: false,
      stepAlertMode: String(generalCfg.SHOW_STEP_ALERT || 'Y').trim().toUpperCase(),
      stepCounter: 0,
      currentStep: 'Inisialisasi',
      warnings: []
    };

    try {
      // 1. Login Mobile User
      const loginData = this.login(ctx, apiInput.phoneNumber, apiInput.password);
      const token = loginData.accessToken;
      if (!token) {
        throw new Error("Login berhasil namun accessToken tidak ditemukan pada response.");
      }
      ctx.accessToken = token;
      ctx.refreshToken = loginData.refreshToken || '';
      ctx.userId = this._extractUserIdFromJwt(token) || this._toNumberOrNull(loginData.customerId || loginData.userId);

      // 2. Get Address Info (auto-fetch primary address: districtId, lat, lon, customerAddressId)
      this.fetchPrimaryAddress(ctx, token);

      // 3. Delete Cart (bersihkan cart lama)
      this.deleteCart(ctx, token);

      // 4. Search Store (Xpress — tanpa Inject Dummy Stock, menggunakan stok real toko)
      if (ctx.isXpress) {
        this.searchStoreXpress(ctx, token);
      }

      // 5. Add to Cart (Base/Bundling) + Validasi Stok Real + Optional Promo Items (PHG, Fair Hadiah/TMH, DAB)
      const atcData = this.addBaseItemsToCart(ctx, token, transactions);
      if (atcData.cartId) ctx.cartId = atcData.cartId;
      if (atcData.selectedStore && atcData.selectedStore.physicalStoreCode) {
        ctx.physicalStoreCode = atcData.selectedStore.physicalStoreCode;
      }

      let cartDetail = this.getCartDetail(ctx, token, "6A. Get Cart Detail (Cek Stok Real)");
      this.validateRealStock(ctx, transactions, cartDetail, false);
      this.applyPromoItemsToCart(ctx, token, transactions, promoRules, cartDetail);

      // 7. Get Cart Detail final -> map products_detail & totalHarga
      cartDetail = this.getCartDetail(ctx, token, "7. Get Cart Detail");
      this.validateRealStock(ctx, transactions, cartDetail, true);
      const mappedProducts = this._mapCartProductsForCheckout(cartDetail, ctx.storeCode);
      const cartTotalAmount = Number(cartDetail.totalAmount || 0);
      const priceDelivery = cartDetail.shippingFee !== undefined && cartDetail.shippingFee !== null && Number(cartDetail.shippingFee) > 0
        ? Number(cartDetail.shippingFee)
        : (cartTotalAmount < 59999 ? 5000 : 0);
      ctx.totalHarga = cartTotalAmount + priceDelivery;

      // 8. Get Store Slot (Xpress) / Shipping List (Xtra)
      let shippingId = this._toNumberOrNull(svcCfg.SHIPPING_ID);
      if (ctx.isXpress) {
        this.fetchStoreSlotXpress(ctx, token);
        if (!shippingId) shippingId = 1;
      } else if (!shippingId) {
        shippingId = this.fetchShippingIdXtra(ctx, token, mappedProducts);
      }

      // 9. Cart Checkout -> 10. Get Payment Center Page -> 11. Submit Payment (Lunas)
      const checkoutRes = this.checkoutCart(ctx, token, mappedProducts, shippingId);
      ctx.transactionCode = checkoutRes.sctpcid;
      this.submitPaymentCenter(ctx, checkoutRes);

      // 12. Get Order List -> ambil salesOrderNo & orderId terbaru
      if (delayMs > 0) this._sleep(delayMs);
      const orderInfo = this.fetchLatestOrder(ctx, token);
      ctx.salesOrderNo = orderInfo.salesOrderNo;
      ctx.orderId = orderInfo.orderId;

      const paidStatus = "PAID (LUNAS)";
      this.writeInputOutput(ctx, paidStatus);

      if (!withRefundAndStatus) {
        if (delayMs > 0) this._sleep(delayMs);
        this.logout(ctx, "13. Logout Mobile", true);
        this.flushLogs();
        return {
          salesOrderNo: ctx.salesOrderNo,
          orderId: ctx.orderId,
          transactionCode: ctx.transactionCode,
          vaNumber: ctx.vaNumber,
          refundAmount: ctx.refundAmount,
          lastStatus: paidStatus,
          warnings: ctx.warnings
        };
      }

      // 13 & 14. Refund (Xpress: Inquiry Refund Amount + Edit Order | Xtra: Available Quantity)
      if (delayMs > 0) this._sleep(delayMs);
      const refundInfo = this.refundOrder(ctx, transactions);
      if (refundInfo.refundAmount !== undefined && refundInfo.refundAmount !== null && refundInfo.refundAmount !== '') {
        ctx.refundAmount = refundInfo.refundAmount;
      }
      this.writeInputOutput(ctx, refundInfo.isFullRefund ? "FULL REFUNDED" : (refundInfo.skipped ? "PAID (NO REFUND DIFF)" : "REFUNDED (EDIT ORDER)"));

      if (refundInfo.isFullRefund) {
        ctx.warnings.push("Semua Qty Aktual = 0 (Full Refund), step update status pengiriman sampai tiba dilewati.");
        if (delayMs > 0) this._sleep(delayMs);
        this.logout(ctx, "15. Logout Mobile", true);
        this.flushLogs();
        return {
          salesOrderNo: ctx.salesOrderNo,
          orderId: ctx.orderId,
          transactionCode: ctx.transactionCode,
          vaNumber: ctx.vaNumber,
          refundAmount: ctx.refundAmount,
          lastStatus: "FULL REFUNDED",
          warnings: ctx.warnings
        };
      }

      // 15. Update Status sampai pesanan tiba
      if (delayMs > 0) this._sleep(delayMs);
      let finalStatus = this.updateStatusUntilDelivered(ctx, apiConfig);

      // 16. Complete Order (opsional, default Y sesuai Postman Step 16)
      const autoComplete = String(generalCfg.AUTO_COMPLETE_ORDER || 'Y').upper ? String(generalCfg.AUTO_COMPLETE_ORDER || 'Y').toUpperCase() !== 'N' : String(generalCfg.AUTO_COMPLETE_ORDER || 'Y').toUpperCase() !== 'N';
      if (autoComplete && ctx.orderId) {
        if (delayMs > 0) this._sleep(delayMs);
        this.completeOrder(ctx, token);
        finalStatus = `${finalStatus} -> COMPLETED`;
      }

      // 17. Logout Mobile (akhir setiap flow)
      if (delayMs > 0) this._sleep(delayMs);
      this.logout(ctx, "17. Logout Mobile", true);

      this.writeInputOutput(ctx, finalStatus);
      this.flushLogs();

      return {
        salesOrderNo: ctx.salesOrderNo,
        orderId: ctx.orderId,
        transactionCode: ctx.transactionCode,
        vaNumber: ctx.vaNumber,
        refundAmount: ctx.refundAmount,
        lastStatus: finalStatus,
        warnings: ctx.warnings
      };
    } catch (err) {
      const failedStep = ctx.currentStep;
      const stepPrefix = failedStep && !String(err.message || '').includes(failedStep)
        ? `[Step: ${failedStep}] `
        : '';
      const enrichedMsg = `${stepPrefix}${err.message}`;
      this._upgradeLastHitToUnfilteredError();
      if (ctx.accessToken && !ctx.loggedOut) {
        try {
          this.logout(ctx, "Cleanup: Logout Mobile", false);
        } catch (logoutErr) {
          // Abaikan error cleanup logout agar pesan error utama tetap utuh
        }
      }
      this.writeInputOutput(ctx, `ERROR: ${enrichedMsg}`);
      this.flushLogs();
      throw new Error(enrichedMsg);
    }
  }

  _resolveSigningCredentials(baseUrl, creds) {
    const isUat = /\buat\b|api-klik-uat/i.test(String(baseUrl || ''));
    const envSuffix = isUat ? 'UAT' : 'STAGING';
    const rsaPrivateKey = isUat
      ? (creds.RSA_PRIVATE_KEY_UAT || creds.RSA_PRIVATE_KEY || '')
      : (creds.RSA_PRIVATE_KEY_STAGING || creds.RSA_PRIVATE_KEY || '');
    const getSecretKey = isUat
      ? (creds.GET_SECRET_KEY_UAT || creds.GET_SECRET_KEY || '')
      : (creds.GET_SECRET_KEY_STAGING || creds.GET_SECRET_KEY || '');
    const hmacSecretKey = isUat
      ? (creds.SECRET_KEY_UAT || creds.HMAC_SECRET_KEY || '')
      : (creds.SECRET_KEY_STAGING || creds.HMAC_SECRET_KEY || '');
    const hmacStaticKey = isUat
      ? (creds.STATIC_KEY_UAT || creds.HMAC_STATIC_KEY || '')
      : (creds.STATIC_KEY_STAGING || creds.HMAC_STATIC_KEY || '');

    return { isUat, envSuffix, rsaPrivateKey, getSecretKey, hmacSecretKey, hmacStaticKey };
  }

  _validateCredentials(signing, isXpress, withRefundAndStatus, creds) {
    const sfx = signing.envSuffix;
    if (!signing.rsaPrivateKey) {
      throw new Error(`CREDENTIALS > RSA_PRIVATE_KEY_${sfx} pada tab 'API Config' masih kosong. Salin nilai RSA_KEYS.${sfx.toLowerCase()}.privateKey (PEM) ke tab 'API Config'.`);
    }
    if (!signing.getSecretKey) {
      throw new Error(`CREDENTIALS > GET_SECRET_KEY_${sfx} pada tab 'API Config' masih kosong. Salin nilai RSA_KEYS.${sfx.toLowerCase()}.getKey ke tab 'API Config'.`);
    }
    if (!signing.hmacSecretKey) {
      throw new Error(`CREDENTIALS > SECRET_KEY_${sfx} pada tab 'API Config' masih kosong. Salin nilai secret_key_${sfx.toLowerCase()} dari Postman Environment untuk header x-signature.`);
    }
    if (!signing.hmacStaticKey) {
      throw new Error(`CREDENTIALS > STATIC_KEY_${sfx} pada tab 'API Config' masih kosong. Salin nilai static_key_${sfx.toLowerCase()} dari Postman Environment untuk header x-signature GET/DELETE.`);
    }
    if (withRefundAndStatus) {
      if (isXpress) {
        if (!creds.SD7_EDIT_API_KEY || !creds.SD7_EDIT_API_PASSWORD) {
          throw new Error("CREDENTIALS > SD7_EDIT_API_KEY / SD7_EDIT_API_PASSWORD pada tab 'API Config' wajib diisi untuk Inquiry Refund & Edit Order Xpress.");
        }
        if (!creds.SD7_STATUS_CLIENT_ID || !creds.SD7_STATUS_PASSWORD) {
          throw new Error("CREDENTIALS > SD7_STATUS_CLIENT_ID / SD7_STATUS_PASSWORD pada tab 'API Config' wajib diisi untuk Update Status Xpress.");
        }
      } else {
        if (!creds.WH_CLIENT_ID || !creds.WH_PASSWORD) {
          throw new Error("CREDENTIALS > WH_CLIENT_ID / WH_PASSWORD pada tab 'API Config' wajib diisi untuk Refund & Update Status Xtra.");
        }
      }
    }
  }

  // ============================================================================
  // SIGNATURE (RSA-SHA256 `signature` + HMAC-SHA256 `x-signature` + `sortObjectKeys`)
  // ============================================================================

  sortObjectKeys(value) {
    if (Array.isArray(value)) {
      return value.map(item => this.sortObjectKeys(item));
    }
    if (value !== null && typeof value === 'object') {
      const sorted = {};
      Object.keys(value).sort().forEach(key => {
        if (value[key] !== undefined) {
          sorted[key] = this.sortObjectKeys(value[key]);
        }
      });
      return sorted;
    }
    return value;
  }

  _extractUrlPath(url) {
    const withoutOrigin = String(url || '').replace(/^https?:\/\/[^/?#]+/i, '');
    const pathOnly = withoutOrigin.split('?')[0].split('#')[0];
    return pathOnly.startsWith('/') ? pathOnly : '/' + pathOnly;
  }

  signRsaSha256(privateKeyPem, textToSign) {
    const normalizedPem = String(privateKeyPem || '')
      .replace(/\\n/g, '\n')
      .replace(/\r\n/g, '\n')
      .trim();

    if (typeof Utilities !== 'undefined' && Utilities.computeRsaSha256Signature && Utilities.base64Encode) {
      const sigBytes = (Utilities.Charset && Utilities.Charset.UTF_8)
        ? Utilities.computeRsaSha256Signature(String(textToSign), normalizedPem, Utilities.Charset.UTF_8)
        : Utilities.computeRsaSha256Signature(String(textToSign), normalizedPem);
      return Utilities.base64Encode(sigBytes);
    }
    if (typeof require !== 'undefined') {
      const crypto = require('crypto');
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(String(textToSign), 'utf8');
      signer.end();
      return signer.sign(normalizedPem, 'base64');
    }
    throw new Error("Utilities.computeRsaSha256Signature tidak tersedia.");
  }

  signHmacSha256(secretKey, textToSign) {
    if (typeof Utilities !== 'undefined' && Utilities.computeHmacSha256Signature && Utilities.base64Encode) {
      const sigBytes = (Utilities.Charset && Utilities.Charset.UTF_8)
        ? Utilities.computeHmacSha256Signature(String(textToSign), String(secretKey), Utilities.Charset.UTF_8)
        : Utilities.computeHmacSha256Signature(String(textToSign), String(secretKey));
      return Utilities.base64Encode(sigBytes);
    }
    if (typeof require !== 'undefined') {
      const crypto = require('crypto');
      return crypto.createHmac('sha256', String(secretKey)).update(String(textToSign), 'utf8').digest('base64');
    }
    throw new Error("Utilities.computeHmacSha256Signature tidak tersedia.");
  }

  // ============================================================================
  // STEP 1 - 5: LOGIN, ADDRESS, DELETE CART, SEARCH STORE, DUMMY STOCK
  // ============================================================================

  login(ctx, phoneNumber, password) {
    const body = {
      phoneNumber: String(phoneNumber),
      password: String(password),
      deviceId: ctx.deviceId || ctx.generalCfg.DEVICE_ID || "WA175576336667864389",
      fcmId: ctx.fcmId || ctx.generalCfg.FCM_ID || "a731e1c748dd74d0bb5ef95d9bffb56205c4694e"
    };
    const resp = this._postMobile(ctx, "1. Login Mobile", `${ctx.baseUrl}/customer/api/mobile/authentication/login`, body, null);
    this._assertApiSuccess("Login Mobile", resp);
    return resp.json.data || {};
  }

  logout(ctx, stepLabel = "17. Logout Mobile", strict = true) {
    if (ctx.loggedOut) return;
    const refreshToken = String(ctx.refreshToken || '').trim();
    if (!refreshToken) {
      ctx.warnings.push(`${stepLabel} dilewati karena refreshToken kosong dari response Login.`);
      ctx.loggedOut = true;
      return;
    }

    const body = {
      phoneNumber: String(ctx.phoneNumber || ''),
      deviceId: String(ctx.deviceId || ''),
      fcmId: String(ctx.fcmId || ''),
      refreshToken: refreshToken
    };
    const resp = this._postMobile(
      ctx,
      stepLabel,
      `${ctx.baseUrl}/customer/api/mobile/authentication/logout`,
      body,
      ctx.accessToken || null
    );
    ctx.loggedOut = true;
    if (strict) {
      this._assertApiSuccess(stepLabel, resp);
    }
  }

  fetchPrimaryAddress(ctx, token) {
    const svcPath = ctx.isXpress ? "XPRESS" : "XTRA";
    const url = `${ctx.baseUrl}/customer/api/mobile/v2/address/${svcPath}`;
    const resp = this._getMobile(ctx, "2. Get Address Info", url, token);
    if (resp.code >= 400 || !resp.json || String(resp.json.status) !== '00') {
      if (ctx.address.districtId && ctx.address.latitude && ctx.address.longitude && ctx.address.customerAddressId) {
        ctx.warnings.push(`Get Address Info gagal (${resp.code}), menggunakan fallback dari API Config.`);
        return;
      }
      this._assertApiSuccess("Get Address Info", resp);
    }

    const list = (resp.json.data && resp.json.data.content) || [];
    const primary = list.find(item => item.primary === true) || list[0];
    if (primary) {
      ctx.address.customerAddressId = primary.id;
      ctx.address.districtId = primary.masterAddressDistrictId;
      ctx.address.latitude = primary.lat;
      ctx.address.longitude = primary.lon;
    } else if (!ctx.address.customerAddressId) {
      throw new Error(`Akun tidak memiliki alamat tersimpan untuk ${svcPath} dan fallback API Config kosong.`);
    }
  }

  deleteCart(ctx, token) {
    const url = `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/delete-cart`;
    const body = ctx.isXpress
      ? {
        mode: ctx.svcCfg.MODE || "DELIVERY",
        products: [],
        storeCode: ctx.storeCode
      }
      : {
        latitude: String(ctx.address.latitude || ""),
        longitude: String(ctx.address.longitude || ""),
        storeCode: ctx.storeCode
      };

    const resp = this._postMobile(ctx, "3. Delete Cart", url, body, token);
    if (resp.code >= 400 || (resp.json && resp.json.status && String(resp.json.status) !== '00')) {
      ctx.warnings.push(`Delete Cart mengembalikan status non-00 (${resp.text.slice(0, 150)}), lanjut ke ATC.`);
    }
  }

  searchStoreXpress(ctx, token) {
    const url = `${ctx.baseUrl}/catalog-xpress/api/mobile/stores/search?districtId=${encodeURIComponent(ctx.address.districtId || '')}&latitude=${encodeURIComponent(ctx.address.latitude || '')}&longitude=${encodeURIComponent(ctx.address.longitude || '')}`;
    const resp = this._getMobile(ctx, "4. Search Store Xpress", url, token);
    this._assertApiSuccess("Search Store Xpress", resp);
    const storeList = (resp.json.data && resp.json.data.storeList) || [];
    if (storeList.length > 0) {
      ctx.store0 = storeList[0];
      if (!ctx.physicalStoreCode) ctx.physicalStoreCode = storeList[0];
    }
  }

  validateRealStock(ctx, transactions, cartDetail, checkAllItems = false) {
    ctx.currentStep = "Validasi Stok Real";
    const expectedByPlu = new Map();
    for (const item of transactions) {
      const qtyBeli = Number(item.qtyBeli) || 0;
      if (qtyBeli <= 0) continue;
      if (!checkAllItems && !(item.isNonPaket() || item.isBundling())) continue;
      if (item.plu) {
        expectedByPlu.set(item.plu, (expectedByPlu.get(item.plu) || 0) + qtyBeli);
      }
    }

    const cartProducts = (cartDetail && cartDetail.products) || [];
    const cartByPlu = new Map();
    for (const p of cartProducts) {
      const plu = String(p.plu || '').trim();
      if (!plu) continue;
      if (!cartByPlu.has(plu)) {
        cartByPlu.set(plu, { qty: 0, stock: null, isAvailable: true });
      }
      const rec = cartByPlu.get(plu);
      const itemQty = (p.qty !== undefined && p.qty !== null && Number(p.qty) > 0) ? Number(p.qty) : Number(p.promoQty || 0);
      rec.qty += itemQty;
      if (p.stock !== undefined && p.stock !== null) rec.stock = Number(p.stock);
      if (p.isAvailable === false) rec.isAvailable = false;
    }

    const shortages = [];
    // Field `stock` pada get-cart-detail disamarkan oleh backend toko real:
    //   0 = stok habis, >= 1 (biasanya 1) = stok tersedia (angka asli toko disembunyikan).
    if (!checkAllItems) {
      for (const [plu, reqQty] of expectedByPlu.entries()) {
        const cInfo = cartByPlu.get(plu);
        if (!cInfo) {
          shortages.push(`PLU ${plu} (Diminta: ${reqQty}, Masuk Cart: 0 / Tidak tersedia di toko)`);
        } else if (cInfo.isAvailable === false || cInfo.qty < reqQty || (cInfo.stock !== null && cInfo.stock <= 0)) {
          const stkLbl = cInfo.stock !== null ? cInfo.stock : 'N/A';
          shortages.push(`PLU ${plu} (Diminta: ${reqQty}, Masuk Cart: ${cInfo.qty}, Flag Stok: ${stkLbl}, Available: ${cInfo.isAvailable})`);
        }
      }
    } else {
      for (const [plu, cInfo] of cartByPlu.entries()) {
        if (cInfo.isAvailable === false || cInfo.qty <= 0 || (cInfo.stock !== null && cInfo.stock <= 0)) {
          const stkLbl = cInfo.stock !== null ? cInfo.stock : 'N/A';
          shortages.push(`PLU ${plu} (Qty Cart: ${cInfo.qty}, Flag Stok: ${stkLbl}, Available: ${cInfo.isAvailable})`);
        }
      }
    }

    if (shortages.length > 0) {
      throw new Error(`Stok real toko tidak mencukupi / produk habis: ${shortages.join('; ')}`);
    }
  }

  // ============================================================================
  // STEP 6 - 8: ADD TO CART, PROMOS, GET CART DETAIL, STORE SLOT / SHIPPING
  // ============================================================================

  _buildLocationFields(ctx) {
    const fields = {
      districtId: String(ctx.address.districtId || ""),
      latitude: String(ctx.address.latitude || ""),
      longitude: String(ctx.address.longitude || ""),
      storeCode: ctx.storeCode
    };
    if (ctx.isXpress) {
      fields.mode = ctx.svcCfg.MODE || "DELIVERY";
    }
    return fields;
  }

  addBaseItemsToCart(ctx, token, transactions) {
    const qtyByPlu = new Map();
    for (const item of transactions) {
      if ((item.isNonPaket() || item.isBundling()) && item.qtyBeli > 0) {
        qtyByPlu.set(item.plu, (qtyByPlu.get(item.plu) || 0) + item.qtyBeli);
      }
    }

    if (qtyByPlu.size === 0) {
      throw new Error("Tidak ada item Non-Paket/Bundling dengan Qty Beli > 0 untuk ditambahkan ke Cart.");
    }

    const products = [];
    for (const [plu, qty] of qtyByPlu.entries()) {
      products.push({ plu: String(plu), qty: String(qty) });
    }

    const body = Object.assign(this._buildLocationFields(ctx), { products });
    if (!ctx.isXpress && ctx.address.customerAddressId) {
      body.customerAddressId = ctx.address.customerAddressId;
    }

    const url = `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/add-to-cart`;
    const resp = this._postMobile(ctx, "6. Add to Cart (Base/Bundling)", url, body, token);
    this._assertApiSuccess("Add to Cart", resp);
    return resp.json.data || {};
  }

  getCartDetail(ctx, token, stepLabel = "7. Get Cart Detail") {
    let body;
    if (ctx.fairDabPromoId) {
      body = Object.assign({}, this._buildPromoLocBody(ctx), { fairDabPromoId: ctx.fairDabPromoId });
      if (ctx.userId !== null && ctx.userId !== undefined) {
        body.userId = ctx.userId;
      }
    } else {
      body = this._buildLocationFields(ctx);
    }
    const url = `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/get-cart-detail`;
    const resp = this._postMobile(ctx, stepLabel, url, body, token);
    this._assertApiSuccess(stepLabel, resp);
    return resp.json.data || {};
  }

  applyPromoItemsToCart(ctx, token, transactions, promoRules, cartDetail) {
    // 1. Kelompokkan item PHG / TMH / Fair Hadiah / Fair Tebus Murah berdasarkan kode promo
    const giftTmhGroups = new Map();
    const groupPacketMap = new Map();
    for (const it of (transactions || [])) {
      if (it.isPHG() || it.isFairHadiah() || it.isFairTMH()) {
        const code = this._extractPromoCodeFromPacket(it.packet) || String(it.plu || '').trim().toUpperCase();
        if (!code) continue;
        if (!giftTmhGroups.has(code)) {
          giftTmhGroups.set(code, []);
          groupPacketMap.set(code, it.packet || '');
        }
        giftTmhGroups.get(code).push(it);
      }
    }

    const activeGroups = new Map();
    for (const [code, items] of giftTmhGroups.entries()) {
      if (items.some(x => Number(x.qtyBeli || 0) > 0)) {
        activeGroups.set(code, items);
      }
    }
    if (activeGroups.size > 0) {
      this._applyAllGiftAndTmhGroups(ctx, token, activeGroups, groupPacketMap, promoRules || [], cartDetail);
    }

    // 2. Proses Promo DAB (Redeem Kode Mapping jika ada -> Apply DAB di Cart)
    const dabRules = (promoRules || []).filter(r => {
      const t = String(r.type || '').toLowerCase();
      const c = String(r.code || '').trim();
      return (t.includes('dab') || t.includes('alat bayar')) && c !== '' && c !== '-';
    });
    for (let i = 0; i < dabRules.length; i++) {
      this._applyDabPromo(ctx, token, dabRules[i], i === dabRules.length - 1);
    }
  }

  _buildPromoLocBody(ctx) {
    const toNum = v => {
      const n = this._toNumberOrNull(v);
      return n !== null ? n : v;
    };
    return {
      storeCode: ctx.storeCode,
      mode: ctx.svcCfg.MODE || "DELIVERY",
      customerAddressId: toNum(ctx.address.customerAddressId),
      districtId: toNum(ctx.address.districtId),
      latitude: toNum(ctx.address.latitude),
      longitude: toNum(ctx.address.longitude)
    };
  }

  _applyAllGiftAndTmhGroups(ctx, token, activeGroups, groupPacketMap, promoRules, cartDetail) {
    const loc = this._buildPromoLocBody(ctx);
    const ruleTypeByCode = new Map();
    for (const r of promoRules) {
      if (r.code) ruleTypeByCode.set(String(r.code).trim().toUpperCase(), String(r.type || '').toLowerCase());
    }

    let needProductList = false;
    let needFairList = false;
    const preferFairMap = new Map();
    for (const code of activeGroups.keys()) {
      const pkt = String(groupPacketMap.get(code) || '').toLowerCase();
      const rtype = ruleTypeByCode.get(code) || '';
      const isFair = pkt.includes('fair') || pkt.includes('fth') || pkt.includes('ftm') || rtype.includes('fair');
      preferFairMap.set(code, isFair);
      if (isFair) needFairList = true;
      else needProductList = true;
    }

    let productCandidates = null;
    let fairCandidates = null;

    const getProductCandidates = () => {
      if (productCandidates !== null) return productCandidates;
      const resp = this._postMobile(ctx, "6A. Get Promo Hadiah / TMH List", `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/get-promo-hadiah`, loc, token);
      this._assertApiSuccess("6A. Get Promo Hadiah / TMH List", resp);
      productCandidates = this._flattenPromoList(resp.json.data, ['listHadiah', 'listTebusMurah', 'hadiah', 'tebusMurah', 'content']);
      return productCandidates;
    };

    const getFairCandidates = () => {
      if (fairCandidates !== null) return fairCandidates;
      const resp = this._postMobile(ctx, "6B. Get Promo Fair Hadiah / Tebus Murah List", `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/get-promo-tebus-murah-hadiah`, loc, token);
      this._assertApiSuccess("6B. Get Promo Fair Hadiah / Tebus Murah List", resp);
      fairCandidates = this._flattenPromoList(resp.json.data, ['hadiah', 'tebusMurah', 'listHadiah', 'listTebusMurah', 'content']);
      return fairCandidates;
    };

    if (needProductList) getProductCandidates();
    if (needFairList) getFairCandidates();

    const fallbackCdId = this._findAnyCartDetailId(cartDetail);

    for (const [code, items] of activeGroups.entries()) {
      let useFairEndpoint = preferFairMap.get(code);
      const wantedPlus = items.filter(x => Number(x.qtyBeli || 0) > 0).map(x => String(x.plu || '').trim());
      let matchedPromo = null;

      if (useFairEndpoint) {
        matchedPromo = this._findMatchingPromo(getFairCandidates(), code, wantedPlus);
        if (!matchedPromo) {
          matchedPromo = this._findMatchingPromo(getProductCandidates(), code, wantedPlus);
          if (matchedPromo) useFairEndpoint = false;
        }
      } else {
        matchedPromo = this._findMatchingPromo(getProductCandidates(), code, wantedPlus);
        if (!matchedPromo) {
          matchedPromo = this._findMatchingPromo(getFairCandidates(), code, wantedPlus);
          if (matchedPromo) useFairEndpoint = true;
        }
      }

      const stepTag = useFairEndpoint ? "6B. Fair Hadiah/TMH" : "6A. PHG/TMH";
      if (!matchedPromo) {
        throw new Error(`${stepTag} (${code}): Promo '${code}' tidak ditemukan / belum eligible di daftar promo server.`);
      }

      const rootCdId = (matchedPromo.cartDetailId !== undefined && matchedPromo.cartDetailId !== null)
        ? matchedPromo.cartDetailId
        : fallbackCdId;

      const desiredByPlu = new Map();
      for (const it of items) {
        const p = String(it.plu || '').trim();
        if (p) desiredByPlu.set(p, (desiredByPlu.get(p) || 0) + Number(it.qtyBeli || 0));
      }

      const serverTargets = matchedPromo.listItemTarget || matchedPromo.itemTarget || matchedPromo.products || [];
      const serverPluSet = new Set(serverTargets.map(t => String(t.plu || t.productCode || '').trim()));
      for (const [p, q] of desiredByPlu.entries()) {
        if (q > 0 && !serverPluSet.has(p)) {
          throw new Error(`${stepTag} (${code}): PLU target '${p}' tidak ada pada kandidat hadiah/tebus murah server.`);
        }
      }

      if (useFairEndpoint) {
        for (const st of serverTargets) {
          const stPlu = String(st.plu || st.productCode || '').trim();
          const wantQty = desiredByPlu.get(stPlu) || 0;
          const srvQty = Number(st.promoQty || st.qty || 0);
          const cdPluId = st.cartDetailPluId !== undefined && st.cartDetailPluId !== null ? st.cartDetailPluId : st.id;
          if (wantQty === 0 && srvQty > 0 && cdPluId !== undefined && cdPluId !== null) {
            const delBody = Object.assign({}, loc, { cartDetailId: rootCdId, cartDetailPluId: cdPluId });
            const delResp = this._postMobile(ctx, `6B. Ganti/Hapus Default Hadiah (${code} - PLU ${stPlu})`, `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/delete-cart/tebus-murah-hadiah`, delBody, token);
            this._assertApiSuccess(`6B. Ganti/Hapus Default Hadiah (${code})`, delResp);
          }
        }
      }

      const listItemTarget = this._reconcilePromoTargetItems(serverTargets, desiredByPlu, !useFairEndpoint);
      if (listItemTarget.length === 0) {
        throw new Error(`${stepTag} (${code}): Tidak ada item target valid yang dapat di-ATC.`);
      }

      const atcBody = Object.assign({}, loc, {
        promoId: matchedPromo.promoId || matchedPromo.id,
        promoCode: matchedPromo.promoCode || code,
        cartDetailId: rootCdId,
        listItemTarget
      });
      const atcEp = useFairEndpoint ? "tebus-murah-hadiah" : "product-hadiah";
      const atcLabel = `${stepTag} ATC/Ganti Hadiah (${atcBody.promoCode})`;
      const atcResp = this._postMobile(ctx, atcLabel, `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/add-to-cart/${atcEp}`, atcBody, token);
      this._assertApiSuccess(atcLabel, atcResp);
    }
  }

  _isCouponAlreadyClaimedMsg(msg) {
    const m = String(msg || '').toLowerCase();
    return [
      'sudah pernah', 'sudah diklaim', 'sudah ditukar', 'telah ditukar',
      'telah diklaim', 'sudah dimiliki', 'sudah ada', 'already redeem',
      'already claimed', 'already exist'
    ].some(k => m.includes(k));
  }

  _applyDabPromo(ctx, token, dabRule, applyInCart = true) {
    const rawCode = String(dabRule.code || '').trim();
    const rawMapping = String(dabRule.kodeMapping || '').trim();
    const kodeMapping = (rawMapping === '-' || rawMapping === '–' || rawMapping === '—' || rawMapping.toLowerCase() === 'null') ? '' : rawMapping;
    let redeemedPromoId = '';

    const loc = this._buildPromoLocBody(ctx);

    if (kodeMapping) {
      const redeemLabel = `6C. Redeem Kode Mapping DAB (${kodeMapping})`;
      const redeemBody = {
        couponCode: kodeMapping,
        districtId: loc.districtId,
        latitude: loc.latitude,
        longitude: loc.longitude,
        mode: loc.mode,
        serviceType: ctx.isXpress ? "XPRESS" : "XTRA",
        storeCode: ctx.storeCode
      };
      const redeemResp = this._postMobile(ctx, redeemLabel, `${ctx.baseUrl}/quota/api/mobile/coupon/redeem`, redeemBody, token);
      const rj = redeemResp.json || {};
      const rMsg = String(rj.message || redeemResp.text || '');

      if (redeemResp.code >= 200 && redeemResp.code < 400 && String(rj.status) === '00') {
        if (rj.data && typeof rj.data === 'object') {
          redeemedPromoId = String(rj.data.promoId || rj.data.fairDabPromoId || rj.data.fairPromoId || '').trim();
        }
      } else if (this._isCouponAlreadyClaimedMsg(rMsg)) {
        if (this.logBuffer.length > 0) {
          const lastRow = this.logBuffer[this.logBuffer.length - 1];
          lastRow[8] = 'OK_ALREADY_CLAIMED';
          lastRow[9] = this._truncate(this._sanitizeForLog(JSON.stringify(redeemBody)), 1500);
        }
        this._lastHitUnfiltered = null;
        ctx.warnings.push(`Kode Mapping DAB '${kodeMapping}' sudah pernah diklaim di akun ini, lanjut Apply DAB.`);
      } else {
        this._assertApiSuccess(redeemLabel, redeemResp);
      }
    }

    if (!applyInCart) return;

    let fairDabId = redeemedPromoId;
    if (!fairDabId && !kodeMapping) {
      const listBody = {
        fairDabPromoId: null,
        fairExclusivePromoId: null,
        districtId: loc.districtId,
        latitude: loc.latitude,
        longitude: loc.longitude,
        mode: loc.mode,
        storeCode: loc.storeCode
      };
      const listResp = this._postMobile(ctx, "6C. List DAB (Non-Coupon)", `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/get-promo-diskon-alat-bayar?claimType=NON_COUPON`, listBody, token);
      if (listResp.code >= 200 && listResp.code < 400 && listResp.json && String(listResp.json.status) === '00') {
        const candidates = this._flattenPromoList(listResp.json.data, ['content', 'fairDab', 'listDab']);
        const targetUpper = rawCode.toUpperCase();
        const matched = candidates.find(p => {
          const pc = String(p.promoCode || p.code || '').toUpperCase();
          const pid = String(p.promoId || p.id || '').toUpperCase();
          return pc === targetUpper || pid === targetUpper || pid === `FAIR${targetUpper}`;
        });
        if (matched) {
          fairDabId = String(matched.promoId || matched.id || '').trim();
        }
      }
    }

    if (!fairDabId) {
      const upperCode = rawCode.toUpperCase();
      fairDabId = upperCode.startsWith('FAIR') ? upperCode : `FAIR${upperCode}`;
    }

    const useBody = {
      customerAddressId: loc.customerAddressId,
      districtId: loc.districtId,
      fairDabPromoId: fairDabId,
      latitude: loc.latitude,
      longitude: loc.longitude,
      mode: loc.mode,
      storeCode: loc.storeCode
    };
    const useLabel = `6C. Apply Promo DAB (${fairDabId})`;
    const useResp = this._postMobile(ctx, useLabel, `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/use-promo-diskon-alat-bayar`, useBody, token);
    this._assertApiSuccess(useLabel, useResp);
    ctx.fairDabPromoId = fairDabId;
  }

  fetchStoreSlotXpress(ctx, token) {
    const physCode = ctx.physicalStoreCode || ctx.store0 || ctx.svcCfg.KODE_TOKO || "TREH";
    const url = `${ctx.baseUrl}/catalog-xpress/api/mobile/stores/slot/${encodeURIComponent(physCode)}`;
    const resp = this._getMobile(ctx, "8. Get Store Slot Xpress", url, token);
    this._assertApiSuccess("Get Store Slot Xpress", resp);

    const slots = (resp.json.data && resp.json.data.regularShippingSlots) || [];
    if (slots.length > 0) {
      ctx.slotDate = slots[0].date || this._formatDate(new Date(), "yyyy-MM-dd");
      const timeOpts = slots[0].timeOptions || [];
      const activeOpt = timeOpts.find(t => t.active === true) || timeOpts[0];
      if (activeOpt) ctx.slotOption = activeOpt.type;
    }
  }

  fetchShippingIdXtra(ctx, token, mappedProducts) {
    const body = {
      storeCode: ctx.storeCode,
      customerAddressId: ctx.address.customerAddressId,
      latitude: ctx.address.latitude,
      longitude: ctx.address.longitude,
      products: mappedProducts
    };
    const resp = this._postMobile(ctx, "8. Get Shipping List Xtra", `${ctx.baseUrl}/cart/api/mobile/cart/shipping-list`, body, token);
    this._assertApiSuccess("Get Shipping List Xtra", resp);
    const list = (resp.json.data && resp.json.data.shippingList) || [];
    return list.length > 0 ? (list[0].shippingId || list[0].id || 1) : 1;
  }

  // ============================================================================
  // STEP 9 - 12: CHECKOUT -> PAYMENT CENTER -> SUBMIT PAYMENT -> GET ORDER LIST
  // ============================================================================

  checkoutCart(ctx, token, mappedProducts, shippingId) {
    const checkoutBody = ctx.isXpress
      ? {
        customerAddressId: String(ctx.address.customerAddressId || ""),
        districtId: String(ctx.address.districtId || ""),
        latitude: String(ctx.address.latitude || ""),
        longitude: String(ctx.address.longitude || ""),
        mode: ctx.svcCfg.MODE || "DELIVERY",
        products: mappedProducts,
        shippingId: String(shippingId || "1"),
        slotDate: ctx.slotDate || this._formatDate(new Date(), "yyyy-MM-dd"),
        slotOption: ctx.slotOption || "",
        storeCode: ctx.storeCode
      }
      : {
        customerAddressId: ctx.address.customerAddressId,
        lastDabStatus: "DEFAULT",
        latitude: ctx.address.latitude,
        longitude: ctx.address.longitude,
        products: mappedProducts,
        shippingId: shippingId || 1,
        storeCode: ctx.storeCode
      };

    const url = `${ctx.baseUrl}${ctx.cartPrefix}/api/mobile/cart/checkout`;
    const resp = this._postMobile(ctx, "9. Cart Checkout", url, checkoutBody, token);
    this._assertApiSuccess("Cart Checkout", resp);

    const data = resp.json.data || {};
    const paymentUrl = data.urlPaymentMobileSiteView || data.urlPaymentWebView || "";
    const sctpcid = this._extractQueryParam(paymentUrl, 'SCTPCID') || data.transactionCode || "";
    const pcid = this._extractQueryParam(paymentUrl, 'pcid') || "klikidmuat";

    if (!paymentUrl || !sctpcid) {
      throw new Error(`Checkout berhasil namun urlPaymentMobileSiteView/SCTPCID tidak ditemukan: ${resp.text.slice(0, 300)}`);
    }

    const pcBaseMatch = paymentUrl.match(/^(https?:\/\/[^?]+?)\/Payments/i);
    const pcBaseUrl = pcBaseMatch ? pcBaseMatch[1] : paymentUrl.split('?')[0].replace(/\/Payments\/?$/i, '');

    return { paymentUrl, pcBaseUrl, sctpcid, pcid };
  }

  _parseIdrAmount(raw) {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'number') {
      const v = Math.round(raw);
      return (v >= 100 && v <= 500000000) ? v : null;
    }
    let s = String(raw).trim().replace(/^(?:rp\.?|idr)\s*/i, '').trim();
    if (!s) return null;
    let val = null;
    if (/^\d+$/.test(s)) {
      val = parseInt(s, 10);
    } else if (/^\d+[.,]\d{1,2}$/.test(s)) {
      val = parseInt(s.split(/[.,]/)[0], 10);
    } else if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) {
      val = parseInt(s.split(',')[0].replace(/\./g, ''), 10);
    } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) {
      val = parseInt(s.split('.')[0].replace(/,/g, ''), 10);
    }
    return (val !== null && !isNaN(val) && val >= 100 && val <= 500000000) ? val : null;
  }

  _extractTotalAmountFromPcPage(htmlText) {
    if (!htmlText) return null;
    const primaryNames = new Set(['totalamount', 'hdntotalamount', 'txttotalamount', 'total_amount', 'hdn_total_amount']);
    const secondaryNames = new Set(['totalbayar', 'hdntotalbayar', 'grandtotal', 'hdngrandtotal', 'totalpayment', 'hdntotalpayment', 'amounttopay']);

    let secondaryMatch = null;
    const inputTags = htmlText.match(/<input\b[^>]*>/gi) || [];
    for (const tag of inputTags) {
      const idM = tag.match(/\bid\s*=\s*["']([^"']+)["']/i);
      const nameM = tag.match(/\bname\s*=\s*["']([^"']+)["']/i);
      const valM = tag.match(/\bvalue\s*=\s*["']([^"']+)["']/i);
      if (!valM) continue;
      const amt = this._parseIdrAmount(valM[1]);
      if (!amt) continue;
      const identId = idM ? idM[1].trim().toLowerCase() : '';
      const identName = nameM ? nameM[1].trim().toLowerCase() : '';
      if (primaryNames.has(identId) || primaryNames.has(identName)) {
        return { amount: amt, source: `input#${identId || identName}` };
      }
      if (!secondaryMatch && (secondaryNames.has(identId) || secondaryNames.has(identName))) {
        secondaryMatch = { amount: amt, source: `input#${identId || identName}` };
      }
    }
    if (secondaryMatch) return secondaryMatch;

    const jsPatterns = [
      { re: /["']?TotalAmount["']?\s*[:=]\s*["']?([0-9][0-9.,]*)["']?/g, src: 'js:TotalAmount' },
      { re: /\b(?:totalAmount|grandTotal|GrandTotal|totalBayar|TotalBayar|totalPayment|TotalPayment)\b\s*[:=]\s*["']?([0-9][0-9.,]*)["']?/g, src: 'js:totalVar' },
      { re: /\bdata-(?:total-?amount|grand-?total|total-?bayar|amount)\s*=\s*["']([0-9][0-9.,]*)["']/gi, src: 'attr:data-amount' }
    ];
    for (const item of jsPatterns) {
      let m;
      while ((m = item.re.exec(htmlText)) !== null) {
        const amt = this._parseIdrAmount(m[1]);
        if (amt) return { amount: amt, source: item.src };
      }
    }

    const visible = htmlText
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
    const visPatterns = [
      /(?:total\s*(?:pembayaran|tagihan|bayar)|grand\s*total)[^0-9]{0,45}?(?:rp\.?|idr)\s*([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{3,}(?:[.,][0-9]{1,2})?)/i,
      /(?:total\s*(?:pembayaran|tagihan|bayar)|grand\s*total)\s*:?\s*([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]{4,})/i
    ];
    for (const re of visPatterns) {
      const m = visible.match(re);
      if (m) {
        const amt = this._parseIdrAmount(m[1]);
        if (amt) return { amount: amt, source: 'html:TotalPembayaran' };
      }
    }
    return null;
  }

  submitPaymentCenter(ctx, checkoutRes) {
    // Step 10: GET Payment Center Page (simpan cookie & ambil TotalAmount asli dari halaman Payment Center)
    const pageResp = this._fetchRaw(ctx, "10. Get Payment Center Page", "get", checkoutRes.paymentUrl, null, {}, true);
    if (pageResp.code >= 400) {
      throw new Error(`Get Payment Center Page gagal (HTTP ${pageResp.code}): ${pageResp.text.slice(0, 200)}`);
    }

    const extractedPc = this._extractTotalAmountFromPcPage(pageResp.text || "");
    if (extractedPc) {
      ctx.totalHarga = extractedPc.amount;
      if (this.logBuffer.length > 0) {
        const lastLog = this.logBuffer[this.logBuffer.length - 1];
        lastLog[10] = `[TotalAmount PaymentCenter=${extractedPc.amount} via ${extractedPc.source}] ` + String(lastLog[10] || '').slice(0, 1650);
      }
    } else {
      ctx.warnings.push(`TotalAmount tidak terdeteksi di HTML Payment Center Page, memakai fallback cart (${ctx.totalHarga}).`);
    }

    const pmLower = String(ctx.paymentMethod || 'OctoPay').toLowerCase();
    const isMandiri = pmLower.includes('mandiri') || pmLower.includes('vtbmri');
    const vaPrefix = String(ctx.generalCfg.MANDIRI_VA_PREFIX || '70001').trim();

    let payCode, payName, submitLabel;
    if (isMandiri) {
      payCode = ctx.generalCfg.MANDIRI_PAYMENT_TYPE_CODE || "VTBMRI";
      payName = ctx.generalCfg.MANDIRI_PAYMENT_TYPE_NAME || "Mandiri VA";
      ctx.vaNumber = `${vaPrefix}${ctx.phoneNumber}`;
      submitLabel = "11A. Submit Payment (Generate VA Mandiri)";
    } else {
      payCode = ctx.generalCfg.PAYMENT_TYPE_CODE || "RKPON";
      payName = ctx.generalCfg.PAYMENT_TYPE_NAME || "CIMB Niaga Rekening Ponsel (Octo Pay)";
      ctx.vaNumber = "-";
      submitLabel = "11. Submit Payment (OctoPay Lunas)";
    }

    // Delay wajib minimal 3 detik sebelum hit API ke-11 Submit Payment
    const preSubmitDelayMs = Math.max(3000, Number(ctx.delayMs) || 0);
    this._sleep(preSubmitDelayMs);

    // Step 11 / 11A: POST Submit Payment
    const submitUrl = `${checkoutRes.pcBaseUrl}/Payments/SubmitPayment?SCTPCID=${encodeURIComponent(checkoutRes.sctpcid)}`;
    const submitBody = {
      PaymentTypeCode: payCode,
      TotalAmount: String(ctx.totalHarga),
      Token: "",
      IsCoupon: "0",
      IsPaymentPartial: 0,
      WalletAmmount: "0",
      WalletPassword: "",
      IsVA: false,
      PaymentTypeName: payName,
      IsFlashSale: "False",
      emailCustomer: ctx.generalCfg.PAYMENT_EMAIL || "m.andreansyahtesting@gmail.com",
      CashTag: "",
      useCoin: false,
      usePoint: false,
      partialPointOVO: "0",
      partialGopaySaldo: "0",
      PartialGopayLaterSaldo: "0",
      potentialCoinShopee: "0",
      Source: ctx.generalCfg.PAYMENT_SOURCE || "MobileSite-Ios",
      Client: checkoutRes.pcid || "klikidmuat",
      isTenorFullPayment: true
    };

    const headers = { "Content-Type": "application/json" };
    if (pageResp.cookieHeader) {
      headers["Cookie"] = pageResp.cookieHeader;
    }

    const submitResp = this._fetchRaw(ctx, submitLabel, "post", submitUrl, JSON.stringify(submitBody), headers, true);
    const submitJson = submitResp.json || {};
    if (submitResp.code >= 400 || (submitJson.ResponseMessage && String(submitJson.ResponseMessage).toLowerCase() !== 'success')) {
      throw new Error(`${submitLabel} gagal (HTTP ${submitResp.code}): ${submitJson.ResponseMessage || submitResp.text.slice(0, 300)}`);
    }

    if (!isMandiri) return;

    // Jika response SubmitPayment mengembalikan nomor VA eksplisit, gunakan; jika tidak tetap '70001' + phoneNumber
    for (const k of ['VANumber', 'vaNumber', 'PaymentCode', 'paymentCode']) {
      const nested = (submitJson.Data || submitJson.data || {});
      const v = submitJson[k] || nested[k];
      if (v && /^\d+$/.test(String(v).trim())) {
        ctx.vaNumber = String(v).trim();
        break;
      }
    }

    const mandiriBase = String(ctx.generalCfg.MANDIRI_BASE_URL || "https://payment-beta-uat.klikindomaret.net").replace(/\/+$/, '');
    if (ctx.delayMs > 0) this._sleep(ctx.delayMs);

    // Step 11B: Mandiri VA Inquiry
    const inqDt = this._formatDate(new Date(), "MMddHHmmss");
    const inquiryBody = {
      InquiryRequest: {
        language: "00",
        trxDateTime: inqDt,
        transmissionDateTime: inqDt,
        companyCode: vaPrefix,
        channelID: "11",
        billKey1: ctx.vaNumber,
        billKey2: String(ctx.totalHarga),
        billKey3: "",
        reference1: "BEIIIDJA",
        reference2: "",
        reference3: ""
      }
    };
    const inqResp = this._postJson(ctx, `11B. Mandiri VA Inquiry (${ctx.vaNumber})`, `${mandiriBase}/payment-center-mandiri/api/Mandiri/Inquiry`, inquiryBody);
    this._assertMandiriOk("11B. Mandiri VA Inquiry", inqResp);

    const resolvedAmount = this._extractMandiriBillAmount(inqResp.json, String(ctx.totalHarga));
    if (ctx.delayMs > 0) this._sleep(ctx.delayMs);

    // Step 11C: Mandiri VA Payments (Lunas)
    const payDt = this._formatDate(new Date(), "MMddHHmmss");
    const randTrxId = String(Math.floor(100000000 + Math.random() * 900000000));
    let randRef1 = String(Math.floor(1 + Math.random() * 9));
    for (let i = 0; i < 29; i++) randRef1 += String(Math.floor(Math.random() * 10));

    const paymentBody = {
      paymentRequest: {
        language: "01",
        trxDateTime: payDt,
        transmissionDateTime: payDt,
        companyCode: vaPrefix,
        channelID: "11",
        billKey1: ctx.vaNumber,
        billKey2: "1234567890",
        billKey3: "",
        paidBills: {
          string: ["01"]
        },
        paymentAmount: String(resolvedAmount),
        currency: "360",
        transactionID: randTrxId,
        reference1: randRef1,
        reference2: "582ac67e4db5363c1df98e83b7d2cde9",
        reference3: ""
      }
    };
    const payResp = this._postJson(ctx, `11C. Mandiri VA Payments (${ctx.vaNumber})`, `${mandiriBase}/payment-center-mandiri/api/Mandiri/Payments`, paymentBody);
    this._assertMandiriOk("11C. Mandiri VA Payments", payResp);
  }

  _extractMandiriBillAmount(inqJson, fallbackAmount) {
    if (!inqJson || typeof inqJson !== 'object') return fallbackAmount;
    const cleanAmt = (raw) => {
      if (raw === null || raw === undefined) return null;
      let s = String(raw).trim();
      if (/^\d+\.0+$/.test(s)) s = s.split('.')[0];
      if (/^\d+$/.test(s) && parseInt(s, 10) > 0) return String(parseInt(s, 10));
      return null;
    };
    const containers = [inqJson, inqJson.InquiryResponse, inqJson.inquiryResponse, inqJson.data];
    for (const c of containers) {
      if (!c || typeof c !== 'object') continue;
      for (const k of ['billAmount', 'BillAmount', 'totalAmount', 'TotalAmount', 'amount', 'Amount']) {
        const cleaned = cleanAmt(c[k]);
        if (cleaned) return cleaned;
      }
      const bd = c.billDetails || c.BillDetails;
      if (bd && typeof bd === 'object') {
        let list = bd.BillDetail || bd.billDetail || [];
        if (!Array.isArray(list)) list = [list];
        for (const item of list) {
          if (item && typeof item === 'object') {
            const cleaned = cleanAmt(item.billAmount || item.BillAmount);
            if (cleaned) return cleaned;
          }
        }
      }
    }
    return fallbackAmount;
  }

  _assertMandiriOk(stepName, resp) {
    if (resp.code >= 400) {
      throw new Error(`${stepName} gagal (HTTP ${resp.code}): ${resp.text.slice(0, 300)}`);
    }
    const j = resp.json;
    if (j && typeof j === 'object') {
      const root = j.InquiryResponse || j.inquiryResponse || j.paymentResponse || j.PaymentResponse || j;
      const st = root && (root.status || root.Status);
      if (st && typeof st === 'object') {
        if (st.isError === true || (st.errorCode !== undefined && !['00', '0', ''].includes(String(st.errorCode)))) {
          throw new Error(`${stepName} Mandiri Error (${st.errorCode}): ${st.statusDescription || resp.text.slice(0, 250)}`);
        }
      }
    }
  }

  fetchLatestOrder(ctx, token) {
    const untilDate = ctx.slotDate || this._formatDate(new Date(), "yyyy-MM-dd");
    const body = {
      from: "1970-01-01",
      orderType: ctx.isXpress ? "XPRESS" : "XTRA",
      page: 0,
      size: 100,
      status: [],
      until: untilDate
    };
    const url = `${ctx.baseUrl}/order-es/api/mobile/get-order-list`;

    let resp = this._postMobile(ctx, "12. Get Order List", url, body, token);
    this._assertApiSuccess("Get Order List", resp);
    let content = (resp.json.data && resp.json.data.orderBeanList && resp.json.data.orderBeanList.content) || [];

    // Retry sekali jika order baru masih dalam proses indexing ke Elasticsearch
    if (content.length === 0) {
      this._sleep(2000);
      resp = this._postMobile(ctx, "12. Get Order List (Retry)", url, body, token);
      this._assertApiSuccess("Get Order List (Retry)", resp);
      content = (resp.json.data && resp.json.data.orderBeanList && resp.json.data.orderBeanList.content) || [];
    }

    if (content.length === 0) {
      throw new Error("Order tidak ditemukan pada Get Order List setelah Submit Payment.");
    }

    return {
      salesOrderNo: content[0].salesOrderNo || "",
      orderId: content[0].orderId || ""
    };
  }

  // ============================================================================
  // STEP 13 & 14: INQUIRY REFUND AMOUNT -> EDIT ORDER (XPRESS) / AVAILABLE QTY (XTRA)
  // ============================================================================

  refundOrder(ctx, transactions) {
    const aggMap = new Map();
    for (const item of transactions) {
      if (!aggMap.has(item.plu)) {
        aggMap.set(item.plu, { plu: item.plu, qtyBefore: 0, qtyAfter: 0 });
      }
      const entry = aggMap.get(item.plu);
      entry.qtyBefore += (Number(item.qtyBeli) || 0);
      entry.qtyAfter += (Number(item.qtyAktual) || 0);
    }

    const aggregated = Array.from(aggMap.values());
    const totalAfter = aggregated.reduce((s, it) => s + it.qtyAfter, 0);
    const isFullRefund = totalAfter === 0;
    const refundDiffItems = aggregated.filter(it => it.qtyAfter < it.qtyBefore);
    const refundReason = ctx.generalCfg.REFUND_REASON || "Expired Product";

    if (refundDiffItems.length === 0) {
      ctx.warnings.push("Semua Qty Aktual sama dengan Qty Beli (tidak ada item yang di-refund), step Refund dilewati.");
      return { isFullRefund: false, skipped: true, refundAmount: 0 };
    }

    if (ctx.isXpress) {
      // Step 13: POST Inquiry Refund Amount (menghasilkan signature & refund amount resmi)
      const itemsPayload = refundDiffItems.map(it => ({
        PLU: it.plu,
        PromoCode: "string",
        QtyAfter: it.qtyAfter,
        QtyBefore: it.qtyBefore,
        QtyAfterKonversi: null,
        QtyBeforeKonversi: null
      }));

      const inquiryBody = {
        ApiKey: ctx.creds.SD7_EDIT_API_KEY,
        ApiPassword: ctx.creds.SD7_EDIT_API_PASSWORD,
        OrderNo: ctx.salesOrderNo,
        RpBayar: String(ctx.totalHarga),
        Items: itemsPayload
      };

      const inqResp = this._postJson(ctx, "13. Inquiry Refund Amount", `${ctx.baseUrl}/order-xpress/api/open/v1/store/inquiry-refund-amount`, inquiryBody);
      if (inqResp.code >= 400 || !inqResp.json || (inqResp.json.RespCode !== undefined && String(inqResp.json.RespCode) !== '00') || inqResp.json.IsSuccess === false) {
        throw new Error(`Inquiry Refund Amount gagal (HTTP ${inqResp.code}): ${inqResp.text.slice(0, 300)}`);
      }

      let resDetail = {};
      if (inqResp.json.RespDetail) {
        resDetail = typeof inqResp.json.RespDetail === 'string'
          ? JSON.parse(inqResp.json.RespDetail)
          : inqResp.json.RespDetail;
      } else {
        resDetail = inqResp.json.data || inqResp.json;
      }

      const refundSig = resDetail.signature || "";
      const refundAmount = resDetail.refund !== undefined ? resDetail.refund : 0;
      const refundOrderNo = resDetail.trxId || ctx.salesOrderNo;

      // Step 14: POST Edit Order
      const editBody = {
        APIKey: ctx.creds.SD7_EDIT_API_KEY,
        APIPassword: ctx.creds.SD7_EDIT_API_PASSWORD,
        OrderNo: refundOrderNo,
        Signature: refundSig,
        AmountEdited: refundAmount,
        RefundReason: refundReason,
        Items: itemsPayload
      };

      const editResp = this._postJson(ctx, "14. Edit Order (Partial Refund)", `${ctx.baseUrl}/order-xpress/api/open/v1/store/edit-order`, editBody);
      if (editResp.code >= 400 || (editResp.json && (editResp.json.IsSuccess === false || (editResp.json.RespCode !== undefined && String(editResp.json.RespCode) !== '00')))) {
        throw new Error(`Edit Order gagal (HTTP ${editResp.code}): ${editResp.text.slice(0, 300)}`);
      }

      return { isFullRefund, skipped: false, refundAmount };
    }

    // Xtra: POST Available Quantity
    const availBody = {
      ClientID: ctx.creds.WH_CLIENT_ID,
      Password: ctx.creds.WH_PASSWORD,
      NO_PESANAN: ctx.salesOrderNo,
      STATUS: "01",
      CONFIRM_ACTION: refundReason,
      Products: aggregated.map(it => ({
        KODE_PLU: it.plu,
        QTY: it.qtyAfter,
        KETERANGAN: it.qtyAfter < it.qtyBefore ? "Stok tidak mencukupi" : ""
      })),
      REASON: refundReason
    };
    const availResp = this._postJson(ctx, "14. Xtra Edit Order (Available Qty)", `${ctx.baseUrl}/order/api/open/v1/order/available-quantity`, availBody);
    if (availResp.code >= 400 || (availResp.json && availResp.json.IsSuccess === false)) {
      throw new Error(`Xtra Available Quantity gagal (HTTP ${availResp.code}): ${availResp.text.slice(0, 300)}`);
    }
    return { isFullRefund, skipped: false, refundAmount: '' };
  }

  // ============================================================================
  // STEP 15 & 16: UPDATE STATUS SAMPAI TIBA + COMPLETE ORDER
  // ============================================================================

  updateStatusUntilDelivered(ctx, apiConfig) {
    const now = new Date();
    const addTime = this._formatDate(now, "ddMMyyyy");

    if (ctx.isXpress) {
      const steps = (apiConfig.xpressStatuses && apiConfig.xpressStatuses.length > 0)
        ? apiConfig.xpressStatuses
        : [
          { status: "1.2", deskripsi: "Pesanan diproses" },
          { status: "1.2.3", deskripsi: "Pesanan siap diantar" },
          { status: "1.2.3.0", deskripsi: "Driver Assigned (Menuju lokasi jemput)" },
          { status: "1.2.3.0.1", deskripsi: "Pesanan dalam perjalanan" },
          { status: "1.2.3.3", deskripsi: "Driver sudah tiba di tujuan" }
        ];

      const kodeToko = ctx.physicalStoreCode || ctx.store0 || ctx.svcCfg.KODE_TOKO || "TREH";
      let lastLabel = "";

      for (let i = 0; i < steps.length; i++) {
        const st = steps[i];
        const ts = this._formatDate(new Date(), "yyyy/MM/dd HH:mm:ss");
        const body = {
          TrxID: ctx.salesOrderNo,
          ClientID: ctx.creds.SD7_STATUS_CLIENT_ID,
          Password: ctx.creds.SD7_STATUS_PASSWORD,
          KodeToko: kodeToko,
          AddTime: addTime,
          ErrCode: "",
          ErrDetail: "",
          Status: String(st.status),
          Deskripsi: st.deskripsi || "",
          Keterangan: "",
          UpdTime: ts,
          TanggalCetakStruk: ts,
          IsExpired: false,
          AlasanTerlambat: null,
          NamaPenerima: "",
          Sumber: null,
          VerificationPin: "",
          MaxPickUpDate: null,
          AmountCancel: 0.0,
          SignatureCancelOrder: "",
          DeliveryCancelReason: "",
          FinalAmount: null,
          Nama_Driver: "",
          Nomor_Telepon: "",
          Plat_Nomor_Kendaraan: "",
          Nama_Toko: ""
        };

        const resp = this._postJson(ctx, `15.${i + 1} Xpress Status ${st.status} (${st.deskripsi})`, `${ctx.baseUrl}/order-xpress/api/open/v1/store/update-order-status`, body);
        if (resp.code >= 400 || (resp.json && (resp.json.IsSuccess === false || (resp.json.RespCode !== undefined && String(resp.json.RespCode) !== '00')))) {
          throw new Error(`Update Status Xpress '${st.status}' gagal (HTTP ${resp.code}): ${resp.text}`);
        }
        lastLabel = `${st.status} - ${st.deskripsi}`;
        if (i < steps.length - 1 && ctx.delayMs > 0) this._sleep(ctx.delayMs);
      }

      return lastLabel;
    }

    // Xtra Status Sequence (PROSES -> LIVE_TRACKING -> PDK -> CDS)
    const steps = (apiConfig.xtraStatuses && apiConfig.xtraStatuses.length > 0)
      ? apiConfig.xtraStatuses
      : [
        { action: "PROSES", statusNumber: "3.1", statusDesc: "Pesanan sedang diproses", statusDescDetail: "Cetak stiker pesanan" },
        { action: "LIVE_TRACKING", statusNumber: null, statusDesc: "Update Live Tracking IPP", statusDescDetail: "" },
        { action: "PDK", statusNumber: null, statusDesc: "Pesanan diterima kurir (No. AWB: {{NO_AWB}})", statusDescDetail: "Pesanan diterima Expedisi (No. AWB: {{NO_AWB}})" },
        { action: "CDS", statusNumber: null, statusDesc: "Pesanan sudah tiba di tujuan, diterima yang bersangkutan", statusDescDetail: "Driver sudah tiba ditujuan" }
      ];

    const noAwb = ctx.svcCfg.NO_AWB || "AWB178883958518021394";
    let lastLabel = "";

    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const ts = this._formatDate(new Date(), "yyyy/MM/dd HH:mm:ss");
      const actionUpper = String(st.action || '').toUpperCase();

      if (actionUpper === 'LIVE_TRACKING') {
        const trackBody = {
          ApiUser: ctx.creds.IPP_TRACKING_API_USER || "IPP",
          ApiKey: ctx.creds.IPP_TRACKING_API_KEY || "",
          OrderNo: ctx.salesOrderNo,
          TrackNum: ctx.svcCfg.TRACK_NUM || "36625361",
          TrackingUrl: ctx.svcCfg.TRACKING_URL || "",
          UpdateTime: ts
        };
        const resp = this._postJson(ctx, `15.${i + 1} Xtra Live Tracking`, `${ctx.baseUrl}/order/api/open/v1/live-tracking`, trackBody);
        if (resp.code >= 400 || (resp.json && resp.json.IsSuccess === false)) {
          throw new Error(`Xtra Live Tracking gagal (HTTP ${resp.code}): ${resp.text}`);
        }
        lastLabel = "LIVE_TRACKING";
      } else {
        const isCourierStage = actionUpper === 'PDK' || actionUpper === 'CDS';
        const desc = String(st.statusDesc || '').replace(/\{\{NO_AWB\}\}/g, noAwb);
        const detail = String(st.statusDescDetail || '').replace(/\{\{NO_AWB\}\}/g, noAwb);

        const body = {
          ClientID: ctx.creds.WH_CLIENT_ID,
          Password: ctx.creds.WH_PASSWORD,
          NO_PESANAN: ctx.salesOrderNo,
          STATUS: st.action,
          STATUS_DESC: desc,
          STATUS_NUMBER: st.statusNumber || null,
          Status_Desc_Detail: detail,
          Status_Date: ts,
          NO_AWB: isCourierStage ? noAwb : null,
          NAMA_EXPEDISI: ctx.svcCfg.NAMA_EXPEDISI || "INDOPAKET",
          SHIPPING_DATE: isCourierStage ? "" : null,
          SHIPPING_TIME: isCourierStage ? "" : null,
          KETERANGAN: isCourierStage ? "" : null,
          Nama_Driver: isCourierStage ? (ctx.svcCfg.NAMA_DRIVER || "QA Driver") : null,
          Nomor_Telepon: isCourierStage ? (ctx.svcCfg.NOMOR_TELEPON || "0805531005") : null,
          Plat_Nomor_Kendaraan: isCourierStage ? (ctx.svcCfg.PLAT_NOMOR_KENDARAAN || "B 2023 QA") : null,
          Kode_Toko: isCourierStage ? (ctx.svcCfg.KODE_TOKO || "TRST") : null,
          Nama_Toko: isCourierStage ? (ctx.svcCfg.NAMA_TOKO || "Sudirman") : null
        };
        const resp = this._postJson(ctx, `15.${i + 1} Xtra Status ${st.action}`, `${ctx.baseUrl}/order/api/open/v1/update-order-status`, body);
        if (resp.code >= 400 || (resp.json && resp.json.IsSuccess === false)) {
          throw new Error(`Update Status Xtra '${st.action}' gagal (HTTP ${resp.code}): ${resp.text}`);
        }
        lastLabel = `${st.action} - ${desc}`;
      }

      if (i < steps.length - 1 && ctx.delayMs > 0) this._sleep(ctx.delayMs);
    }

    return lastLabel;
  }

  completeOrder(ctx, token) {
    const body = {
      orderId: ctx.orderId,
      orderMasterId: ctx.orderId
    };
    const url = `${ctx.baseUrl}${ctx.orderPrefix}/api/mobile/order/complete`;
    const resp = this._postMobile(ctx, "16. Complete Order", url, body, token);
    this._assertApiSuccess("Complete Order", resp);
  }

  // ============================================================================
  // HTTP & LOGGING HELPERS
  // ============================================================================

  _getMobile(ctx, stepName, url, token) {
    ctx.currentStep = stepName;
    const path = this._extractUrlPath(url);
    const xTimestamp = Date.now().toString();
    const signature = this.signRsaSha256(ctx.signing.rsaPrivateKey, ctx.signing.getSecretKey);
    const xSignature = this.signHmacSha256(ctx.signing.hmacSecretKey, ctx.signing.hmacStaticKey + path + xTimestamp);

    const headers = {
      "Content-Type": "application/json",
      "apps": ctx.generalCfg.APPS_HEADER_JSON || '{"app_version":"2609100","device_class":"Phone","device_family":"samsung SMA546E","device_id":"b77d41ac251ab131","os_name":"Android VANILLA_ICE_CREAM","os_version":"Android 15"}',
      "signature": signature,
      "x-signature": xSignature,
      "x-timestamp": xTimestamp,
      "User-Agent": "Mozilla/5.0"
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (ctx.gatewayCookie) headers["Cookie"] = ctx.gatewayCookie;
    return this._fetchRaw(ctx, stepName, "get", url, null, headers, true);
  }

  _postMobile(ctx, stepName, url, bodyObj, token) {
    ctx.currentStep = stepName;
    const path = this._extractUrlPath(url);
    const xTimestamp = Date.now().toString();
    const normalizedObj = JSON.parse(JSON.stringify(bodyObj || {}));
    const minifiedBody = JSON.stringify(this.sortObjectKeys(normalizedObj));
    const signature = this.signRsaSha256(ctx.signing.rsaPrivateKey, minifiedBody);
    const xSignature = this.signHmacSha256(ctx.signing.hmacSecretKey, minifiedBody + path + xTimestamp);

    const headers = {
      "Content-Type": "application/json",
      "apps": ctx.generalCfg.APPS_HEADER_JSON || '{"app_version":"2609100","device_class":"Phone","device_family":"samsung SMA546E","device_id":"b77d41ac251ab131","os_name":"Android VANILLA_ICE_CREAM","os_version":"Android 15"}',
      "signature": signature,
      "x-signature": xSignature,
      "x-timestamp": xTimestamp,
      "User-Agent": "Mozilla/5.0"
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (ctx.gatewayCookie) headers["Cookie"] = ctx.gatewayCookie;
    return this._fetchRaw(ctx, stepName, "post", url, minifiedBody, headers, true);
  }

  _postJson(ctx, stepName, url, bodyObj) {
    ctx.currentStep = stepName;
    const rawBody = JSON.stringify(bodyObj);
    const headers = {
      "Content-Type": "application/json",
      "accept": "*/*",
      "User-Agent": "Mozilla/5.0"
    };
    if (ctx.gatewayCookie && String(url).startsWith(ctx.baseUrl)) {
      headers["Cookie"] = ctx.gatewayCookie;
    }
    return this._fetchRaw(ctx, stepName, "post", url, rawBody, headers, true);
  }

  _fetchRaw(ctx, stepName, method, url, payload, headers, shouldLog) {
    ctx.currentStep = stepName;
    ctx.stepCounter = (ctx.stepCounter || 0) + 1;
    const hitNo = ctx.stepCounter;

    const options = {
      method: method,
      headers: headers,
      muteHttpExceptions: true
    };
    if (payload !== null && payload !== undefined && payload !== '') {
      options.payload = payload;
    }

    const fullCurlUnfiltered = this._buildUnfilteredCurl(method, url, headers, payload);
    let response;
    try {
      response = UrlFetchApp.fetch(url, options);
    } catch (fetchErr) {
      if (shouldLog) {
        const errStr = String(fetchErr.message || fetchErr);
        this.logBuffer.push([
          this._formatDate(new Date(), "yyyy-MM-dd HH:mm:ss"),
          ctx.inputSheetName,
          ctx.service,
          ctx.salesOrderNo || "-",
          stepName,
          method.toUpperCase(),
          url,
          "NET_ERR",
          "FETCH_EXCEPTION",
          this._truncate(fullCurlUnfiltered, 48000),
          this._truncate(errStr, 48000)
        ]);
        this._lastHitUnfiltered = { rowIndex: this.logBuffer.length - 1, curl: fullCurlUnfiltered, response: errStr };
        this._showStepAlert(ctx, hitNo, stepName, method, url, "NET_ERR", payload, errStr, null, true);
      }
      throw new Error(`${stepName} gagal terhubung ke server (${url}): ${fetchErr.message || fetchErr}`);
    }

    const code = response.getResponseCode();
    const text = response.getContentText() || '';
    const cookieHeader = this._extractCookies(response);
    if (cookieHeader && String(url).startsWith(ctx.baseUrl)) {
      ctx.gatewayCookie = this._mergeCookies(ctx.gatewayCookie, cookieHeader);
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (e) {
      json = null;
    }

    const evalInfo = this._evaluateResponseStatus(code, json);

    if (shouldLog) {
      const resultLabel = evalInfo.isError ? `ERR_${code}` : "OK";
      this.logBuffer.push([
        this._formatDate(new Date(), "yyyy-MM-dd HH:mm:ss"),
        ctx.inputSheetName,
        ctx.service,
        ctx.salesOrderNo || "-",
        stepName,
        method.toUpperCase(),
        url,
        code,
        resultLabel,
        evalInfo.isError ? this._truncate(fullCurlUnfiltered, 48000) : this._truncate(this._sanitizeForLog(payload), 1500),
        evalInfo.isError ? this._truncate(text, 48000) : this._truncate(this._sanitizeForLog(text), 1500)
      ]);
      this._lastHitUnfiltered = { rowIndex: this.logBuffer.length - 1, curl: fullCurlUnfiltered, response: text };
      this._showStepAlert(ctx, hitNo, stepName, method, url, code, payload, text, json, evalInfo.isError, evalInfo.summary, headers);
    }

    return { code, text, json, cookieHeader };
  }

  _evaluateResponseStatus(code, json) {
    let isError = (typeof code !== 'number') || code < 200 || code >= 400;
    const parts = [];

    if (json && typeof json === 'object') {
      if (json.status !== undefined) {
        parts.push(`status=${json.status}`);
        if (String(json.status) !== '00') isError = true;
      }
      if (json.RespCode !== undefined) {
        parts.push(`RespCode=${json.RespCode}`);
        if (String(json.RespCode) !== '00') isError = true;
      }
      if (json.IsSuccess !== undefined) {
        parts.push(`IsSuccess=${json.IsSuccess}`);
        if (json.IsSuccess === false) isError = true;
      }
      if (json.ResponseMessage !== undefined) {
        parts.push(`ResponseMessage=${json.ResponseMessage}`);
        if (String(json.ResponseMessage).toLowerCase() !== 'success') isError = true;
      }
      const msg = json.message || json.RespMessage || json.ErrDetail || json.error || '';
      if (msg) parts.push(`msg="${String(msg).slice(0, 120)}"`);
    }

    return {
      isError,
      summary: parts.length > 0 ? parts.join(' | ') : (isError ? 'ERROR' : 'OK')
    };
  }

  _showStepAlert(ctx, hitNo, stepName, method, url, code, payload, responseText, json, isError, apiSummary, reqHeaders) {
    const mode = ctx.stepAlertMode || 'Y';
    if (mode === 'N' || mode === 'FALSE' || mode === 'OFF' || mode === '0') return;
    if (mode === 'ERROR_ONLY' && !isError) return;
    if (typeof SpreadsheetApp === 'undefined' || !SpreadsheetApp.getUi) return;

    let ui;
    try {
      ui = SpreadsheetApp.getUi();
    } catch (e) {
      return;
    }
    if (!ui || !ui.alert) return;

    const icon = isError ? "❌ ERROR" : "✅ OK";
    const title = `${icon} [Hit #${hitNo}] ${stepName} (HTTP ${code})`;

    const cleanReq = this._truncate(this._sanitizeForLog(payload), 600) || "(tidak ada body)";
    const isHtml = /^\s*<!doctype html|^\s*<html/i.test(String(responseText || ''));
    const cleanResp = isHtml
      ? `(HTML Page ${String(responseText || '').length} chars)`
      : (this._truncate(this._sanitizeForLog(responseText), 900) || "(response kosong)");

    const hdrInfo = reqHeaders && reqHeaders['x-timestamp']
      ? `x-timestamp: ${reqHeaders['x-timestamp']} | x-signature: ${String(reqHeaders['x-signature'] || '').slice(0, 16)}...\n`
      : '';

    const bodyMsg =
      `Method & URL:\n${method.toUpperCase()} ${url}\n\n` +
      `HTTP Code: ${code} | Status API: ${apiSummary || (isError ? 'ERROR' : 'OK')}\n` +
      hdrInfo +
      `Sales Order No: ${ctx.salesOrderNo || '-'} | Order ID: ${ctx.orderId || '-'}\n\n` +
      `--- REQUEST BODY ---\n${cleanReq}\n\n` +
      `--- RESPONSE BODY ---\n${cleanResp}\n\n` +
      `[Klik OK untuk lanjut ke endpoint berikutnya, atau Cancel untuk berhenti]`;

    const buttonSet = (ui.ButtonSet && ui.ButtonSet.OK_CANCEL) ? ui.ButtonSet.OK_CANCEL : ui.ButtonSet.OK;
    const choice = ui.alert(title, bodyMsg, buttonSet);

    if (ui.Button && ui.Button.CANCEL && choice === ui.Button.CANCEL) {
      throw new Error(`Eksekusi dihentikan manual oleh user pada step '${stepName}' (Hit #${hitNo}).`);
    }
  }

  _mergeCookies(existingCookieStr, newCookieStr) {
    const map = new Map();
    for (const part of String(existingCookieStr || '').split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) map.set(trimmed.slice(0, eq).trim(), trimmed);
    }
    for (const part of String(newCookieStr || '').split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) map.set(trimmed.slice(0, eq).trim(), trimmed);
    }
    return Array.from(map.values()).join('; ');
  }

  _extractCookies(response) {
    if (!response.getAllHeaders) return "";
    const allHdrs = response.getAllHeaders() || {};
    const setCookies = allHdrs['Set-Cookie'] || allHdrs['set-cookie'];
    if (!setCookies) return "";
    const arr = Array.isArray(setCookies) ? setCookies : [setCookies];
    return arr.map(c => String(c).split(';')[0].trim()).filter(Boolean).join('; ');
  }

  _assertApiSuccess(stepName, resp) {
    if (resp.code >= 400) {
      throw new Error(`${stepName} gagal (HTTP ${resp.code}): ${resp.text.slice(0, 300)}`);
    }
    if (resp.json && resp.json.status !== undefined && String(resp.json.status) !== '00') {
      throw new Error(`${stepName} ditolak server (status=${resp.json.status}): ${resp.json.message || resp.text.slice(0, 300)}`);
    }
  }

  _sanitizeForLog(rawText) {
    if (!rawText) return "";
    return String(rawText)
      .replace(/("(?:password|apiPassword|walletPassword|apiKey|apiUser|clientId|client_id|accessToken|refreshToken|rsa_private_key\w*|get_secret_key\w*|secret_key\w*|static_key\w*|hmac_\w*)"\s*:\s*)"[^"]*"/gi, '$1"***"');
  }

  _truncate(str, maxLen = 40000) {
    const s = String(str || '');
    return s.length > maxLen ? s.slice(0, maxLen) + "...(truncated)" : s;
  }

  writeInputOutput(ctx, statusText) {
    const sheet = ctx.inputSheet;
    const cells = ctx.outputCells;
    if (!sheet || !cells) return;

    const ts = this._formatDate(new Date(), "yyyy-MM-dd HH:mm:ss");
    if (cells.salesOrderNo && ctx.salesOrderNo) {
      sheet.getRange(cells.salesOrderNo.row, cells.salesOrderNo.col).setValue(ctx.salesOrderNo);
    }
    if (cells.orderId && ctx.orderId) {
      sheet.getRange(cells.orderId.row, cells.orderId.col).setValue(ctx.orderId);
    }
    if (cells.transactionCode && ctx.transactionCode) {
      sheet.getRange(cells.transactionCode.row, cells.transactionCode.col).setValue(ctx.transactionCode);
    }
    if (cells.vaNumber && ctx.vaNumber) {
      sheet.getRange(cells.vaNumber.row, cells.vaNumber.col).setValue(ctx.vaNumber);
    }
    if (cells.refundAmount && ctx.refundAmount !== '') {
      sheet.getRange(cells.refundAmount.row, cells.refundAmount.col).setValue(ctx.refundAmount);
    }
    if (cells.lastStatus && statusText) {
      sheet.getRange(cells.lastStatus.row, cells.lastStatus.col).setValue(statusText);
    }
    if (cells.lastUpdated) {
      sheet.getRange(cells.lastUpdated.row, cells.lastUpdated.col).setValue(ts);
    }
  }

  flushLogs() {
    if (this.logBuffer.length === 0) return;

    let logSheet = this.ss.getSheetByName("API Log");
    const headers = [
      "Timestamp", "Input Tab", "Service", "Sales Order No", "Step",
      "Method", "URL", "HTTP Code", "Result", "Request Body", "Response Body"
    ];

    if (!logSheet) {
      const prevActive = this.ss.getActiveSheet ? this.ss.getActiveSheet() : null;
      logSheet = this.ss.insertSheet("API Log");
      logSheet.getRange(1, 1, 1, headers.length)
        .setValues([headers])
        .setBackground("#4A86E8")
        .setFontColor("#FFFFFF")
        .setFontWeight("bold");
      if (prevActive && this.ss.setActiveSheet) {
        this.ss.setActiveSheet(prevActive);
      }
    }

    const startRow = Math.max(logSheet.getLastRow() + 1, 2);
    logSheet.getRange(startRow, 1, this.logBuffer.length, headers.length).setValues(this.logBuffer);

    const borderStyle = (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) ? SpreadsheetApp.BorderStyle.SOLID : null;
    logSheet.getRange(startRow, 1, this.logBuffer.length, headers.length).setBorder(true, true, true, true, true, true, "#000000", borderStyle);

    this.logBuffer = [];
  }

  // ============================================================================
  // DATA MAPPING & RUNTIME HELPERS
  // ============================================================================

  _mapCartProductsForCheckout(cartDetail, storeCode) {
    const products = (cartDetail && cartDetail.products) || [];
    const fallbackUserId = (cartDetail && (cartDetail.customerId || cartDetail.userId)) || 0;
    return products.map(item => {
      const mapped = {
        additionalMessageSpecialReq: "",
        atcQty: item.atcQty !== undefined && item.atcQty !== null ? item.atcQty : 0,
        availableQtyStruk: item.availableQtyStruk !== undefined && item.availableQtyStruk !== null ? item.availableQtyStruk : 0,
        cartDetailId: item.cartDetailId,
        descriptionList: [],
        hasSpecialRequest: false,
        hidePrice: item.hidePrice !== undefined && item.hidePrice !== null ? item.hidePrice : false,
        imageUrl: item.imageUrl ? String(item.imageUrl).replace(/"/g, "'") : "",
        isAvailable: item.isAvailable !== undefined && item.isAvailable !== null ? item.isAvailable : true,
        isModified: false,
        isOrderDetailVariantExpanded: true,
        isQtyAdded: true,
        isSelected: item.isSelected !== undefined && item.isSelected !== null ? item.isSelected : true,
        isVariant: item.isVariant !== undefined && item.isVariant !== null ? item.isVariant : false,
        minQty: item.minQty !== undefined && item.minQty !== null ? item.minQty : 1,
        normalQty: item.normalQty !== undefined && item.normalQty !== null ? item.normalQty : 0,
        otherPromo: item.otherPromo !== undefined && item.otherPromo !== null ? item.otherPromo : 0,
        parentPlu: item.parentPlu !== undefined && item.parentPlu !== null ? item.parentPlu : "0",
        plu: item.plu,
        price: item.price,
        productAdditionals: item.productAdditionals || [],
        productDescription: "",
        productId: item.productId,
        productName: item.productName,
        promoQty: item.promoQty !== undefined && item.promoQty !== null ? item.promoQty : 0,
        promoQtyDiff: item.promoQtyDiff !== undefined && item.promoQtyDiff !== null ? item.promoQtyDiff : 0,
        qty: item.qty,
        specialRequestList: [],
        stock: item.stock,
        stockDiff: item.stockDiff !== undefined && item.stockDiff !== null ? item.stockDiff : 0,
        storeCode: item.storeCode || storeCode,
        thumbnail: item.thumbnail || "",
        userId: item.userId || fallbackUserId,
        withSr: false
      };
      if (item.discountText !== undefined) mapped.discountText = item.discountText;
      if (item.discountValue !== undefined) mapped.discountValue = item.discountValue;
      if (item.finalPrice !== undefined) mapped.finalPrice = item.finalPrice;
      if (item.promoCode !== undefined) mapped.promoCode = item.promoCode;
      if (item.promoType !== undefined) mapped.promoType = item.promoType;
      return mapped;
    });
  }

  _extractQueryParam(url, param) {
    if (!url) return null;
    const regex = new RegExp('[?&]' + param + '=([^&#]*)', 'i');
    const results = regex.exec(url);
    return results ? decodeURIComponent(results[1]) : null;
  }

  _findAnyCartDetailId(cartDetail) {
    const products = (cartDetail && cartDetail.products) || [];
    return products.length > 0 ? (products[0].cartDetailId || products[0].id || 0) : 0;
  }

  _extractPromoCodeFromPacket(packetName) {
    const parts = String(packetName || '').split('-');
    return parts.length >= 2 ? parts[parts.length - 1].trim().toUpperCase() : '';
  }

  _flattenPromoList(data, keys) {
    const list = [];
    if (!data) return list;
    if (Array.isArray(data)) return data;
    for (const k of keys) {
      if (Array.isArray(data[k])) {
        for (const item of data[k]) list.push(item);
      }
    }
    return list;
  }

  _groupItemsByPromoCode(items) {
    const map = new Map();
    for (const item of items) {
      const code = this._extractPromoCodeFromPacket(item.packet) || item.plu;
      if (!map.has(code)) map.set(code, []);
      map.get(code).push(item);
    }
    return map;
  }

  _findMatchingPromo(candidates, promoCode, plus) {
    const targetCode = String(promoCode || '').trim().toUpperCase();
    if (targetCode) {
      const byCode = candidates.find(p => {
        const pc = String(p.promoCode || p.code || '').trim().toUpperCase();
        const pid = String(p.promoId || p.id || '').trim().toUpperCase();
        return pc === targetCode || pid === targetCode || pid === `FAIR${targetCode}`;
      });
      if (byCode) return byCode;
    }
    if (!targetCode) {
      return candidates.find(p => {
        const targets = p.listItemTarget || p.itemTarget || p.products || [];
        return targets.some(t => plus.includes(String(t.plu || t.productCode || '')));
      }) || null;
    }
    return null;
  }

  _reconcilePromoTargetItems(serverTargets, desiredByPlu, isProductHadiah) {
    const results = [];
    for (const st of (serverTargets || [])) {
      const stPlu = String(st.plu || st.productCode || '').trim();
      if (!stPlu) continue;
      const wantQty = Number(desiredByPlu.get(stPlu) || 0);
      const srvQty = Number(st.promoQty || st.qty || 0);
      const cdPluId = st.cartDetailPluId !== undefined && st.cartDetailPluId !== null ? st.cartDetailPluId : (st.id || null);

      if (isProductHadiah) {
        const include = wantQty > 0 || srvQty > 0 || (cdPluId !== null && desiredByPlu.has(stPlu));
        if (include) {
          results.push({
            cartDetailPluId: cdPluId,
            plu: stPlu,
            promoQty: wantQty,
            qtyPerStepper: Number(st.qtyPerStepper || 1)
          });
        }
      } else if (wantQty > 0) {
        const fp = st.finalPrice !== undefined && st.finalPrice !== null ? Number(st.finalPrice) : Number(st.price || 0);
        results.push({
          cartDetailPluId: cdPluId,
          plu: stPlu,
          promoQty: wantQty,
          finalPrice: fp
        });
      }
    }
    return results;
  }

  _extractUserIdFromJwt(token) {
    if (!token || String(token).indexOf('.') === -1) return null;
    try {
      const parts = String(token).split('.');
      if (parts.length < 2) return null;
      let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4 !== 0) b64 += '=';
      let decoded = '';
      if (typeof Utilities !== 'undefined' && Utilities.base64Decode && Utilities.newBlob) {
        decoded = Utilities.newBlob(Utilities.base64Decode(b64)).getDataAsString();
      } else if (typeof Buffer !== 'undefined') {
        decoded = Buffer.from(b64, 'base64').toString('utf8');
      }
      if (!decoded) return null;
      const obj = JSON.parse(decoded);
      const raw = obj.customerId !== undefined && obj.customerId !== null ? obj.customerId : obj.userId;
      if (raw !== undefined && raw !== null && /^\d+$/.test(String(raw).trim())) {
        return parseInt(String(raw).trim(), 10);
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  _toNumberOrNull(val) {
    if (val === null || val === undefined || String(val).trim() === '') return null;
    const n = Number(val);
    return isNaN(n) ? null : n;
  }

  _formatDate(date, pattern) {
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(date, "Asia/Jakarta", pattern);
    }
    const pad = n => String(n).padStart(2, '0');
    return pattern
      .replace('yyyy', date.getFullYear())
      .replace('MM', pad(date.getMonth() + 1))
      .replace('dd', pad(date.getDate()))
      .replace('HH', pad(date.getHours()))
      .replace('mm', pad(date.getMinutes()))
      .replace('ss', pad(date.getSeconds()));
  }

  _sleep(ms) {
    if (typeof Utilities !== 'undefined' && Utilities.sleep) {
      Utilities.sleep(ms);
    }
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ApiOrderService };
}
