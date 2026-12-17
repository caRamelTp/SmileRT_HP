/* ============================================================
   SmileRT LIVE 物販・在庫管理 — UI & Camera & Print Controller
   ============================================================ */

(function (global) {
  'use strict';

  const M = global.SmileRTMerch;
  const {
    MerchStore, Feedback, BUILTIN_QR_TEMPLATES, QR_STYLE_TEMPLATES,
    MERCH_STAFF_KEY, MERCH_SESSION_KEY, MERCH_AUTH_KEY, ADMIN_AUTH_KEY,
    MERCH_AUTH_PASS, MERCH_AUTH_DURATION, MERCH_DEVICE_KEY,
    genId, formatYen, formatPercent, formatOdds, formatDateTime, formatTimeShort, todayStr, escHtml, generateQrSvg, buildQrSheetPdf
  } = M;

  const store = new MerchStore();

  // ページ読込ごとに完全ユニークな端末IDを発行（タブ複製でsessionStorageがコピーされても別端末として厳密区別）
  const deviceId = genId('dev');

  // --- App State ---
  const MERCH_CHECKIN_KEY = 'smilert_merch_pos_checkin';
  let currentTab = 'pos';
  let currentSessionId = localStorage.getItem(MERCH_SESSION_KEY) || '';
  let currentStaffName = localStorage.getItem(MERCH_STAFF_KEY) || '';
  let posCheckinConfirmed = null; // { date, sessionId, staffName, at }
  let topbarSessionTouched = false;
  let topbarStaffTouched = false;
  let pendingPosAction = null;
  let checkinDraftSessionId = '';
  let checkinDraftStaffName = '';
  let scanMode = 'sell'; // 'sell' | 'inspect'
  let cartItems = []; // 未確定カート明細（お預かり確認後に一括決済）
  let cartFreeReasonPreset = '特典';
  let cartFreeReasonCustom = '';
  let checkoutBusy = false;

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
  let scanSeq = 0;
  let hudHideTimer = null;
  let lastTapKey = '';
  let lastTapAt = 0;

  const HUD_ICONS = {
    ok: '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
    warn: '<svg viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg>',
    inspect: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    err: '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
  };

  // QR print state
  const QR_PX_PER_MM_KEY = 'smilert_merch_px_per_mm';
  const CSS_DEFAULT_PX_PER_MM = 96 / 25.4;
  let selectedPaperTplId = 'aone_65';
  let activeTplConfig = { ...BUILTIN_QR_TEMPLATES[0] };
  let selectedStyleId = 'qr_id';
  let qrBatchCounts = {};
  let qrPreviewMode = 'fit'; // 'fit' | 'actual'
  let qrCalibOpen = false;
  let qrCalibRefMm = 50; // 50mm(定規5cm) | 85.6mm(ICカード・クレカ)
  let _qrResizeTimer = null;
  let printPreviewState = { pageIndex: 0, totalPages: 0, isAlignmentTest: false, title: '', summary: '' };
  let lastPrintSheetSpec = null;
  let lastPrintPdfUrl = '';
  let lastPrintPdfBlob = null;
  const secretTargetPctByProd = {}; // 商品ごとのシークレット目標排出率(%)
  const bulkScopeByProd = {}; // 商品ごとの一括投入対象('normal' | 'all' | 'secret')
  let qrBatchFilterMode = 'all'; // 'all' | 'selected'
  let openBatchDetailId = null;
  let batchDetailVarFilter = 'all';
  let batchDetailStatusFilter = 'all';
  let batchDetailCodeLimit = 100;
  let batchDetailCodesOpen = false;

  function getEstimatedPxPerMm() {
    try {
      const coarse = global.matchMedia && global.matchMedia('(pointer: coarse)').matches;
      const shortEdge = Math.min(global.innerWidth || 0, global.innerHeight || 0);
      if (coarse && shortEdge > 0 && shortEdge <= 500) return 6.15; // スマホ標準密度の推定値 (約156 CSS dpi)
      if (coarse && shortEdge > 500) return 5.20; // タブレット標準密度の推定値 (約132 CSS dpi)
    } catch (_) { /* ignore */ }
    return CSS_DEFAULT_PX_PER_MM; // PC標準 (96 CSS dpi)
  }

  function loadCalibratedPxPerMm() {
    try {
      const v = parseFloat(localStorage.getItem(QR_PX_PER_MM_KEY) || '');
      if (!isNaN(v) && v >= 2.0 && v <= 10.0) return v;
    } catch (_) { /* ignore */ }
    return null;
  }

  function saveCalibratedPxPerMm(val) {
    try {
      if (val == null) localStorage.removeItem(QR_PX_PER_MM_KEY);
      else localStorage.setItem(QR_PX_PER_MM_KEY, String(Number(val.toFixed(3))));
    } catch (_) { /* ignore */ }
  }

  // --- Toast（連続操作時に画面を塞がないよう最大2件に制限） ---
  function showToast(msg, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    while (container.children.length >= 2) {
      container.firstElementChild.remove();
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s';
      setTimeout(() => el.remove(), 220);
    }, 2400);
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
      Feedback.unlock();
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
      setTimeout(() => input.classList.remove('error'), 400);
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
        text.textContent = 'ローカル';
      } else if (connected) {
        dot.className = 'conn-dot online';
        text.textContent = '同期中';
      } else {
        dot.className = 'conn-dot offline';
        text.textContent = 'オフライン';
      }
    });

    await store.init();
    // 誤リロード等で前回の自端末が掴んだままの残留仮確保を自動解放
    await store.releaseDeviceHolds(deviceId);
    const defaultSession = await store.ensureDefaultSession();
    if (!currentSessionId || !store.getSessionById(currentSessionId)) {
      const adminList = store.getAdminSessions();
      const todayAdmin = adminList.find(s => s.date === todayStr());
      const todayAny = store.getSessions().find(s => s.date === todayStr());
      currentSessionId = (todayAdmin && todayAdmin.id) || (adminList[0] && adminList[0].id) || (todayAny && todayAny.id) || defaultSession.id;
      localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
    }

    const presets = store.getState().settings.staffPresets || ['レジA', 'レジB'];
    if (!currentStaffName) {
      currentStaffName = presets[0] || 'レジA';
      localStorage.setItem(MERCH_STAFF_KEY, currentStaffName);
    }
    loadPosCheckin();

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
    if (id === 'qrBatchDetailModal') {
      openBatchDetailId = null;
      batchDetailCodesOpen = false;
    }
    if (id === 'posCheckinModal') {
      pendingPosAction = null;
    }
  }

  // --- POS Check-in (開催回・担当レジの選択忘れ防止) ---
  function loadPosCheckin() {
    try {
      const raw = sessionStorage.getItem(MERCH_CHECKIN_KEY);
      if (!raw) { posCheckinConfirmed = null; return; }
      const parsed = JSON.parse(raw);
      if (parsed && parsed.date === todayStr() && parsed.sessionId && parsed.staffName) {
        posCheckinConfirmed = parsed;
      } else {
        posCheckinConfirmed = null;
      }
    } catch (_) {
      posCheckinConfirmed = null;
    }
  }

  function savePosCheckin(rec) {
    posCheckinConfirmed = rec;
    try {
      if (rec) sessionStorage.setItem(MERCH_CHECKIN_KEY, JSON.stringify(rec));
      else sessionStorage.removeItem(MERCH_CHECKIN_KEY);
    } catch (_) { /* ignore */ }
  }

  function isPosContextConfirmed() {
    if (!posCheckinConfirmed) return false;
    if (posCheckinConfirmed.date !== todayStr()) return false;
    if (!currentSessionId || !store.getSessionById(currentSessionId)) return false;
    if (!currentStaffName || !String(currentStaffName).trim()) return false;
    return posCheckinConfirmed.sessionId === currentSessionId &&
      posCheckinConfirmed.staffName === currentStaffName;
  }

  function isCheckinModalOpen() {
    const el = document.getElementById('posCheckinModal');
    return Boolean(el && el.classList.contains('active'));
  }

  function getSessionDateStatus(sessionId) {
    const sess = store.getSessionById(sessionId);
    const today = todayStr();
    const todaySessions = store.getSessions().filter(s => s.date === today);
    const isDateMismatch = Boolean(sess && sess.date && sess.date !== today);
    const suggestedToday = (isDateMismatch && todaySessions.length > 0) ? todaySessions[0] : null;
    return { sess, today, isDateMismatch, suggestedToday };
  }

  function markPosContextConfirmed(sessionId = currentSessionId, staffName = currentStaffName) {
    if (!sessionId || !store.getSessionById(sessionId)) return false;
    const cleanStaff = String(staffName || '').trim();
    if (!cleanStaff) return false;
    currentSessionId = sessionId;
    currentStaffName = cleanStaff;
    localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
    localStorage.setItem(MERCH_STAFF_KEY, currentStaffName);
    topbarSessionTouched = true;
    topbarStaffTouched = true;
    savePosCheckin({
      date: todayStr(),
      sessionId: currentSessionId,
      staffName: currentStaffName,
      at: Date.now()
    });
    renderTopbar();
    renderPosContextStrip();
    renderSubtotal();
    renderPosTab();
    renderSalesTab();
    return true;
  }

  function confirmPosContext() {
    Feedback.unlock();
    if (!markPosContextConfirmed(currentSessionId, currentStaffName)) {
      openPosCheckinModal(null);
      return false;
    }
    const sName = store.getSessionName(currentSessionId);
    showToast(`計上先を確定しました（${sName} / ${currentStaffName}）`, 'success');
    return true;
  }

  function switchToTodaySession(andConfirm = false) {
    const st = getSessionDateStatus(currentSessionId);
    if (!st.suggestedToday) return;
    currentSessionId = st.suggestedToday.id;
    localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
    if (andConfirm || (posCheckinConfirmed && posCheckinConfirmed.date === todayStr())) {
      markPosContextConfirmed(currentSessionId, currentStaffName);
    } else {
      topbarSessionTouched = true;
      renderTopbar();
      renderPosContextStrip();
      renderSubtotal();
      renderPosTab();
    }
    showToast(`本日の開催回「${st.suggestedToday.name}」に切り替えました`, 'success');
  }

  function requirePosConfirmed(action) {
    if (isPosContextConfirmed()) return true;
    if (isCheckinModalOpen()) return false;
    Feedback.warn();
    openPosCheckinModal(action);
    return false;
  }

  function openPosCheckinModal(pending = null) {
    pendingPosAction = pending || null;
    const sessions = store.getSessions();
    if (!currentSessionId || !store.getSessionById(currentSessionId)) {
      const todaySess = sessions.find(s => s.date === todayStr());
      checkinDraftSessionId = (todaySess && todaySess.id) || (sessions[0] ? sessions[0].id : '');
    } else {
      checkinDraftSessionId = currentSessionId;
    }
    const presets = store.getState().settings.staffPresets || ['レジA', 'レジB'];
    checkinDraftStaffName = (currentStaffName && String(currentStaffName).trim()) || presets[0] || 'レジA';
    const newBox = document.getElementById('checkinNewSessionBox');
    if (newBox) newBox.style.display = 'none';
    const newStaffInput = document.getElementById('checkinNewStaffInput');
    if (newStaffInput) newStaffInput.value = '';
    renderPosCheckinModal();
    openModal('posCheckinModal');
  }

  function cancelPosCheckin() {
    pendingPosAction = null;
    closeModal('posCheckinModal');
  }

  function onCheckinSessionChange(id) {
    checkinDraftSessionId = id;
    renderPosCheckinModal();
  }

  function pickCheckinStaff(name) {
    checkinDraftStaffName = name;
    renderPosCheckinModal();
  }

  function switchCheckinToTodaySession() {
    const st = getSessionDateStatus(checkinDraftSessionId);
    if (st.suggestedToday) {
      checkinDraftSessionId = st.suggestedToday.id;
      renderPosCheckinModal();
    }
  }

  function toggleCheckinNewSession(forceState) {
    const box = document.getElementById('checkinNewSessionBox');
    if (!box) return;
    const next = typeof forceState === 'boolean' ? forceState : (box.style.display === 'none');
    box.style.display = next ? 'block' : 'none';
    if (next) {
      const nameEl = document.getElementById('checkinNewSessName');
      const dateEl = document.getElementById('checkinNewSessDate');
      if (dateEl && !dateEl.value) dateEl.value = todayStr();
      if (nameEl) { nameEl.value = ''; nameEl.focus(); }
    }
  }

  async function createSessionFromCheckin() {
    const nameEl = document.getElementById('checkinNewSessName');
    const dateEl = document.getElementById('checkinNewSessDate');
    const name = nameEl ? nameEl.value.trim() : '';
    const date = (dateEl && dateEl.value) || todayStr();
    if (!name) {
      showToast('開催回名を入力してください', 'error');
      return;
    }
    const s = await store.createSession(name, date);
    checkinDraftSessionId = s.id;
    toggleCheckinNewSession(false);
    renderPosCheckinModal();
    showToast(`開催回「${s.name}」を追加しました`, 'success');
  }

  async function addStaffFromCheckin() {
    const input = document.getElementById('checkinNewStaffInput');
    const name = input ? input.value.trim() : '';
    if (!name) return;
    await store.addStaffPreset(name);
    checkinDraftStaffName = name;
    if (input) input.value = '';
    renderPosCheckinModal();
    showToast(`担当レジ「${name}」を追加して選択しました`, 'success');
  }

  function renderPosCheckinModal() {
    const pendEl = document.getElementById('checkinPendingBanner');
    if (pendEl) {
      if (pendingPosAction && pendingPosAction.detail) {
        pendEl.textContent = pendingPosAction.detail;
        pendEl.style.display = 'block';
      } else {
        pendEl.style.display = 'none';
      }
    }

    const sel = document.getElementById('checkinSessionSelect');
    if (sel) {
      sel.innerHTML = buildSessionOptionsHtml(checkinDraftSessionId, false);
      if (sel.value) checkinDraftSessionId = sel.value;
    }

    const dateWarnEl = document.getElementById('checkinDateWarn');
    const dateSt = getSessionDateStatus(checkinDraftSessionId);
    if (dateWarnEl) {
      if (dateSt.isDateMismatch) {
        const btnHtml = dateSt.suggestedToday
          ? `<button type="button" class="btn btn-primary btn-sm" onclick="MerchApp.switchCheckinToTodaySession()">本日の回「${escHtml(dateSt.suggestedToday.name)}」に切替</button>`
          : '';
        dateWarnEl.innerHTML = `<span><strong>日付注意：</strong>選択中の開催回は <strong>${escHtml(dateSt.sess.date)}</strong> です（本日 ${escHtml(dateSt.today)}）</span>${btnHtml}`;
        dateWarnEl.style.display = 'flex';
      } else {
        dateWarnEl.style.display = 'none';
      }
    }

    const staffWrap = document.getElementById('checkinStaffGrid');
    if (staffWrap) {
      const presets = [...(store.getState().settings.staffPresets || ['レジA', 'レジB'])];
      if (checkinDraftStaffName && !presets.includes(checkinDraftStaffName)) presets.unshift(checkinDraftStaffName);
      staffWrap.innerHTML = presets.map(name => {
        const isSel = name === checkinDraftStaffName;
        return `<button type="button" class="checkin-staff-chip ${isSel ? 'selected' : ''}" data-staff="${escHtml(name)}" onclick="MerchApp.pickCheckinStaff(this.dataset.staff)">${escHtml(name)}</button>`;
      }).join('');
    }

    const sumEl = document.getElementById('checkinSummaryBox');
    if (sumEl) {
      const sName = store.getSessionName(checkinDraftSessionId, '未選択');
      const sDate = dateSt.sess && dateSt.sess.date ? `（${dateSt.sess.date}）` : '';
      sumEl.innerHTML = `計上先：<strong>${escHtml(sName)}${escHtml(sDate)}</strong> ／ 担当：<strong>${escHtml(checkinDraftStaffName || '未選択')}</strong>`;
    }

    const btn = document.getElementById('checkinConfirmBtn');
    if (btn) {
      btn.textContent = (pendingPosAction && pendingPosAction.label) || 'この内容でレジを開始';
      btn.disabled = !checkinDraftSessionId || !String(checkinDraftStaffName || '').trim();
    }
  }

  async function submitPosCheckin() {
    Feedback.unlock();
    if (!checkinDraftSessionId || !store.getSessionById(checkinDraftSessionId)) {
      showToast('開催回を選択してください', 'error');
      return;
    }
    const staff = String(checkinDraftStaffName || '').trim();
    if (!staff) {
      showToast('担当レジ・スタッフを選択してください', 'error');
      return;
    }
    const action = pendingPosAction;
    pendingPosAction = null;
    markPosContextConfirmed(checkinDraftSessionId, staff);
    closeModal('posCheckinModal');
    const sName = store.getSessionName(currentSessionId);
    showToast(`計上先を設定しました（${sName} / ${currentStaffName}）`, 'success');
    if (action && typeof action.run === 'function') {
      await action.run();
    }
  }

  function renderPosContextStrip() {
    const strip = document.getElementById('posContextStrip');
    const topbar = document.querySelector('.merch-topbar');
    const subMeta = document.getElementById('subtotalContextMeta');
    const confirmed = isPosContextConfirmed();
    const dateSt = getSessionDateStatus(currentSessionId);
    const sessName = store.getSessionName(currentSessionId, '未設定');
    const staffName = currentStaffName || '未設定';

    if (topbar) topbar.classList.toggle('needs-confirm', !confirmed);

    if (subMeta) {
      if (!confirmed) {
        subMeta.textContent = `· ${sessName} / ${staffName}（未確認）`;
        subMeta.className = 'subtotal-context-meta warn';
      } else if (dateSt.isDateMismatch) {
        subMeta.textContent = `· ${sessName}（別日） / ${staffName}`;
        subMeta.className = 'subtotal-context-meta warn';
      } else {
        subMeta.textContent = `· ${sessName} / ${staffName}`;
        subMeta.className = 'subtotal-context-meta';
      }
    }

    if (!strip) return;

    if (!confirmed) {
      strip.className = 'pos-context-strip needs-confirm';
      let hintText = 'スキャン・会計前に開催回と担当レジを確認してください';
      if (dateSt.isDateMismatch && dateSt.suggestedToday) {
        hintText = `選択中（${dateSt.sess.date}）は別日です。本日の回「${dateSt.suggestedToday.name}」があります`;
      } else if (dateSt.isDateMismatch) {
        hintText = `日付注意：選択中の開催回は ${dateSt.sess.date} です（本日 ${dateSt.today}）`;
      } else if (topbarSessionTouched && !topbarStaffTouched) {
        hintText = '担当レジも確認して「このまま開始」または「変更」を押してください';
      } else if (!topbarSessionTouched && topbarStaffTouched) {
        hintText = '開催回も確認して「このまま開始」または「変更」を押してください';
      }
      const todaySwitchBtn = (dateSt.isDateMismatch && dateSt.suggestedToday)
        ? `<button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.switchToTodaySession(true)">本日の回で開始</button>`
        : `<button type="button" class="btn btn-primary btn-sm" onclick="MerchApp.confirmPosContext()">このまま開始</button>`;
      strip.innerHTML = `
        <div class="pos-context-main">
          <div class="pos-context-row">
            <span class="m-tag warn">要確認</span>
            <span class="pos-context-val">${escHtml(sessName)}</span>
            <span class="pos-context-sep">／</span>
            <span class="pos-context-val">${escHtml(staffName)}</span>
          </div>
          <div class="pos-context-hint ${dateSt.isDateMismatch ? 'warn' : ''}">${escHtml(hintText)}</div>
        </div>
        <div class="pos-context-actions">
          ${todaySwitchBtn}
          <button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.openPosCheckinModal()">変更する</button>
        </div>
      `;
    } else if (dateSt.isDateMismatch) {
      strip.className = 'pos-context-strip date-warn';
      strip.innerHTML = `
        <div class="pos-context-main">
          <div class="pos-context-row">
            <span class="m-tag warn">別日</span>
            <span class="pos-context-val">${escHtml(sessName)}</span>
            <span class="pos-context-sep">／</span>
            <span class="pos-context-val">${escHtml(staffName)}</span>
          </div>
          <div class="pos-context-hint warn">開催回の日付（${escHtml(dateSt.sess.date)}）が本日（${escHtml(dateSt.today)}）と異なります</div>
        </div>
        <div class="pos-context-actions">
          ${dateSt.suggestedToday ? `<button type="button" class="btn btn-primary btn-sm" onclick="MerchApp.switchToTodaySession(true)">本日の回へ切替</button>` : ''}
          <button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.openPosCheckinModal()">変更</button>
        </div>
      `;
    } else {
      strip.className = 'pos-context-strip confirmed';
      strip.innerHTML = `
        <div class="pos-context-main">
          <div class="pos-context-row">
            <span class="pos-context-dot" aria-hidden="true"></span>
            <span style="font-size:0.74rem;font-weight:600;color:var(--m-ink-3)">計上先</span>
            <span class="pos-context-val">${escHtml(sessName)}</span>
            <span class="pos-context-sep">／</span>
            <span class="pos-context-val">${escHtml(staffName)}</span>
          </div>
        </div>
        <div class="pos-context-actions">
          <button type="button" class="btn btn-ghost btn-sm" onclick="MerchApp.openPosCheckinModal()">変更</button>
        </div>
      `;
    }
  }

  // --- Session Options Helper（管理イベント＋物販独自開催回） ---
  function buildSessionOptionsHtml(selectedId, includeAll = false) {
    const adminSessions = store.getAdminSessions();
    const customSessions = store.getCustomSessions();
    const optHtml = (s) => {
      const datePart = s.date ? `（${s.date}）` : '';
      return `<option value="${escHtml(s.id)}" ${s.id === selectedId ? 'selected' : ''}>${escHtml(s.name)}${escHtml(datePart)}</option>`;
    };

    let html = includeAll
      ? `<option value="all" ${selectedId === 'all' ? 'selected' : ''}>全期間（累計）</option>`
      : '';

    if (adminSessions.length > 0 && customSessions.length > 0) {
      html += `<optgroup label="管理ページのイベント">${adminSessions.map(optHtml).join('')}</optgroup>`;
      html += `<optgroup label="物販で追加した開催回">${customSessions.map(optHtml).join('')}</optgroup>`;
    } else if (adminSessions.length > 0) {
      html += adminSessions.map(optHtml).join('');
    } else {
      html += customSessions.map(optHtml).join('');
    }
    return html;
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
      if (sessions.length && !store.getSessionById(currentSessionId)) {
        const adminList = store.getAdminSessions();
        const todayAdmin = adminList.find(s => s.date === todayStr());
        const todayAny = sessions.find(s => s.date === todayStr());
        currentSessionId = (todayAdmin && todayAdmin.id) || (adminList[0] && adminList[0].id) || (todayAny && todayAny.id) || sessions[0].id;
        localStorage.setItem(MERCH_SESSION_KEY, currentSessionId);
      }
      sessSel.innerHTML = buildSessionOptionsHtml(currentSessionId, false);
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
    const wasConfirmedToday = Boolean(posCheckinConfirmed && posCheckinConfirmed.date === todayStr());
    currentSessionId = id;
    localStorage.setItem(MERCH_SESSION_KEY, id);
    topbarSessionTouched = true;
    if (wasConfirmedToday || (topbarSessionTouched && topbarStaffTouched)) {
      savePosCheckin({ date: todayStr(), sessionId: currentSessionId, staffName: currentStaffName, at: Date.now() });
    }
    renderTopbar();
    renderPosContextStrip();
    renderSubtotal();
    renderPosTab();
    renderSalesTab();
    showToast(`開催回を「${store.getSessionName(id)}」に切り替えました`, 'info');
  }

  function selectStaff(name) {
    const wasConfirmedToday = Boolean(posCheckinConfirmed && posCheckinConfirmed.date === todayStr());
    currentStaffName = name;
    localStorage.setItem(MERCH_STAFF_KEY, name);
    topbarStaffTouched = true;
    if (wasConfirmedToday || (topbarSessionTouched && topbarStaffTouched)) {
      savePosCheckin({ date: todayStr(), sessionId: currentSessionId, staffName: currentStaffName, at: Date.now() });
    }
    renderTopbar();
    renderPosContextStrip();
    renderSubtotal();
    showToast(`担当レジを「${name}」に設定しました`, 'info');
  }

  function toggleSound() {
    Feedback.unlock();
    const next = Feedback.cycleLevel();
    updateSoundBtn();
    if (next !== 'off') {
      Feedback.success();
      showToast(next === 'loud' ? 'スキャン音量: 大（ライブ会場向け）' : 'スキャン音量: 中', 'info');
    } else {
      showToast('スキャン音: OFF（消音）', 'info');
    }
  }

  function updateSoundBtn() {
    const btn = document.getElementById('soundToggleBtn');
    if (!btn) return;
    const lv = Feedback.getLevel();
    btn.textContent = lv === 'loud' ? '音: 大' : (lv === 'normal' ? '音: 中' : '音: OFF');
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

  // --- Cart Evaluation, Subtotal & Change Calculator ---
  function getEffectiveFreeReason() {
    return (cartFreeReasonCustom || '').trim() || cartFreeReasonPreset || '特典';
  }

  function resetFreeReasonState() {
    cartFreeReasonPreset = '特典';
    cartFreeReasonCustom = '';
    const input = document.getElementById('cartFreeReasonInput');
    if (input) input.value = '';
  }

  function toggleCartItemFree(index) {
    if (index < 0 || index >= cartItems.length) return;
    cartItems[index].isFree = !cartItems[index].isFree;
    renderSubtotal(true);
  }

  function toggleAllCartFree() {
    if (cartItems.length === 0) return;
    const allFree = cartItems.every(it => Boolean(it.isFree));
    cartItems.forEach(it => { it.isFree = !allFree; });
    renderSubtotal(true);
  }

  function setCartFreeReasonPreset(preset) {
    cartFreeReasonPreset = preset || '特典';
    renderFreeReasonBar();
  }

  function onCartFreeReasonInput(val) {
    cartFreeReasonCustom = String(val || '');
  }

  function renderFreeReasonBar() {
    const bar = document.getElementById('cartFreeReasonBar');
    if (!bar) return;
    const hasFree = cartItems.some(it => Boolean(it.isFree));
    bar.style.display = hasFree ? 'flex' : 'none';
    if (!hasFree) return;
    document.querySelectorAll('#cartFreeReasonChips .free-reason-chip').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.reason === cartFreeReasonPreset);
    });
  }

  function evaluateCart() {
    const state = store.getState();
    const variantSeen = {};
    const evaluated = [];
    let total = 0;
    let freeCount = 0;
    let hasInvalid = false;

    for (const item of cartItems) {
      const prod = state.products[item.productId];
      const variant = prod && prod.variants && prod.variants[item.variantId];
      const key = `${item.productId}::${item.variantId}`;
      variantSeen[key] = (variantSeen[key] || 0) + 1;

      let invalidReason = '';
      let originalPrice = Number(item.originalPrice != null ? item.originalPrice : item.price) || 0;

      if (!prod || !variant) {
        invalidReason = '商品削除済';
      } else if (prod.archived) {
        invalidReason = '販売停止中';
      } else {
        originalPrice = store.getVariantPrice(prod, variant);
        if (item.qrCode && item.qrKind === 'unique') {
          const qr = state.qrCodes[item.qrCode];
          const activeHold = store.getActiveQrHold(qr);
          if (!qr) invalidReason = 'QR不明';
          else if (qr.status === 'sold') invalidReason = '別レジ販売済';
          else if (qr.status === 'void') invalidReason = '無効QR';
          else if (activeHold && activeHold.deviceId && activeHold.deviceId !== deviceId) invalidReason = '他レジ会計中';
        }
        if (!invalidReason) {
          const avail = prod.type === 'random' ? (Number(variant.boxStock) || 0) : (Number(variant.stock) || 0);
          const otherHeld = store.getOtherHeldCount(prod.id, variant.id, deviceId);
          if (variantSeen[key] > Math.max(0, avail - otherHeld)) {
            invalidReason = prod.type === 'random' ? '箱在庫不足' : '在庫不足';
          }
        }
      }

      const isFree = Boolean(item.isFree);
      const effectivePrice = isFree ? 0 : originalPrice;
      if (isFree) freeCount++;
      if (invalidReason) hasInvalid = true;
      total += effectivePrice;
      const latestSecret = Boolean(variant ? variant.isSecret : item.isSecret);
      evaluated.push({ ...item, originalPrice, price: effectivePrice, isFree, isSecret: latestSecret, invalidReason });
    }

    return { evaluated, total, count: evaluated.length, freeCount, hasInvalid };
  }

  function getInCartCount(productId, variantId) {
    return cartItems.filter(it => it.productId === productId && it.variantId === variantId).length;
  }

  function renderSubtotal(withBump = false) {
    const { evaluated, total, count, freeCount } = evaluateCart();
    const amtEl = document.getElementById('subtotalAmount');
    const cntEl = document.getElementById('subtotalCount');
    const clearBtn = document.getElementById('clearCartBtn');
    const allFreeBtn = document.getElementById('toggleAllFreeBtn');
    const listEl = document.getElementById('cartItemsList');

    if (amtEl) {
      amtEl.textContent = formatYen(total);
      if (withBump) {
        amtEl.classList.remove('bump');
        void amtEl.offsetWidth;
        amtEl.classList.add('bump');
      }
    }
    if (cntEl) cntEl.textContent = freeCount > 0 ? `${count}点（内 無料${freeCount}）` : `${count}点`;
    if (clearBtn) clearBtn.disabled = count === 0;
    if (allFreeBtn) {
      if (count === 0) {
        allFreeBtn.style.display = 'none';
      } else {
        allFreeBtn.style.display = 'inline-flex';
        allFreeBtn.textContent = (freeCount === count) ? '通常価格に戻す' : 'すべて無料';
      }
    }

    if (listEl) {
      if (count === 0) {
        listEl.style.display = 'none';
        listEl.innerHTML = '';
      } else {
        listEl.style.display = 'flex';
        listEl.innerHTML = evaluated.map((it, idx) => {
          const priceHtml = it.isFree
            ? `<span class="cart-price-stack tnum">${it.originalPrice > 0 ? `<span class="cart-price-orig">${formatYen(it.originalPrice)}</span>` : ''}<span class="cart-price-free">¥0</span></span>`
            : `<span class="tnum" style="font-weight:700">${formatYen(it.price)}</span>`;
          return `
          <div class="cart-row ${it.invalidReason ? 'invalid' : ''} ${it.isFree ? 'is-free' : ''}">
            <div style="min-width:0;flex:1">
              <div class="flex items-center gap-xs" style="min-width:0;font-weight:600">
                <span class="color-dot" style="background:${escHtml(it.variantColor || '#7cb9cc')}"></span>
                <span class="truncate">${escHtml(it.productName)} / ${escHtml(it.variantName)}</span>
                ${it.isSecret ? `<span class="m-tag secret" style="height:18px;padding:0 5px;font-size:0.65rem;flex-shrink:0">シークレット</span>` : ''}
                ${it.invalidReason ? `<span class="m-tag err" style="height:18px;padding:0 5px;font-size:0.65rem;flex-shrink:0">${escHtml(it.invalidReason)}</span>` : ''}
              </div>
              <div class="text-small tnum" style="font-size:0.73rem">
                ${it.qrCode ? `QR: ${escHtml(it.qrCode)}` : (it.method === 'manual' ? '手動追加' : 'タップ追加')}${it.isFree ? ' · 無料配布対象' : ''}
              </div>
            </div>
            <div class="cart-row-right">
              <button type="button" class="cart-free-btn ${it.isFree ? 'active' : ''}" aria-pressed="${it.isFree ? 'true' : 'false'}" onclick="MerchApp.toggleCartItemFree(${idx})" title="${it.isFree ? '通常価格に戻す' : 'この商品を無料（¥0）にする'}">${it.isFree ? '無料中' : '無料'}</button>
              ${priceHtml}
              <button class="btn btn-ghost btn-sm" style="color:var(--m-err);padding:0.15rem 0.45rem" onclick="MerchApp.removeCartItem(${idx})" title="カートから外す">✕</button>
            </div>
          </div>`;
        }).join('');
      }
    }

    renderFreeReasonBar();
    updateChangeCalc();
  }

  function updateChangeCalc() {
    const { total, count, freeCount, hasInvalid } = evaluateCart();
    const input = document.getElementById('receivedCashInput');
    const disp = document.getElementById('changeDisplay');
    const confirmBtn = document.getElementById('checkoutConfirmBtn');
    if (!input || !disp) return;

    if (confirmBtn) {
      confirmBtn.textContent = (count > 0 && freeCount > 0 && total === 0) ? '無料で確定' : '会計を確定';
    }

    if (count === 0) {
      disp.textContent = '商品を追加してください';
      disp.className = 'change-display tnum';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }

    if (hasInvalid) {
      disp.textContent = '在庫・QR要確認（会計不可）';
      disp.className = 'change-display tnum short';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }

    if (total === 0) {
      const raw = input.value.trim();
      const cash = raw ? Math.max(0, Math.floor(Number(raw) || 0)) : 0;
      disp.textContent = (!raw && freeCount > 0) ? 'お預かり不要（無料配布）' : `お釣り ${formatYen(cash)}`;
      disp.className = 'change-display tnum ok';
      if (confirmBtn) confirmBtn.disabled = checkoutBusy;
      return;
    }

    const rawVal = input.value.trim();
    if (!rawVal) {
      disp.textContent = `お預かり未入力（要 ${formatYen(total)}）`;
      disp.className = 'change-display tnum';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }

    const cash = Math.floor(Number(rawVal));
    if (isNaN(cash) || cash < 0) {
      disp.textContent = `不足 ${formatYen(total)}（会計不可）`;
      disp.className = 'change-display tnum short';
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }

    const diff = cash - total;
    if (diff < 0) {
      disp.textContent = `不足 ${formatYen(Math.abs(diff))}（会計不可）`;
      disp.className = 'change-display tnum short';
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      disp.textContent = `お釣り ${formatYen(diff)}`;
      disp.className = 'change-display tnum ok';
      if (confirmBtn) confirmBtn.disabled = checkoutBusy;
    }
  }

  function setExactCash() {
    const { total, count } = evaluateCart();
    const input = document.getElementById('receivedCashInput');
    if (!input || count === 0) return;
    input.value = String(total);
    updateChangeCalc();
  }

  function addCash(amount) {
    const input = document.getElementById('receivedCashInput');
    if (!input) return;
    const cur = Math.max(0, Math.floor(Number(input.value) || 0));
    input.value = String(cur + amount);
    updateChangeCalc();
  }

  function clearCashInput() {
    const input = document.getElementById('receivedCashInput');
    if (input) input.value = '';
    updateChangeCalc();
  }

  async function removeCartItem(index) {
    if (index < 0 || index >= cartItems.length) return;
    const removed = cartItems.splice(index, 1)[0];
    if (removed) {
      await store.releaseCartItemHold(removed, deviceId);
    }
    renderSubtotal();
    renderPosTab();
    if (removed) showToast(`${removed.productName} / ${removed.variantName} をカートから外しました`, 'info');
  }

  async function resetSubtotal() {
    const itemsCopy = [...cartItems];
    cartItems = [];
    resetFreeReasonState();
    const input = document.getElementById('receivedCashInput');
    if (input) input.value = '';
    for (const it of itemsCopy) {
      await store.releaseCartItemHold(it, deviceId);
    }
    await store.releaseDeviceHolds(deviceId);
    renderSubtotal();
    renderPosTab();
    showToast('カートをクリアしました', 'info');
  }

  async function forceReleaseHold(code) {
    const ok = await store.releaseQrHold(code, null, true);
    if (ok) {
      showToast(`QR(${code})の仮確保を解除しました`, 'success');
      setScanBanner('inspect', '仮確保を解除しました', `ID: ${code} は再びスキャン可能になりました`, { pulse: true, badge: '解除完了' });
    } else {
      showToast('解除対象の仮確保が見つかりませんでした', 'info');
    }
  }

  async function confirmCheckout() {
    Feedback.unlock();
    if (checkoutBusy) return;
    const input = document.getElementById('receivedCashInput');
    const rawCash = input ? input.value.trim() : '';

    // カート内容とお預かり金額が揃っている（実際に決済できる）のに未確認なら、売上計上前に1タップ確認を挟む
    const { total, count, hasInvalid } = evaluateCart();
    const cashVal = rawCash === '' ? NaN : Number(rawCash);
    const cashEnough = (total === 0 && rawCash === '') || (!isNaN(cashVal) && cashVal >= total);
    if (count > 0 && !hasInvalid && cashEnough) {
      if (!requirePosConfirmed({
        type: 'checkout',
        label: 'この内容で会計を確定',
        detail: `会計確定前の確認（${count}点 · ${formatYen(total)}）`,
        run: () => confirmCheckout()
      })) return;
    }

    checkoutBusy = true;
    updateChangeCalc();
    try {
      const usedFreeReason = getEffectiveFreeReason();
      const res = await store.checkoutCart({
        items: cartItems,
        receivedCash: rawCash,
        sessionId: currentSessionId,
        staffName: currentStaffName,
        deviceId,
        freeReason: usedFreeReason
      });

      if (res.ok) {
        Feedback.checkout();
        flashViewport('flash-ok');
        const isAllFree = res.totalAmount === 0 && (res.freeCount || 0) > 0;
        const freeNote = (res.freeCount || 0) > 0 ? `（内 無料${res.freeCount}点: ${usedFreeReason}）` : '';
        if (isAllFree) {
          showScanHud('ok', '無料配布完了', `¥0（無料 ${res.freeCount}点）`, `理由: ${usedFreeReason} · 在庫更新済`, 1400);
          setScanBanner('ok', `無料配布を確定（${res.count}点 / ¥0）`, `理由: ${usedFreeReason} ｜ 担当: ${currentStaffName} ｜ 売上金額 ¥0・在庫のみ減算しました`, { pulse: true, countUp: true, badge: '無料配布' });
        } else {
          showScanHud('ok', '会計完了', `お釣り ${formatYen(res.changeAmount)}`, `${res.count}点 · 合計 ${formatYen(res.totalAmount)}`, 1400);
          setScanBanner('ok', `会計確定（${res.count}点 / ${formatYen(res.totalAmount)}）${freeNote}`, `お預かり ${formatYen(res.receivedCash)} ｜ お釣り ${formatYen(res.changeAmount)} ｜ 担当: ${currentStaffName}`, { pulse: true, countUp: true, badge: '会計完了' });
        }
        cartItems = [];
        resetFreeReasonState();
        if (input) input.value = '';
        renderAll();
        showToast(isAllFree ? `無料配布を確定しました（${res.count}点 · ¥0）` : `会計を確定しました（${res.count}点 · 合計 ${formatYen(res.totalAmount)} · お釣り ${formatYen(res.changeAmount)}）`, 'success');
      } else {
        Feedback.error();
        flashViewport('flash-err');
        const reasonTitles = {
          empty_cart: 'カートが空です',
          cash_missing: 'お預かり金額未入力',
          insufficient_cash: `不足 ${formatYen(res.shortage || 0)}`,
          out_of_stock: '在庫不足（会計中止）',
          already_sold: '別レジ販売済（会計中止）',
          held_by_other: '別レジ会計中（会計中止）',
          archived: '販売停止中（会計中止）'
        };
        const title = reasonTitles[res.reason] || '会計できません';
        showScanHud('err', '会計ブロック', title, res.message, 1500);
        setScanBanner('err', `${title}（購入不可）`, res.message, { pulse: true, countUp: true, badge: '会計ブロック' });
        renderSubtotal();
        showToast(res.message, 'error');
      }
    } finally {
      checkoutBusy = false;
      updateChangeCalc();
    }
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
      mode === 'sell' ? '販売スキャンモード' : '中身確認モード（在庫変動なし）',
      mode === 'sell' ? '読み取った商品をカートへ追加し、お預かり入力後に会計を確定します' : '袋を開けずに種類と販売状況だけを確認します'
    );
  }

  function setScanBanner(kind, title, sub, opts = {}) {
    const banner = document.getElementById('scanResultBanner');
    const b = document.getElementById('scanResultBadge');
    const seqEl = document.getElementById('scanResultSeq');
    const t = document.getElementById('scanResultTitle');
    const s = document.getElementById('scanResultSub');
    if (!banner || !t || !s) return;
    banner.className = 'scan-result-banner' + (kind ? ' ' + kind : '');
    if (opts.pulse) {
      void banner.offsetWidth;
      banner.classList.add('pulse');
    }
    const badgeMap = { ok: '販売記録', warn: '販売記録（要確認）', inspect: '中身確認', err: 'ブロック / エラー' };
    if (b) b.textContent = opts.badge || badgeMap[kind] || '待機中';
    if (seqEl) {
      if (opts.countUp) {
        scanSeq++;
        seqEl.textContent = `#${scanSeq} · ${formatTimeShort(Date.now())}`;
      } else if (!kind) {
        seqEl.textContent = '';
      }
    }
    t.textContent = title;
    s.textContent = sub || '';
  }

  function showScanHud(kind, badge, main, sub, durationMs = 950) {
    const hud = document.getElementById('scanHudOverlay');
    const ico = document.getElementById('scanHudIcon');
    const bEl = document.getElementById('scanHudBadge');
    const mEl = document.getElementById('scanHudMain');
    const sEl = document.getElementById('scanHudSub');
    if (!hud) return;
    if (hudHideTimer) clearTimeout(hudHideTimer);
    if (ico) ico.innerHTML = HUD_ICONS[kind] || HUD_ICONS.ok;
    if (bEl) bEl.textContent = badge || '';
    if (mEl) mEl.textContent = main || '';
    if (sEl) sEl.textContent = sub || '';
    hud.className = `scan-hud hud-${kind}`;
    void hud.offsetWidth;
    hud.classList.add('show');
    hudHideTimer = setTimeout(() => {
      hud.classList.remove('show');
    }, durationMs);
  }

  function flashViewport(cls) {
    const vp = document.getElementById('scannerViewport');
    if (!vp) return;
    vp.classList.remove('flash-ok', 'flash-warn', 'flash-inspect', 'flash-err');
    void vp.offsetWidth;
    vp.classList.add(cls);
    setTimeout(() => vp.classList.remove(cls), 750);
  }

  async function toggleCamera() {
    Feedback.unlock();
    if (camActive) {
      stopCamera();
      return;
    }
    if (!requirePosConfirmed({
      type: 'camera',
      label: 'この内容でカメラを起動',
      detail: 'カメラ起動前に、今回の開催回と担当レジを確認してください',
      run: () => startCamera()
    })) return;
    await startCamera();
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanBanner('err', 'カメラを利用できません', 'HTTPSで接続しているか確認してください。手入力欄やBluetoothリーダーでも読み取れます。');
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
      document.getElementById('cameraToggleBtn').textContent = 'カメラを停止';
      document.getElementById('switchCamBtn').style.display = 'inline-flex';

      const track = stream.getVideoTracks()[0];
      const torchBtn = document.getElementById('torchBtn');
      if (track && typeof track.getCapabilities === 'function') {
        const caps = track.getCapabilities();
        if (caps && caps.torch) {
          torchBtn.style.display = 'inline-flex';
          camTorchOn = false;
          torchBtn.textContent = 'ライト: OFF';
        } else {
          torchBtn.style.display = 'none';
        }
      }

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
      setScanBanner('err', 'カメラを起動できませんでした', 'カメラ権限を許可するか、下のQR入力欄・Bluetoothリーダーをご利用ください。');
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
    if (ph) ph.style.display = 'flex';
    if (btn) btn.textContent = 'カメラを起動';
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
      document.getElementById('torchBtn').textContent = camTorchOn ? 'ライト: ON' : 'ライト: OFF';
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
    if (now - _lastFrameTime < 140) return;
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
        if (codes && codes.length > 0 && codes[0].rawValue) return codes[0].rawValue;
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
    Feedback.unlock();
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
    if (scanMode === 'sell' && !isPosContextConfirmed()) {
      requirePosConfirmed({
        type: 'scan',
        label: 'この内容でスキャン続行',
        detail: `スキャン保留中（${code}）：確認後にそのままカートへ追加されます`,
        run: () => handleScannedCode(code, false)
      });
      return;
    }
    const now = Date.now();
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
          showScanHud('err', '未登録QR', '登録されていません', code, 1300);
          setScanBanner('err', '未登録のQRコード', `読取値: ${code}`, { pulse: true, countUp: true, badge: '未登録' });
        } else {
          Feedback.inspect();
          flashViewport('flash-inspect');
          const pName = info.product ? info.product.name : '不明な商品';
          const vName = info.variant ? info.variant.name : '不明な種類';
          const activeHold = store.getActiveQrHold(info.qr);
          const stShort = info.qr.status === 'sold' ? '販売済' : (info.qr.status === 'void' ? '無効化済' : (activeHold ? `会計中(${activeHold.staffName || '他レジ'})` : '未販売'));
          const stDetail = info.qr.status === 'sold'
            ? `販売済（${info.qr.soldBy || ''} ${formatTimeShort(info.qr.soldAt)}）`
            : (info.qr.status === 'void'
              ? '無効化済'
              : (activeHold ? `他レジ会計中（${activeHold.staffName || '不明'} ${formatTimeShort(activeHold.at)}）` : '未販売'));
          const remainText = info.product && info.variant
            ? (info.product.type === 'random' ? ` ／ 箱残り ${info.variant.boxStock}・控え ${info.variant.reserveStock}` : ` ／ 在庫 ${info.variant.stock}`)
            : '';
          const secTag = (info.variant && info.variant.isSecret) ? ' [シークレット]' : '';
          showScanHud('inspect', `中身確認 · ${stShort}${secTag}`, vName, `${pName}${remainText}`, 1200);
          setScanBanner('inspect', `[確認] ${pName} / ${vName}${secTag}`, `ID: ${code} ｜ ${stDetail}${remainText}`, { pulse: true, countUp: true, badge: '中身確認' });
          if (activeHold) {
            const subEl = document.getElementById('scanResultSub');
            if (subEl) {
              subEl.innerHTML += ` <button class="btn btn-ghost btn-sm" style="margin-left:6px;padding:0.1rem 0.45rem;color:var(--m-err)" data-code="${escHtml(code)}" onclick="MerchApp.forceReleaseHold(this.dataset.code)">仮確保を強制解除</button>`;
            }
          }
        }
        return;
      }

      const res = await store.holdQrForCart(code, cartItems, { deviceId, staffName: currentStaffName });

      if (res.ok) {
        cartItems.push(res.item);
        Feedback.success();
        flashViewport('flash-ok');
        renderSubtotal(true);
        renderPosTab();
        const { total, count } = evaluateCart();
        const stockLabel = res.product.type === 'random' ? `箱残り ${res.remainAfterCart}` : `在庫残り ${res.remainAfterCart}`;
        const secPrefix = (res.variant && res.variant.isSecret) ? ' · シークレット' : '';
        showScanHud('ok', `カート追加（${count}点目${secPrefix}）`, res.variant.name, `${formatYen(res.item.price)} · 合計 ${formatYen(total)}`, 900);
        setScanBanner('ok', `${res.product.name} / ${res.variant.name}${res.variant && res.variant.isSecret ? ' [シークレット]' : ''}  ${formatYen(res.item.price)}`, `カートに追加（計${count}点・${formatYen(total)}） ｜ ${stockLabel} ｜ お預かり入力後に「会計を確定」`, { pulse: true, countUp: true, badge: res.variant && res.variant.isSecret ? 'カート追加 · シークレット' : 'カート追加' });
      } else {
        Feedback.error();
        flashViewport('flash-err');
        const reasonMap = {
          already_sold: { badge: '二重スキャン防止', main: 'すでに販売済' },
          held_by_other: { badge: '別端末で読取済', main: '別レジで会計中' },
          in_cart: { badge: '重複スキャン', main: 'すでにカート内' },
          out_of_stock: { badge: '在庫不足（追加不可）', main: res.product && res.product.type === 'random' ? '箱在庫不足' : '在庫切れ' },
          archived: { badge: '販売停止中', main: 'アーカイブ中の商品' },
          void: { badge: '無効QR', main: '無効化されたQR' },
          not_found: { badge: '未登録QR', main: '未登録のQR' }
        };
        const rm = reasonMap[res.reason] || { badge: '読取エラー', main: '読み取り不可' };
        let hudSub = res.code || '';
        if (res.reason === 'already_sold' && res.variant) {
          hudSub = `${res.variant.name}（${res.soldBy || ''}${res.soldAt ? ' ' + formatTimeShort(res.soldAt) : ''}）`;
        } else if (res.reason === 'held_by_other' && res.variant) {
          hudSub = `${res.variant.name}（${res.heldByStaff || '他レジ'} が読取中）`;
        } else if (res.reason === 'in_cart' && res.variant) {
          hudSub = `${res.variant.name}（${res.code}）`;
        } else if (res.reason === 'out_of_stock' && res.variant) {
          hudSub = (res.otherStaffs && res.otherStaffs.length > 0)
            ? `${res.variant.name}（${res.otherStaffs.join('・')} が会計中）`
            : `${res.variant.name} · 在庫タブから補充してください`;
        } else if (res.variant) {
          hudSub = `${res.product ? res.product.name + ' / ' : ''}${res.variant.name}`;
        }
        showScanHud('err', rm.badge, rm.main, hudSub, 1450);
        const extra = res.product && res.variant ? `${res.product.name} / ${res.variant.name} — ` : '';
        setScanBanner('err', `${rm.main}（ブロック）`, `${extra}${res.message}`, { pulse: true, countUp: true, badge: rm.badge });
      }
    } finally {
      scanBusy = false;
    }
  }

  // --- Tap / Manual Add to Cart (全商品リアルタイム在庫枠仮確保) ---
  async function tapSell(productId, variantId, method = 'tap') {
    Feedback.unlock();
    if (!requirePosConfirmed({
      type: 'tap',
      label: 'この内容でカートに追加',
      detail: '商品追加前に、今回の開催回と担当レジを確認してください（確認後に自動でカートへ追加されます）',
      run: () => tapSell(productId, variantId, method)
    })) return;
    const tapKey = `${productId}::${variantId}`;
    const now = Date.now();
    if (method === 'tap' && tapKey === lastTapKey && (now - lastTapAt) < 250) return;
    lastTapKey = tapKey;
    lastTapAt = now;

    const res = await store.holdDirectForCart({ productId, variantId, method }, cartItems, {
      deviceId,
      staffName: currentStaffName
    });
    if (res.ok) {
      cartItems.push(res.item);
      Feedback.success();
      renderSubtotal(true);
      renderPosTab();
      const { total, count } = evaluateCart();
      const stockLabel = res.product.type === 'random' ? `箱残り ${res.remainAfterCart}` : `在庫残り ${res.remainAfterCart}`;
      setScanBanner(
        'ok',
        `${res.product.name} / ${res.variant.name}  ${formatYen(res.item.price)}`,
        `カートに追加（計${count}点・${formatYen(total)}） ｜ ${stockLabel} ｜ お預かり入力後に「会計を確定」`,
        { pulse: true, countUp: true, badge: method === 'manual' ? '手動追加' : 'カート追加' }
      );
      showToast(`${res.product.name} / ${res.variant.name} をカートに追加しました`, 'success');
    } else {
      Feedback.error();
      flashViewport('flash-err');
      const isOut = res.reason === 'out_of_stock';
      if (isOut) {
        const label = res.product && res.product.type === 'random' ? '箱在庫不足' : '在庫切れ';
        const sub = (res.otherStaffs && res.otherStaffs.length > 0)
          ? `${res.variant ? res.variant.name : ''}（${res.otherStaffs.join('・')} が会計中）`
          : (res.variant ? `${res.variant.name} · 補充してください` : '');
        showScanHud('err', '在庫不足（追加不可）', label, sub, 1400);
        setScanBanner('err', `${label}（ブロック）`, res.message, { pulse: true, countUp: true, badge: '在庫不足' });
      }
      showToast(res.message || 'カートに追加できませんでした', 'error');
    }
  }

  async function undoSale(saleId) {
    const res = await store.cancelSale(saleId, currentStaffName);
    if (res.ok) {
      renderAll();
      showToast(`${res.sale.productName} / ${res.sale.variantName} を取り消しました`, 'info');
    } else {
      showToast(res.message || '取り消しできませんでした', 'error');
    }
  }

  // --- Render POS Tab ---
  function renderPosTab() {
    const tapWrap = document.getElementById('tapGoodsContainer');
    if (tapWrap) {
      const normalProducts = store.getProducts(false).filter(p => p.type === 'normal');
      if (normalProducts.length === 0) {
        tapWrap.innerHTML = `<div class="text-small">パーカー等の通常グッズを「商品・QR印刷」タブから追加すると、ここに販売ボタンが表示されます。</div>`;
      } else {
        tapWrap.innerHTML = normalProducts.map(prod => {
          const vars = store.getVariants(prod);
          const btns = vars.map(v => {
            const price = store.getVariantPrice(prod, v);
            const rawStock = Number(v.stock) || 0;
            const holdStats = store.getVariantHoldStats(v, deviceId);
            const inMyCart = getInCartCount(prod.id, v.id);
            const effStock = rawStock - Math.max(inMyCart, holdStats.mine) - holdStats.others;
            const cls = effStock <= 0 ? 'soldout' : (effStock <= (prod.lowStockThreshold || 2) ? 'low' : '');
            const cartBadge = inMyCart > 0 ? `<span class="tap-cart-pill tnum">+${inMyCart}</span>` : '';
            const stockText = effStock <= 0 ? (holdStats.others > 0 && inMyCart === 0 ? '会計中' : '売切') : `残 ${effStock}`;
            return `<button class="tap-item-btn ${cls}" ${effStock <= 0 ? 'disabled' : ''} onclick="MerchApp.tapSell('${escHtml(prod.id)}','${escHtml(v.id)}','tap')">
              <span class="tap-item-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span>${cartBadge}</span>
              <span class="tap-item-meta tnum"><span>${formatYen(price)}</span><span>${stockText}</span></span>
            </button>`;
          }).join('');
          return `<div class="tap-product-block">
            <div class="tap-product-header">
              <span>${escHtml(prod.name)}</span>
              <span class="text-small tnum">${formatYen(prod.price)}〜</span>
            </div>
            <div class="tap-grid">${btns}</div>
          </div>`;
        }).join('');
      }
    }

    const recentWrap = document.getElementById('recentSalesList');
    if (recentWrap) {
      const list = store.getSales({ sessionId: currentSessionId, includeCancelled: true }).slice(0, 8);
      if (list.length === 0) {
        recentWrap.innerHTML = `<div class="text-small">この開催回の販売履歴はまだありません</div>`;
      } else {
        recentWrap.innerHTML = list.map(s => `
          <div class="recent-row ${s.cancelled ? 'cancelled' : ''}">
            <div style="min-width:0;flex:1">
              <div class="flex items-center gap-xs" style="min-width:0;font-weight:600">
                <span class="color-dot" style="background:${escHtml(s.variantColor || '#7cb9cc')}"></span>
                <span class="truncate">${escHtml(s.productName)} / ${escHtml(s.variantName)}</span>
                ${s.isFree ? `<span class="m-tag free" style="height:18px;padding:0 5px;font-size:0.65rem;flex-shrink:0">無料</span>` : ''}
              </div>
              <div class="text-small tnum" style="font-size:0.74rem">
                ${formatTimeShort(s.timestamp)} ｜ ${escHtml(s.staffName)} ｜ ${s.isFree ? `¥0${s.freeReason ? ` (${escHtml(s.freeReason)})` : ''}` : formatYen(s.price)}${s.qrCode ? ` ｜ ${escHtml(s.qrCode)}` : ''}
              </div>
            </div>
            ${s.cancelled
              ? `<span class="m-tag err">取消済</span>`
              : `<button class="btn btn-ghost btn-sm" style="color:var(--m-err);padding:0.2rem 0.5rem" onclick="MerchApp.undoSale('${escHtml(s.id)}')">取消</button>`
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
      filterEl.innerHTML = `<option value="all">すべての商品（${products.length}）</option>` +
        products.map(p => `<option value="${escHtml(p.id)}" ${p.id === prevVal ? 'selected' : ''}>${escHtml(p.name)}（${p.type === 'random' ? 'ランダム' : '通常'}）</option>`).join('');
    }
    const targetList = (filterEl && filterEl.value && filterEl.value !== 'all')
      ? products.filter(p => p.id === filterEl.value)
      : products;

    const wrap = document.getElementById('stockContainer');
    if (!wrap) return;

    if (products.length === 0) {
      wrap.innerHTML = `<div class="m-card empty-state" style="padding:40px 20px">
        <p style="margin-bottom:14px">まだ商品が登録されていません。「商品・QR印刷」タブから追加してください。</p>
        <button class="btn btn-primary btn-sm" onclick="MerchApp.switchTab('setup')">商品を追加する</button>
      </div>`;
      return;
    }

    wrap.innerHTML = targetList.map(prod => {
      const vars = store.getVariants(prod);
      const lowTh = prod.lowStockThreshold ?? 2;

      if (prod.type === 'random') {
        const stats = store.getRandomDropStats(prod);
        const sumTotal = stats.totalAll;
        const sumBox = stats.boxTotal;
        const sumReserve = vars.reduce((a, v) => a + (v.reserveStock || 0), 0);
        const sumSold = stats.soldAll;
        const zeroCount = vars.filter(v => (v.boxStock || 0) <= 0).length;

        const cards = vars.map(v => {
          const box = Number(v.boxStock) || 0;
          const res = Number(v.reserveStock) || 0;
          const sold = Number(v.soldCount) || 0;
          const heldCnt = store.getVariantHoldStats(v, '').total;
          const vStat = stats.byVariant[v.id] || { boxPct: 0, totalPct: 0 };
          let cardCls = v.isSecret ? 'is-secret' : '';
          let boxCls = 'box-ok';
          let badge = '';
          if (box < 0) {
            cardCls += ' status-neg'; boxCls = 'box-neg';
            badge = `<span class="m-tag warn">投入漏れ</span>`;
          } else if (box === 0) {
            cardCls += ' status-zero'; boxCls = 'box-zero';
            badge = `<span class="m-tag err">箱 0</span>`;
          } else if (box <= lowTh) {
            cardCls += ' status-low'; boxCls = 'box-low';
            badge = `<span class="m-tag warn">残少</span>`;
          }
          const secretBadge = v.isSecret ? `<span class="m-tag secret" style="height:19px;padding:0 6px;font-size:0.67rem">シークレット</span>` : '';
          const heldBadge = heldCnt > 0 ? `<span class="m-tag accent">会計中 ${heldCnt}</span>` : '';
          const rateChip = `<span class="vsc-rate-chip ${v.isSecret ? 'secret' : ''} tnum" title="現在の箱内排出率（全体設計: ${formatPercent(vStat.totalPct)}）">排出 ${formatPercent(vStat.boxPct)}</span>`;
          return `<div class="variant-stock-card ${cardCls.trim()}">
            <div class="vsc-head">
              <div class="vsc-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span></div>
              <div class="flex items-center gap-xs" style="flex-shrink:0">${heldBadge}${badge}</div>
            </div>
            <div class="flex items-center justify-between gap-xs flex-wrap" style="font-size:0.72rem;color:var(--m-ink-3)">
              <div class="flex items-center gap-xs flex-wrap">${secretBadge}${rateChip}</div>
              <span class="tnum">設計 ${formatPercent(vStat.totalPct)}</span>
            </div>
            <div class="vsc-nums tnum">
              <div class="vsc-num-box ${boxCls}"><div class="k">箱の中</div><div class="n">${box}</div></div>
              <div class="vsc-num-box"><div class="k">手元</div><div class="n">${res}</div></div>
              <div class="vsc-num-box"><div class="k">販売済</div><div class="n">${sold}</div></div>
            </div>
            <div class="vsc-actions">
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',1)" ${res <= 0 ? 'disabled' : ''}>+1 投入</button>
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',5)" ${res <= 0 ? 'disabled' : ''}>+5 投入</button>
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.moveVariantBox('${escHtml(prod.id)}','${escHtml(v.id)}',-1)" ${box - heldCnt <= 0 ? 'disabled' : ''}>-1 回収</button>
            </div>
          </div>`;
        }).join('');

        // 箱内リアルタイム排出率パネル
        let dropPanelHtml = '';
        if (stats.hasSecret) {
          const boxOddsStr = stats.boxSecretOdds ? ` · ${formatOdds(stats.boxSecretOdds)}` : '';
          const totalOddsStr = stats.totalSecretOdds ? ` (${formatOdds(stats.totalSecretOdds)})` : '';
          dropPanelHtml = `<div class="drop-rate-panel tnum">
            <div class="drop-rate-head">
              <span class="drop-rate-main">箱内シークレット排出率 <strong>${formatPercent(stats.boxSecretPct)}</strong> <span style="font-weight:600;color:var(--m-ink-2)">(${stats.boxSecret}/${stats.boxTotal}枚${boxOddsStr})</span></span>
              <span class="drop-rate-sub">通常 ${formatPercent(stats.boxNormalPct)} (${stats.boxNormal}枚) ｜ 全体設計 ${formatPercent(stats.totalSecretPct)}${totalOddsStr}</span>
            </div>
            <div class="drop-rate-bar">
              <div class="drop-rate-bar-normal" style="width:${stats.boxNormalPct.toFixed(2)}%"></div>
              <div class="drop-rate-bar-secret" style="width:${stats.boxSecretPct.toFixed(2)}%"></div>
            </div>
          </div>`;
        } else if (vars.length > 0) {
          const pcts = vars.map(v => (stats.byVariant[v.id] ? stats.byVariant[v.id].boxPct : 0));
          const minP = Math.min(...pcts);
          const maxP = Math.max(...pcts);
          const rangeText = sumBox > 0
            ? (Math.abs(maxP - minP) < 0.05 ? `全${vars.length}種 均等 ${formatPercent(maxP)}` : `各種 ${formatPercent(minP)}〜${formatPercent(maxP)}`)
            : '箱の中が0枚です';
          dropPanelHtml = `<div class="drop-rate-panel tnum" style="padding:8px 12px">
            <div class="drop-rate-head">
              <span style="font-size:0.78rem;font-weight:600;color:var(--m-ink-2)">現在の箱内排出率：${rangeText}</span>
              <span class="drop-rate-sub">シークレット枠は「商品・QR印刷」タブで設定できます</span>
            </div>
          </div>`;
        }

        // 一括投入の対象スコープ（シークレットがある場合は誤投入防止のためデフォルト「通常のみ」）
        const curScope = bulkScopeByProd[prod.id] || (stats.hasSecret ? 'normal' : 'all');
        const scopeSelectHtml = stats.hasSecret
          ? `<select class="form-select bulk-scope-select" id="bulkScope_${escHtml(prod.id)}" onchange="MerchApp.onBulkScopeChange('${escHtml(prod.id)}', this.value)">
              <option value="normal" ${curScope === 'normal' ? 'selected' : ''}>通常のみ</option>
              <option value="all" ${curScope === 'all' ? 'selected' : ''}>全種（シークレット含）</option>
              <option value="secret" ${curScope === 'secret' ? 'selected' : ''}>シークレットのみ</option>
            </select>`
          : '';
        const bulkBtnLabel = stats.hasSecret
          ? (curScope === 'normal' ? '通常種を一括投入' : (curScope === 'secret' ? 'シークレットを一括投入' : '全種を一括投入'))
          : '全種を一括投入';

        // シークレット目標排出率(%)から自動投入バー
        let secretTargetHtml = '';
        if (stats.hasSecret) {
          const defaultPct = secretTargetPctByProd[prod.id] !== undefined
            ? secretTargetPctByProd[prod.id]
            : (stats.totalSecretPct > 0 && stats.totalSecretPct < 95 ? Number((Math.round(stats.totalSecretPct * 10) / 10).toFixed(1)) : 5);
          secretTargetPctByProd[prod.id] = defaultPct;
          const plan = store.calcSecretInjectPlan(prod, defaultPct);
          const previewText = _formatSecretPlanPreview(plan);
          const canApply = Boolean(plan.ok && plan.totalAdd > 0);
          secretTargetHtml = `<div class="secret-target-bar">
            <div class="secret-target-controls">
              <div class="bulk-bar-group">
                <span style="font-size:0.8rem;font-weight:700;color:var(--m-ink);white-space:nowrap">シークレット目標率</span>
                <input type="number" class="form-input tnum" id="secretTargetPct_${escHtml(prod.id)}" value="${defaultPct}" min="0.1" max="94" step="0.5" inputmode="decimal" oninput="MerchApp.updateSecretTargetPreview('${escHtml(prod.id)}')">
                <span style="font-size:0.8rem;font-weight:600;color:var(--m-ink-2)">%</span>
              </div>
              <div class="secret-target-chips">
                <button type="button" class="cash-chip tnum" onclick="MerchApp.setSecretTargetPct('${escHtml(prod.id)}', 3)">3%</button>
                <button type="button" class="cash-chip tnum" onclick="MerchApp.setSecretTargetPct('${escHtml(prod.id)}', 5)">5%</button>
                <button type="button" class="cash-chip tnum" onclick="MerchApp.setSecretTargetPct('${escHtml(prod.id)}', 10)">10%</button>
              </div>
            </div>
            <span class="secret-target-preview tnum" id="secretTargetPreview_${escHtml(prod.id)}">${escHtml(previewText)}</span>
            <button type="button" class="btn btn-secondary btn-sm" id="secretTargetApplyBtn_${escHtml(prod.id)}" onclick="MerchApp.injectSecretByTargetRate('${escHtml(prod.id)}')" ${canApply ? '' : 'disabled'}>目標%で投入</button>
          </div>`;
        }

        return `<div class="m-card mb-md">
          <div class="m-section-head">
            <div class="flex items-center gap-sm flex-wrap">
              <span class="m-section-title" style="font-size:1.05rem">${escHtml(prod.name)}</span>
              <span class="m-tag accent">ランダム</span>
              ${stats.hasSecret ? `<span class="m-tag secret tnum">シークレット ${formatPercent(stats.boxSecretPct)}</span>` : ''}
              <span class="m-tag tnum">${formatYen(prod.price)}</span>
            </div>
            <span class="m-section-sub tnum">${vars.length}種 ／ 箱0枚: <strong style="color:${zeroCount > 0 ? 'var(--m-err)' : 'var(--m-ok)'}">${zeroCount}種</strong></span>
          </div>
          <div class="stock-summary-strip tnum">
            <div class="mini-stat"><div class="lbl">箱の中</div><div class="val accent">${sumBox}</div></div>
            <div class="mini-stat"><div class="lbl">手元（控え）</div><div class="val">${sumReserve}</div></div>
            <div class="mini-stat"><div class="lbl">販売済</div><div class="val ok">${sumSold}</div></div>
            <div class="mini-stat"><div class="lbl">発注総数</div><div class="val">${sumTotal}</div></div>
          </div>
          ${dropPanelHtml}
          <div class="bulk-bar">
            <div class="bulk-bar-group">
              <span style="font-size:0.82rem;font-weight:600;color:var(--m-ink-2);white-space:nowrap">箱へ一括投入</span>
              ${scopeSelectHtml}
            </div>
            <div class="bulk-bar-group">
              <span style="font-size:0.8rem;color:var(--m-ink-3);white-space:nowrap">各種</span>
              <input type="number" class="form-input tnum" id="bulkQty_${escHtml(prod.id)}" value="10" min="1" inputmode="numeric">
              <span style="font-size:0.8rem;color:var(--m-ink-3);white-space:nowrap">枚</span>
            </div>
            <div class="bulk-bar-btns">
              <button class="btn btn-primary btn-sm" id="bulkInjectBtn_${escHtml(prod.id)}" onclick="MerchApp.bulkInject('${escHtml(prod.id)}', false)">${bulkBtnLabel}</button>
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.bulkInject('${escHtml(prod.id)}', true)">箱0枚のみ補充</button>
            </div>
          </div>
          ${secretTargetHtml}
          <div class="variant-stock-grid">${cards}</div>
        </div>`;
      } else {
        const sumStock = vars.reduce((a, v) => a + (v.stock || 0), 0);
        const sumSold = vars.reduce((a, v) => a + (v.soldCount || 0), 0);
        const sumTotal = vars.reduce((a, v) => a + (v.totalStock || 0), 0);
        const cards = vars.map(v => {
          const st = Number(v.stock) || 0;
          const sold = Number(v.soldCount) || 0;
          const heldCnt = store.getVariantHoldStats(v, '').total;
          const price = store.getVariantPrice(prod, v);
          const cardCls = st < 0 ? 'status-neg' : (st === 0 ? 'status-zero' : (st <= lowTh ? 'status-low' : ''));
          const numCls = st < 0 ? 'box-neg' : (st === 0 ? 'box-zero' : (st <= lowTh ? 'box-low' : 'box-ok'));
          const heldBadge = heldCnt > 0 ? `<span class="m-tag accent">会計中 ${heldCnt}</span>` : '';
          return `<div class="variant-stock-card ${cardCls}">
            <div class="vsc-head">
              <div class="vsc-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span>${escHtml(v.name)}</div>
              <div class="flex items-center gap-xs">${heldBadge}<span class="text-small tnum">${formatYen(price)}</span></div>
            </div>
            <div class="vsc-nums tnum" style="grid-template-columns:repeat(2,1fr)">
              <div class="vsc-num-box ${numCls}"><div class="k">在庫</div><div class="n">${st}</div></div>
              <div class="vsc-num-box"><div class="k">販売済</div><div class="n">${sold}</div></div>
            </div>
            <div class="vsc-actions">
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',1)">+1</button>
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',5)">+5</button>
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.adjustNormal('${escHtml(prod.id)}','${escHtml(v.id)}',-1)" ${st - heldCnt <= 0 ? 'disabled' : ''}>-1</button>
            </div>
          </div>`;
        }).join('');

        return `<div class="m-card mb-md">
          <div class="m-section-head">
            <div class="flex items-center gap-sm flex-wrap">
              <span class="m-section-title" style="font-size:1.05rem">${escHtml(prod.name)}</span>
              <span class="m-tag ok">通常</span>
              <span class="m-tag tnum">${formatYen(prod.price)}</span>
            </div>
            <span class="m-section-sub tnum">在庫 ${sumStock} ／ 販売済 ${sumSold} ／ 総数 ${sumTotal}</span>
          </div>
          <div class="variant-stock-grid">${cards}</div>
        </div>`;
      }
    }).join('');

    const logsWrap = document.getElementById('stockLogsContainer');
    if (logsWrap) {
      const logs = store.getStockLogs(50);
      if (logs.length === 0) {
        logsWrap.innerHTML = `<div class="text-small">操作履歴はありません</div>`;
      } else {
        const actLabel = { inject: '箱へ投入', return: '控えへ回収', adjust: '在庫調整' };
        logsWrap.innerHTML = `<table class="data-table m-card-table">
          <thead><tr><th>日時</th><th>商品 / 種類</th><th>操作</th><th>枚数</th><th>担当</th></tr></thead>
          <tbody>${logs.map(l => `<tr>
            <td class="tnum mc-meta">${formatDateTime(l.timestamp)}</td>
            <td class="col-wrap mc-title">${escHtml(l.productName)} / ${escHtml(l.variantName)}</td>
            <td class="col-wrap mc-meta">${actLabel[l.action] || l.action}${l.note ? ` <span class="text-small">(${escHtml(l.note)})</span>` : ''}</td>
            <td class="tnum mc-price" style="font-weight:700">${l.qty > 0 ? '+' + l.qty : l.qty}</td>
            <td class="mc-meta">${escHtml(l.staffName)}</td>
          </tr>`).join('')}</tbody>
        </table>`;
      }
    }
  }

  async function moveVariantBox(prodId, varId, qty) {
    const r = await store.moveToBox(prodId, varId, qty, currentStaffName, qty > 0 ? '個別補充' : '個別回収');
    if (r.moved === 0) {
      showToast(qty > 0 ? '手元在庫が0枚です' : '回収できる空き箱在庫がありません（会計中分は回収不可）', 'error');
    } else {
      showToast(r.moved > 0 ? `箱へ +${r.moved}枚 投入しました` : `控えへ ${Math.abs(r.moved)}枚 回収しました`, 'success');
    }
  }

  function _formatSecretPlanPreview(plan) {
    if (!plan || !plan.ok) return (plan && plan.message) || '目標排出率を入力してください';
    if (plan.alreadyReached) {
      return `現在すでに ${formatPercent(plan.projectedPct)}（目標以上）です`;
    }
    if (plan.totalAdd <= 0) {
      return `シークレットの手元在庫が0枚です（必要 +${plan.neededAdd}枚）`;
    }
    const oddsStr = plan.projectedOdds ? ` · ${formatOdds(plan.projectedOdds)}` : '';
    const shortStr = plan.shortage > 0 ? `（手元上限まで / 不足${plan.shortage}枚）` : '';
    return `あと +${plan.totalAdd}枚投入 → ${formatPercent(plan.projectedPct)} (${plan.projectedSecret}/${plan.projectedTotal}枚${oddsStr})${shortStr}`;
  }

  function onBulkScopeChange(prodId, scope) {
    bulkScopeByProd[prodId] = scope;
    const btn = document.getElementById('bulkInjectBtn_' + prodId);
    if (btn) {
      btn.textContent = scope === 'normal' ? '通常種を一括投入' : (scope === 'secret' ? 'シークレットを一括投入' : '全種を一括投入');
    }
  }

  function updateSecretTargetPreview(prodId) {
    const prod = store.getState().products[prodId];
    const input = document.getElementById('secretTargetPct_' + prodId);
    const prevEl = document.getElementById('secretTargetPreview_' + prodId);
    const btnEl = document.getElementById('secretTargetApplyBtn_' + prodId);
    if (!prod || !input) return;
    const pct = parseFloat(input.value);
    secretTargetPctByProd[prodId] = isNaN(pct) ? '' : pct;
    const plan = store.calcSecretInjectPlan(prod, pct);
    if (prevEl) prevEl.textContent = _formatSecretPlanPreview(plan);
    if (btnEl) btnEl.disabled = !(plan.ok && plan.totalAdd > 0);
  }

  function setSecretTargetPct(prodId, pct) {
    const input = document.getElementById('secretTargetPct_' + prodId);
    if (input) input.value = String(pct);
    secretTargetPctByProd[prodId] = pct;
    updateSecretTargetPreview(prodId);
  }

  async function injectSecretByTargetRate(prodId) {
    const input = document.getElementById('secretTargetPct_' + prodId);
    const pct = parseFloat(input ? input.value : String(secretTargetPctByProd[prodId] || 5));
    const r = await store.applySecretTargetRate(prodId, pct, currentStaffName);
    if (!r.ok) {
      showToast(r.message || '投入できませんでした', 'error');
      return;
    }
    if (r.totalMoved <= 0) {
      showToast(_formatSecretPlanPreview(r), 'info');
      return;
    }
    const oddsStr = r.actualSecretOdds ? ` (${formatOdds(r.actualSecretOdds)})` : '';
    showToast(`シークレットを +${r.totalMoved}枚投入しました（現在 ${formatPercent(r.actualSecretPct)}${oddsStr}）`, 'success');
  }

  async function bulkInject(prodId, onlyZeroBox) {
    const input = document.getElementById('bulkQty_' + prodId);
    const qty = parseInt(input ? input.value : '10', 10);
    if (!qty || qty <= 0) {
      showToast('1以上の枚数を入力してください', 'error');
      return;
    }
    const scopeEl = document.getElementById('bulkScope_' + prodId);
    const scope = scopeEl ? scopeEl.value : 'all';
    const r = await store.bulkMoveToBox(prodId, qty, currentStaffName, onlyZeroBox, scope);
    if (r.totalMoved === 0) {
      showToast(onlyZeroBox ? '補充対象の箱0枚種類がありませんでした' : '対象種類の手元在庫が不足しています', 'info');
    } else {
      const note = r.partialTypes > 0 ? `（${r.partialTypes}種は控え残数まで投入）` : '';
      showToast(`${r.movedTypes}種に計${r.totalMoved}枚投入しました${note}`, 'success');
    }
  }

  async function adjustNormal(prodId, varId, delta) {
    const r = await store.adjustNormalStock(prodId, varId, delta, currentStaffName);
    if (!r || r.adjusted === 0) {
      showToast('在庫を減らせません（0未満、または他レジ会計中です）', 'error');
      return;
    }
    showToast(`在庫を ${delta > 0 ? '+' + delta : delta} 調整しました`, 'success');
  }

  // --- Render Sales Tab ---
  function renderSalesTab() {
    const products = store.getProducts(true);
    const allSales = Object.values(store.getState().sales || {});
    const staffNames = Array.from(new Set([
      ...(store.getState().settings.staffPresets || []),
      ...allSales.map(s => s.staffName).filter(Boolean)
    ]));

    const fSess = document.getElementById('salesFilterSession');
    const fStaff = document.getElementById('salesFilterStaff');
    const fProd = document.getElementById('salesFilterProduct');
    const fKind = document.getElementById('salesFilterKind');
    const showCanc = document.getElementById('salesShowCancelled');

    const prevSess = fSess ? (fSess.value || currentSessionId || 'all') : 'all';
    const prevStaff = fStaff ? (fStaff.value || 'all') : 'all';
    const prevProd = fProd ? (fProd.value || 'all') : 'all';

    if (fSess) {
      fSess.innerHTML = buildSessionOptionsHtml(prevSess, true);
    }
    if (fStaff) {
      fStaff.innerHTML = `<option value="all">全担当レジ</option>` +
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
      saleKind: fKind ? fKind.value : 'all',
      includeCancelled: Boolean(showCanc && showCanc.checked)
    };

    const validSales = store.getSales({ ...filter, includeCancelled: false });
    const displaySales = store.getSales(filter);
    const cancelledCount = store.getSales({ ...filter, includeCancelled: true }).length - validSales.length;

    const totalRev = validSales.reduce((a, s) => a + (Number(s.price) || 0), 0);
    const totalQty = validSales.length;
    const freeSales = validSales.filter(s => Boolean(s.isFree));
    const freeQty = freeSales.length;
    const paidQty = totalQty - freeQty;
    const freeOriginalVal = freeSales.reduce((a, s) => a + (Number(s.originalPrice != null ? s.originalPrice : s.price) || 0), 0);
    const qrQty = validSales.filter(s => s.method === 'qr').length;

    const kpi = document.getElementById('salesKpiGrid');
    if (kpi) {
      kpi.innerHTML = `
        <div class="kpi-card primary"><div class="k">売上合計</div><div class="v tnum">${formatYen(totalRev)}</div>${freeQty > 0 ? `<div class="sub tnum">無料配布分 定価計 ${formatYen(freeOriginalVal)}</div>` : ''}</div>
        <div class="kpi-card"><div class="k">販売・配布点数</div><div class="v tnum">${totalQty}点</div>${freeQty > 0 ? `<div class="sub tnum">有料 ${paidQty}点 · 無料 ${freeQty}点</div>` : ''}</div>
        <div class="kpi-card"><div class="k">QR販売</div><div class="v tnum">${qrQty}点</div></div>
        <div class="kpi-card"><div class="k">取り消し</div><div class="v tnum" style="color:var(--m-ink-3)">${cancelledCount}件</div></div>
      `;
    }

    const byStaff = {};
    validSales.forEach(s => {
      const k = s.staffName || '不明';
      if (!byStaff[k]) byStaff[k] = { staff: k, count: 0, freeCount: 0, amount: 0 };
      byStaff[k].count++;
      if (s.isFree) byStaff[k].freeCount++;
      byStaff[k].amount += Number(s.price) || 0;
    });
    const staffRows = Object.values(byStaff).sort((a, b) => b.amount - a.amount || b.count - a.count);
    const staffWrap = document.getElementById('salesByStaffContainer');
    if (staffWrap) {
      if (staffRows.length === 0) {
        staffWrap.innerHTML = `<div class="text-small">売上データがありません</div>`;
      } else {
        staffWrap.innerHTML = `<table class="data-table">
          <thead><tr><th>担当レジ</th><th style="text-align:right">点数</th><th style="text-align:right">売上合計</th></tr></thead>
          <tbody>
            ${staffRows.map(r => `<tr>
              <td style="font-weight:600">${escHtml(r.staff)}</td>
              <td class="tnum" style="text-align:right">${r.count}点${r.freeCount > 0 ? ` <span class="text-small">(無料${r.freeCount})</span>` : ''}</td>
              <td class="tnum" style="text-align:right;font-weight:700">${formatYen(r.amount)}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
      }
    }

    const stateProducts = store.getState().products || {};
    const isSaleSecret = (s) => {
      const p = stateProducts[s.productId];
      const v = p && p.variants && p.variants[s.variantId];
      return Boolean((v && v.isSecret) || s.isSecret);
    };

    const byVar = {};
    let randomSoldTotal = 0;
    let randomSecretSold = 0;
    let hasSecretRandomInScope = false;
    validSales.forEach(s => {
      const sec = isSaleSecret(s);
      if (s.productType === 'random') {
        randomSoldTotal++;
        if (sec) randomSecretSold++;
        const p = stateProducts[s.productId];
        if (p && store.getVariants(p).some(v => v.isSecret)) hasSecretRandomInScope = true;
      }
      const k = `${s.productId}::${s.variantId}`;
      if (!byVar[k]) byVar[k] = { label: `${s.productName} / ${s.variantName}`, color: s.variantColor || '#7cb9cc', isSecret: sec, count: 0, freeCount: 0, amount: 0 };
      byVar[k].count++;
      if (s.isFree) byVar[k].freeCount++;
      byVar[k].amount += Number(s.price) || 0;
    });
    const varRows = Object.values(byVar).sort((a, b) => b.count - a.count);
    const maxCnt = varRows.length ? varRows[0].count : 1;
    const varWrap = document.getElementById('salesByVariantContainer');
    if (varWrap) {
      if (varRows.length === 0) {
        varWrap.innerHTML = `<div class="text-small">売上データがありません</div>`;
      } else {
        const secretSummaryHtml = (hasSecretRandomInScope || randomSecretSold > 0) && randomSoldTotal > 0
          ? `<div class="drop-rate-panel tnum" style="padding:8px 10px;margin-bottom:12px">
              <div class="drop-rate-head">
                <span class="drop-rate-main" style="font-size:0.78rem">シークレット排出実績 <strong>${formatPercent((randomSecretSold / randomSoldTotal) * 100)}</strong></span>
                <span class="drop-rate-sub">${randomSecretSold} / ${randomSoldTotal}点${randomSecretSold > 0 ? ` (${formatOdds(randomSoldTotal / randomSecretSold)})` : ''}</span>
              </div>
            </div>`
          : '';
        varWrap.innerHTML = secretSummaryHtml + varRows.slice(0, 25).map(r => `
          <div style="margin-bottom:10px">
            <div class="flex justify-between items-center" style="font-size:0.83rem;gap:6px">
              <span class="flex items-center gap-xs" style="min-width:0;flex:1"><span class="color-dot" style="background:${escHtml(r.color)}"></span><span class="truncate">${escHtml(r.label)}</span>${r.isSecret ? `<span class="m-tag secret" style="height:18px;padding:0 6px;font-size:0.66rem;flex-shrink:0">シークレット</span>` : ''}</span>
              <span class="tnum" style="white-space:nowrap;flex-shrink:0"><strong>${r.count}点</strong>${r.freeCount > 0 ? `<span class="text-small"> (無料${r.freeCount})</span>` : ''} · ${formatYen(r.amount)}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.round((r.count / maxCnt) * 100)}%;background:${escHtml(r.color)}"></div></div>
          </div>
        `).join('');
      }
    }

    const histWrap = document.getElementById('salesHistoryContainer');
    const cntEl = document.getElementById('salesHistoryCount');
    if (cntEl) cntEl.textContent = `${displaySales.length}件`;
    if (histWrap) {
      if (displaySales.length === 0) {
        histWrap.innerHTML = `<div class="text-small">該当する販売履歴はありません</div>`;
      } else {
        histWrap.innerHTML = `<table class="data-table m-card-table">
          <thead><tr><th>日時</th><th>開催回</th><th>商品 / 種類</th><th>方法</th><th>担当</th><th style="text-align:right">金額</th><th style="text-align:center">操作</th></tr></thead>
          <tbody>${displaySales.slice(0, 200).map(s => {
            const freeBadge = s.isFree
              ? ` <span class="m-tag free" style="height:18px;padding:0 6px;font-size:0.66rem">無料${s.freeReason ? ` · ${escHtml(s.freeReason)}` : ''}</span>`
              : '';
            const priceCell = s.isFree
              ? `<span class="cart-price-free">¥0</span>${(Number(s.originalPrice) || 0) > 0 ? ` <span class="text-small" style="text-decoration:line-through;font-weight:400">${formatYen(s.originalPrice)}</span>` : ''}`
              : formatYen(s.price);
            return `
            <tr style="${s.cancelled ? 'opacity:0.48;text-decoration:line-through' : ''}">
              <td class="tnum mc-meta">${formatDateTime(s.timestamp)}</td>
              <td class="col-wrap mc-meta">${escHtml(store.getSessionName(s.sessionId, s.sessionName))}</td>
              <td class="col-wrap mc-title"><span class="color-dot" style="background:${escHtml(s.variantColor || '#7cb9cc')}"></span> ${escHtml(s.productName)} / ${escHtml(s.variantName)}${freeBadge}</td>
              <td class="tnum mc-meta">${s.method === 'qr' ? `QR (${escHtml(s.qrCode || '')})` : (s.method === 'tap' ? 'タップ' : '手動')}</td>
              <td class="mc-meta">${escHtml(s.staffName)}</td>
              <td class="tnum mc-price" style="text-align:right;font-weight:600">${priceCell}</td>
              <td class="mc-actions-inline" style="text-align:center">${s.cancelled
                ? `<span class="m-tag err">取消済</span>`
                : `<button class="btn btn-ghost btn-sm" style="color:var(--m-err);padding:0.2rem 0.5rem" onclick="MerchApp.undoSale('${escHtml(s.id)}')">取消</button>`
              }</td>
            </tr>`;
          }).join('')}</tbody>
        </table>`;
      }
    }
  }

  function exportSalesCsv() {
    const fSess = document.getElementById('salesFilterSession');
    const fStaff = document.getElementById('salesFilterStaff');
    const fProd = document.getElementById('salesFilterProduct');
    const fKind = document.getElementById('salesFilterKind');
    const count = store.exportSalesCsv({
      sessionId: fSess ? fSess.value : 'all',
      staffName: fStaff ? fStaff.value : 'all',
      productId: fProd ? fProd.value : 'all',
      saleKind: fKind ? fKind.value : 'all'
    });
    showToast(`${count}件の売上CSVをダウンロードしました`, 'success');
  }

  // --- Setup Tab ---
  function isEditingSetupInput() {
    const active = document.activeElement;
    const setupList = document.getElementById('setupProductsList');
    return Boolean(active && setupList && setupList.contains(active) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName));
  }

  function renderSetupTab(force = false) {
    if (force || !isEditingSetupInput()) renderSetupProductsList();
    renderQrSection();
  }

  function renderSetupProductsList() {
    const wrap = document.getElementById('setupProductsList');
    if (!wrap) return;
    const products = store.getProducts(true);
    if (products.length === 0) {
      wrap.innerHTML = `<div class="text-small" style="padding:20px 0;text-align:center">商品がまだありません。右上のボタンから追加してください。</div>`;
      return;
    }

    wrap.innerHTML = products.map(prod => {
      const vars = store.getVariants(prod);
      const qrCounts = store.getQrCountsByVariant(prod.id);
      const isRandom = prod.type === 'random';
      const stats = isRandom ? store.getRandomDropStats(prod) : null;

      const rows = vars.map(v => {
        const qc = qrCounts[v.id] || { total: 0, available: 0, sold: 0 };
        const vStat = stats && stats.byVariant[v.id] ? stats.byVariant[v.id] : null;
        const secretTd = isRandom
          ? `<td class="ve-secret" style="white-space:nowrap">
              <label class="secret-check-label">
                <input type="checkbox" ${v.isSecret ? 'checked' : ''} onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{isSecret:this.checked})">
                <span>シークレット</span>
              </label>
              <span class="secret-rate-pill tnum">${vStat ? `設計 ${formatPercent(vStat.totalPct)}` : ''}</span>
            </td>`
          : '';
        return `<tr class="${isRandom ? '' : 'is-normal-row'}">
          <td class="ve-color"><input type="color" value="${escHtml(v.color || '#7cb9cc')}" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{color:this.value})"></td>
          <td class="ve-name"><input type="text" class="form-input" value="${escHtml(v.name)}" placeholder="種類・サイズ名" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{name:this.value})"></td>
          <td class="ve-stock" data-label="総数" style="width:90px"><input type="number" class="form-input tnum" value="${v.totalStock}" min="0" inputmode="numeric" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{totalStock:this.value})"></td>
          <td class="ve-price" data-label="個別単価（任意）" style="width:96px"><input type="number" class="form-input tnum" value="${v.priceOverride != null ? v.priceOverride : ''}" placeholder="${prod.price}" min="0" inputmode="numeric" onchange="MerchApp.editVariant('${escHtml(prod.id)}','${escHtml(v.id)}',{priceOverride:this.value})"></td>
          ${secretTd}
          <td class="ve-status tnum" style="white-space:nowrap;font-size:0.76rem;color:var(--m-ink-2)">
            ${isRandom ? `箱${v.boxStock} / 控${v.reserveStock} / 売${v.soldCount}` : `残${v.stock} / 売${v.soldCount}`}
            ${qc.total > 0 ? ` ｜ QR: 有効${qc.available} / 済${qc.sold}` : ''}
          </td>
          <td class="ve-del"><button class="btn btn-ghost btn-sm" style="color:var(--m-err)" onclick="MerchApp.removeVariant('${escHtml(prod.id)}','${escHtml(v.id)}')" title="削除">✕</button></td>
        </tr>`;
      }).join('');

      let setupDropPanel = '';
      if (isRandom && stats) {
        if (stats.hasSecret) {
          const oddsStr = stats.totalSecretOdds ? ` · ${formatOdds(stats.totalSecretOdds)}` : '';
          setupDropPanel = `<div class="drop-rate-panel tnum">
            <div class="drop-rate-head">
              <span class="drop-rate-main">全体設計 シークレット排出率 <strong>${formatPercent(stats.totalSecretPct)}</strong> <span style="font-weight:600;color:var(--m-ink-2)">(${stats.totalSecret}/${stats.totalAll}枚${oddsStr})</span></span>
              <span class="drop-rate-sub">通常 ${stats.normalTypeCount}種 ${stats.totalNormal}枚 (${formatPercent(stats.totalNormalPct)}) ｜ シークレット ${stats.secretTypeCount}種</span>
            </div>
            <div class="drop-rate-bar">
              <div class="drop-rate-bar-normal" style="width:${stats.totalNormalPct.toFixed(2)}%"></div>
              <div class="drop-rate-bar-secret" style="width:${stats.totalSecretPct.toFixed(2)}%"></div>
            </div>
          </div>`;
        } else {
          setupDropPanel = `<div class="drop-rate-panel tnum" style="padding:8px 12px">
            <div class="drop-rate-head">
              <span style="font-size:0.78rem;font-weight:600;color:var(--m-ink-2)">全体総数 ${stats.totalAll}枚（${vars.length}種）</span>
              <span class="drop-rate-sub">いずれかの種類で「シークレット」をONにすると排出率（%）を自動計算します</span>
            </div>
          </div>`;
        }
      }

      return `<details class="prod-accordion" style="${prod.archived ? 'opacity:0.6' : ''}" ${!prod.archived ? 'open' : ''}>
        <summary>
          <div class="flex items-center gap-sm flex-wrap">
            <span>${escHtml(prod.name)}</span>
            <span class="m-tag ${isRandom ? 'accent' : 'ok'}">${isRandom ? 'ランダム' : '通常'}</span>
            ${isRandom && stats && stats.hasSecret ? `<span class="m-tag secret tnum">シークレット ${stats.secretTypeCount}種 · ${formatPercent(stats.totalSecretPct)}</span>` : ''}
            ${prod.archived ? `<span class="m-tag err">アーカイブ</span>` : ''}
          </div>
          <span class="m-section-sub tnum">${formatYen(prod.price)} · ${vars.length}種</span>
        </summary>
        <div class="prod-accordion-body">
          <div class="form-row mb-md">
            <div>
              <label class="m-label-xs">商品名</label>
              <input type="text" class="form-input" style="height:34px;padding:0 10px;font-size:0.86rem" value="${escHtml(prod.name)}" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{name:this.value})">
            </div>
            <div>
              <label class="m-label-xs">基本単価（円）</label>
              <input type="number" class="form-input tnum" style="height:34px;padding:0 10px;font-size:0.86rem" value="${prod.price}" min="0" step="50" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{price:this.value})">
            </div>
            <div>
              <label class="m-label-xs">残少アラート閾値（枚以下）</label>
              <input type="number" class="form-input tnum" style="height:34px;padding:0 10px;font-size:0.86rem" value="${prod.lowStockThreshold ?? 2}" min="0" onchange="MerchApp.editProductMeta('${escHtml(prod.id)}',{lowStockThreshold:this.value})">
            </div>
          </div>

          ${setupDropPanel}

          <div class="table-scroll">
            <table class="variant-edit-table">
              <thead><tr><th>色</th><th>種類・サイズ名</th><th>総数</th><th>個別単価</th>${isRandom ? '<th>枠 / 設計率</th>' : ''}<th>現在状況</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>

          <div class="flex flex-wrap justify-between gap-sm mt-sm">
            <div class="flex flex-wrap gap-xs">
              <button class="btn btn-secondary btn-sm" onclick="MerchApp.addQuickVariant('${escHtml(prod.id)}', false)">種類・サイズを追加</button>
              ${isRandom ? `<button class="btn btn-secondary btn-sm" onclick="MerchApp.addQuickVariant('${escHtml(prod.id)}', true)">シークレット種を追加</button>` : ''}
            </div>
            <div class="flex gap-xs">
              <button class="btn btn-ghost btn-sm" onclick="MerchApp.toggleArchiveProduct('${escHtml(prod.id)}', ${!prod.archived})">${prod.archived ? 'アーカイブ解除' : 'アーカイブ'}</button>
              <button class="btn btn-danger btn-sm" onclick="MerchApp.removeProduct('${escHtml(prod.id)}')">削除</button>
            </div>
          </div>
        </div>
      </details>`;
    }).join('');
  }

  async function quickCreateSticker15() {
    const p = await store.createStickerPreset(300, 15, 100);
    showToast(`「${p.name}」（15種×100枚）を作成しました`, 'success');
    renderSetupTab(true);
  }

  function openProductModal() {
    document.getElementById('newProdName').value = '';
    document.getElementById('newProdType').value = 'random';
    document.getElementById('newProdPrice').value = '300';
    const sc = document.getElementById('newProdSecretCount');
    const ss = document.getElementById('newProdSecretStock');
    if (sc) sc.value = '0';
    if (ss) ss.value = '10';
    onNewProdTypeChange();
    openModal('productModal');
  }

  function updateNewProdDropPreview() {
    const el = document.getElementById('newProdDropPreview');
    if (!el) return;
    const cnt = Math.max(1, Math.min(100, parseInt((document.getElementById('newProdVarCount') || {}).value, 10) || 1));
    const each = Math.max(0, parseInt((document.getElementById('newProdEachStock') || {}).value, 10) || 0);
    const secCnt = Math.max(0, Math.min(30, parseInt((document.getElementById('newProdSecretCount') || {}).value, 10) || 0));
    const secEach = Math.max(0, parseInt((document.getElementById('newProdSecretStock') || {}).value, 10) || 0);
    const normalSum = cnt * each;
    const secSum = secCnt * secEach;
    const total = normalSum + secSum;
    if (secCnt > 0 && total > 0) {
      const pct = (secSum / total) * 100;
      const odds = secSum > 0 ? formatOdds(total / secSum) : '-';
      el.innerHTML = `設計合計 <strong>${total}枚</strong>（通常 ${cnt}種 ${normalSum}枚 ／ シークレット ${secCnt}種 ${secSum}枚）<br>シークレット設計排出率：<strong style="color:var(--m-warn)">${formatPercent(pct)}</strong>（${odds}）`;
    } else if (secCnt > 0) {
      el.textContent = `合計 ${cnt + secCnt}種（通常 ${cnt}種 ＋ シークレット ${secCnt}種）`;
    } else {
      const eachPct = cnt > 0 && total > 0 ? formatPercent(100 / cnt) : '0%';
      el.textContent = `設計合計 ${total}枚（通常 ${cnt}種 · 各種均等 ${eachPct}）`;
    }
  }

  function onNewProdTypeChange() {
    const type = document.getElementById('newProdType').value;
    document.getElementById('newProdRandomOpts').style.display = type === 'random' ? 'block' : 'none';
    document.getElementById('newProdNormalOpts').style.display = type === 'normal' ? 'block' : 'none';
    document.getElementById('newProdPrice').value = type === 'random' ? '300' : '3000';
    if (type === 'random') updateNewProdDropPreview();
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
        variants.push({ name: `デザイン ${String(i + 1).padStart(2, '0')}`, totalStock: each, isSecret: false });
      }
      const secCnt = Math.max(0, Math.min(30, parseInt((document.getElementById('newProdSecretCount') || {}).value, 10) || 0));
      const secEach = Math.max(0, parseInt((document.getElementById('newProdSecretStock') || {}).value, 10) || 0);
      for (let i = 0; i < secCnt; i++) {
        variants.push({
          name: secCnt === 1 ? 'シークレット' : `シークレット ${String(i + 1).padStart(2, '0')}`,
          color: '#c9953c',
          totalStock: secEach,
          isSecret: true
        });
      }
    } else {
      const raw = document.getElementById('newProdNormalVars').value.trim() || '標準';
      const names = raw.split(/[,、\n]/).map(s => s.trim()).filter(Boolean);
      const each = Math.max(0, parseInt(document.getElementById('newProdNormalStock').value, 10) || 0);
      variants = (names.length ? names : ['標準']).map(n => ({ name: n, totalStock: each }));
    }

    await store.createProduct({ name, type, price, variants });
    closeModal('productModal');
    showToast(`「${name}」を追加しました`, 'success');
    renderSetupTab(true);
  }

  async function editProductMeta(prodId, patch) {
    await store.updateProductMeta(prodId, patch);
    showToast('商品設定を保存しました', 'success');
  }

  async function editVariant(prodId, varId, patch) {
    try {
      await store.updateVariant(prodId, varId, patch);
      showToast('種類を更新しました', 'success');
      if (patch.isSecret !== undefined || patch.totalStock !== undefined) {
        renderSetupTab(true);
      }
    } catch (e) {
      showToast(e.message || '更新できませんでした', 'error');
      renderSetupTab(true);
    }
  }

  async function addQuickVariant(prodId, isSecret = false) {
    const prod = store.getState().products[prodId];
    if (!prod) return;
    const allVars = store.getVariants(prod);
    const nextNum = allVars.length + 1;
    const nextSecNum = allVars.filter(v => v.isSecret).length + 1;
    await store.addVariant(prodId, {
      name: prod.type === 'random'
        ? (isSecret ? (nextSecNum === 1 ? 'シークレット' : `シークレット ${String(nextSecNum).padStart(2, '0')}`) : `デザイン ${String(nextNum).padStart(2, '0')}`)
        : `種類 ${nextNum}`,
      totalStock: prod.type === 'random' ? (isSecret ? 10 : 100) : 10,
      isSecret: prod.type === 'random' && Boolean(isSecret)
    });
    showToast(isSecret ? 'シークレット種類を追加しました' : '種類を追加しました', 'success');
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
        ? products.map(p => `<option value="${escHtml(p.id)}" ${p.id === prev ? 'selected' : ''}>${escHtml(p.name)}（${p.type === 'random' ? '個別QR' : '固定QR'}）</option>`).join('')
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
    if (normalOptWrap) normalOptWrap.style.display = (prod && prod.type === 'normal') ? 'flex' : 'none';
    if (!prod) { wrap.innerHTML = ''; return; }

    const vars = store.getVariants(prod);
    const qrCounts = store.getQrCountsByVariant(prod.id);
    const defaultQty = prod.type === 'random' ? 20 : 1;

    vars.forEach(v => { if (qrBatchCounts[v.id] === undefined) qrBatchCounts[v.id] = defaultQty; });
    const totalSelected = vars.reduce((a, v) => a + (parseInt(qrBatchCounts[v.id], 10) || 0), 0);

    wrap.innerHTML = `
      <div class="bulk-bar" style="margin-bottom:8px">
        <div class="bulk-bar-group">
          <span class="tnum" style="font-size:0.82rem;font-weight:700">発行枚数（計 ${totalSelected}枚）</span>
          <input type="number" class="form-input tnum" id="qrBulkAllCount" value="${defaultQty}" min="0" max="500" inputmode="numeric">
        </div>
        <div class="bulk-bar-btns">
          <button class="btn btn-secondary btn-sm" onclick="MerchApp.setAllQrCounts()">全種に一括セット</button>
          ${prod.type === 'random' ? `<button class="btn btn-ghost btn-sm" onclick="MerchApp.setRemainingQrCounts()">未発行分を自動セット</button>` : ''}
        </div>
      </div>
      <div class="qr-count-grid">
        ${vars.map(v => {
          const issued = (qrCounts[v.id] && (qrCounts[v.id].available + qrCounts[v.id].sold)) || 0;
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border:1px solid var(--m-border);border-radius:7px;background:var(--m-subtle);min-width:0">
            <div style="min-width:0;flex:1;font-size:0.8rem">
              <div class="truncate" style="font-weight:600"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span> ${escHtml(v.name)}${v.isSecret ? ` <span class="m-tag secret" style="height:17px;padding:0 5px;font-size:0.64rem;margin-left:3px">シークレット</span>` : ''}</div>
              <div class="tnum" style="font-size:0.7rem;color:var(--m-ink-3)">発行済 ${issued} / 総数 ${v.totalStock}</div>
            </div>
            <input type="number" class="form-input tnum" style="width:64px;height:32px;padding:0 6px;text-align:center;font-size:0.84rem;flex-shrink:0" min="0" max="500" inputmode="numeric"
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
          <div class="flex justify-between items-center gap-xs">
            <span class="t-name">${escHtml(t.name)}</span>
            ${t.isCustom ? `<span style="color:var(--m-err);font-size:0.74rem" onclick="event.stopPropagation(); MerchApp.deleteCustomTpl('${escHtml(t.id)}')">削除</span>` : ''}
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
      pageWidth: Math.min(500, Math.max(10, num('ftPageW', 210))),
      pageHeight: Math.min(500, Math.max(10, num('ftPageH', 297))),
      cols: Math.min(20, Math.max(1, Math.round(num('ftCols', 5)))),
      rows: Math.min(50, Math.max(1, Math.round(num('ftRows', 13)))),
      labelWidth: Math.min(250, Math.max(8, num('ftLabelW', 38.1))),
      labelHeight: Math.min(250, Math.max(8, num('ftLabelH', 21.2))),
      marginTop: Math.max(0, num('ftMarginT', 10.7)),
      marginLeft: Math.max(0, num('ftMarginL', 4.75)),
      gapX: Math.max(0, num('ftGapX', 2.54)),
      gapY: Math.max(0, num('ftGapY', 0)),
      qrSize: Math.min(240, Math.max(6, num('ftQrSize', 16))),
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
    showToast(`テンプレート「${name}」を保存しました`, 'success');
    renderQrTemplateGrids();
  }

  async function deleteCustomTpl(id) {
    await store.deleteCustomQrTemplate(id);
    if (selectedPaperTplId === id) selectPaperTemplate('aone_65');
    showToast('テンプレートを削除しました', 'info');
    renderQrTemplateGrids();
  }

  function computeStickerLayout(code, tpl, styleId, opts = {}) {
    const isHorizontal = !tpl.isCircle && (tpl.labelWidth >= tpl.labelHeight * 1.25);
    const hasText = styleId !== 'qr_only' || opts.showVariantName;

    const lineSpecs = [];
    if (styleId === 'qr_brand' && opts.brandText) {
      lineSpecs.push({ text: opts.brandText, pt: tpl.labelHeight < 15 ? 5 : 6.5, weight: 800, ls: false, isMono: false });
    }
    if (opts.showVariantName && opts.variantName) {
      lineSpecs.push({ text: opts.variantName, pt: tpl.labelHeight < 15 ? 4.8 : 6, weight: 700, ls: false, isMono: false });
    }
    if (styleId === 'qr_id' || styleId === 'qr_brand') {
      lineSpecs.push({ text: code, pt: tpl.labelHeight < 15 ? 4.5 : 5.5, weight: 400, ls: true, isMono: true });
    }

    const ptToMm = 25.4 / 72;
    const textBlockMm = lineSpecs.reduce((sum, l) => sum + l.pt * ptToMm * 1.25, 0);
    let maxQr;
    if (tpl.isCircle) {
      const diameter = Math.min(tpl.labelWidth, tpl.labelHeight);
      const inscribed = diameter * 0.68;
      maxQr = Math.max(6, Math.min(tpl.qrSize, hasText ? Math.max(6, inscribed - textBlockMm * 0.85) : inscribed));
    } else {
      maxQr = Math.max(6, Math.min(tpl.qrSize, tpl.labelWidth - 2, tpl.labelHeight - 2));
    }
    const qrMm = (!tpl.isCircle && hasText && !isHorizontal)
      ? Math.max(6, Math.min(maxQr, tpl.labelHeight - textBlockMm - 2.2))
      : maxQr;

    return { isHorizontal, hasText, lineSpecs, qrMm };
  }

  function buildStickerInnerHtml(code, tpl, styleId, opts = {}) {
    const pxPerMm = typeof opts.pxPerMm === 'number' && opts.pxPerMm > 0 ? opts.pxPerMm : null;
    const { isHorizontal, hasText, lineSpecs, qrMm } = computeStickerLayout(code, tpl, styleId, opts);
    const ptToMm = 25.4 / 72;

    const svg = generateQrSvg(code, 'M');
    const qrDim = pxPerMm
      ? `${(qrMm * pxPerMm).toFixed(2)}px`
      : `${qrMm.toFixed(2)}mm`;
    const qrHtml = `<div style="width:${qrDim};height:${qrDim};flex-shrink:0">${svg}</div>`;

    if (!hasText || lineSpecs.length === 0) return qrHtml;

    const lines = lineSpecs.map(l => {
      const fSize = pxPerMm
        ? `${(l.pt * ptToMm * pxPerMm).toFixed(2)}px`
        : `${l.pt}pt`;
      const weightCss = l.weight !== 400 ? `font-weight:${l.weight};` : '';
      const lsCss = l.ls ? 'letter-spacing:0.03em;' : '';
      return `<div style="${weightCss}font-size:${fSize};${lsCss}">${escHtml(l.text)}</div>`;
    });
    return `${qrHtml}<div class="print-label-meta" style="text-align:${isHorizontal ? 'left' : 'center'}">${lines.join('')}</div>`;
  }

  function computeFitPxPerMm(tpl, wrapEl) {
    const availW = wrapEl && wrapEl.clientWidth > 0 ? wrapEl.clientWidth : Math.min(global.innerWidth - 56, 480);
    // 1円玉比較や寸法表記を含めて全媒体で同じ比率・見やすいサイズに統一
    const maxStickerW = Math.max(130, Math.min(250, availW - 44));
    const maxStickerH = 148;
    const baseScale = 4.6; // 標準表示の基本倍率（最小フォント制限回避＆くっきり視認可能）
    let scale = baseScale;
    if (tpl.labelWidth * scale > maxStickerW) scale = Math.min(scale, maxStickerW / tpl.labelWidth);
    if (tpl.labelHeight * scale > maxStickerH) scale = Math.min(scale, maxStickerH / tpl.labelHeight);
    const maxDim = Math.max(tpl.labelWidth, tpl.labelHeight);
    if (maxDim * scale < 78) scale = Math.min(maxStickerW / tpl.labelWidth, maxStickerH / tpl.labelHeight, 78 / maxDim);
    return Math.max(0.5, scale);
  }

  function buildQrStageHtml(c, sampleCode, opts, pxPerMm) {
    const isHorizontal = !c.isCircle && (c.labelWidth >= c.labelHeight * 1.25);
    const wPx = (c.labelWidth * pxPerMm).toFixed(2);
    const hPx = (c.labelHeight * pxPerMm).toFixed(2);
    const padPx = (0.8 * pxPerMm).toFixed(2);
    const gapPx = ((isHorizontal ? 1.5 : 0.5) * pxPerMm).toFixed(2);
    const gridPx = (10 * pxPerMm).toFixed(2);
    const coinNum = 20 * pxPerMm;
    const coinPx = coinNum.toFixed(2);
    const coinInsideHtml = coinNum >= 48
      ? `<span>1円玉</span><span>20mm</span>`
      : (coinNum >= 28 ? `<span>20mm</span>` : '');
    const coinCaption = coinNum >= 48 ? '比較ガイド' : '1円玉 (20mm)';

    const inner = buildStickerInnerHtml(sampleCode, c, selectedStyleId, {
      ...opts,
      pxPerMm
    });

    return `<div class="qr-preview-stage is-grid" id="qrPreviewStage" style="background-size:${gridPx}px ${gridPx}px">
      <div class="qr-dim-wrap">
        <div class="qr-dim-tag tnum">幅 ${c.labelWidth} mm</div>
        <div class="qr-dim-row">
          <div class="qr-sample-sticker ${c.isCircle ? 'is-circle' : ''}"
            style="width:${wPx}px;height:${hPx}px;padding:${padPx}px;flex-direction:${isHorizontal ? 'row' : 'column'};gap:${gapPx}px">
            ${inner}
          </div>
          <div class="qr-dim-tag tnum" style="writing-mode:vertical-rl">${c.labelHeight} mm</div>
        </div>
      </div>
      <div class="qr-coin-ref" title="実物サイズ比較用（1円玉＝直径20mm）">
        <div class="qr-coin-circle tnum" style="width:${coinPx}px;height:${coinPx}px">${coinInsideHtml}</div>
        <div class="qr-dim-tag tnum">${coinCaption}</div>
      </div>
    </div>`;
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

    const btnFit = document.getElementById('qrPrevModeFit');
    const btnActual = document.getElementById('qrPrevModeActual');
    if (btnFit) btnFit.classList.toggle('active', qrPreviewMode === 'fit');
    if (btnActual) btnActual.classList.toggle('active', qrPreviewMode === 'actual');

    const savedCalib = loadCalibratedPxPerMm();
    const estimatedPx = getEstimatedPxPerMm();
    const pxPerMm = qrPreviewMode === 'actual'
      ? (savedCalib || estimatedPx)
      : computeFitPxPerMm(c, wrap);

    const stickerOpts = {
      brandText,
      showVariantName: showVarName,
      variantName: showVarName ? 'サイズ M' : ''
    };
    const stageHtml = buildQrStageHtml(c, sampleCode, stickerOpts, pxPerMm);

    const scaleRatioPct = Math.round((pxPerMm / (savedCalib || estimatedPx)) * 100);
    const modeInfoHtml = qrPreviewMode === 'actual'
      ? `<div class="flex flex-wrap items-center justify-center gap-xs mt-xs">
          <span class="m-tag ${savedCalib ? 'ok' : 'warn'} tnum">${savedCalib ? `実寸補正済 (${savedCalib.toFixed(2)} px/mm)` : `推定値 ${estimatedPx.toFixed(2)} px/mm（端末差あり）`}</span>
          <button type="button" class="btn btn-secondary btn-sm" style="height:26px;padding:0 10px;font-size:0.74rem" onclick="MerchApp.toggleQrCalib()">${qrCalibOpen ? '実寸合わせを閉じる' : '定規・カードで実寸を合わせる'}</button>
        </div>`
      : `<div class="qr-preview-note">1マス＝10mm方眼 · 1円玉（20mm）と同一比率で表示（目安 ${scaleRatioPct}%）。画面解像度によらず印刷時は常に正確なmm寸法で出力されます。</div>`;

    let calibHtml = '';
    if (qrPreviewMode === 'actual' && qrCalibOpen) {
      const curPx = savedCalib || estimatedPx;
      const barPx = (qrCalibRefMm * curPx).toFixed(1);
      calibHtml = `<div class="qr-calib-panel" id="qrCalibPanel">
        <div class="flex flex-wrap items-center justify-between gap-xs">
          <span style="font-size:0.78rem;font-weight:700;color:var(--m-ink)">画面の実寸合わせ（この端末に保存）</span>
          <div class="qr-preview-modes">
            <button type="button" class="qr-preview-mode-btn ${qrCalibRefMm === 50 ? 'active' : ''}" onclick="MerchApp.setQrCalibRef(50)">定規 50mm</button>
            <button type="button" class="qr-preview-mode-btn ${qrCalibRefMm === 85.6 ? 'active' : ''}" onclick="MerchApp.setQrCalibRef(85.6)">ICカード 85.6mm</button>
          </div>
        </div>
        <div class="qr-preview-note" style="margin-top:4px">画面に${qrCalibRefMm === 50 ? '定規（5cm）' : '交通系ICカード・クレジットカードの横幅（85.6mm）'}を当て、下の枠がぴったり一致するよう調整してください。</div>
        <div class="qr-calib-bar-wrap">
          <div class="qr-calib-bar tnum" id="qrCalibBar" style="width:${barPx}px">
            <span>|</span>
            <span>${qrCalibRefMm} mm</span>
            <span>|</span>
          </div>
        </div>
        <div class="qr-calib-controls">
          <button type="button" class="btn btn-secondary btn-sm" style="height:30px;padding:0 10px" onclick="MerchApp.nudgeQrCalib(-0.1)">-</button>
          <input type="range" id="qrCalibSlider" min="2.0" max="8.5" step="0.01" value="${curPx.toFixed(2)}" oninput="MerchApp.setQrCalibPxPerMm(this.value)">
          <button type="button" class="btn btn-secondary btn-sm" style="height:30px;padding:0 10px" onclick="MerchApp.nudgeQrCalib(0.1)">+</button>
          <span class="tnum" id="qrCalibVal" style="font-size:0.74rem;font-weight:700;color:var(--m-ink-2);min-width:74px;text-align:right">${curPx.toFixed(2)} px/mm</span>
          <button type="button" class="btn btn-ghost btn-sm" style="height:30px;padding:0 8px;font-size:0.74rem" onclick="MerchApp.resetQrCalib()">標準に戻す</button>
        </div>
      </div>`;
    }

    wrap.innerHTML = `${stageHtml}
      <div class="qr-preview-foot">
        <div class="text-small tnum">${c.labelWidth}×${c.labelHeight}mm · QR ${c.qrSize}mm · 1ページ ${c.cols * c.rows}面</div>
        ${modeInfoHtml}
      </div>
      ${calibHtml}`;
  }

  function setQrPreviewMode(mode) {
    qrPreviewMode = mode === 'actual' ? 'actual' : 'fit';
    if (qrPreviewMode === 'actual' && !loadCalibratedPxPerMm()) {
      qrCalibOpen = true; // 未補正で実寸モードを開いたら即調整UIを展開して分かりやすく
    }
    renderQrPreview();
  }

  function toggleQrCalib() {
    qrCalibOpen = !qrCalibOpen;
    renderQrPreview();
  }

  function setQrCalibRef(mm) {
    qrCalibRefMm = Number(mm) === 85.6 ? 85.6 : 50;
    renderQrPreview();
  }

  function setQrCalibPxPerMm(rawVal) {
    const val = Math.min(8.5, Math.max(2.0, parseFloat(rawVal) || CSS_DEFAULT_PX_PER_MM));
    saveCalibratedPxPerMm(val);
    // スライダー操作が途切れないようDOMをインプレース更新
    const bar = document.getElementById('qrCalibBar');
    const valEl = document.getElementById('qrCalibVal');
    const slider = document.getElementById('qrCalibSlider');
    const stage = document.getElementById('qrPreviewStage');
    if (bar) bar.style.width = `${(qrCalibRefMm * val).toFixed(1)}px`;
    if (valEl) valEl.textContent = `${val.toFixed(2)} px/mm`;
    if (slider && document.activeElement !== slider) slider.value = val.toFixed(2);
    if (stage) {
      const prodSel = document.getElementById('qrProductSelect');
      const prod = prodSel ? store.getState().products[prodSel.value] : null;
      const brandText = (document.getElementById('qrBrandText') && document.getElementById('qrBrandText').value) || 'SmileRT';
      const showVarName = Boolean(prod && prod.type === 'normal' && document.getElementById('qrOptShowVariantName') && document.getElementById('qrOptShowVariantName').checked);
      const sampleCode = prod && prod.type === 'normal' ? 'SF7kM4xP' : 'SR7kM4xP';
      const tmp = document.createElement('div');
      tmp.innerHTML = buildQrStageHtml(activeTplConfig, sampleCode, {
        brandText,
        showVariantName: showVarName,
        variantName: showVarName ? 'サイズ M' : ''
      }, val);
      stage.replaceWith(tmp.firstElementChild);
      const tag = document.querySelector('#qrSinglePreview .m-tag');
      if (tag) {
        tag.className = 'm-tag ok tnum';
        tag.textContent = `実寸補正済 (${val.toFixed(2)} px/mm)`;
      }
    } else {
      renderQrPreview();
    }
  }

  function nudgeQrCalib(delta) {
    const cur = loadCalibratedPxPerMm() || getEstimatedPxPerMm();
    setQrCalibPxPerMm(cur + delta);
  }

  function resetQrCalib() {
    saveCalibratedPxPerMm(null);
    showToast('実寸補正を標準値にリセットしました', 'info');
    renderQrPreview();
  }

  function _clearPrintPdfReadyBar() {
    const bar = document.getElementById('printPdfReadyBar');
    if (bar) bar.classList.remove('show');
    if (lastPrintPdfUrl) {
      try { URL.revokeObjectURL(lastPrintPdfUrl); } catch (_) { /* ignore */ }
      lastPrintPdfUrl = '';
    }
    lastPrintPdfBlob = null;
  }

  function openPrintPreviewModal({ title, summary, totalPages, isAlignmentTest = false }) {
    _clearPrintPdfReadyBar();
    printPreviewState = {
      pageIndex: 0,
      totalPages: Math.max(0, totalPages || 0),
      isAlignmentTest: Boolean(isAlignmentTest),
      title: title || '印刷シート確認',
      summary: summary || ''
    };
    const titleEl = document.getElementById('printPreviewTitle');
    const sumEl = document.getElementById('printPreviewSummary');
    const offBar = document.getElementById('printPreviewOffsetBar');
    if (titleEl) titleEl.textContent = printPreviewState.title;
    if (sumEl) sumEl.textContent = printPreviewState.summary;
    if (offBar) {
      offBar.style.display = isAlignmentTest ? 'flex' : 'none';
      if (isAlignmentTest) {
        const ox = document.getElementById('ppOffX');
        const oy = document.getElementById('ppOffY');
        if (ox) ox.value = activeTplConfig.offsetX || 0;
        if (oy) oy.value = activeTplConfig.offsetY || 0;
      }
    }
    openModal('printPreviewModal');
    renderPrintPreviewPage();
    // モーダル表示トランジション後の実幅で念のためフィット再計算
    requestAnimationFrame(() => renderPrintPreviewPage());
  }

  function renderPrintPreviewPage() {
    const canvas = document.getElementById('printPreviewCanvas');
    const printArea = document.getElementById('printArea');
    if (!canvas || !printArea) return;
    const sheets = printArea.querySelectorAll('.print-sheet');
    const total = sheets.length;
    printPreviewState.totalPages = total;

    const pager = document.getElementById('printPreviewPager');
    const ind = document.getElementById('printPageIndicator');
    const prevBtn = document.getElementById('printPrevPageBtn');
    const nextBtn = document.getElementById('printNextPageBtn');

    if (total === 0) {
      canvas.innerHTML = `<div class="text-small">表示できる印刷シートがありません</div>`;
      if (pager) pager.style.display = 'none';
      return;
    }

    const idx = Math.max(0, Math.min(total - 1, printPreviewState.pageIndex));
    printPreviewState.pageIndex = idx;

    if (pager) pager.style.display = total > 1 ? 'inline-flex' : 'none';
    if (ind) ind.textContent = `${idx + 1} / ${total}`;
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= total - 1;

    const c = activeTplConfig;
    const sheetPxW = c.pageWidth * CSS_DEFAULT_PX_PER_MM;
    const sheetPxH = c.pageHeight * CSS_DEFAULT_PX_PER_MM;
    const availW = Math.max(220, (canvas.clientWidth || Math.min(global.innerWidth - 48, 680)) - 26);
    const maxScale = c.pageWidth < 60 ? 3.2 : 1.0; // テプラ等の極小用紙は見やすく拡大、A4は最大100%
    const scale = Math.min(maxScale, availW / sheetPxW);

    const vpW = Math.max(40, Math.round(sheetPxW * scale));
    const vpH = Math.max(40, Math.round(sheetPxH * scale));

    const clone = sheets[idx].cloneNode(true);
    clone.style.transform = `scale(${scale.toFixed(4)})`;

    canvas.innerHTML = '';
    const vp = document.createElement('div');
    vp.className = 'print-sheet-viewport';
    vp.style.width = `${vpW}px`;
    vp.style.height = `${vpH}px`;
    vp.appendChild(clone);
    canvas.appendChild(vp);
  }

  function stepPrintPreviewPage(delta) {
    printPreviewState.pageIndex += delta;
    renderPrintPreviewPage();
  }

  function onPrintPreviewOffsetChange() {
    const ox = parseFloat((document.getElementById('ppOffX') || {}).value);
    const oy = parseFloat((document.getElementById('ppOffY') || {}).value);
    activeTplConfig = {
      ...activeTplConfig,
      offsetX: isNaN(ox) ? 0 : ox,
      offsetY: isNaN(oy) ? 0 : oy
    };
    const ftX = document.getElementById('ftOffX');
    const ftY = document.getElementById('ftOffY');
    if (ftX) ftX.value = activeTplConfig.offsetX;
    if (ftY) ftY.value = activeTplConfig.offsetY;
    if (printPreviewState.isAlignmentTest) {
      _clearPrintPdfReadyBar();
      const pages = renderPrintSheets([], null, true);
      printPreviewState.summary = `${activeTplConfig.name}（${activeTplConfig.pageWidth}×${activeTplConfig.pageHeight}mm / 補正 X:${activeTplConfig.offsetX} Y:${activeTplConfig.offsetY}mm）`;
      const sumEl = document.getElementById('printPreviewSummary');
      if (sumEl) sumEl.textContent = printPreviewState.summary;
      printPreviewState.totalPages = pages;
      renderPrintPreviewPage();
    }
  }

  function downloadPrintPdf() {
    if (!lastPrintSheetSpec || !lastPrintSheetSpec.pages || lastPrintSheetSpec.pages.length === 0) {
      showToast('PDF化する印刷シートがありません', 'error');
      return;
    }
    try {
      // 完全同期で実寸mmベクターPDFを生成（スマホのユーザージェスチャー制限を切らない）
      const blob = buildQrSheetPdf(lastPrintSheetSpec);
      if (lastPrintPdfUrl) {
        try { URL.revokeObjectURL(lastPrintPdfUrl); } catch (_) { /* ignore */ }
      }
      lastPrintPdfBlob = blob;
      lastPrintPdfUrl = URL.createObjectURL(blob);
      const filename = lastPrintSheetSpec.filename || `smilert_qr_${todayStr()}.pdf`;
      const sizeKb = (blob.size / 1024).toFixed(1);

      // どのブラウザ・WebViewでもユーザーが直接タップできるPDFリンクバーを即表示
      const bar = document.getElementById('printPdfReadyBar');
      const msg = document.getElementById('printPdfReadyMsg');
      const openLink = document.getElementById('printPdfOpenLink');
      const saveLink = document.getElementById('printPdfSaveLink');
      if (msg) msg.textContent = `実寸PDF作成済（${lastPrintSheetSpec.pages.length}ページ / ${sizeKb}KB）`;
      if (openLink) openLink.href = lastPrintPdfUrl;
      if (saveLink) {
        saveLink.href = lastPrintPdfUrl;
        saveLink.download = filename;
      }
      if (bar) bar.classList.add('show');

      const triggerDownload = () => {
        const a = document.createElement('a');
        a.href = lastPrintPdfUrl;
        a.download = filename;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 200);
      };

      // スマホ（タッチ端末）でOS標準のファイル共有シートが使える場合は優先起動（AirPrint・ファイル保存・コンビニ印刷アプリへ直結）
      const isTouch = Boolean(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
      if (isTouch && typeof File === 'function' && navigator && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
        const pdfFile = new File([blob], filename, { type: 'application/pdf' });
        if (navigator.canShare({ files: [pdfFile] })) {
          navigator.share({ files: [pdfFile], title: filename }).catch((err) => {
            if (!err || err.name !== 'AbortError') {
              triggerDownload();
            }
          });
          return;
        }
      }

      triggerDownload();
      showToast(`実寸PDFを保存しました（${filename}）`, 'success');
    } catch (err) {
      console.error('PDF build failed:', err);
      showToast('PDFの作成に失敗しました', 'error');
    }
  }

  function executeNativePrint() {
    if (typeof global.print !== 'function') {
      showToast('このブラウザは直接印刷に非対応です。「PDFを保存 / 共有」をご利用ください', 'error');
      return;
    }
    let afterPrintFired = false;
    const onAfter = () => { afterPrintFired = true; };
    global.addEventListener('afterprint', onAfter, { once: true });

    const t0 = performance.now();
    try {
      global.print();
    } catch (_) {
      global.removeEventListener('afterprint', onAfter);
      showToast('直接印刷を開けませんでした。「PDFを保存 / 共有」から印刷してください', 'error');
      return;
    }
    const elapsed = performance.now() - t0;

    // LINE/Instagram/iOS Chrome等のアプリ内・一部スマホブラウザで window.print() が無反応(no-op)だった場合の自動検知
    if (elapsed < 120 && !afterPrintFired) {
      setTimeout(() => {
        global.removeEventListener('afterprint', onAfter);
        if (!afterPrintFired) {
          showToast('このブラウザは直接印刷に非対応のようです。「PDFを保存 / 共有」をお使いください', 'info');
        }
      }, 450);
    } else {
      setTimeout(() => global.removeEventListener('afterprint', onAfter), 1000);
    }
  }

  function renderPrintSheets(items, prod, isAlignmentTest = false) {
    const c = activeTplConfig;
    const pagePerVar = Boolean(document.getElementById('qrOptPagePerVariant') && document.getElementById('qrOptPagePerVariant').checked);
    const showBorder = isAlignmentTest || Boolean(document.getElementById('qrOptShowBorder') && document.getElementById('qrOptShowBorder').checked);
    const brandText = (document.getElementById('qrBrandText') && document.getElementById('qrBrandText').value) || 'SmileRT';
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
      groups.push({ header: `[位置合わせテスト] ${c.name} (${c.labelWidth}×${c.labelHeight}mm / 補正X:${c.offsetX}mm Y:${c.offsetY}mm)`, items: testItems });
    } else if (pagePerVar && prod) {
      const byVar = new Map();
      items.forEach(it => {
        if (!byVar.has(it.variantId)) byVar.set(it.variantId, []);
        byVar.get(it.variantId).push(it);
      });
      byVar.forEach((arr, vid) => {
        const v = prod.variants && prod.variants[vid];
        const secLabel = (v && v.isSecret) ? ' [シークレット]' : '';
        groups.push({ header: `[貼付ガイド] ${prod.name} / ${v ? v.name : vid}${secLabel}（計${arr.length}枚）`, items: arr });
      });
    } else {
      groups.push({ header: prod ? `${prod.name}（計${items.length}枚）` : '', items });
    }

    const isHorizontal = !c.isCircle && (c.labelWidth >= c.labelHeight * 1.25);
    const sheetHtmlList = [];
    const pdfPages = [];

    for (const grp of groups) {
      const pageCount = Math.ceil(grp.items.length / perPage);
      for (let p = 0; p < pageCount; p++) {
        const slice = grp.items.slice(p * perPage, (p + 1) * perPage);
        const pdfCells = [];
        const cellsHtml = slice.map((item, idx) => {
          const col = idx % c.cols;
          const row = Math.floor(idx / c.cols);
          const left = c.marginLeft + (c.offsetX || 0) + col * (c.labelWidth + c.gapX);
          const top = c.marginTop + (c.offsetY || 0) + row * (c.labelHeight + c.gapY);
          const v = prod && prod.variants && prod.variants[item.variantId];
          let content = '';
          if (isAlignmentTest) {
            if (item.isSample) {
              const lay = computeStickerLayout(item.code, c, 'qr_id', {});
              content = buildStickerInnerHtml(item.code, c, 'qr_id', {});
              pdfCells.push({
                leftMm: left, topMm: top, widthMm: c.labelWidth, heightMm: c.labelHeight,
                isCircle: Boolean(c.isCircle), isHorizontal: lay.isHorizontal,
                qrCode: item.code, qrMm: lay.qrMm, lines: lay.lineSpecs
              });
            } else {
              content = `<span style="font-size:6pt;color:#999">${idx + 1}</span>`;
              pdfCells.push({
                leftMm: left, topMm: top, widthMm: c.labelWidth, heightMm: c.labelHeight,
                isCircle: Boolean(c.isCircle), alignTestNumber: idx + 1
              });
            }
          } else {
            const cellOpts = {
              brandText,
              showVariantName: showVarName,
              variantName: v ? v.name : ''
            };
            const lay = computeStickerLayout(item.code, c, selectedStyleId, cellOpts);
            content = buildStickerInnerHtml(item.code, c, selectedStyleId, cellOpts);
            pdfCells.push({
              leftMm: left, topMm: top, widthMm: c.labelWidth, heightMm: c.labelHeight,
              isCircle: Boolean(c.isCircle), isHorizontal: lay.isHorizontal,
              qrCode: item.code, qrMm: lay.qrMm, lines: lay.lineSpecs
            });
          }
          return `<div class="print-label-cell ${showBorder ? 'show-border' : ''} ${c.isCircle ? 'is-circle' : ''}"
            style="left:${left.toFixed(2)}mm;top:${top.toFixed(2)}mm;width:${c.labelWidth}mm;height:${c.labelHeight}mm;flex-direction:${isHorizontal ? 'row' : 'column'};gap:${isHorizontal ? '1.5mm' : '0.5mm'}">
            ${content}
          </div>`;
        }).join('');

        const pageNumText = `${p + 1} / ${pageCount}`;
        const headerHtml = (c.pageHeight >= 100 && grp.header)
          ? `<div class="print-sheet-header"><span>${escHtml(grp.header)}</span><span>${pageNumText}</span></div>`
          : '';

        pdfPages.push({
          headerText: (c.pageHeight >= 100 && grp.header) ? grp.header : '',
          pageNumText,
          cells: pdfCells
        });

        sheetHtmlList.push(`<div class="print-sheet" style="width:${c.pageWidth}mm;height:${c.pageHeight}mm">
          ${headerHtml}
          ${cellsHtml}
        </div>`);
      }
    }

    lastPrintSheetSpec = {
      tpl: { ...c },
      pages: pdfPages,
      showBorder,
      filename: isAlignmentTest
        ? `smilert_align_test_${c.id || 'custom'}_${todayStr()}.pdf`
        : `smilert_qr_${todayStr()}.pdf`
    };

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
      showToast(`${batch.totalCount}枚のQRを発行しました（全${pages}ページ）`, 'success');
      renderSetupTab(true);
      openPrintPreviewModal({
        title: '発行済みQRシート確認',
        summary: `${prod.name} · ${batch.totalCount}枚（全${pages}ページ / ${activeTplConfig.name}）`,
        totalPages: pages,
        isAlignmentTest: false
      });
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
      showToast(`${batch.totalCount}枚のテプラ用CSVを出力しました`, 'success');
      renderSetupTab(true);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function printAlignmentTest() {
    const pages = renderPrintSheets([], null, true);
    openPrintPreviewModal({
      title: '位置合わせテスト確認（発行なし）',
      summary: `${activeTplConfig.name}（${activeTplConfig.pageWidth}×${activeTplConfig.pageHeight}mm / 補正 X:${activeTplConfig.offsetX || 0} Y:${activeTplConfig.offsetY || 0}mm）`,
      totalPages: pages,
      isAlignmentTest: true
    });
  }

  function reprintBatch(batchId) {
    const batch = store.getState().qrBatches[batchId];
    if (!batch) return;
    let prod = store.getState().products[batch.productId];
    if (!prod && batch.variantMeta) {
      prod = {
        id: batch.productId,
        name: batch.productName || '削除済み商品',
        type: batch.productType || (batch.kind === 'fixed' ? 'normal' : 'random'),
        variants: batch.variantMeta
      };
    }
    const pages = renderPrintSheets(batch.codes || [], prod, false);
    openPrintPreviewModal({
      title: '再印刷シート確認',
      summary: `${prod ? prod.name : batch.productName} · ${batch.totalCount}枚（全${pages}ページ / ${activeTplConfig.name}）`,
      totalPages: pages,
      isAlignmentTest: false
    });
  }

  function exportBatchTepra(batchId) {
    try {
      const cnt = store.exportTepraCsv(batchId);
      showToast(`${cnt}件のテプラ用CSVを出力しました`, 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function voidBatch(batchId) {
    if (!confirm('このバッチ内の未販売QRコードを無効化しますか？（販売済みの履歴は残ります）')) return;
    await store.voidBatch(batchId);
    showToast('未販売QRを無効化しました', 'info');
    renderQrBatchesList();
    if (openBatchDetailId === batchId) renderBatchDetailModal(true);
  }

  function onQrBatchFilterChange(mode) {
    qrBatchFilterMode = mode === 'selected' ? 'selected' : 'all';
    renderQrBatchesList();
  }

  function openBatchDetail(batchId) {
    const detail = store.getBatchDetail(batchId);
    if (!detail) {
      showToast('バッチ情報が見つかりませんでした', 'error');
      return;
    }
    openBatchDetailId = batchId;
    batchDetailVarFilter = 'all';
    batchDetailStatusFilter = 'all';
    batchDetailCodeLimit = 100;
    batchDetailCodesOpen = false;
    renderBatchDetailModal(false);
    openModal('qrBatchDetailModal');
  }

  function toggleBatchCodesSection(isOpen) {
    batchDetailCodesOpen = Boolean(isOpen);
    if (batchDetailCodesOpen) renderBatchDetailCodes();
  }

  function onBatchDetailFilterChange() {
    const vf = document.getElementById('batchDetailVarFilter');
    const sf = document.getElementById('batchDetailStatusFilter');
    batchDetailVarFilter = vf ? vf.value : 'all';
    batchDetailStatusFilter = sf ? sf.value : 'all';
    batchDetailCodeLimit = 100;
    renderBatchDetailCodes();
  }

  function loadMoreBatchCodes() {
    batchDetailCodeLimit += 100;
    renderBatchDetailCodes();
  }

  function renderBatchDetailCodes() {
    const wrap = document.getElementById('batchDetailCodesWrap');
    if (!wrap || !openBatchDetailId) return;
    const d = store.getBatchDetail(openBatchDetailId);
    if (!d) return;

    const targetItems = batchDetailVarFilter === 'all'
      ? d.items
      : d.items.filter(it => it.variantId === batchDetailVarFilter);

    if (d.kind === 'fixed') {
      if (targetItems.length === 0) {
        wrap.innerHTML = `<div class="text-small">該当するデータはありません</div>`;
        return;
      }
      wrap.innerHTML = `<div class="table-scroll"><table class="data-table">
        <thead><tr><th>種類・サイズ</th><th>固定QRコード</th><th style="text-align:right">印刷枚数</th></tr></thead>
        <tbody>${targetItems.map(it => `<tr>
          <td><span class="color-dot" style="background:${escHtml(it.color)}"></span> ${escHtml(it.variantName)}</td>
          <td class="tnum" style="font-family:monospace;font-weight:700">${escHtml(it.fixedCode || '-')}</td>
          <td class="tnum" style="text-align:right;font-weight:700">${it.count}枚</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
      return;
    }

    const rows = [];
    targetItems.forEach(it => {
      it.codes.forEach(c => {
        if (batchDetailStatusFilter !== 'all' && c.status !== batchDetailStatusFilter) return;
        rows.push({ ...c, variantName: it.variantName, color: it.color, isSecret: it.isSecret });
      });
    });

    if (rows.length === 0) {
      wrap.innerHTML = `<div class="text-small">条件に一致するQRコードはありません</div>`;
      return;
    }

    const visible = rows.slice(0, batchDetailCodeLimit);
    const statusLabel = (r) => {
      if (r.status === 'sold') {
        const who = r.soldBy ? `${r.soldBy}` : '';
        const when = r.soldAt ? ` ${formatTimeShort(r.soldAt)}` : '';
        return `<span class="m-tag ok">販売済</span>${who || when ? ` <span class="text-small tnum">${escHtml((who + when).trim())}</span>` : ''}`;
      }
      if (r.status === 'held') {
        return `<span class="m-tag accent">会計中</span> <span class="text-small">${escHtml(r.heldByStaff || '')}</span>`;
      }
      if (r.status === 'void') return `<span class="m-tag err">無効</span>`;
      return `<span class="m-tag">未販売</span>`;
    };

    const moreBtn = rows.length > visible.length
      ? `<div class="mt-sm" style="text-align:center"><button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.loadMoreBatchCodes()">さらに表示（残り ${rows.length - visible.length}件）</button></div>`
      : '';

    wrap.innerHTML = `<div class="text-small tnum mb-xs">${rows.length}件中 ${visible.length}件を表示</div>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th>QRコード</th><th>種類</th><th style="text-align:right">連番</th><th>状態</th></tr></thead>
        <tbody>${visible.map(r => `<tr>
          <td class="tnum" style="font-family:monospace;font-weight:700">${escHtml(r.code)}</td>
          <td><span class="color-dot" style="background:${escHtml(r.color)}"></span> ${escHtml(r.variantName)}${r.isSecret ? ` <span class="m-tag secret" style="height:18px;padding:0 5px;font-size:0.65rem">シークレット</span>` : ''}</td>
          <td class="tnum" style="text-align:right">#${r.seq}</td>
          <td>${statusLabel(r)}</td>
        </tr>`).join('')}</tbody>
      </table></div>${moreBtn}`;
  }

  function renderBatchDetailModal(preserveOpenState = false) {
    if (!openBatchDetailId) return;
    const d = store.getBatchDetail(openBatchDetailId);
    const body = document.getElementById('batchDetailBody');
    const footer = document.getElementById('batchDetailFooter');
    const titleEl = document.getElementById('batchDetailTitle');
    if (!body || !footer) return;

    if (!d) {
      closeModal('qrBatchDetailModal');
      return;
    }

    if (titleEl) titleEl.textContent = `QRバッチ発行詳細（${d.totalCount}枚）`;

    const st = d.statusSummary;
    const maxItemCount = d.items.reduce((m, it) => Math.max(m, it.count), 1);

    const summaryStripHtml = d.kind === 'unique'
      ? `<div class="stock-summary-strip batch-detail-strip tnum">
          <div class="mini-stat"><div class="lbl">発行合計</div><div class="val">${d.totalCount}</div></div>
          <div class="mini-stat"><div class="lbl">未販売</div><div class="val accent">${st.available}${st.held > 0 ? `<span style="font-size:0.68rem;font-weight:600;display:block;color:var(--m-ink-3)">会計中 ${st.held}</span>` : ''}</div></div>
          <div class="mini-stat"><div class="lbl">販売済</div><div class="val ok">${st.sold}</div></div>
          <div class="mini-stat"><div class="lbl">無効</div><div class="val" style="color:${st.voidCount > 0 ? 'var(--m-err)' : 'var(--m-ink-3)'}">${st.voidCount}</div></div>
        </div>`
      : `<div class="stock-summary-strip batch-detail-strip strip-3 tnum">
          <div class="mini-stat"><div class="lbl">印刷枚数</div><div class="val">${d.totalCount}</div></div>
          <div class="mini-stat"><div class="lbl">種類数</div><div class="val accent">${d.variantCount}</div></div>
          <div class="mini-stat"><div class="lbl">固定QR数</div><div class="val ok">${st.uniqueFixedCodes}</div></div>
        </div>`;

    const secretPanelHtml = d.hasSecret
      ? `<div class="drop-rate-panel tnum">
          <div class="drop-rate-head">
            <span class="drop-rate-main">バッチ内シークレット比率 <strong>${formatPercent(d.secretPct)}</strong> <span style="font-weight:600;color:var(--m-ink-2)">(${d.secretCount}/${d.totalCount}枚${d.secretCount > 0 ? ` · ${formatOdds(d.totalCount / d.secretCount)}` : ''})</span></span>
            <span class="drop-rate-sub">シークレット ${d.secretTypes}種 ／ 通常 ${d.variantCount - d.secretTypes}種 (${d.totalCount - d.secretCount}枚)</span>
          </div>
          <div class="drop-rate-bar">
            <div class="drop-rate-bar-normal" style="width:${(100 - d.secretPct).toFixed(2)}%"></div>
            <div class="drop-rate-bar-secret" style="width:${d.secretPct.toFixed(2)}%"></div>
          </div>
        </div>`
      : '';

    const itemsHtml = d.items.length === 0
      ? `<div class="text-small mb-md">種類別の内訳データがありません</div>`
      : `<div class="batch-item-list">${d.items.map(it => {
          const barW = Math.max(4, Math.round((it.count / maxItemCount) * 100));
          const subParts = d.kind === 'unique'
            ? [
                `<span>未販売 <strong>${it.available}</strong></span>`,
                it.held > 0 ? `<span style="color:var(--m-accent)">会計中 <strong>${it.held}</strong></span>` : '',
                `<span style="color:var(--m-ok)">販売済 <strong>${it.sold}</strong></span>`,
                it.voidCount > 0 ? `<span style="color:var(--m-err)">無効 <strong>${it.voidCount}</strong></span>` : ''
              ].filter(Boolean).join('')
            : `<span>固定QRコード: <strong style="font-family:monospace">${escHtml(it.fixedCode || '-')}</strong></span>`;

          return `<div class="batch-item-row ${it.isSecret ? 'is-secret' : ''}">
            <div class="batch-item-top">
              <div class="batch-item-name">
                <span class="color-dot" style="background:${escHtml(it.color)}"></span>
                <span class="truncate">${escHtml(it.variantName)}</span>
                ${it.isSecret ? `<span class="m-tag secret" style="height:18px;padding:0 6px;font-size:0.66rem;flex-shrink:0">シークレット</span>` : ''}
                ${it.deleted ? `<span class="m-tag" style="height:18px;padding:0 6px;font-size:0.66rem;flex-shrink:0">削除済</span>` : ''}
              </div>
              <div class="batch-item-qty tnum">${it.count}枚<small>${formatPercent(it.pct)}</small></div>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${barW}%;background:${escHtml(it.color)}"></div></div>
            <div class="batch-item-sub tnum">${subParts}</div>
          </div>`;
        }).join('')}</div>`;

    const varFilterOptions = `<option value="all">すべての種類（${d.variantCount}種）</option>` +
      d.items.map(it => `<option value="${escHtml(it.variantId)}" ${it.variantId === batchDetailVarFilter ? 'selected' : ''}>${escHtml(it.variantName)}（${it.count}枚）</option>`).join('');

    const statusFilterHtml = d.kind === 'unique'
      ? `<select class="form-select" id="batchDetailStatusFilter" onchange="MerchApp.onBatchDetailFilterChange()">
          <option value="all" ${batchDetailStatusFilter === 'all' ? 'selected' : ''}>すべての状態</option>
          <option value="available" ${batchDetailStatusFilter === 'available' ? 'selected' : ''}>未販売のみ（${st.available}）</option>
          <option value="sold" ${batchDetailStatusFilter === 'sold' ? 'selected' : ''}>販売済のみ（${st.sold}）</option>
          ${st.held > 0 ? `<option value="held" ${batchDetailStatusFilter === 'held' ? 'selected' : ''}>会計中のみ（${st.held}）</option>` : ''}
          ${st.voidCount > 0 ? `<option value="void" ${batchDetailStatusFilter === 'void' ? 'selected' : ''}>無効のみ（${st.voidCount}）</option>` : ''}
        </select>`
      : '';

    const shouldBeOpen = preserveOpenState && batchDetailCodesOpen;

    body.innerHTML = `
      <div class="batch-detail-head">
        <div class="batch-detail-title-row">
          <span>${escHtml(d.productName)}</span>
          <span class="m-tag ${d.productType === 'random' ? 'accent' : 'ok'}">${d.productType === 'random' ? 'ランダム' : '通常'}</span>
          <span class="m-tag">${d.kind === 'unique' ? '個別QR' : '固定QR'}</span>
          ${d.voided ? `<span class="m-tag err">無効化済</span>` : ''}
          ${d.productDeleted ? `<span class="m-tag warn">商品削除済</span>` : (d.productArchived ? `<span class="m-tag">アーカイブ中</span>` : '')}
        </div>
        <div class="batch-detail-meta tnum">
          <span>発行日時: ${formatDateTime(d.createdAt)}</span>
          <span>合計: <strong>${d.totalCount}枚</strong>（${d.variantCount}種）</span>
          ${d.note ? `<span>メモ: ${escHtml(d.note)}</span>` : ''}
        </div>
      </div>

      ${summaryStripHtml}
      ${secretPanelHtml}

      <div class="m-section-head" style="margin-bottom:8px">
        <span class="m-section-title" style="font-size:0.88rem">種類・サイズ別の発行内訳</span>
        <span class="m-section-sub tnum">${d.variantCount}種 · 計${d.totalCount}枚</span>
      </div>
      ${itemsHtml}

      <details class="batch-codes-details" id="batchCodesDetails" ${shouldBeOpen ? 'open' : ''} ontoggle="MerchApp.toggleBatchCodesSection(this.open)">
        <summary>発行したQRコード一覧を表示（${d.kind === 'unique' ? `全${d.totalCount}枚` : `${d.variantCount}種`}）</summary>
        <div class="batch-codes-body">
          <div class="batch-codes-filter">
            <select class="form-select" id="batchDetailVarFilter" onchange="MerchApp.onBatchDetailFilterChange()">${varFilterOptions}</select>
            ${statusFilterHtml}
          </div>
          <div id="batchDetailCodesWrap"></div>
        </div>
      </details>
    `;

    const voidBtnHtml = (!d.voided && d.kind === 'unique')
      ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--m-err)" onclick="MerchApp.voidBatch('${escHtml(d.id)}')">未販売QRを無効化</button>`
      : `<span></span>`;

    footer.innerHTML = `
      ${voidBtnHtml}
      <div class="batch-detail-footer-right">
        <button type="button" class="btn btn-ghost btn-sm" onclick="MerchApp.closeModal('qrBatchDetailModal')">閉じる</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.exportBatchTepra('${escHtml(d.id)}')">テプラCSV</button>
        <button type="button" class="btn btn-primary btn-sm" onclick="MerchApp.closeModal('qrBatchDetailModal'); MerchApp.reprintBatch('${escHtml(d.id)}')">再印刷</button>
      </div>
    `;

    if (shouldBeOpen) {
      renderBatchDetailCodes();
    }
  }

  function renderQrBatchesList() {
    const wrap = document.getElementById('qrBatchesContainer');
    if (!wrap) return;
    const prodSel = document.getElementById('qrProductSelect');
    const filterSel = document.getElementById('qrBatchFilterMode');
    if (filterSel) filterSel.value = qrBatchFilterMode;

    const filterProdId = qrBatchFilterMode === 'selected' ? (prodSel ? prodSel.value : '') : 'all';
    const batches = store.getBatches(filterProdId);
    if (batches.length === 0) {
      wrap.innerHTML = `<div class="text-small">${qrBatchFilterMode === 'selected' ? 'この商品の発行済みバッチはまだありません' : '発行済みバッチはまだありません'}</div>`;
      return;
    }
    wrap.innerHTML = `<table class="data-table m-card-table batch-history-table">
      <thead><tr><th>発行日時</th><th>商品・発行内容</th><th style="text-align:right">枚数</th><th>メモ</th><th>操作</th></tr></thead>
      <tbody>${batches.map(b => {
        const d = store.getBatchDetail(b.id);
        if (!d) return '';
        const st = d.statusSummary;
        let statusLine = '';
        if (d.kind === 'unique') {
          const parts = [`未販売 ${st.available}`];
          if (st.held > 0) parts.push(`会計中 ${st.held}`);
          parts.push(`販売済 ${st.sold}`);
          if (st.voidCount > 0) parts.push(`無効 ${st.voidCount}`);
          statusLine = parts.join(' · ');
        } else {
          statusLine = `固定QR ${st.uniqueFixedCodes}種`;
        }
        return `
        <tr style="${d.voided ? 'opacity:0.58' : ''}">
          <td class="tnum mc-meta">${formatDateTime(d.createdAt)}</td>
          <td class="mc-title batch-col-content">
            <div class="flex items-center gap-xs flex-wrap">
              <button type="button" class="batch-prod-btn" onclick="MerchApp.openBatchDetail('${escHtml(d.id)}')">${escHtml(d.productName)}</button>
              <span class="m-tag ${d.kind === 'unique' ? 'accent' : 'ok'}" style="height:19px;padding:0 6px;font-size:0.67rem">${d.kind === 'unique' ? '個別QR' : '固定QR'}</span>
              ${d.hasSecret ? `<span class="m-tag secret" style="height:19px;padding:0 6px;font-size:0.67rem">シークレット含</span>` : ''}
              ${d.voided ? '<span class="m-tag err" style="height:19px;padding:0 6px;font-size:0.67rem">無効</span>' : ''}
            </div>
            <div class="batch-summary-line tnum">${escHtml(d.compactSummaryText)}</div>
            <div class="batch-status-line tnum">${escHtml(statusLine)}</div>
          </td>
          <td class="tnum mc-price" style="text-align:right;font-weight:700">${d.totalCount}枚<span class="text-small" style="display:block;font-weight:500;font-size:0.72rem">${d.variantCount}種</span></td>
          <td class="col-wrap mc-meta">${escHtml(d.note || '-')}</td>
          <td class="mc-actions">
            <button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.openBatchDetail('${escHtml(d.id)}')">詳細</button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="MerchApp.reprintBatch('${escHtml(d.id)}')">再印刷</button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="MerchApp.exportBatchTepra('${escHtml(d.id)}')">CSV</button>
            ${!d.voided && d.kind === 'unique' ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--m-err)" onclick="MerchApp.voidBatch('${escHtml(d.id)}')">無効化</button>` : ''}
          </td>
        </tr>`;
      }).join('')}</tbody>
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
    const adminSessions = store.getAdminSessions();
    const customSessions = store.getCustomSessions();
    const totalCount = adminSessions.length + customSessions.length;

    const renderRow = (s) => `
      <div class="recent-row">
        <div style="min-width:0;flex:1">
          <div style="font-weight:600" class="truncate">${escHtml(s.name)}</div>
          <div class="text-small tnum" style="font-size:0.74rem">${escHtml(s.date || '日付未設定')}${s.venue ? ` · ${escHtml(s.venue)}` : ''}</div>
        </div>
        <div class="flex items-center gap-xs">
          ${s.source === 'admin' ? `<span class="m-tag accent">管理連携</span>` : ''}
          ${s.id === currentSessionId
            ? `<span class="m-tag ok">選択中</span>`
            : `<button class="btn btn-secondary btn-sm" onclick="MerchApp.selectSession('${escHtml(s.id)}'); MerchApp.closeModal('sessionModal')">選択</button>`}
          ${s.source === 'custom' && totalCount > 1
            ? `<button class="btn btn-ghost btn-sm" style="color:var(--m-err)" onclick="MerchApp.deleteSession('${escHtml(s.id)}')">削除</button>`
            : ''}
        </div>
      </div>
    `;

    let html = '';
    if (adminSessions.length > 0) {
      html += `<div class="m-label-xs" style="margin-top:8px">管理ページのイベント</div><div class="recent-list mb-sm">${adminSessions.map(renderRow).join('')}</div>`;
    }
    if (customSessions.length > 0) {
      html += `<div class="m-label-xs" style="margin-top:8px">物販で追加した開催回</div><div class="recent-list">${customSessions.map(renderRow).join('')}</div>`;
    }
    wrap.innerHTML = html || `<div class="text-small">開催回がありません</div>`;
  }

  async function createNewSession() {
    const name = document.getElementById('newSessionName').value.trim();
    const date = document.getElementById('newSessionDate').value || todayStr();
    if (!name) { showToast('開催回名を入力してください', 'error'); return; }
    const s = await store.createSession(name, date);
    currentSessionId = s.id;
    localStorage.setItem(MERCH_SESSION_KEY, s.id);
    closeModal('sessionModal');
    renderTopbar();
    renderPosTab();
    renderSalesTab();
    showToast(`開催回「${s.name}」を追加しました`, 'success');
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
      renderTopbar();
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
        <span style="font-weight:600">${escHtml(name)}</span>
        <div class="flex gap-xs">
          <button class="btn btn-secondary btn-sm" data-staff="${escHtml(name)}" onclick="MerchApp.selectStaff(this.dataset.staff); MerchApp.closeModal('staffModal')">使う</button>
          ${list.length > 1 ? `<button class="btn btn-ghost btn-sm" style="color:var(--m-err)" data-staff="${escHtml(name)}" onclick="MerchApp.removeStaff(this.dataset.staff)">削除</button>` : ''}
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
    showToast(`担当レジ「${name}」を追加しました`, 'success');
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
    if (!requirePosConfirmed({
      type: 'manual',
      label: 'この内容で手動販売を開く',
      detail: '手動販売前に、今回の開催回と担当レジを確認してください',
      run: () => openManualSaleModal()
    })) return;
    sel.innerHTML = products.map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name)}（${p.type === 'random' ? 'ランダム' : '通常'}）</option>`).join('');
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
      const rawAvail = prod.type === 'random' ? (Number(v.boxStock) || 0) : (Number(v.stock) || 0);
      const holdStats = store.getVariantHoldStats(v, deviceId);
      const inCart = getInCartCount(prod.id, v.id);
      const avail = rawAvail - Math.max(inCart, holdStats.mine) - holdStats.others;
      const rem = avail <= 0
        ? (holdStats.others > 0 && inCart === 0 ? '他レジ会計中' : '在庫0（不可）')
        : (prod.type === 'random' ? `箱 ${avail}` : `残 ${avail}`);
      return `<button class="tap-item-btn ${avail <= 0 ? 'soldout' : ''}" ${avail <= 0 ? 'disabled' : ''} onclick="MerchApp.tapSell('${escHtml(prod.id)}','${escHtml(v.id)}','manual'); MerchApp.closeModal('manualSaleModal')">
        <span class="tap-item-name"><span class="color-dot" style="background:${escHtml(v.color || '#7cb9cc')}"></span><span class="truncate">${escHtml(v.name)}</span></span>
        <span class="tap-item-meta tnum"><span>${formatYen(price)}</span><span>${rem}</span></span>
      </button>`;
    }).join('');
  }

  // --- Render All ---
  function renderAll() {
    renderTopbar();
    renderPosContextStrip();
    renderSubtotal();
    renderPosTab();
    if (isCheckinModalOpen()) renderPosCheckinModal();
    const manualModal = document.getElementById('manualSaleModal');
    if (manualModal && manualModal.classList.contains('active')) renderManualSaleVariants();
    const batchModal = document.getElementById('qrBatchDetailModal');
    if (batchModal && batchModal.classList.contains('active') && openBatchDetailId) renderBatchDetailModal(true);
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

  global.addEventListener('resize', () => {
    if (_qrResizeTimer) clearTimeout(_qrResizeTimer);
    _qrResizeTimer = setTimeout(() => {
      if (currentTab === 'setup') renderQrPreview();
      const ppm = document.getElementById('printPreviewModal');
      if (ppm && ppm.classList.contains('active')) renderPrintPreviewPage();
    }, 120);
  });

  global.addEventListener('pagehide', () => {
    stopCamera(true);
    store.releaseDeviceHoldsSync(deviceId);
    store.releaseDeviceHolds(deviceId);
  });

  // Public API
  global.MerchApp = {
    store,
    deviceId,
    checkAuth,
    switchTab,
    selectSession,
    selectStaff,
    isPosContextConfirmed,
    confirmPosContext,
    switchToTodaySession,
    openPosCheckinModal,
    cancelPosCheckin,
    onCheckinSessionChange,
    pickCheckinStaff,
    switchCheckinToTodaySession,
    toggleCheckinNewSession,
    createSessionFromCheckin,
    addStaffFromCheckin,
    submitPosCheckin,
    toggleSound,
    toggleTheme,
    updateChangeCalc,
    setExactCash,
    addCash,
    clearCashInput,
    toggleCartItemFree,
    toggleAllCartFree,
    setCartFreeReasonPreset,
    onCartFreeReasonInput,
    removeCartItem,
    forceReleaseHold,
    confirmCheckout,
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
    onBulkScopeChange,
    updateSecretTargetPreview,
    setSecretTargetPct,
    injectSecretByTargetRate,
    adjustNormal,
    renderSalesTab,
    exportSalesCsv,
    quickCreateSticker15,
    openProductModal,
    onNewProdTypeChange,
    updateNewProdDropPreview,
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
    setQrPreviewMode,
    toggleQrCalib,
    setQrCalibRef,
    setQrCalibPxPerMm,
    nudgeQrCalib,
    resetQrCalib,
    stepPrintPreviewPage,
    onPrintPreviewOffsetChange,
    downloadPrintPdf,
    executeNativePrint,
    getLastPrintPdfBlob: () => lastPrintPdfBlob,
    generateAndPrint,
    generateAndTepraCsv,
    printAlignmentTest,
    reprintBatch,
    exportBatchTepra,
    voidBatch,
    onQrBatchFilterChange,
    openBatchDetail,
    toggleBatchCodesSection,
    onBatchDetailFilterChange,
    loadMoreBatchCodes,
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
