/* ============================================================
   SmileRT LIVE 物販・在庫管理 — UI & Camera & Print Controller
   ============================================================ */

(function (global) {
  'use strict';

  const M = global.SmileRTMerch;
  const {
    MerchStore, Feedback, BUILTIN_QR_TEMPLATES, QR_STYLE_TEMPLATES,
    MERCH_STAFF_KEY, MERCH_SESSION_KEY, MERCH_AUTH_KEY, ADMIN_AUTH_KEY,
    MERCH_AUTH_PASS, MERCH_AUTH_DURATION,
    formatYen, formatDateTime, formatTimeShort, todayStr, escHtml, generateQrSvg
  } = M;

  const store = new MerchStore();

  // --- App State ---
  let currentTab = 'pos';
  let currentSessionId = localStorage.getItem(MERCH_SESSION_KEY) || '';
  let currentStaffName = localStorage.getItem(MERCH_STAFF_KEY) || '';
  let scanMode = 'sell'; // 'sell' | 'inspect'
  let subtotalItems = []; // { id, price, label }

  // Camera state
  let camStream = null;
  let camActive = false;
  let camFacing = 'environment';
  let camTorchOn = false;
  let camLoopId = null;
  let barcodeDetector = null;
  let scanBusy = false;
  let lastScanCode = '';
  let lastScanAt = 0;

  // QR print state
  let selectedPaperTplId = 'aone_65';
  let activeTplConfig = { ...BUILTIN_QR_TEMPLATES[0] };
  let selectedStyleId = 'qr_id';
  let qrBatchCounts = {}; // { variantId: number }

  // --- Toast ---
  function showToast(msg, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  // --- Auth (admin.html とパスコード共有・物販中は16時間維持) ---
  function isAuthenticated() {
    const now = Date.now();
    const merchTs = parseInt(sessionStorage.getItem(MERCH_AUTH_KEY) || localStorage.getItem(MERCH_AUTH_KEY) || '0', 10);
    if (merchTs && (now - merchTs) < MERCH_AUTH_DURATION) return true;
    const adminTs = parseInt(sessionStorage.getItem(ADMIN_AUTH_KEY) || '0', 10);
    if (adminTs && (now - adminTs) < 10 * 60 * 1000) return true;
    return false;
  }

  function grantAccess() {
    const ov = document.getElementById('authOverlay');
    if (ov) ov.classList.add('hidden');
    const hdr = document.getElementById('siteHeader');
    const wrap = document.getElementById('pageWrapper');
    if (hdr) hdr.classList.remove('content-hidden');
    if (wrap) wrap.classList.remove('content-hidden');
  }

  function checkAuth() {
    const input = document.getElementById('authPass');
    const err = document.getElementById('authError');
    if (!input) return;
    if (input.value === MERCH_AUTH_PASS) {
      const nowStr = String(Date.now());
      sessionStorage.setItem(MERCH_AUTH_KEY, nowStr);
      localStorage.setItem(MERCH_AUTH_KEY, nowStr);
      sessionStorage.setItem(ADMIN_AUTH_KEY, nowStr);
      err.textContent = '';
      grantAccess();
      bootApp();
    } else {
      input.classList.add('error');
      err.textContent = 'パスコードが違います';
      setTimeout(() => input.classList.remove('error'), 450);
      input.value = '';
      input.focus();
    }
  }

  // --- Boot ---
  let booted = false;
  async function bootApp() {
    if (booted) return;
    booted = true;

    updateSoundBtn();
    store.onConnectionChange((connected, useFb) => {
      const dot = document.getElementById('connDot');
      const text = document.getElementById('connText');
      if (!dot || !text) return;
      if (!useFb) {
        dot.className = 'conn-dot local';
        text.textContent = 'ローカル動作';
      } else if (connected) {
        dot.className = 'conn-dot online';
        text.textContent = '同期中（複数台OK）';
      } else {
        dot.className = 'conn-dot offline';
        text.textContent = 'オフライン待機';
      }
    });

    await store.init();
    const defaultSession = await store.ensureDefaultSession();
    if (!currentSessionId || !store.getState().sessions[currentSessionId]) {
      currentSessionId = defaultSession.id;
      localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
    }

    const presets = store.getState().settings.staffPresets || ['レジA', 'レジB'];
    if (!currentStaffName) {
      currentStaffName = presets[0] || 'レジA';
      localStorage.setItem(MERCH_STAFF_KEY, currentStaffName);
    }

    store.onChange(() => {
      renderAll();
    });

    applyFineTuneInputsFromConfig();
    renderAll();
  }

  // --- Modal Helpers ---
  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('active');
  }
  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('active');
  }

  // --- Navigation & Topbar ---
  function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll('.merch-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.merch-panel').forEach(p => {
      p.classList.toggle('active', p.id === 'panel-' + tab);
    });
    if (tab === 'stock') renderStockTab();
    if (tab === 'sales') renderSalesTab();
    if (tab === 'setup') renderSetupTab(true);
  }

  function renderTopbar() {
    const sessions = store.getSessions();
    const sessSel = document.getElementById('sessionSelect');
    if (sessSel) {
      if (sessions.length && !store.getState().sessions[currentSessionId]) {
        currentSessionId = sessions[0].id;
        localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
      }
      sessSel.innerHTML = sessions.map(s =>
        `<option value="${escHtml(s.id)}" ${s.id === currentSessionId ? 'selected' : ''}>${escHtml(s.name)} (${escHtml(s.date || '')})</option>`
      ).join('');
    }

    const staffSel = document.getElementById('staffSelect');
    if (staffSel) {
      const presets = [...(store.getState().settings.staffPresets || ['レジA', 'レジB'])];
      if (currentStaffName && !presets.includes(currentStaffName)) presets.unshift(currentStaffName);
      staffSel.innerHTML = presets.map(name =>
        `<option value="${escHtml(name)}" ${name === currentStaffName ? 'selected' : ''}>${escHtml(name)}</option>`
      ).join('');
    }
  }

  function selectSession(id) {
    currentSessionId = id;
    localStorage.setItem(MERCH_SESSION_KEY, id);
    renderTopbar();
    renderPosTab();
    renderSalesTab();
    showToast('開催回を切り替えました', 'info');
  }

  function selectStaff(name) {
    currentStaffName = name;
    localStorage.setItem(MERCH_STAFF_KEY, name);
    renderTopbar();
    showToast(`担当レジを「${name}」に設定しました`, 'info');
  }

  function toggleSound() {
    const next = !Feedback.enabled();
    Feedback.setEnabled(next);
    updateSoundBtn();
    if (next) Feedback.inspect();
  }

  function updateSoundBtn() {
    const btn = document.getElementById('soundToggleBtn');
    if (btn) btn.textContent = Feedback.enabled() ? '🔊 音ON' : '🔇 消音';
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('smilert-theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('smilert-theme', 'dark');
    }
  }

  // --- Subtotal & Change Calculator ---
  function renderSubtotal() {
    const total = subtotalItems.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
    const amtEl = document.getElementById('subtotalAmount');
    const cntEl = document.getElementById('subtotalCount');
    if (amtEl) amtEl.textContent = formatYen(total);
    if (cntEl) cntEl.textContent = `（${subtotalItems.length}点）`;
    updateChangeCalc();
  }

  function updateChangeCalc() {
    const total = subtotalItems.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
    const input = document.getElementById('receivedCashInput');
    const disp = document.getElementById('changeDisplay');
    if (!input || !disp) return;
    if (!input.value) {
      disp.textContent = 'お釣り: -';
      disp.className = 'change-display';
      return;
    }
    const cash = parseInt(input.value, 10) || 0;
    const diff = cash - total;
    if (diff < 0) {
      disp.textContent = `不足: ${formatYen(Math.abs(diff))}`;
      disp.className = 'change-display short';
    } else {
      disp.textContent = `お釣り: ${formatYen(diff)}`;
      disp.className = 'change-display ok';
    }
  }

  function resetSubtotal() {
    subtotalItems = [];
    const input = document.getElementById('receivedCashInput');
    if (input) input.value = '';
    renderSubtotal();
    showToast('小計をリセットしました（次のお客さんへ）', 'info');
  }

  // --- Scan Mode & Camera ---
  function setScanMode(mode) {
    scanMode = mode;
    const sellBtn = document.getElementById('modeSellBtn');
    const insBtn = document.getElementById('modeInspectBtn');
    if (sellBtn) sellBtn.className = 'mode-btn' + (mode === 'sell' ? ' active-sell' : '');
    if (insBtn) insBtn.className = 'mode-btn' + (mode === 'inspect' ? ' active-inspect' : '');
    setScanBanner(
      mode === 'sell' ? '' : 'inspect',
      mode === 'sell' ? '🟢 販売スキャンモード' : '🔍 中身確認モード（在庫は減りません）',
      mode === 'sell' ? 'QRコードを読み取ると自動で在庫から -1 され売上に記録されます' : '銀袋のQRをかざすと中身の種類と販売状況だけを表示します'
    );
  }

  function setScanBanner(kind, title, sub) {
    const banner = document.getElementById('scanResultBanner');
    const t = document.getElementById('scanResultTitle');
    const s = document.getElementById('scanResultSub');
    if (!banner || !t || !s) return;
    banner.className = 'scan-result-banner' + (kind ? ' ' + kind : '');
    t.textContent = title;
    s.textContent = sub || '';
  }

  function flashViewport(cls) {
    const vp = document.getElementById('scannerViewport');
    if (!vp) return;
    vp.classList.remove('flash-ok', 'flash-inspect', 'flash-err');
    void vp.offsetWidth;
    vp.classList.add(cls);
    setTimeout(() => vp.classList.remove(cls), 700);
  }

  async function toggleCamera() {
    if (camActive) {
      stopCamera();
    } else {
      await startCamera();
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanBanner('err', 'カメラを利用できません', 'HTTPSでアクセスしているか確認してください。下の入力欄やBluetoothリーダーでも読み取れます。');
      return;
    }
    try {
      stopCamera(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: camFacing }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      camStream = stream;
      camActive = true;
      const video = document.getElementById('scannerVideo');
      video.srcObject = stream;
      await video.play();
      video.style.display = 'block';
      document.getElementById('scannerReticle').style.display = 'block';
      document.getElementById('scannerPlaceholder').style.display = 'none';
      document.getElementById('cameraToggleBtn').textContent = '⏹ カメラを停止';
      document.getElementById('switchCamBtn').style.display = 'inline-flex';

      // トーチ対応確認
      const track = stream.getVideoTracks()[0];
      const torchBtn = document.getElementById('torchBtn');
      if (track && typeof track.getCapabilities === 'function') {
        const caps = track.getCapabilities();
        if (caps && caps.torch) {
          torchBtn.style.display = 'inline-flex';
          camTorchOn = false;
          torchBtn.textContent = '🔦 ライト';
        } else {
          torchBtn.style.display = 'none';
        }
      }

      // ネイティブ BarcodeDetector が使えれば高速利用
      if ('BarcodeDetector' in global) {
        try {
          const formats = await global.BarcodeDetector.getSupportedFormats();
          if (formats.includes('qr_code')) {
            barcodeDetector = new global.BarcodeDetector({ formats: ['qr_code'] });
          }
        } catch (_) { barcodeDetector = null; }
      }

      scanFrameLoop();
    } catch (err) {
      console.warn('Camera start failed:', err);
      setScanBanner('err', 'カメラを起動できませんでした', 'ブラウザのカメラ権限を許可するか、下のQR文字列入力／Bluetoothリーダーをご利用ください。');
      stopCamera(true);
    }
  }

  function stopCamera(silent = false) {
    camActive = false;
    if (camLoopId) {
      cancelAnimationFrame(camLoopId);
      camLoopId = null;
    }
    if (camStream) {
      camStream.getTracks().forEach(t => t.stop());
      camStream = null;
    }
    camTorchOn = false;
    const video = document.getElementById('scannerVideo');
    if (video) {
      video.srcObject = null;
      video.style.display = 'none';
    }
    const ret = document.getElementById('scannerReticle');
    const ph = document.getElementById('scannerPlaceholder');
    const btn = document.getElementById('cameraToggleBtn');
    const torchBtn = document.getElementById('torchBtn');
    const swBtn = document.getElementById('switchCamBtn');
    if (ret) ret.style.display = 'none';
    if (ph) ph.style.display = 'block';
    if (btn) btn.textContent = '▶ カメラを起動';
    if (torchBtn) torchBtn.style.display = 'none';
    if (swBtn) swBtn.style.display = 'none';
    if (!silent) showToast('カメラを停止しました', 'info');
  }

  async function toggleTorch() {
    if (!camStream) return;
    const track = camStream.getVideoTracks()[0];
    if (!track) return;
    try {
      camTorchOn = !camTorchOn;
      await track.applyConstraints({ advanced: [{ torch: camTorchOn }] });
      document.getElementById('torchBtn').textContent = camTorchOn ? '🔦 ライトON' : '🔦 ライト';
    } catch (_) {
      showToast('この端末ではライト操作に対応していません', 'error');
    }
  }

  async function switchCamera() {
    camFacing = camFacing === 'environment' ? 'user' : 'environment';
    if (camActive) await startCamera();
  }

  let _lastFrameTime = 0;
  function scanFrameLoop(now) {
    if (!camActive) return;
    camLoopId = requestAnimationFrame(scanFrameLoop);
    if (now - _lastFrameTime < 140) return; // 約7fpsで省電力＆高速スキャン
    _lastFrameTime = now;

    const video = document.getElementById('scannerVideo');
    if (!video || video.readyState < 2 || !video.videoWidth || scanBusy) return;

    decodeVideoFrame(video).then(text => {
      if (text) handleScannedCode(text, true);
    }).catch(() => {});
  }

  async function decodeVideoFrame(video) {
    if (barcodeDetector) {
      try {
        const codes = await barcodeDetector.detect(video);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          return codes[0].rawValue;
        }
      } catch (_) { /* fallback to jsQR */ }
    }
    if (typeof global.jsQR === 'function') {
      const canvas = document.getElementById('scannerCanvas');
      if (!canvas) return null;
      const w = Math.min(video.videoWidth, 640);
      const h = Math.round(video.videoHeight * (w / video.videoWidth));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const res = global.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
      if (res && res.data) return res.data;
    }
    return null;
  }

  async function submitManualCode() {
    const input = document.getElementById('manualCodeInput');
    if (!input) return;
    const code = input.value.trim();
    if (!code) return;
    input.value = '';
    await handleScannedCode(code, false);
    input.focus();
  }

  async function handleScannedCode(rawText, fromCamera) {
    const code = String(rawText || '').trim();
    if (!code) return;
    const now = Date.now();
    // 連続スキャン保護（同一コードは2.5秒、別コードは0.35秒ガード）
    if (fromCamera) {
      if (code === lastScanCode && (now - lastScanAt) < 2500) return;
      if ((now - lastScanAt) < 350) return;
    }
    if (scanBusy) return;

    scanBusy = true;
    lastScanCode = code;
    lastScanAt = now;

    try {
      if (scanMode === 'inspect') {
        const info = store.lookupQr(code);
        if (!info.found) {
          Feedback.error();
          flashViewport('flash-err');
          setScanBanner('err', `❓ 未登録のQRコード`, `読取値: ${code}`);
        } else {
          Feedback.inspect();
          flashViewport('flash-inspect');
          const pName = info.product ? info.product.name : '不明な商品';
          const vName = info.variant ? info.variant.name : '不明な種類';
          const stMap = { available: '未販売（販売可）', sold: `販売済み（${info.qr.soldBy || ''} ${formatTimeShort(info.qr.soldAt)}）`, void: '無効化済み' };
          const remainText = info.product && info.variant
            ? (info.product.type === 'random' ? ` ／ 箱残り ${info.variant.boxStock}枚・控え ${info.variant.reserveStock}枚` : ` ／ 在庫 ${info.variant.stock}`)
            : '';
          setScanBanner('inspect', `🔍 ${pName} ／ ${vName}`, `ID: ${code} ｜ 状態: ${stMap[info.qr.status] || info.qr.status}${remainText}`);
        }
        return;
      }

      // 販売モード
      const res = await store.sellByQr(code, {
        sessionId: currentSessionId,
        staffName: currentStaffName
      });

      if (res.ok) {
        Feedback.success();
        flashViewport('flash-ok');
        subtotalItems.push({ id: res.sale.id, price: res.sale.price, label: `${res.product.name} ${res.variant.name}` });
        renderSubtotal();
        const stockLabel = res.product.type === 'random' ? `箱残り ${res.remain}枚` : `残り在庫 ${res.remain}`;
        if (res.warningNegative) {
          setScanBanner('warn', `✅ ${res.product.name} ／ ${res.variant.name} (${formatYen(res.sale.price)})`, `⚠️ ${stockLabel}（投入登録が未反映の可能性があります。在庫タブから投入すると自動調整されます）`);
        } else {
          setScanBanner('ok', `✅ ${res.product.name} ／ ${res.variant.name} (${formatYen(res.sale.price)})`, `${stockLabel} ｜ 担当: ${currentStaffName} ｜ QR: ${code}`);
        }
      } else {
        Feedback.error();
        flashViewport('flash-err');
        const extra = res.product && res.variant ? `【${res.product.name} / ${res.variant.name}】 ` : '';
        setScanBanner('err', `⛔ 読み取りブロック`, `${extra}${res.message}`);
      }
    } finally {
      scanBusy = false;
    }
  }

  // --- Tap Sale (通常グッズ＆手動販売) ---
  async function tapSell(productId, variantId, method = 'tap') {
    const res = await store.sellDirect({
      productId,
      variantId,
      sessionId: currentSessionId,
      staffName: currentStaffName,
      method
    });
    if (res.ok) {
      Feedback.success();
      subtotalItems.push({ id: res.sale.id, price: res.sale.price, label: `${res.product.name} ${res.variant.name}` });
      renderSubtotal();
      const stockLabel = res.product.type === 'random' ? `箱残り ${res.remain}枚` : `在庫残り ${res.remain}`;
      setScanBanner(
        res.warningNegative ? 'warn' : 'ok',
        `✅ ${res.product.name} ／ ${res.variant.name} (${formatYen(res.sale.price)})`,
        `${method === 'manual' ? '手動記録' : 'タップ販売'} ｜ ${stockLabel} ｜ 担当: ${currentStaffName}`
      );
      showToast(`${res.product.name} / ${res.variant.name} を販売記録しました`, 'success');
    } else {
      Feedback.error();
      showToast(res.message || '販売記録に失敗しました', 'error');
    }
  }

  async function undoSale(saleId) {
    const res = await store.cancelSale(saleId, currentStaffName);
    if (res.ok) {
      subtotalItems = subtotalItems.filter(it => it.id !== saleId);
      renderSubtotal();
      showToast(`「${res.sale.productName} / ${res.sale.variantName}」を取り消し、在庫に戻しました`, 'info');
    } else {
      showToast(res.message || '取り消しできませんでした', 'error');
    }
  }

  // --- Render POS Tab ---
  function renderPosTab() {
    // 通常グッズボタン
    const tapWrap = document.getElementById('tapGoodsContainer');
    if (tapWrap) {
      const normalProducts = store.getProducts(false).filter(p => p.type === 'normal');
      if (normalProducts.length === 0) {
        tapWrap.innerHTML = `<div class="text-small" style="padding:var(--space-sm) 0">
          パーカーやTシャツなどの通常グッズを「商品・QR印刷」タブから追加すると、ここにワンタップ販売ボタンが並びます。
        </div>`;
      } else {
        tapWrap.innerHTML = normalProducts.map(prod => {
          const vars = store.getVariants(prod);
          const btns = vars.map(v => {
            const price = store.getVariantPrice(prod, v);
            const stock = Number(v.stock) || 0;
            const cls = stock <= 0 ? 'soldout' : (stock <= (prod.lowStockThreshold || 2) ? 'low' : '');
            return `<button class="tap-item-btn ${cls}" onclick="MerchApp.tapSell('${escHtml(prod.id)}','${escHtml(v.id)}','tap')">
              <span class="tap-item-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span></span>
              <span class="tap-item-meta"><span>${formatYen(price)}</span><span>残 ${stock}</span></span>
            </button>`;
          }).join('');
          return `<div class="tap-product-block">
            <div class="tap-product-header">
              <span>${escHtml(prod.name)}</span>
              <span class="text-small">${formatYen(prod.price)}〜</span>
            </div>
            <div class="tap-grid">${btns}</div>
          </div>`;
        }).join('');
      }
    }

    // 直近履歴（現在の開催回・最新8件）
    const recentWrap = document.getElementById('recentSalesList');
    if (recentWrap) {
      const list = store.getSales({ sessionId: currentSessionId, includeCancelled: true }).slice(0, 8);
      if (list.length === 0) {
        recentWrap.innerHTML = `<div class="text-small">まだこの開催回の販売履歴はありません</div>`;
      } else {
        recentWrap.innerHTML = list.map(s => `
          <div class="recent-row ${s.cancelled ? 'cancelled' : ''}">
            <div style="min-width:0;flex:1">
              <div style="font-weight:700" class="truncate">
                <span class="color-dot" style="background:${escHtml(s.variantColor || '#7cb9cc')}"></span>
                ${escHtml(s.productName)} / ${escHtml(s.variantName)}
              </div>
              <div class="text-small" style="font-size:0.75rem">
                ${formatTimeShort(s.timestamp)} ｜ ${escHtml(s.staffName)} ｜ ${formatYen(s.price)} ${s.qrCode ? `(${escHtml(s.qrCode)})` : ''}
              </div>
            </div>
            ${s.cancelled
              ? `<span class="badge badge-red">取消済</span>`
              : `<button class="btn btn-ghost btn-sm" style="color:var(--accent-red);padding:0.25rem 0.55rem" onclick="MerchApp.undoSale('${escHtml(s.id)}')">取消</button>`
            }
          </div>
        `).join('');
      }
    }
  }

  // --- Render Stock Tab ---
  function renderStockTab() {
    const products = store.getProducts(false);
    const filterEl = document.getElementById('stockProductFilter');
    const prevVal = filterEl ? filterEl.value : 'all';

    if (filterEl) {
      filterEl.innerHTML = `<option value="all">すべての商品 (${products.length})</option>` +
        products.map(p => `<option value="${escHtml(p.id)}" ${p.id === prevVal ? 'selected' : ''}>${p.type === 'random' ? '🎲 ' : '👕 '}${escHtml(p.name)}</option>`).join('');
    }
    const targetList = (filterEl && filterEl.value && filterEl.value !== 'all')
      ? products.filter(p => p.id === filterEl.value)
      : products;

    const wrap = document.getElementById('stockContainer');
    if (!wrap) return;

    if (products.length === 0) {
      wrap.innerHTML = `<div class="glass-card empty-state">
        <div class="empty-icon">📦</div>
        <p>まだ商品が登録されていません。「商品・QR印刷」タブからランダムステッカーやグッズを追加してください。</p>
        <button class="btn btn-primary" onclick="MerchApp.switchTab('setup')">商品を作成する</button>
      </div>`;
      return;
    }

    wrap.innerHTML = targetList.map(prod => {
      const vars = store.getVariants(prod);
      const lowTh = prod.lowStockThreshold ?? 2;

      if (prod.type === 'random') {
        const sumTotal = vars.reduce((a, v) => a + (v.totalStock || 0), 0);
        const sumBox = vars.reduce((a, v) => a + (v.boxStock || 0), 0);
        const sumReserve = vars.reduce((a, v) => a + (v.reserveStock || 0), 0);
        const sumSold = vars.reduce((a, v) => a + (v.soldCount || 0), 0);
        const zeroCount = vars.filter(v => (v.boxStock || 0) <= 0).length;

        const cards = vars.map(v => {
          const box = Number(v.boxStock) || 0;
          const res = Number(v.reserveStock) || 0;
          const sold = Number(v.soldCount) || 0;
          let cardCls = '';
          let boxCls = 'box-ok';
          let badge = '';
          if (box < 0) {
            cardCls = 'status-neg'; boxCls = 'box-neg';
            badge = `<span class="badge badge-yellow">投入漏れ?</span>`;
          } else if (box === 0) {
            cardCls = 'status-zero'; boxCls = 'box-zero';
            badge = `<span class="badge badge-red">箱 0枚</span>`;
          } else if (box <= lowTh) {
            cardCls = 'status-low'; boxCls = 'box-low';
            badge = `<span class="badge badge-yellow">残りわずか</span>`;
          }
          return `<div class="variant-stock-card ${cardCls}" style="border-left-color:${escHtml(v.color || '#7cb9cc')}">
            <div class="vsc-head">
              <div class="vsc-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span></div>
              ${badge}
            </div>
            <div class="vsc-nums">
              <div class="vsc-num-box ${boxCls}"><div class="k">箱の中</div><div class="n">${box}</div></div>
              <div class="vsc-num-box"><div class="k">手元(控え)</div><div class="n">${res}</div></div>
              <div class="vsc-num-box"><div class="k">販売済</div><div class="n">${sold}</div></div>
            </div>
            <div class="vsc-actions">
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',1)" ${res <= 0 ? 'disabled' : ''}>+1 投入</button>
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',5)" ${res <= 0 ? 'disabled' : ''}>+5 投入</button>
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',-1)" ${box <= 0 ? 'disabled' : ''}>-1 回収</button>
            </div>
          </div>`;
        }).join('');

        return `<div class="glass-card mb-lg" style="padding:var(--space-lg)">
          <div class="flex flex-wrap items-center justify-between gap-sm mb-md">
            <div>
              <h3 style="font-size:1.1rem">🎲 ${escHtml(prod.name)} <span class="badge badge-blue">${formatYen(prod.price)}</span></h3>
              <div class="text-small">${vars.length}種類 ／ 箱0枚の種類: <strong style="color:${zeroCount > 0 ? 'var(--accent-red)' : 'var(--accent-green)'}">${zeroCount}種</strong></div>
            </div>
          </div>
          <div class="stock-summary-strip">
            <div class="mini-stat"><div class="lbl">箱の中 合計</div><div class="val" style="color:var(--accent-blue)">${sumBox}</div></div>
            <div class="mini-stat"><div class="lbl">手元(控え) 合計</div><div class="val">${sumReserve}</div></div>
            <div class="mini-stat"><div class="lbl">販売済 合計</div><div class="val" style="color:var(--accent-green)">${sumSold}</div></div>
            <div class="mini-stat"><div class="lbl">発注総数</div><div class="val">${sumTotal}</div></div>
          </div>
          <div class="bulk-bar">
            <span style="font-size:0.84rem;font-weight:700">📦 箱へ一括投入:</span>
            <span style="font-size:0.82rem">各種類</span>
            <input type="number" class="form-input" id="bulkQty_${escHtml(prod.id)}" value="10" min="1">
            <span style="font-size:0.82rem">枚</span>
            <button class="btn btn-primary btn-sm" onclick="MerchApp.bulkInject('${escHtml(prod.id)}', false)">全種を一括投入</button>
            <button class="btn btn-secondary btn-sm" onclick="MerchApp.bulkInject('${escHtml(prod.id)}', true)">箱0枚の種類だけ補充</button>
          </div>
          <div class="variant-stock-grid">${cards}</div>
        </div>`;
      } else {
        // 通常グッズ
        const sumStock = vars.reduce((a, v) => a + (v.stock || 0), 0);
        const sumSold = vars.reduce((a, v) => a + (v.soldCount || 0), 0);
        const sumTotal = vars.reduce((a, v) => a + (v.totalStock || 0), 0);
        const cards = vars.map(v => {
          const st = Number(v.stock) || 0;
          const sold = Number(v.soldCount) || 0;
          const price = store.getVariantPrice(prod, v);
          const cardCls = st < 0 ? 'status-neg' : (st === 0 ? 'status-zero' : (st <= lowTh ? 'status-low' : ''));
          const numCls = st < 0 ? 'box-neg' : (st === 0 ? 'box-zero' : (st <= lowTh ? 'box-low' : 'box-ok'));
          return `<div class="variant-stock-card ${cardCls}" style="border-left-color:${escHtml(v.color || '#7cb9cc')}">
            <div class="vsc-head">
              <div class="vsc-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span>${escHtml(v.name)}</div>
              <span class="text-small">${formatYen(price)}</span>
            </div>
            <div class="vsc-nums" style="grid-template-columns:repeat(2,1fr)">
              <div class="vsc-num-box ${numCls}"><div class="k">現在在庫</div><div class="n">${st}</div></div>
              <div class="vsc-num-box"><div class="k">販売済</div><div class="n">${sold}</div></div>
            </div>
            <div class="vsc-actions">
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',1)">+1 追加</button>
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',5)">+5 追加</button>
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',-1)">-1 減少</button>
            </div>
          </div>`;
        }).join('');

        return `<div class="glass-card mb-lg" style="padding:var(--space-lg)">
          <div class="flex flex-wrap items-center justify-between gap-sm mb-md">
            <div>
              <h3 style="font-size:1.1rem">👕 ${escHtml(prod.name)} <span class="badge badge-green">${formatYen(prod.price)}</span></h3>
              <div class="text-small">現在在庫 ${sumStock} ／ 販売済 ${sumSold} ／ 初期総数 ${sumTotal}</div>
            </div>
          </div>
          <div class="variant-stock-grid">${cards}</div>
        </div>`;
      }
    }).join('');

    // 操作ログ
    const logsWrap = document.getElementById('stockLogsContainer');
    if (logsWrap) {
      const logs = store.getStockLogs(50);
      if (logs.length === 0) {
        logsWrap.innerHTML = `<div class="text-small">まだ在庫操作の履歴はありません</div>`;
      } else {
        const actLabel = { inject: '箱へ投入', return: '控えへ回収', adjust: '在庫調整' };
        logsWrap.innerHTML = `<table class="data-table">
          <thead><tr><th>日時</th><th>商品 / 種類</th><th>操作</th><th>枚数</th><th>担当</th></tr></thead>
          <tbody>${logs.map(l => `<tr>
            <td style="white-space:nowrap">${formatDateTime(l.timestamp)}</td>
            <td>${escHtml(l.productName)} / ${escHtml(l.variantName)}</td>
            <td>${actLabel[l.action] || l.action} ${l.note ? `<span class="text-small">(${escHtml(l.note)})</span>` : ''}</td>
            <td style="font-weight:700;font-family:var(--font-mono)">${l.qty > 0 ? '+' + l.qty : l.qty}</td>
            <td>${escHtml(l.staffName)}</td>
          </tr>`).join('')}</tbody>
        </table>`;
      }
    }
  }

  async function moveVariantBox(prodId, varId, qty) {
    const r = await store.moveToBox(prodId, varId, qty, currentStaffName, qty > 0 ? '個別補充' : '個別回収');
    if (r.moved === 0) {
      showToast(qty > 0 ? '手元（控え）の在庫が0枚です' : '箱の中の在庫が0枚です', 'error');
    } else {
      showToast(r.moved > 0 ? `箱へ +${r.moved}枚 投入しました` : `控えへ ${Math.abs(r.moved)}枚 回収しました`, 'success');
    }
  }

  async function bulkInject(prodId, onlyZeroBox) {
    const input = document.getElementById('bulkQty_' + prodId);
    const qty = parseInt(input ? input.value : '10', 10);
    if (!qty || qty <= 0) {
      showToast('1以上の枚数を入力してください', 'error');
      return;
    }
    const r = await store.bulkMoveToBox(prodId, qty, currentStaffName, onlyZeroBox);
    if (r.totalMoved === 0) {
      showToast(onlyZeroBox ? '補充できる「箱0枚」の種類がありませんでした' : '手元（控え）の在庫が不足しています', 'info');
    } else {
      const note = r.partialTypes > 0 ? `（${r.partialTypes}種は控え残数まで投入）` : '';
      showToast(`${r.movedTypes}種類に合計 ${r.totalMoved}枚 を箱へ投入しました${note}`, 'success');
    }
  }

  async function adjustNormal(prodId, varId, delta) {
    await store.adjustNormalStock(prodId, varId, delta, currentStaffName);
    showToast(`在庫を ${delta > 0 ? '+' + delta : delta} 調整しました`, 'success');
  }

  // --- Render Sales Tab ---
  function renderSalesTab() {
    const sessions = store.getSessions();
    const products = store.getProducts(true);
    const allSales = Object.values(store.getState().sales || {});
    const staffNames = Array.from(new Set([
      ...(store.getState().settings.staffPresets || []),
      ...allSales.map(s => s.staffName).filter(Boolean)
    ]));

    const fSess = document.getElementById('salesFilterSession');
    const fStaff = document.getElementById('salesFilterStaff');
    const fProd = document.getElementById('salesFilterProduct');
    const showCanc = document.getElementById('salesShowCancelled');

    const prevSess = fSess ? (fSess.value || currentSessionId || 'all') : 'all';
    const prevStaff = fStaff ? (fStaff.value || 'all') : 'all';
    const prevProd = fProd ? (fProd.value || 'all') : 'all';

    if (fSess) {
      fSess.innerHTML = `<option value="all" ${prevSess === 'all' ? 'selected' : ''}>全期間（累計）</option>` +
        sessions.map(s => `<option value="${escHtml(s.id)}" ${s.id === prevSess ? 'selected' : ''}>${escHtml(s.name)}</option>`).join('');
    }
    if (fStaff) {
      fStaff.innerHTML = `<option value="all">全レジ・スタッフ</option>` +
        staffNames.map(n => `<option value="${escHtml(n)}" ${n === prevStaff ? 'selected' : ''}>${escHtml(n)}</option>`).join('');
    }
    if (fProd) {
      fProd.innerHTML = `<option value="all">すべての商品</option>` +
        products.map(p => `<option value="${escHtml(p.id)}" ${p.id === prevProd ? 'selected' : ''}>${escHtml(p.name)}</option>`).join('');
    }

    const filter = {
      sessionId: fSess ? fSess.value : 'all',
      staffName: fStaff ? fStaff.value : 'all',
      productId: fProd ? fProd.value : 'all',
      includeCancelled: Boolean(showCanc && showCanc.checked)
    };

    const validSales = store.getSales({ ...filter, includeCancelled: false });
    const displaySales = store.getSales(filter);
    const cancelledCount = store.getSales({ ...filter, includeCancelled: true }).length - validSales.length;

    const totalRev = validSales.reduce((a, s) => a + (Number(s.price) || 0), 0);
    const totalQty = validSales.length;
    const qrQty = validSales.filter(s => s.method === 'qr').length;

    // KPI
    const kpi = document.getElementById('salesKpiGrid');
    if (kpi) {
      kpi.innerHTML = `
        <div class="kpi-card"><div class="k">売上合計</div><div class="v" style="color:var(--accent-green)">${formatYen(totalRev)}</div></div>
        <div class="kpi-card"><div class="k">販売点数</div><div class="v">${totalQty}点</div></div>
        <div class="kpi-card"><div class="k">QRスキャン販売</div><div class="v">${qrQty}点</div></div>
        <div class="kpi-card"><div class="k">取り消し件数</div><div class="v" style="color:var(--text-muted)">${cancelledCount}件</div></div>
      `;
    }

    // スタッフ／レジ別集計
    const byStaff = {};
    validSales.forEach(s => {
      const k = s.staffName || '不明';
      if (!byStaff[k]) byStaff[k] = { staff: k, count: 0, amount: 0 };
      byStaff[k].count++;
      byStaff[k].amount += Number(s.price) || 0;
    });
    const staffRows = Object.values(byStaff).sort((a, b) => b.amount - a.amount);
    const staffWrap = document.getElementById('salesByStaffContainer');
    if (staffWrap) {
      if (staffRows.length === 0) {
        staffWrap.innerHTML = `<div class="text-small">売上データがありません</div>`;
      } else {
        staffWrap.innerHTML = `<table class="data-table">
          <thead><tr><th>レジ・スタッフ</th><th style="text-align:right">点数</th><th style="text-align:right">売上合計（現金目安）</th></tr></thead>
          <tbody>
            ${staffRows.map(r => `<tr>
              <td style="font-weight:700">${escHtml(r.staff)}</td>
              <td style="text-align:right;font-family:var(--font-mono)">${r.count}点</td>
              <td style="text-align:right;font-family:var(--font-mono);font-weight:700">${formatYen(r.amount)}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
      }
    }

    // 商品・種類別ランキング
    const byVar = {};
    validSales.forEach(s => {
      const k = `${s.productId}::${s.variantId}`;
      if (!byVar[k]) byVar[k] = { label: `${s.productName} / ${s.variantName}`, color: s.variantColor || '#7cb9cc', count: 0, amount: 0 };
      byVar[k].count++;
      byVar[k].amount += Number(s.price) || 0;
    });
    const varRows = Object.values(byVar).sort((a, b) => b.count - a.count);
    const maxCnt = varRows.length ? varRows[0].count : 1;
    const varWrap = document.getElementById('salesByVariantContainer');
    if (varWrap) {
      if (varRows.length === 0) {
        varWrap.innerHTML = `<div class="text-small">売上データがありません</div>`;
      } else {
        varWrap.innerHTML = varRows.slice(0, 25).map(r => `
          <div style="margin-bottom:8px">
            <div class="flex justify-between" style="font-size:0.84rem">
              <span class="truncate"><span class="color-dot" style="background:${escHtml(r.color)}"></span> ${escHtml(r.label)}</span>
              <span style="font-family:var(--font-mono);white-space:nowrap;margin-left:8px"><strong>${r.count}点</strong> (${formatYen(r.amount)})</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.round((r.count / maxCnt) * 100)}%;background:${escHtml(r.color)}"></div></div>
          </div>
        `).join('');
      }
    }

    // 履歴テーブル
    const histWrap = document.getElementById('salesHistoryContainer');
    const cntEl = document.getElementById('salesHistoryCount');
    if (cntEl) cntEl.textContent = `${displaySales.length}件表示`;
    if (histWrap) {
      if (displaySales.length === 0) {
        histWrap.innerHTML = `<div class="text-small">該当する販売履歴はありません</div>`;
      } else {
        const sessMap = store.getState().sessions || {};
        histWrap.innerHTML = `<table class="data-table">
          <thead><tr><th>日時</th><th>開催回</th><th>商品 / 種類</th><th>方法</th><th>レジ</th><th style="text-align:right">金額</th><th>操作</th></tr></thead>
          <tbody>${displaySales.slice(0, 200).map(s => `
            <tr style="${s.cancelled ? 'opacity:0.5;text-decoration:line-through' : ''}">
              <td style="white-space:nowrap">${formatDateTime(s.timestamp)}</td>
              <td>${escHtml((sessMap[s.sessionId] && sessMap[s.sessionId].name) || '-')}</td>
              <td><span class="color-dot" style="background:${escHtml(s.variantColor || '#7cb9cc')}"></span> ${escHtml(s.productName)} / ${escHtml(s.variantName)}</td>
              <td>${s.method === 'qr' ? `QR (${escHtml(s.qrCode || '')})` : (s.method === 'tap' ? 'タップ' : '手動')}</td>
              <td>${escHtml(s.staffName)}</td>
              <td style="text-align:right;font-family:var(--font-mono)">${formatYen(s.price)}</td>
              <td>${s.cancelled
                ? `<span class="badge badge-red">取消済</span>`
                : `<button class="btn btn-ghost btn-sm" style="color:var(--accent-red);padding:0.2rem 0.5rem" onclick="MerchApp.undoSale('${escHtml(s.id)}')">取消</button>`
              }</td>
            </tr>
          `).join('')}</tbody>
        </table>`;
      }
    }
  }

  function exportSalesCsv() {
    const fSess = document.getElementById('salesFilterSession');
    const fStaff = document.getElementById('salesFilterStaff');
    const fProd = document.getElementById('salesFilterProduct');
    const count = store.exportSalesCsv({
      sessionId: fSess ? fSess.value : 'all',
      staffName: fStaff ? fStaff.value : 'all',
      productId: fProd ? fProd.value : 'all'
    });
    showToast(`${count}件の売上CSVをダウンロードしました`, 'success');
  }

  // --- Setup Tab (商品編集 & QRテンプレート印刷) ---
  function isEditingSetupInput() {
    const active = document.activeElement;
    const setupList = document.getElementById('setupProductsList');
    return Boolean(active && setupList && setupList.contains(active) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName));
  }

  function renderSetupTab(force = false) {
    if (force || !isEditingSetupInput()) {
      renderSetupProductsList();
    }
    renderQrSection();
  }

  function renderSetupProductsList() {
    const wrap = document.getElementById('setupProductsList');
    if (!wrap) return;
    const products = store.getProducts(true);
    if (products.length === 0) {
      wrap.innerHTML = `<div class="empty-state" style="padding:var(--space-xl)">
        <p>商品がまだありません。右上の「✨ ステッカー15種×100枚を作成」または「＋ 新しいグッズを追加」から始めてください。</p>
      </div>`;
      return;
    }

    wrap.innerHTML = products.map(prod => {
      const vars = store.getVariants(prod);
      const qrCounts = store.getQrCountsByVariant(prod.id);
      const rows = vars.map(v => {
        const qc = qrCounts[v.id] || { total: 0, available: 0, sold: 0 };
        return `<tr>
          <td><input type="color" value="${escHtml(v.color || '#7cb9cc')}" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{color:this.value})"></td>
          <td><input type="text" class="form-input" value="${escHtml(v.name)}" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{name:this.value})"></td>
          <td style="width:95px"><input type="number" class="form-input" value="${v.totalStock}" min="0" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{totalStock:this.value})"></td>
          <td style="width:100px"><input type="number" class="form-input" value="${v.priceOverride != null ? v.priceOverride : ''}" placeholder="${prod.price}" min="0" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{priceOverride:this.value})"></td>
          <td style="white-space:nowrap;font-size:0.78rem;color:var(--text-secondary)">
            ${prod.type === 'random' ? `箱${v.boxStock} / 控${v.reserveStock} / 売${v.soldCount}` : `残${v.stock} / 売${v.soldCount}`}
            ${qc.total > 0 ? `<br>QR:${qc.available}有効/${qc.sold}済` : ''}
          </td>
          <td><button class="btn btn-ghost btn-sm" style="color:var(--accent-red)" onclick="MerchApp.removeVariant('${escHtml(prod.id)}','${escHtml(v.id)}')" title="削除">✕</button></td>
        </tr>`;
      }).join('');

      return `<details class="mb-md" style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:var(--space-md);background:var(--bg-primary);${prod.archived ? 'opacity:0.65' : ''}" ${!prod.archived ? 'open' : ''}>
        <summary style="cursor:pointer;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;list-style:none">
          <div style="font-weight:700">
            ${prod.type === 'random' ? '🎲' : '👕'} ${escHtml(prod.name)}
            <span class="badge ${prod.type === 'random' ? 'badge-blue' : 'badge-green'}">${prod.type === 'random' ? 'ランダム/箱あり' : '通常グッズ'}</span>
            ${prod.archived ? `<span class="badge badge-red">アーカイブ中</span>` : ''}
            <span class="text-small" style="margin-left:6px">${formatYen(prod.price)} ／ ${vars.length}種類</span>
          </div>
        </summary>
        <div class="mt-md">
          <div class="form-row mb-md">
            <div>
              <label class="form-label" style="margin-bottom:3px;font-size:0.78rem">商品名</label>
              <input type="text" class="form-input" value="${escHtml(prod.name)}" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{name:this.value})">
            </div>
            <div>
              <label class="form-label" style="margin-bottom:3px;font-size:0.78rem">基本単価（円）</label>
              <input type="number" class="form-input" value="${prod.price}" min="0" step="50" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{price:this.value})">
            </div>
            <div>
              <label class="form-label" style="margin-bottom:3px;font-size:0.78rem">残りわずか警告（枚以下）</label>
              <input type="number" class="form-input" value="${prod.lowStockThreshold ?? 2}" min="0" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{lowStockThreshold:this.value})">
            </div>
          </div>

          <div class="table-scroll">
            <table class="variant-edit-table">
              <thead><tr><th>色</th><th>種類・サイズ名</th><th>総数</th><th>個別単価</th><th>現在状況</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>

          <div class="flex flex-wrap justify-between gap-sm mt-sm">
            <button class="btn btn-secondary btn-sm" onclick="MerchApp.addQuickVariant('${escHtml(prod.id)}')">＋ 種類・サイズを追加</button>
            <div class="flex gap-xs">
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.toggleArchiveProduct('${escHtml(prod.id)}', ${!prod.archived})">${prod.archived ? 'アーカイブ解除' : '非表示（アーカイブ）'}</button>
              <button class="btn btn-danger btn-sm" onclick="MerchApp.removeProduct('${escHtml(prod.id)}')">商品を削除</button>
            </div>
          </div>
        </div>
      </details>`;
    }).join('');
  }

  async function quickCreateSticker15() {
    const p = await store.createStickerPreset(300, 15, 100);
    showToast(`「${p.name}」（15種×100枚）を作成しました！`, 'success');
    renderSetupTab(true);
  }

  function openProductModal() {
    document.getElementById('newProdName').value = '';
    document.getElementById('newProdType').value = 'random';
    document.getElementById('newProdPrice').value = '300';
    onNewProdTypeChange();
    openModal('productModal');
  }

  function onNewProdTypeChange() {
    const type = document.getElementById('newProdType').value;
    document.getElementById('newProdRandomOpts').style.display = type === 'random' ? 'block' : 'none';
    document.getElementById('newProdNormalOpts').style.display = type === 'normal' ? 'block' : 'none';
    document.getElementById('newProdPrice').value = type === 'random' ? '300' : '3000';
  }

  async function submitNewProduct() {
    const name = document.getElementById('newProdName').value.trim();
    if (!name) { showToast('商品名を入力してください', 'error'); return; }
    const type = document.getElementById('newProdType').value;
    const price = parseInt(document.getElementById('newProdPrice').value, 10) || 0;

    let variants = [];
    if (type === 'random') {
      const cnt = Math.max(1, Math.min(100, parseInt(document.getElementById('newProdVarCount').value, 10) || 1));
      const each = Math.max(0, parseInt(document.getElementById('newProdEachStock').value, 10) || 0);
      for (let i = 0; i < cnt; i++) {
        variants.push({ name: `デザイン ${String(i + 1).padStart(2, '0')}`, totalStock: each });
      }
    } else {
      const raw = document.getElementById('newProdNormalVars').value.trim() || '標準';
      const names = raw.split(/[,、\n]/).map(s => s.trim()).filter(Boolean);
      const each = Math.max(0, parseInt(document.getElementById('newProdNormalStock').value, 10) || 0);
      variants = (names.length ? names : ['標準']).map(n => ({ name: n, totalStock: each }));
    }

    await store.createProduct({ name, type, price, variants });
    closeModal('productModal');
    showToast(`商品「${name}」を追加しました`, 'success');
    renderSetupTab(true);
  }

  async function editProductMeta(prodId, patch) {
    await store.updateProductMeta(prodId, patch);
    showToast('商品設定を保存しました', 'success');
  }

  async function editVariant(prodId, varId, patch) {
    await store.updateVariant(prodId, varId, patch);
    showToast('種類を更新しました', 'success');
  }

  async function addQuickVariant(prodId) {
    const prod = store.getState().products[prodId];
    if (!prod) return;
    const nextNum = store.getVariants(prod).length + 1;
    await store.addVariant(prodId, {
      name: prod.type === 'random' ? `デザイン ${String(nextNum).padStart(2, '0')}` : `種類 ${nextNum}`,
      totalStock: prod.type === 'random' ? 100 : 10
    });
    showToast('種類を追加しました', 'success');
    renderSetupTab(true);
  }

  async function removeVariant(prodId, varId) {
    try {
      await store.deleteVariant(prodId, varId);
      showToast('種類を削除しました', 'info');
      renderSetupTab(true);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function toggleArchiveProduct(prodId, archive) {
    await store.updateProductMeta(prodId, { archived: archive });
    showToast(archive ? 'アーカイブしました' : 'アーカイブを解除しました', 'info');
    renderSetupTab(true);
  }

  async function removeProduct(prodId) {
    if (!confirm('この商品と紐づくQRデータを完全に削除しますか？')) return;
    try {
      await store.deleteProduct(prodId);
      showToast('商品を削除しました', 'info');
      renderSetupTab(true);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  // --- QR Print Section ---
  function renderQrSection() {
    const products = store.getProducts(false);
    const prodSel = document.getElementById('qrProductSelect');
    if (prodSel) {
      const prev = prodSel.value;
      prodSel.innerHTML = products.length
        ? products.map(p => `<option value="${escHtml(p.id)}" ${p.id === prev ? 'selected' : ''}>${p.type === 'random' ? '🎲 ' : '👕 '}${escHtml(p.name)}（${p.type === 'random' ? '個別ユニークQR' : '固定QR'}）</option>`).join('')
        : `<option value="">（先に商品を追加してください）</option>`;
    }

    renderQrCountSelector();
    renderQrTemplateGrids();
    renderQrPreview();
    renderQrBatchesList();
  }

  function onQrProductChange() {
    qrBatchCounts = {};
    renderQrCountSelector();
    renderQrPreview();
    renderQrBatchesList();
  }

  function renderQrCountSelector() {
    const wrap = document.getElementById('qrCountSelectorWrap');
    const prodSel = document.getElementById('qrProductSelect');
    if (!wrap || !prodSel) return;
    const prod = store.getState().products[prodSel.value];
    const normalOptWrap = document.getElementById('qrOptNormalLabelWrap');
    if (normalOptWrap) {
      normalOptWrap.style.display = (prod && prod.type === 'normal') ? 'flex' : 'none';
    }
    if (!prod) {
      wrap.innerHTML = '';
      return;
    }
    const vars = store.getVariants(prod);
    const qrCounts = store.getQrCountsByVariant(prod.id);
    const defaultQty = prod.type === 'random' ? 20 : 1;

    vars.forEach(v => {
      if (qrBatchCounts[v.id] === undefined) qrBatchCounts[v.id] = defaultQty;
    });

    const totalSelected = vars.reduce((a, v) => a + (parseInt(qrBatchCounts[v.id], 10) || 0), 0);

    wrap.innerHTML = `
      <div class="bulk-bar" style="margin-bottom:8px">
        <span style="font-size:0.84rem;font-weight:700">発行枚数（合計 ${totalSelected}枚）:</span>
        <input type="number" class="form-input" id="qrBulkAllCount" value="${defaultQty}" min="0" max="500">
        <button class="btn btn-secondary btn-sm" onclick="MerchApp.setAllQrCounts()">全種類に一括セット</button>
        ${prod.type === 'random' ? `<button class="btn btn-ghost btn-sm" onclick="MerchApp.setRemainingQrCounts()">未発行分を自動セット</button>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));gap:6px">
        ${vars.map(v => {
          const issued = (qrCounts[v.id] && (qrCounts[v.id].available + qrCounts[v.id].sold)) || 0;
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);background:var(--bg-primary)">
            <div style="min-width:0;font-size:0.8rem">
              <div class="truncate" style="font-weight:600"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span> ${escHtml(v.name)}</div>
              <div style="font-size:0.7rem;color:var(--text-muted)">発行済 ${issued} / 総数 ${v.totalStock}</div>
            </div>
            <input type="number" class="form-input" style="width:62px;padding:0.28rem 0.4rem;text-align:center;font-size:0.84rem" min="0" max="500"
              value="${qrBatchCounts[v.id] ?? 0}" onchange="MerchApp.setSingleQrCount('${escHtml(v.id)}', this.value)">
          </div>`;
        }).join('')}
      </div>
    `;
  }

  function setSingleQrCount(varId, val) {
    qrBatchCounts[varId] = Math.max(0, parseInt(val, 10) || 0);
    renderQrCountSelector();
  }

  function setAllQrCounts() {
    const prodId = document.getElementById('qrProductSelect').value;
    const prod = store.getState().products[prodId];
    if (!prod) return;
    const val = Math.max(0, parseInt(document.getElementById('qrBulkAllCount').value, 10) || 0);
    store.getVariants(prod).forEach(v => { qrBatchCounts[v.id] = val; });
    renderQrCountSelector();
  }

  function setRemainingQrCounts() {
    const prodId = document.getElementById('qrProductSelect').value;
    const prod = store.getState().products[prodId];
    if (!prod) return;
    const qrCounts = store.getQrCountsByVariant(prod.id);
    store.getVariants(prod).forEach(v => {
      const issued = (qrCounts[v.id] && (qrCounts[v.id].available + qrCounts[v.id].sold)) || 0;
      qrBatchCounts[v.id] = Math.max(0, (v.totalStock || 0) - issued);
    });
    renderQrCountSelector();
  }

  function renderQrTemplateGrids() {
    const paperGrid = document.getElementById('qrPaperTemplateGrid');
    if (paperGrid) {
      const allTpls = store.getAllQrTemplates();
      paperGrid.innerHTML = allTpls.map(t => `
        <button type="button" class="qr-tpl-card ${t.id === selectedPaperTplId ? 'selected' : ''}" onclick="MerchApp.selectPaperTemplate('${escHtml(t.id)}')">
          <div class="flex justify-between items-center">
            <span class="t-name">${escHtml(t.name)}</span>
            ${t.isCustom ? `<span style="color:var(--accent-red);font-size:0.75rem" onclick="event.stopPropagation(); MerchApp.deleteCustomTpl('${escHtml(t.id)}')">削除</span>` : ''}
          </div>
          <div class="t-desc">${escHtml(t.desc || `${t.labelWidth}×${t.labelHeight}mm / ${t.cols}×${t.rows}`)}</div>
        </button>
      `).join('');
    }

    const styleGrid = document.getElementById('qrStyleTemplateGrid');
    if (styleGrid) {
      styleGrid.innerHTML = QR_STYLE_TEMPLATES.map(s => `
        <button type="button" class="qr-tpl-card ${s.id === selectedStyleId ? 'selected' : ''}" onclick="MerchApp.selectStyleTemplate('${escHtml(s.id)}')">
          <div class="t-name">${escHtml(s.name)}</div>
          <div class="t-desc">${escHtml(s.desc)}</div>
        </button>
      `).join('');
    }

    const brandWrap = document.getElementById('qrBrandTextWrap');
    if (brandWrap) brandWrap.style.display = selectedStyleId === 'qr_brand' ? 'block' : 'none';
  }

  function selectPaperTemplate(id) {
    const found = store.getAllQrTemplates().find(t => t.id === id);
    if (!found) return;
    selectedPaperTplId = id;
    activeTplConfig = { ...found };
    applyFineTuneInputsFromConfig();
    renderQrTemplateGrids();
    renderQrPreview();
  }

  function selectStyleTemplate(id) {
    selectedStyleId = id;
    renderQrTemplateGrids();
    renderQrPreview();
  }

  function toggleFineTune() {
    const p = document.getElementById('qrFineTunePanel');
    if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
  }

  function applyFineTuneInputsFromConfig() {
    const c = activeTplConfig;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('ftPageW', c.pageWidth); set('ftPageH', c.pageHeight);
    set('ftCols', c.cols); set('ftRows', c.rows);
    set('ftLabelW', c.labelWidth); set('ftLabelH', c.labelHeight);
    set('ftMarginT', c.marginTop); set('ftMarginL', c.marginLeft);
    set('ftGapX', c.gapX); set('ftGapY', c.gapY);
    set('ftQrSize', c.qrSize); set('ftOffX', c.offsetX || 0); set('ftOffY', c.offsetY || 0);
    const circ = document.getElementById('ftIsCircle');
    if (circ) circ.checked = Boolean(c.isCircle);
  }

  function onFineTuneInput() {
    const num = (id, fallback) => {
      const el = document.getElementById(id);
      const v = el ? parseFloat(el.value) : NaN;
      return isNaN(v) ? fallback : v;
    };
    activeTplConfig = {
      ...activeTplConfig,
      pageWidth: Math.max(10, num('ftPageW', 210)),
      pageHeight: Math.max(10, num('ftPageH', 297)),
      cols: Math.max(1, Math.round(num('ftCols', 5))),
      rows: Math.max(1, Math.round(num('ftRows', 13))),
      labelWidth: Math.max(8, num('ftLabelW', 38.1)),
      labelHeight: Math.max(8, num('ftLabelH', 21.2)),
      marginTop: Math.max(0, num('ftMarginT', 10.7)),
      marginLeft: Math.max(0, num('ftMarginL', 4.75)),
      gapX: Math.max(0, num('ftGapX', 2.54)),
      gapY: Math.max(0, num('ftGapY', 0)),
      qrSize: Math.max(6, num('ftQrSize', 16)),
      offsetX: num('ftOffX', 0),
      offsetY: num('ftOffY', 0),
      isCircle: Boolean(document.getElementById('ftIsCircle') && document.getElementById('ftIsCircle').checked)
    };
    renderQrPreview();
  }

  async function saveCurrentAsCustomTemplate() {
    const nameInput = document.getElementById('customTplName');
    const name = (nameInput && nameInput.value.trim()) || `カスタム (${activeTplConfig.labelWidth}×${activeTplConfig.labelHeight}mm)`;
    const saved = await store.saveCustomQrTemplate({
      ...activeTplConfig,
      id: undefined,
      name,
      category: activeTplConfig.cols === 1 && activeTplConfig.rows === 1 ? 'tepra' : 'a4',
      desc: `${activeTplConfig.labelWidth}×${activeTplConfig.labelHeight}mm / ${activeTplConfig.cols}列×${activeTplConfig.rows}行`
    });
    selectedPaperTplId = saved.id;
    if (nameInput) nameInput.value = '';
    showToast(`マイテンプレート「${name}」を保存しました`, 'success');
    renderQrTemplateGrids();
  }

  async function deleteCustomTpl(id) {
    await store.deleteCustomQrTemplate(id);
    if (selectedPaperTplId === id) selectPaperTemplate('aone_65');
    showToast('カスタムテンプレートを削除しました', 'info');
    renderQrTemplateGrids();
  }

  function buildStickerInnerHtml(code, tpl, styleId, opts = {}) {
    const maxQr = Math.max(6, Math.min(tpl.qrSize, tpl.labelWidth - 2, tpl.labelHeight - 2));
    const isHorizontal = !tpl.isCircle && (tpl.labelWidth >= tpl.labelHeight * 1.25);
    const hasText = styleId !== 'qr_only' || opts.showVariantName;
    const qrMm = hasText && !isHorizontal ? Math.max(6, Math.min(maxQr, tpl.labelHeight - 5.5)) : maxQr;
    const svg = generateQrSvg(code, 'M');
    const qrHtml = `<div style="width:${qrMm}mm;height:${qrMm}mm;flex-shrink:0">${svg}</div>`;

    if (!hasText) return qrHtml;

    const lines = [];
    if (styleId === 'qr_brand' && opts.brandText) {
      lines.push(`<div style="font-weight:800;font-size:${tpl.labelHeight < 15 ? '5pt' : '6.5pt'}">${escHtml(opts.brandText)}</div>`);
    }
    if (opts.showVariantName && opts.variantName) {
      lines.push(`<div style="font-weight:700;font-size:${tpl.labelHeight < 15 ? '4.8pt' : '6pt'}">${escHtml(opts.variantName)}</div>`);
    }
    if (styleId === 'qr_id' || styleId === 'qr_brand') {
      lines.push(`<div style="font-size:${tpl.labelHeight < 15 ? '4.5pt' : '5.5pt'};letter-spacing:0.03em">${escHtml(code)}</div>`);
    }
    return `${qrHtml}<div class="print-label-meta" style="text-align:${isHorizontal ? 'left' : 'center'}">${lines.join('')}</div>`;
  }

  function renderQrPreview() {
    const wrap = document.getElementById('qrSinglePreview');
    if (!wrap) return;
    const prodSel = document.getElementById('qrProductSelect');
    const prod = prodSel ? store.getState().products[prodSel.value] : null;
    const brandText = (document.getElementById('qrBrandText') && document.getElementById('qrBrandText').value) || 'SmileRT';
    const showVarName = Boolean(prod && prod.type === 'normal' && document.getElementById('qrOptShowVariantName') && document.getElementById('qrOptShowVariantName').checked);
    const sampleCode = prod && prod.type === 'normal' ? 'SF7kM4xP' : 'SR7kM4xP';
    const c = activeTplConfig;
    const isHorizontal = !c.isCircle && (c.labelWidth >= c.labelHeight * 1.25);

    const inner = buildStickerInnerHtml(sampleCode, c, selectedStyleId, {
      brandText,
      showVariantName: showVarName,
      variantName: showVarName ? 'サイズ M' : ''
    });

    wrap.innerHTML = `<div class="qr-sample-sticker ${c.isCircle ? 'is-circle' : ''}"
      style="width:${c.labelWidth}mm;height:${c.labelHeight}mm;flex-direction:${isHorizontal ? 'row' : 'column'};gap:${isHorizontal ? '1.8mm' : '0.6mm'}">
      ${inner}
    </div>
    <div class="text-small mt-xs">${c.labelWidth}×${c.labelHeight}mm ／ QR ${c.qrSize}mm角 ／ 1ページ ${c.cols * c.rows}面</div>`;
  }

  function renderPrintSheets(items, prod, isAlignmentTest = false) {
    const c = activeTplConfig;
    const pagePerVar = Boolean(document.getElementById('qrOptPagePerVariant') && document.getElementById('qrOptPagePerVariant').checked);
    const showBorder = isAlignmentTest || Boolean(document.getElementById('qrOptShowBorder') && document.getElementById('qrOptShowBorder').checked);
    const brandText = (document.getElementById('qrBrandText') && document.getElementById('qrBrandText').value) || 'SmileRT';
    // ランダム商品は絶対にシール本体へ種類名を印字しない（ネタバレ完全防止）
    const showVarName = Boolean(!isAlignmentTest && prod && prod.type === 'normal' && document.getElementById('qrOptShowVariantName') && document.getElementById('qrOptShowVariantName').checked);

    const dynStyle = document.getElementById('dynamicPrintPageStyle');
    if (dynStyle) {
      dynStyle.textContent = `@media print { @page { size: ${c.pageWidth}mm ${c.pageHeight}mm; margin: 0 !important; } }`;
    }

    const perPage = Math.max(1, c.cols * c.rows);
    const groups = [];

    if (isAlignmentTest) {
      const testItems = [];
      for (let i = 0; i < perPage; i++) {
        testItems.push({ code: (i === 0 || i === perPage - 1) ? 'SRTEST01' : '', variantId: '', isSample: (i === 0 || i === perPage - 1) });
      }
      groups.push({ header: `【位置合わせテスト】 ${c.name} (${c.labelWidth}×${c.labelHeight}mm / 補正X:${c.offsetX}mm Y:${c.offsetY}mm)`, items: testItems });
    } else if (pagePerVar && prod) {
      const byVar = new Map();
      items.forEach(it => {
        if (!byVar.has(it.variantId)) byVar.set(it.variantId, []);
        byVar.get(it.variantId).push(it);
      });
      byVar.forEach((arr, vid) => {
        const v = prod.variants && prod.variants[vid];
        groups.push({ header: `【貼付ガイド】 ${prod.name} ／ ${v ? v.name : vid}（計${arr.length}枚）`, items: arr });
      });
    } else {
      groups.push({ header: prod ? `${prod.name}（計${items.length}枚）` : '', items });
    }

    const isHorizontal = !c.isCircle && (c.labelWidth >= c.labelHeight * 1.25);
    const sheetHtmlList = [];

    for (const grp of groups) {
      const pageCount = Math.ceil(grp.items.length / perPage);
      for (let p = 0; p < pageCount; p++) {
        const slice = grp.items.slice(p * perPage, (p + 1) * perPage);
        const cellsHtml = slice.map((item, idx) => {
          const col = idx % c.cols;
          const row = Math.floor(idx / c.cols);
          const left = c.marginLeft + (c.offsetX || 0) + col * (c.labelWidth + c.gapX);
          const top = c.marginTop + (c.offsetY || 0) + row * (c.labelHeight + c.gapY);
          const v = prod && prod.variants && prod.variants[item.variantId];
          let content = '';
          if (isAlignmentTest) {
            content = item.isSample
              ? buildStickerInnerHtml(item.code, c, 'qr_id', {})
              : `<span style="font-size:6pt;color:#999">${idx + 1}</span>`;
          } else {
            content = buildStickerInnerHtml(item.code, c, selectedStyleId, {
              brandText,
              showVariantName: showVarName,
              variantName: v ? v.name : ''
            });
          }
          return `<div class="print-label-cell ${showBorder ? 'show-border' : ''} ${c.isCircle ? 'is-circle' : ''}"
            style="left:${left.toFixed(2)}mm;top:${top.toFixed(2)}mm;width:${c.labelWidth}mm;height:${c.labelHeight}mm;flex-direction:${isHorizontal ? 'row' : 'column'};gap:${isHorizontal ? '1.5mm' : '0.5mm'}">
            ${content}
          </div>`;
        }).join('');

        const headerHtml = (c.pageHeight >= 100 && grp.header)
          ? `<div class="print-sheet-header"><span>${escHtml(grp.header)}</span><span>${p + 1} / ${pageCount}</span></div>`
          : '';

        sheetHtmlList.push(`<div class="print-sheet" style="width:${c.pageWidth}mm;height:${c.pageHeight}mm">
          ${headerHtml}
          ${cellsHtml}
        </div>`);
      }
    }

    const printArea = document.getElementById('printArea');
    if (printArea) printArea.innerHTML = sheetHtmlList.join('');
    return sheetHtmlList.length;
  }

  async function generateAndPrint() {
    const prodId = document.getElementById('qrProductSelect').value;
    const prod = store.getState().products[prodId];
    if (!prod) { showToast('対象商品を選択してください', 'error'); return; }
    const note = (document.getElementById('qrBatchNote') && document.getElementById('qrBatchNote').value.trim()) || '';
    try {
      const batch = await store.generateQrBatch({
        productId: prod.id,
        countsByVariant: qrBatchCounts,
        kind: prod.type === 'random' ? 'unique' : 'fixed',
        note
      });
      const pages = renderPrintSheets(batch.codes, prod, false);
      showToast(`${batch.totalCount}枚のQRを発行しました（全${pages}ページ）。印刷ダイアログを開きます`, 'success');
      renderSetupTab(true);
      setTimeout(() => global.print(), 200);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function generateAndTepraCsv() {
    const prodId = document.getElementById('qrProductSelect').value;
    const prod = store.getState().products[prodId];
    if (!prod) { showToast('対象商品を選択してください', 'error'); return; }
    const note = (document.getElementById('qrBatchNote') && document.getElementById('qrBatchNote').value.trim()) || 'テプラCSV';
    try {
      const batch = await store.generateQrBatch({
        productId: prod.id,
        countsByVariant: qrBatchCounts,
        kind: prod.type === 'random' ? 'unique' : 'fixed',
        note
      });
      store.exportTepraCsv(batch.id);
      showToast(`${batch.totalCount}枚のQRを発行し、テプラ流し込み用CSVを出力しました`, 'success');
      renderSetupTab(true);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function printAlignmentTest() {
    renderPrintSheets([], null, true);
    showToast('位置合わせテストシートを印刷します（QRは発行されません）', 'info');
    setTimeout(() => global.print(), 150);
  }

  function reprintBatch(batchId) {
    const batch = store.getState().qrBatches[batchId];
    if (!batch) return;
    const prod = store.getState().products[batch.productId];
    const pages = renderPrintSheets(batch.codes || [], prod, false);
    showToast(`バッチを再印刷します（${batch.totalCount}枚 / ${pages}ページ）`, 'info');
    setTimeout(() => global.print(), 200);
  }

  function exportBatchTepra(batchId) {
    try {
      const cnt = store.exportTepraCsv(batchId);
      showToast(`${cnt}件のテプラ用CSVをダウンロードしました`, 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function voidBatch(batchId) {
    if (!confirm('このバッチ内の未販売QRコードをすべて無効化しますか？（販売済みの履歴は残ります）')) return;
    await store.voidBatch(batchId);
    showToast('バッチ内の未販売QRを無効化しました', 'info');
    renderQrBatchesList();
  }

  function renderQrBatchesList() {
    const wrap = document.getElementById('qrBatchesContainer');
    if (!wrap) return;
    const prodSel = document.getElementById('qrProductSelect');
    const batches = store.getBatches(prodSel ? prodSel.value : '');
    if (batches.length === 0) {
      wrap.innerHTML = `<div class="text-small">この商品の発行済みQRバッチはまだありません</div>`;
      return;
    }
    wrap.innerHTML = `<table class="data-table">
      <thead><tr><th>発行日時</th><th>種別</th><th>枚数</th><th>メモ</th><th>操作</th></tr></thead>
      <tbody>${batches.map(b => `
        <tr style="${b.voided ? 'opacity:0.55' : ''}">
          <td style="white-space:nowrap">${formatDateTime(b.createdAt)}</td>
          <td>${b.kind === 'unique' ? '個別QR' : '固定QR'} ${b.voided ? '<span class="badge badge-red">無効</span>' : ''}</td>
          <td style="font-family:var(--font-mono);font-weight:700">${b.totalCount}枚</td>
          <td>${escHtml(b.note || '-')}</td>
          <td style="white-space:nowrap">
            <button class="btn btn-secondary btn-sm" onclick="MerchApp.reprintBatch('${escHtml(b.id)}')">🖨️ 再印刷</button>
            <button class="btn btn-ghost btn-sm" onclick="MerchApp.exportBatchTepra('${escHtml(b.id)}')">📄 CSV</button>
            ${!b.voided && b.kind === 'unique' ? `<button class="btn btn-ghost btn-sm" style="color:var(--accent-red)" onclick="MerchApp.voidBatch('${escHtml(b.id)}')">無効化</button>` : ''}
          </td>
        </tr>
      `).join('')}</tbody>
    </table>`;
  }

  // --- Session & Staff & Manual Sale Modals ---
  function openSessionModal() {
    document.getElementById('newSessionName').value = '';
    document.getElementById('newSessionDate').value = todayStr();
    renderSessionManageList();
    openModal('sessionModal');
  }

  function renderSessionManageList() {
    const wrap = document.getElementById('sessionManageList');
    if (!wrap) return;
    const sessions = store.getSessions();
    wrap.innerHTML = sessions.map(s => `
      <div class="recent-row mb-xs">
        <div><strong>${escHtml(s.name)}</strong> <span class="text-small">(${escHtml(s.date || '')})</span></div>
        <div class="flex gap-xs">
          ${s.id === currentSessionId ? `<span class="badge badge-green">選択中</span>` : `<button class="btn btn-secondary btn-sm" onclick="MerchApp.selectSession('${escHtml(s.id)}'); MerchApp.closeModal('sessionModal')">選択</button>`}
          ${sessions.length > 1 ? `<button class="btn btn-ghost btn-sm" style="color:var(--accent-red)" onclick="MerchApp.deleteSession('${escHtml(s.id)}')">削除</button>` : ''}
        </div>
      </div>
    `).join('');
  }

  async function createNewSession() {
    const name = document.getElementById('newSessionName').value.trim();
    const date = document.getElementById('newSessionDate').value || todayStr();
    if (!name) { showToast('開催回名を入力してください', 'error'); return; }
    const s = await store.createSession(name, date);
    currentSessionId = s.id;
    localStorage.setItem(MERCH_SESSION_KEY, s.id);
    closeModal('sessionModal');
    showToast(`開催回「${s.name}」を作成しました`, 'success');
  }

  async function deleteSession(id) {
    try {
      await store.deleteSession(id);
      if (currentSessionId === id) {
        const rest = store.getSessions();
        currentSessionId = rest[0] ? rest[0].id : '';
        localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
      }
      renderSessionManageList();
      showToast('開催回を削除しました', 'info');
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function openStaffModal() {
    document.getElementById('newStaffName').value = '';
    renderStaffPresetList();
    openModal('staffModal');
  }

  function renderStaffPresetList() {
    const wrap = document.getElementById('staffPresetList');
    if (!wrap) return;
    const list = store.getState().settings.staffPresets || [];
    wrap.innerHTML = list.map(name => `
      <div class="recent-row">
        <span>${escHtml(name)}</span>
        <div class="flex gap-xs">
          <button class="btn btn-secondary btn-sm" data-staff="${escHtml(name)}" onclick="MerchApp.selectStaff(this.dataset.staff); MerchApp.closeModal('staffModal')">使う</button>
          ${list.length > 1 ? `<button class="btn btn-ghost btn-sm" style="color:var(--accent-red)" data-staff="${escHtml(name)}" onclick="MerchApp.removeStaff(this.dataset.staff)">削除</button>` : ''}
        </div>
      </div>
    `).join('');
  }

  async function addNewStaff() {
    const input = document.getElementById('newStaffName');
    const name = input.value.trim();
    if (!name) return;
    await store.addStaffPreset(name);
    currentStaffName = name;
    localStorage.setItem(MERCH_STAFF_KEY, name);
    input.value = '';
    renderStaffPresetList();
    renderTopbar();
    showToast(`レジ／スタッフ「${name}」を追加しました`, 'success');
  }

  async function removeStaff(name) {
    await store.removeStaffPreset(name);
    renderStaffPresetList();
    renderTopbar();
  }

  function openManualSaleModal() {
    const products = store.getProducts(false);
    const sel = document.getElementById('manualSaleProd');
    if (!products.length) {
      showToast('先に商品を追加してください', 'error');
      return;
    }
    sel.innerHTML = products.map(p => `<option value="${escHtml(p.id)}">${p.type === 'random' ? '🎲 ' : '👕 '}${escHtml(p.name)}</option>`).join('');
    renderManualSaleVariants();
    openModal('manualSaleModal');
  }

  function renderManualSaleVariants() {
    const prodId = document.getElementById('manualSaleProd').value;
    const prod = store.getState().products[prodId];
    const wrap = document.getElementById('manualSaleVariantButtons');
    if (!prod || !wrap) return;
    wrap.innerHTML = store.getVariants(prod).map(v => {
      const price = store.getVariantPrice(prod, v);
      const rem = prod.type === 'random' ? `箱 ${v.boxStock}` : `残 ${v.stock}`;
      return `<button class="tap-item-btn" onclick="MerchApp.tapSell('${escHtml(prod.id)}','${escHtml(v.id)}','manual'); MerchApp.closeModal('manualSaleModal')">
        <span class="tap-item-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span></span>
        <span class="tap-item-meta"><span>${formatYen(price)}</span><span>${rem}</span></span>
      </button>`;
    }).join('');
  }

  // --- Render All ---
  function renderAll() {
    renderTopbar();
    renderSubtotal();
    renderPosTab();
    if (currentTab === 'stock') renderStockTab();
    if (currentTab === 'sales') renderSalesTab();
    if (currentTab === 'setup') renderSetupTab(false);
  }

  // --- Lifecycle ---
  document.addEventListener('DOMContentLoaded', () => {
    const passInput = document.getElementById('authPass');
    if (passInput) {
      passInput.addEventListener('keydown', e => { if (e.key === 'Enter') checkAuth(); });
    }
    if (isAuthenticated()) {
      grantAccess();
      bootApp();
    } else if (passInput) {
      passInput.focus();
    }
  });

  global.addEventListener('pagehide', () => stopCamera(true));

  // Public API
  global.MerchApp = {
    store,
    checkAuth,
    switchTab,
    selectSession,
    selectStaff,
    toggleSound,
    toggleTheme,
    updateChangeCalc,
    resetSubtotal,
    setScanMode,
    toggleCamera,
    toggleTorch,
    switchCamera,
    submitManualCode,
    handleScannedCode,
    tapSell,
    undoSale,
    renderStockTab,
    moveVariantBox,
    bulkInject,
    adjustNormal,
    renderSalesTab,
    exportSalesCsv,
    quickCreateSticker15,
    openProductModal,
    onNewProdTypeChange,
    submitNewProduct,
    editProductMeta,
    editVariant,
    addQuickVariant,
    removeVariant,
    toggleArchiveProduct,
    removeProduct,
    onQrProductChange,
    setSingleQrCount,
    setAllQrCounts,
    setRemainingQrCounts,
    selectPaperTemplate,
    selectStyleTemplate,
    toggleFineTune,
    onFineTuneInput,
    saveCurrentAsCustomTemplate,
    deleteCustomTpl,
    renderQrPreview,
    generateAndPrint,
    generateAndTepraCsv,
    printAlignmentTest,
    reprintBatch,
    exportBatchTepra,
    voidBatch,
    openSessionModal,
    createNewSession,
    deleteSession,
    openStaffModal,
    addNewStaff,
    removeStaff,
    openManualSaleModal,
    renderManualSaleVariants,
    openModal,
    closeModal
  };
})(window);
