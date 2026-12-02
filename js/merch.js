/* ============================================================
   SmileRT LIVE 物販・在庫管理 — Data & Sync Layer (merch.js)
   ============================================================
   完全独立データ層（Firebase Realtime Database: merch/）
   - ランダム商品（箱投入・控え在庫・個別ユニークQR）対応
   - 通常グッズ（サイズ/バリエーション・タップ販売・固定QR）対応
   - 複数端末リアルタイム同期＆トランザクション排他制御
   - 開催回（セッション）・スタッフ／レジ別集計
   - QRテンプレート・印刷バッチ管理・テプラ用CSV出力
   ============================================================ */

(function (global) {
  'use strict';

  const MERCH_LOCAL_KEY = 'smilert_merch_v1';
  const ADMIN_LOCAL_KEY = 'smilert_v3'; // admin.html のイベント読み取り専用キャッシュ
  const MERCH_STAFF_KEY = 'smilert_merch_staff';
  const MERCH_SESSION_KEY = 'smilert_merch_session';
  const MERCH_SOUND_KEY = 'smilert_merch_sound';
  const MERCH_AUTH_KEY = 'smilert_merch_auth';
  const ADMIN_AUTH_KEY = 'smilert_admin_auth'; // admin.html とパスコード・認証共有
  const MERCH_AUTH_PASS = '2525';
  const MERCH_AUTH_DURATION = 16 * 60 * 60 * 1000; // 物販当日中（16時間）維持
  const MERCH_DEVICE_KEY = 'smilert_merch_device_id';
  const QR_HOLD_TTL_MS = 5 * 60 * 1000; // 仮確保の自動有効期限（5分）

  // 目視判別しやすい英数字（0,O,1,I,l を除外）
  const QR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

  // 見分けやすいデフォルトカラーパレット（15色）
  const DEFAULT_COLORS = [
    '#e06c75', '#e5a055', '#d4a853', '#5fad8e', '#4ecdc4',
    '#5c9ce6', '#7c83e6', '#a47ce6', '#d67cb8', '#e07a9c',
    '#6fb3b8', '#8fbc6b', '#c9886a', '#7c9eb2', '#9e8fb2'
  ];

  // 組み込みQR用紙テンプレート
  const BUILTIN_QR_TEMPLATES = [
    {
      id: 'aone_65',
      name: 'エーワン 65面（A4・おすすめ）',
      category: 'a4',
      desc: '38.1×21.2mm / 5列×13行（品番 72265 / 73265 等）',
      pageWidth: 210,
      pageHeight: 297,
      cols: 5,
      rows: 13,
      labelWidth: 38.1,
      labelHeight: 21.2,
      marginTop: 10.7,
      marginLeft: 4.75,
      gapX: 2.54,
      gapY: 0,
      qrSize: 16,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'aone_44',
      name: 'エーワン 44面（A4・ゆったり）',
      category: 'a4',
      desc: '48.3×25.4mm / 4列×11行（品番 72244 / 73244 等）',
      pageWidth: 210,
      pageHeight: 297,
      cols: 4,
      rows: 11,
      labelWidth: 48.3,
      labelHeight: 25.4,
      marginTop: 8.8,
      marginLeft: 8.4,
      gapX: 0,
      gapY: 0,
      qrSize: 20,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'aone_95',
      name: 'エーワン 95面（A4・極小）',
      category: 'a4',
      desc: '35×12mm / 5列×19行（品番 72295 / 73295 等）',
      pageWidth: 210,
      pageHeight: 297,
      cols: 5,
      rows: 19,
      labelWidth: 35,
      labelHeight: 12,
      marginTop: 16.5,
      marginLeft: 10.5,
      gapX: 3.5,
      gapY: 2,
      qrSize: 10,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'aone_24',
      name: 'エーワン 24面（A4・大きめ）',
      category: 'a4',
      desc: '66×33.9mm / 3列×8行（品番 72224 / 73224 等）',
      pageWidth: 210,
      pageHeight: 297,
      cols: 3,
      rows: 8,
      labelWidth: 66,
      labelHeight: 33.9,
      marginTop: 12.9,
      marginLeft: 6,
      gapX: 0,
      gapY: 0,
      qrSize: 26,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'aone_circle_20',
      name: 'エーワン 丸型20mm（70面相当）',
      category: 'a4',
      desc: '直径20mm / 7列×10行（品番 26105 等目安・微調整可）',
      pageWidth: 210,
      pageHeight: 297,
      cols: 7,
      rows: 10,
      labelWidth: 20,
      labelHeight: 20,
      marginTop: 18,
      marginLeft: 15,
      gapX: 6.5,
      gapY: 6.5,
      qrSize: 13,
      offsetX: 0,
      offsetY: 0,
      isCircle: true
    },
    {
      id: 'grid_48',
      name: 'A4フリーカット用（30×30mm / 48面）',
      category: 'a4',
      desc: 'ノーカットシール用紙をハサミ・カッターで切る用',
      pageWidth: 210,
      pageHeight: 297,
      cols: 6,
      rows: 8,
      labelWidth: 30,
      labelHeight: 30,
      marginTop: 18,
      marginLeft: 12,
      gapX: 1.2,
      gapY: 1.2,
      qrSize: 22,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'tepra_18',
      name: 'テプラ 18mm幅（1列・流し込みCSV対応）',
      category: 'tepra',
      desc: 'テープ幅18mm / 1枚長24mm（CSV出力でSPC10 / TEPRA LINK 2対応）',
      pageWidth: 24,
      pageHeight: 18,
      cols: 1,
      rows: 1,
      labelWidth: 24,
      labelHeight: 18,
      marginTop: 0,
      marginLeft: 0,
      gapX: 0,
      gapY: 0,
      qrSize: 14,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    },
    {
      id: 'tepra_24',
      name: 'テプラ 24mm幅（1列・流し込みCSV対応）',
      category: 'tepra',
      desc: 'テープ幅24mm / 1枚長28mm（CSV出力でSPC10 / TEPRA LINK 2対応）',
      pageWidth: 28,
      pageHeight: 24,
      cols: 1,
      rows: 1,
      labelWidth: 28,
      labelHeight: 24,
      marginTop: 0,
      marginLeft: 0,
      gapX: 0,
      gapY: 0,
      qrSize: 18,
      offsetX: 0,
      offsetY: 0,
      isCircle: false
    }
  ];

  // シール見た目（デザイン）テンプレート
  const QR_STYLE_TEMPLATES = [
    {
      id: 'qr_only',
      name: 'シンプルQRのみ',
      desc: 'QRコードだけ（最小サイズ・最も目立たない）'
    },
    {
      id: 'qr_id',
      name: 'QR ＋ 英数字ID',
      desc: '破損・擦れ時に目視で確認できる短いランダムID付き'
    },
    {
      id: 'qr_brand',
      name: '公式シール風（QR＋テキスト）',
      desc: 'SmileRT 等の任意テキスト入りで検品シール風に'
    }
  ];

  // --- Utilities ---
  function genId(prefix) {
    const t = Date.now().toString(36);
    const r = Math.random().toString(36).slice(2, 8);
    return (prefix ? prefix + '_' : '') + t + r;
  }

  function genRandomChars(len) {
    let out = '';
    const arr = (typeof crypto !== 'undefined' && crypto.getRandomValues)
      ? crypto.getRandomValues(new Uint32Array(len))
      : null;
    for (let i = 0; i < len; i++) {
      const idx = arr ? (arr[i] % QR_ALPHABET.length) : Math.floor(Math.random() * QR_ALPHABET.length);
      out += QR_ALPHABET[idx];
    }
    return out;
  }

  function genUniqueQrCode(prefix, existingMap) {
    for (let tries = 0; tries < 200; tries++) {
      const code = prefix + genRandomChars(6);
      if (!existingMap || !existingMap[code]) return code;
    }
    return prefix + genRandomChars(8);
  }

  function formatYen(amount) {
    const n = Number(amount) || 0;
    return '¥' + n.toLocaleString('ja-JP');
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const h = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    return `${y}/${m}/${day} ${h}:${min}:${s}`;
  }

  function formatTimeShort(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Bluetoothリーダーの日本語IMEオン対策（全角英数字→半角・制御文字除去）
  function normalizeQrCode(raw) {
    return String(raw == null ? '' : raw)
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[\u0000-\u001F\u007F\s]/g, '')
      .trim();
  }

  function csvCell(val) {
    const s = String(val == null ? '' : val);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function downloadCsv(filename, headers, rows) {
    const bom = '\uFEFF';
    const lines = [headers.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push(r.map(csvCell).join(','));
    }
    const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  }

  function createEmptyState() {
    return {
      products: {},
      qrCodes: {},
      qrBatches: {},
      sessions: {},
      sales: {},
      stockLogs: {},
      settings: {
        staffPresets: ['レジA', 'レジB'],
        customQrTemplates: {}
      }
    };
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') return base;
    base.products = raw.products && typeof raw.products === 'object' ? raw.products : {};
    base.qrCodes = raw.qrCodes && typeof raw.qrCodes === 'object' ? raw.qrCodes : {};
    base.qrBatches = raw.qrBatches && typeof raw.qrBatches === 'object' ? raw.qrBatches : {};
    base.sessions = raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {};
    base.sales = raw.sales && typeof raw.sales === 'object' ? raw.sales : {};
    base.stockLogs = raw.stockLogs && typeof raw.stockLogs === 'object' ? raw.stockLogs : {};
    if (raw.settings && typeof raw.settings === 'object') {
      base.settings.staffPresets = Array.isArray(raw.settings.staffPresets)
        ? raw.settings.staffPresets
        : (raw.settings.staffPresets ? Object.values(raw.settings.staffPresets) : ['レジA', 'レジB']);
      base.settings.customQrTemplates = raw.settings.customQrTemplates && typeof raw.settings.customQrTemplates === 'object'
        ? raw.settings.customQrTemplates
        : {};
    }
    // 各商品の variants を安全化
    Object.values(base.products).forEach(p => {
      if (!p.variants || typeof p.variants !== 'object') p.variants = {};
      if (p.lowStockThreshold == null) p.lowStockThreshold = 2;
      if (p.price == null) p.price = 0;
      Object.values(p.variants).forEach(v => {
        v.totalStock = Number(v.totalStock) || 0;
        v.soldCount = Number(v.soldCount) || 0;
        if (p.type === 'random') {
          v.reserveStock = Number(v.reserveStock) || 0;
          v.boxStock = Number(v.boxStock) || 0;
        } else {
          v.stock = Number(v.stock) || 0;
        }
      });
    });
    return base;
  }

  // --- MerchStore: Firebase Realtime Database + Local Fallback ---
  class MerchStore {
    constructor(options = {}) {
      const params = new URLSearchParams(global.location ? global.location.search : '');
      this.localOnly = options.localOnly !== undefined
        ? Boolean(options.localOnly)
        : Boolean(params.get('local') === '1' || global.MERCH_LOCAL_ONLY);
      this._db = options.firebaseDB || (typeof firebaseDB !== 'undefined' ? firebaseDB : global.firebaseDB) || null;
      this.useFirebase = !this.localOnly && Boolean(this._db);
      this.dbRootPath = options.dbRootPath || 'merch';
      this.adminEventsPath = options.adminEventsPath || 'smilert/events';
      this._state = createEmptyState();
      this._adminEvents = []; // admin.html で登録されたイベント（読み取り専用）
      this._listeners = [];
      this._connListeners = [];
      this._connected = !this.useFirebase; // localOnly 時は常にOK扱い
      this._ready = false;
      this._storageKey = options.storageKey || MERCH_LOCAL_KEY;
      this._adminStorageKey = options.adminStorageKey || ADMIN_LOCAL_KEY;
    }

    _normalizeAdminEvents(raw) {
      if (!raw) return [];
      const arr = Array.isArray(raw) ? raw : Object.values(raw);
      return arr
        .filter(e => e && e.id)
        .map(e => ({
          id: 'admin_' + e.id,
          linkedEventId: e.id,
          name: (e.title || '無題イベント').trim(),
          date: e.date || '',
          venue: e.venue || '',
          source: 'admin',
          createdAt: e.createdAt ? new Date(e.createdAt).getTime() || 0 : 0
        }))
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    }

    _loadAdminEventsLocal() {
      try {
        const raw = localStorage.getItem(this._adminStorageKey);
        if (!raw) { this._adminEvents = []; return; }
        const parsed = JSON.parse(raw);
        this._adminEvents = this._normalizeAdminEvents(parsed && parsed.events);
      } catch (_) {
        this._adminEvents = [];
      }
    }

    init() {
      return new Promise((resolve) => {
        this._loadLocal();
        this._loadAdminEventsLocal();

        if (this.useFirebase) {
          let resolved = false;
          let merchLoaded = false;
          let adminLoaded = false;
          const tryResolve = () => {
            if (!resolved && merchLoaded && adminLoaded) {
              resolved = true;
              resolve();
            }
          };

          const connRef = this._db.ref('.info/connected');
          connRef.on('value', (snap) => {
            this._connected = Boolean(snap.val());
            this._emitConn();
          });

          // 管理ページのイベント一覧を読み取り専用でリアルタイム購読
          const adminEvRef = this._db.ref(this.adminEventsPath);
          adminEvRef.on('value', (snap) => {
            this._adminEvents = this._normalizeAdminEvents(snap.val());
            adminLoaded = true;
            this._emit();
            tryResolve();
          }, (err) => {
            console.warn('Admin events read skipped:', err);
            adminLoaded = true;
            tryResolve();
          });

          const rootRef = this._db.ref(this.dbRootPath);
          rootRef.on('value', (snap) => {
            const val = snap.val();
            this._state = normalizeState(val);
            this._saveLocal();
            this._ready = true;
            merchLoaded = true;
            this._emit();
            tryResolve();
          }, (err) => {
            console.error('Merch Firebase error:', err);
            this.useFirebase = false;
            this._connected = false;
            this._ready = true;
            this._emitConn();
            this._emit();
            if (!resolved) {
              resolved = true;
              resolve();
            }
          });

          // ネットワーク遅延時のタイムアウト保険（ローカルキャッシュで即起動）
          setTimeout(() => {
            if (!resolved) {
              this._ready = true;
              this._emit();
              resolved = true;
              resolve();
            }
          }, 3500);
        } else {
          this._ready = true;
          this._emit();
          // 他タブ同期（ローカルテスト・オフライン用: storage + BroadcastChannel併用）
          if (typeof global.addEventListener === 'function') {
            global.addEventListener('storage', (e) => {
              if (e.key === this._storageKey && e.newValue) {
                try {
                  this._state = normalizeState(JSON.parse(e.newValue));
                  this._emit();
                } catch (_) { /* ignore */ }
              } else if (e.key === this._adminStorageKey) {
                this._loadAdminEventsLocal();
                this._emit();
              }
            });
          }
          if (typeof global.BroadcastChannel === 'function') {
            try {
              this._bc = new global.BroadcastChannel(this._storageKey + '_sync');
              this._bc.onmessage = () => {
                this._loadLocal();
                this._emit();
              };
            } catch (_) { /* ignore */ }
          }
          resolve();
        }
      });
    }

    onChange(fn) {
      this._listeners.push(fn);
    }

    onConnectionChange(fn) {
      this._connListeners.push(fn);
      fn(this._connected, this.useFirebase);
    }

    _emit() {
      this._listeners.forEach(fn => {
        try { fn(this._state); } catch (e) { console.error(e); }
      });
    }

    _emitConn() {
      this._connListeners.forEach(fn => {
        try { fn(this._connected, this.useFirebase); } catch (e) { console.error(e); }
      });
    }

    _loadLocal() {
      try {
        const raw = localStorage.getItem(this._storageKey);
        if (raw) this._state = normalizeState(JSON.parse(raw));
      } catch (_) {
        this._state = createEmptyState();
      }
    }

    _saveLocal() {
      try {
        localStorage.setItem(this._storageKey, JSON.stringify(this._state));
        if (this._bc) {
          try { this._bc.postMessage({ ts: Date.now() }); } catch (_) { /* ignore */ }
        }
      } catch (_) { /* quota ignore */ }
    }

    async _withLocalLock(fn) {
      if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
        return navigator.locks.request(this._storageKey + '_lock', fn);
      }
      return fn();
    }

    getState() {
      return this._state;
    }

    _ref(subPath) {
      return this._db.ref(this.dbRootPath + (subPath ? '/' + subPath : ''));
    }

    // パス指定でローカルステートを読み書きするヘルパー
    _getLocalPath(subPath) {
      if (!subPath) return this._state;
      const parts = subPath.split('/').filter(Boolean);
      let cur = this._state;
      for (const p of parts) {
        if (cur == null || typeof cur !== 'object') return undefined;
        cur = cur[p];
      }
      return cur;
    }

    _setLocalPath(subPath, val) {
      const parts = subPath.split('/').filter(Boolean);
      if (parts.length === 0) {
        this._state = normalizeState(val);
        this._saveLocal();
        this._emit();
        return;
      }
      let cur = this._state;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      const last = parts[parts.length - 1];
      if (val === null || val === undefined) {
        delete cur[last];
      } else {
        cur[last] = val;
      }
      this._saveLocal();
      this._emit();
    }

    async _write(subPath, val) {
      if (this.useFirebase) {
        await this._ref(subPath).set(val);
      } else {
        await this._withLocalLock(async () => {
          this._loadLocal();
          this._setLocalPath(subPath, val);
        });
      }
    }

    async _updateMulti(updates) {
      if (this.useFirebase) {
        await this._ref('').update(updates);
      } else {
        await this._withLocalLock(async () => {
          this._loadLocal();
          for (const [k, v] of Object.entries(updates)) {
            const parts = k.split('/').filter(Boolean);
            let cur = this._state;
            for (let i = 0; i < parts.length - 1; i++) {
              if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
              cur = cur[parts[i]];
            }
            const last = parts[parts.length - 1];
            if (v === null || v === undefined) delete cur[last];
            else cur[last] = v;
          }
          this._saveLocal();
          this._emit();
        });
      }
    }

    async _transact(subPath, updateFn) {
      if (this.useFirebase) {
        // キャッシュ未到達時の初回 null アボートを防ぐため、ローカルに値が無ければ事前フェッチ
        if (this._getLocalPath(subPath) === undefined) {
          await this._ref(subPath).once('value');
        }
        let sawNullFirst = false;
        let res = await this._ref(subPath).transaction((cur) => {
          if (cur === null) sawNullFirst = true;
          return updateFn(cur);
        });
        // サーバーに実データがあるのにキャッシュ未到達で null アボートした場合の安全リトライ
        if (!res.committed && sawNullFirst) {
          const freshSnap = await this._ref(subPath).once('value');
          if (freshSnap.val() !== null) {
            res = await this._ref(subPath).transaction(updateFn);
          }
        }
        return { committed: res.committed, value: res.snapshot ? res.snapshot.val() : null };
      } else {
        return this._withLocalLock(async () => {
          this._loadLocal();
          const curRaw = this._getLocalPath(subPath);
          const cur = curRaw === undefined ? null : JSON.parse(JSON.stringify(curRaw));
          const next = updateFn(cur);
          if (next === undefined) {
            return { committed: false, value: cur };
          }
          this._setLocalPath(subPath, next);
          return { committed: true, value: next };
        });
      }
    }

    // --- Queries ---
    getProducts(includeArchived = false) {
      return Object.values(this._state.products || {})
        .filter(p => includeArchived || !p.archived)
        .sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || (a.createdAt || 0) - (b.createdAt || 0));
    }

    getVariants(product) {
      if (!product || !product.variants) return [];
      return Object.values(product.variants)
        .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    }

    getVariantPrice(product, variant) {
      if (variant && variant.priceOverride != null && variant.priceOverride !== '' && !isNaN(Number(variant.priceOverride))) {
        return Number(variant.priceOverride);
      }
      return Number(product ? product.price : 0) || 0;
    }

    getAdminSessions() {
      return [...(this._adminEvents || [])];
    }

    getCustomSessions() {
      return Object.values(this._state.sessions || {})
        .map(s => ({ ...s, source: 'custom' }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    getSessions() {
      return [...this.getAdminSessions(), ...this.getCustomSessions()];
    }

    getSessionById(id) {
      if (!id) return null;
      const adminFound = (this._adminEvents || []).find(e => e.id === id);
      if (adminFound) return adminFound;
      const custom = this._state.sessions && this._state.sessions[id];
      return custom ? { ...custom, source: 'custom' } : null;
    }

    getSessionName(id, fallbackName = '') {
      const s = this.getSessionById(id);
      if (s) return s.name;
      return fallbackName || '未設定';
    }

    getSales(filter = {}) {
      let list = Object.values(this._state.sales || {});
      if (!filter.includeCancelled) list = list.filter(s => !s.cancelled);
      if (filter.sessionId && filter.sessionId !== 'all') {
        list = list.filter(s => s.sessionId === filter.sessionId);
      }
      if (filter.staffName && filter.staffName !== 'all') {
        list = list.filter(s => s.staffName === filter.staffName);
      }
      if (filter.productId && filter.productId !== 'all') {
        list = list.filter(s => s.productId === filter.productId);
      }
      return list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    getStockLogs(limit = 50) {
      return Object.values(this._state.stockLogs || {})
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, limit);
    }

    getBatches(productId) {
      return Object.values(this._state.qrBatches || {})
        .filter(b => !productId || b.productId === productId)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    getAllQrTemplates() {
      const custom = Object.values((this._state.settings && this._state.settings.customQrTemplates) || {})
        .map(t => ({ ...t, isCustom: true }));
      return [...BUILTIN_QR_TEMPLATES, ...custom];
    }

    getQrCountsByVariant(productId) {
      const counts = {};
      const now = Date.now();
      Object.values(this._state.qrCodes || {}).forEach(q => {
        if (q.productId !== productId) return;
        if (!counts[q.variantId]) counts[q.variantId] = { total: 0, available: 0, held: 0, sold: 0, void: 0 };
        counts[q.variantId].total++;
        if (q.status === 'sold') counts[q.variantId].sold++;
        else if (q.status === 'void') counts[q.variantId].void++;
        else if (q.status === 'held' && (Number(q.holdExpiresAt) || 0) > now) {
          counts[q.variantId].held++;
          counts[q.variantId].available++; // 未販売の有効QR総数としてカウント
        } else {
          counts[q.variantId].available++;
        }
      });
      return counts;
    }

    isActiveHold(qrRec, now = Date.now()) {
      return Boolean(qrRec && qrRec.status === 'held' && (Number(qrRec.holdExpiresAt) || 0) > now);
    }

    getOtherHeldCount(productId, variantId, myDeviceId) {
      const now = Date.now();
      let cnt = 0;
      Object.values(this._state.qrCodes || {}).forEach(q => {
        if (q.productId !== productId || q.variantId !== variantId) return;
        if (q.kind !== 'unique') return;
        if (this.isActiveHold(q, now) && q.heldByDevice && q.heldByDevice !== myDeviceId) {
          cnt++;
        }
      });
      return cnt;
    }

    // --- Sessions (開催回) ---
    async ensureDefaultSession() {
      const sessions = this.getSessions();
      if (sessions.length > 0) return sessions[0];
      return this.createSession(`${todayStr()} LIVE`, todayStr());
    }

    async createSession(name, date) {
      const id = genId('sess');
      const session = {
        id,
        name: (name || `${todayStr()} LIVE`).trim(),
        date: date || todayStr(),
        linkedEventId: null, // 将来の admin.html イベント連携用予約
        createdAt: Date.now()
      };
      await this._write(`sessions/${id}`, session);
      return session;
    }

    async updateSession(id, patch) {
      const cur = this._state.sessions[id];
      if (!cur) return;
      await this._write(`sessions/${id}`, { ...cur, ...patch });
    }

    async deleteSession(id) {
      if (String(id).startsWith('admin_')) {
        throw new Error('管理ページのイベントは管理画面から編集・削除してください');
      }
      const hasSales = Object.values(this._state.sales || {}).some(s => s.sessionId === id && !s.cancelled);
      if (hasSales) {
        throw new Error('売上履歴がある開催回は削除できません');
      }
      await this._write(`sessions/${id}`, null);
    }

    // --- Staff Presets ---
    async addStaffPreset(name) {
      const clean = (name || '').trim();
      if (!clean) return;
      const cur = [...(this._state.settings.staffPresets || [])];
      if (!cur.includes(clean)) {
        cur.push(clean);
        await this._write('settings/staffPresets', cur);
      }
    }

    async removeStaffPreset(name) {
      const cur = (this._state.settings.staffPresets || []).filter(s => s !== name);
      await this._write('settings/staffPresets', cur);
    }

    // --- Custom QR Templates ---
    async saveCustomQrTemplate(tpl) {
      const id = tpl.id || genId('tpl');
      const data = { ...tpl, id, isCustom: true, updatedAt: Date.now() };
      await this._write(`settings/customQrTemplates/${id}`, data);
      return data;
    }

    async deleteCustomQrTemplate(id) {
      await this._write(`settings/customQrTemplates/${id}`, null);
    }

    // --- Products & Variants ---
    async createProduct({ name, type = 'random', price = 300, lowStockThreshold = 2, variants = [] }) {
      const id = genId('prod');
      const existing = this.getProducts(true);
      const varMap = {};
      variants.forEach((v, idx) => {
        const vid = v.id || genId('var');
        const total = Math.max(0, Number(v.totalStock) || 0);
        if (type === 'random') {
          varMap[vid] = {
            id: vid,
            name: (v.name || `種類 ${String(idx + 1).padStart(2, '0')}`).trim(),
            color: v.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
            order: idx,
            priceOverride: v.priceOverride != null && v.priceOverride !== '' ? Number(v.priceOverride) : null,
            totalStock: total,
            reserveStock: total,
            boxStock: 0,
            soldCount: 0
          };
        } else {
          varMap[vid] = {
            id: vid,
            name: (v.name || '標準').trim(),
            color: v.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
            order: idx,
            priceOverride: v.priceOverride != null && v.priceOverride !== '' ? Number(v.priceOverride) : null,
            totalStock: total,
            stock: total,
            soldCount: 0
          };
        }
      });

      const product = {
        id,
        name: (name || '新規グッズ').trim(),
        type,
        price: Math.max(0, Number(price) || 0),
        lowStockThreshold: Math.max(0, Number(lowStockThreshold) || 2),
        archived: false,
        order: existing.length,
        createdAt: Date.now(),
        variants: varMap
      };
      await this._write(`products/${id}`, product);
      return product;
    }

    async createStickerPreset(price = 300, count = 15, eachStock = 100) {
      const variants = [];
      for (let i = 0; i < count; i++) {
        variants.push({
          name: `ステッカー ${String(i + 1).padStart(2, '0')}`,
          color: DEFAULT_COLORS[i % DEFAULT_COLORS.length],
          totalStock: eachStock
        });
      }
      return this.createProduct({
        name: 'ランダムステッカー',
        type: 'random',
        price,
        lowStockThreshold: 2,
        variants
      });
    }

    async updateProductMeta(productId, patch) {
      const updates = {};
      if (patch.name !== undefined) updates[`products/${productId}/name`] = String(patch.name).trim();
      if (patch.price !== undefined) updates[`products/${productId}/price`] = Math.max(0, Number(patch.price) || 0);
      if (patch.lowStockThreshold !== undefined) updates[`products/${productId}/lowStockThreshold`] = Math.max(0, Number(patch.lowStockThreshold) || 0);
      if (patch.archived !== undefined) updates[`products/${productId}/archived`] = Boolean(patch.archived);
      await this._updateMulti(updates);
    }

    async addVariant(productId, { name, color, totalStock = 0, priceOverride = null }) {
      const prod = this._state.products[productId];
      if (!prod) throw new Error('商品が見つかりません');
      const existing = this.getVariants(prod);
      const vid = genId('var');
      const total = Math.max(0, Number(totalStock) || 0);
      const variant = prod.type === 'random'
        ? {
          id: vid,
          name: (name || `種類 ${existing.length + 1}`).trim(),
          color: color || DEFAULT_COLORS[existing.length % DEFAULT_COLORS.length],
          order: existing.length,
          priceOverride: priceOverride !== null && priceOverride !== '' ? Number(priceOverride) : null,
          totalStock: total,
          reserveStock: total,
          boxStock: 0,
          soldCount: 0
        }
        : {
          id: vid,
          name: (name || `種類 ${existing.length + 1}`).trim(),
          color: color || DEFAULT_COLORS[existing.length % DEFAULT_COLORS.length],
          order: existing.length,
          priceOverride: priceOverride !== null && priceOverride !== '' ? Number(priceOverride) : null,
          totalStock: total,
          stock: total,
          soldCount: 0
        };
      await this._write(`products/${productId}/variants/${vid}`, variant);
      return variant;
    }

    async updateVariant(productId, variantId, patch) {
      const prod = this._state.products[productId];
      if (!prod) throw new Error('商品が見つかりません');
      let rangeError = null;
      const res = await this._transact(`products/${productId}/variants/${variantId}`, (cur) => {
        if (!cur) return undefined;
        const next = { ...cur };
        if (patch.name !== undefined) {
          const nm = String(patch.name).trim();
          if (nm) next.name = nm;
        }
        if (patch.color !== undefined) next.color = patch.color;
        if (patch.priceOverride !== undefined) {
          next.priceOverride = (patch.priceOverride === '' || patch.priceOverride === null) ? null : Math.max(0, Number(patch.priceOverride) || 0);
        }
        if (patch.totalStock !== undefined) {
          const newTotal = Math.max(0, Math.floor(Number(patch.totalStock) || 0));
          const sold = Number(cur.soldCount) || 0;
          if (prod.type === 'random') {
            const box = Number(cur.boxStock) || 0;
            const minTotal = Math.max(0, box + sold);
            if (newTotal < minTotal) {
              rangeError = `箱在庫(${box})と販売済(${sold})の合計(${minTotal})未満には設定できません`;
              return undefined;
            }
            next.totalStock = newTotal;
            next.reserveStock = newTotal - box - sold;
          } else {
            if (newTotal < sold) {
              rangeError = `すでに販売済の数量(${sold})未満には設定できません`;
              return undefined;
            }
            next.totalStock = newTotal;
            next.stock = newTotal - sold;
          }
        }
        return next;
      });
      if (rangeError) throw new Error(rangeError);
      return res.value;
    }

    async deleteVariant(productId, variantId) {
      const prod = this._state.products[productId];
      if (!prod) return;
      const v = prod.variants && prod.variants[variantId];
      if (v && (v.soldCount || 0) > 0) {
        throw new Error('販売実績がある種類は削除できません（名前変更等で対応してください）');
      }
      await this._write(`products/${productId}/variants/${variantId}`, null);
    }

    async deleteProduct(productId) {
      const prod = this._state.products[productId];
      if (!prod) return;
      const anySold = this.getVariants(prod).some(v => (v.soldCount || 0) > 0);
      if (anySold) {
        throw new Error('販売実績がある商品は削除できません。「アーカイブ（非表示）」をご利用ください');
      }
      const updates = {};
      updates[`products/${productId}`] = null;
      Object.values(this._state.qrCodes || {}).forEach(q => {
        if (q.productId === productId) updates[`qrCodes/${q.code}`] = null;
      });
      Object.values(this._state.qrBatches || {}).forEach(b => {
        if (b.productId === productId) updates[`qrBatches/${b.id}`] = null;
      });
      await this._updateMulti(updates);
    }

    // --- Stock Operations (箱への投入・回収・通常在庫調整) ---
    async moveToBox(productId, variantId, qty, staffName, note) {
      const amount = parseInt(qty, 10);
      if (!amount || isNaN(amount)) return { moved: 0 };
      let actualMoved = 0;
      const res = await this._transact(`products/${productId}/variants/${variantId}`, (cur) => {
        if (!cur) return undefined;
        const reserve = Number(cur.reserveStock) || 0;
        const box = Number(cur.boxStock) || 0;
        if (amount > 0) {
          // 控えから箱へ（控えが足りない場合は控えの残数まで）
          const canMove = Math.max(0, Math.min(amount, reserve));
          if (canMove === 0) {
            actualMoved = 0;
            return undefined;
          }
          actualMoved = canMove;
          return { ...cur, reserveStock: reserve - canMove, boxStock: box + canMove };
        } else {
          // 箱から控えへ回収（マイナス方向）
          const wantReturn = Math.abs(amount);
          const canReturn = Math.max(0, Math.min(wantReturn, Math.max(0, box)));
          if (canReturn === 0) {
            actualMoved = 0;
            return undefined;
          }
          actualMoved = -canReturn;
          return { ...cur, reserveStock: reserve + canReturn, boxStock: box - canReturn };
        }
      });

      if (res.committed && actualMoved !== 0) {
        const prod = this._state.products[productId];
        const v = prod && prod.variants[variantId];
        await this._logStock({
          productId,
          productName: prod ? prod.name : '',
          variantId,
          variantName: v ? v.name : '',
          action: actualMoved > 0 ? 'inject' : 'return',
          qty: actualMoved,
          staffName: staffName || '不明',
          note: note || ''
        });
      }
      return { moved: actualMoved, variant: res.value };
    }

    async bulkMoveToBox(productId, qtyEach, staffName, onlyZeroBox = false) {
      const amount = parseInt(qtyEach, 10);
      if (!amount || amount <= 0) return { totalMoved: 0, movedTypes: 0, partialTypes: 0, skippedTypes: 0 };
      const prod = this._state.products[productId];
      if (!prod || prod.type !== 'random') throw new Error('ランダム商品ではありません');
      const variants = this.getVariants(prod);
      let totalMoved = 0;
      let movedTypes = 0;
      let partialTypes = 0;
      let skippedTypes = 0;

      for (const v of variants) {
        if (onlyZeroBox && (Number(v.boxStock) || 0) > 0) continue;
        const r = await this.moveToBox(productId, v.id, amount, staffName, onlyZeroBox ? '0枚種類の一括補充' : '全種一括投入');
        if (r.moved > 0) {
          totalMoved += r.moved;
          movedTypes++;
          if (r.moved < amount) partialTypes++;
        } else {
          skippedTypes++;
        }
      }
      return { totalMoved, movedTypes, partialTypes, skippedTypes };
    }

    async adjustNormalStock(productId, variantId, delta, staffName, note) {
      const amount = parseInt(delta, 10);
      if (!amount || isNaN(amount)) return { adjusted: 0, variant: null };
      let actual = 0;
      const res = await this._transact(`products/${productId}/variants/${variantId}`, (cur) => {
        if (!cur) return undefined;
        const curStock = Number(cur.stock) || 0;
        const nextStock = curStock + amount;
        if (nextStock < 0) {
          actual = 0;
          return undefined;
        }
        actual = amount;
        const nextTotal = Math.max(Number(cur.soldCount) || 0, (Number(cur.totalStock) || 0) + amount);
        return { ...cur, stock: nextStock, totalStock: nextTotal };
      });
      if (res.committed && actual !== 0) {
        const prod = this._state.products[productId];
        const v = prod && prod.variants[variantId];
        await this._logStock({
          productId,
          productName: prod ? prod.name : '',
          variantId,
          variantName: v ? v.name : '',
          action: 'adjust',
          qty: actual,
          staffName: staffName || '不明',
          note: note || '在庫調整'
        });
      }
      return { adjusted: actual, variant: res.value };
    }

    async _logStock(entry) {
      const id = genId('log');
      await this._write(`stockLogs/${id}`, { id, ...entry, timestamp: Date.now() });
    }

    // --- QR Code Generation & Batch Management ---
    async generateQrBatch({ productId, countsByVariant, kind = 'unique', note = '' }) {
      const prod = this._state.products[productId];
      if (!prod) throw new Error('商品が見つかりません');
      const existingQrs = { ...(this._state.qrCodes || {}) };
      const batchId = genId('batch');
      const codes = [];
      const updates = {};

      // 現在の種類別発行済み連番の最大値を把握
      const maxSeq = {};
      Object.values(existingQrs).forEach(q => {
        if (q.productId === productId) {
          maxSeq[q.variantId] = Math.max(maxSeq[q.variantId] || 0, Number(q.seq) || 0);
        }
      });

      const variants = this.getVariants(prod);
      const summary = {};
      const prefix = kind === 'fixed' ? 'SF' : 'SR';

      for (const v of variants) {
        const cnt = Math.max(0, parseInt(countsByVariant[v.id], 10) || 0);
        if (cnt <= 0) continue;
        summary[v.id] = cnt;

        if (kind === 'fixed') {
          // 通常グッズ固定QR：すでに有効な固定QRがあれば再利用、なければ1つ新規発行
          const existingFixed = Object.values(existingQrs).find(
            q => q.productId === productId && q.variantId === v.id && q.kind === 'fixed' && q.status === 'available'
          );
          let fixedCode;
          if (existingFixed) {
            fixedCode = existingFixed.code;
          } else {
            fixedCode = genUniqueQrCode(prefix, existingQrs);
            const rec = {
              code: fixedCode,
              kind: 'fixed',
              productId,
              variantId: v.id,
              batchId,
              seq: 1,
              status: 'available',
              createdAt: Date.now()
            };
            existingQrs[fixedCode] = rec;
            updates[`qrCodes/${fixedCode}`] = rec;
          }
          // 印刷枚数分だけ batch.codes に並べる
          for (let i = 0; i < cnt; i++) {
            codes.push({ code: fixedCode, variantId: v.id, seq: i + 1 });
          }
        } else {
          // ランダム商品用ユニークQR：1枚ずつ完全別コードを発行
          for (let i = 0; i < cnt; i++) {
            const code = genUniqueQrCode(prefix, existingQrs);
            const seq = (maxSeq[v.id] || 0) + 1;
            maxSeq[v.id] = seq;
            const rec = {
              code,
              kind: 'unique',
              productId,
              variantId: v.id,
              batchId,
              seq,
              status: 'available',
              createdAt: Date.now()
            };
            existingQrs[code] = rec;
            updates[`qrCodes/${code}`] = rec;
            codes.push({ code, variantId: v.id, seq });
          }
        }
      }

      if (codes.length === 0) {
        throw new Error('発行枚数を1枚以上指定してください');
      }

      const batch = {
        id: batchId,
        productId,
        productName: prod.name,
        kind,
        note: note || '',
        totalCount: codes.length,
        summary,
        codes,
        voided: false,
        createdAt: Date.now()
      };
      updates[`qrBatches/${batchId}`] = batch;
      await this._updateMulti(updates);
      return batch;
    }

    async voidBatch(batchId) {
      const batch = this._state.qrBatches[batchId];
      if (!batch) return;
      const updates = {};
      updates[`qrBatches/${batchId}/voided`] = true;
      (batch.codes || []).forEach(item => {
        const rec = this._state.qrCodes[item.code];
        if (rec && (rec.status === 'available' || rec.status === 'held') && rec.kind === 'unique') {
          updates[`qrCodes/${item.code}/status`] = 'void';
          updates[`qrCodes/${item.code}/heldByDevice`] = null;
          updates[`qrCodes/${item.code}/heldByStaff`] = null;
          updates[`qrCodes/${item.code}/heldAt`] = null;
          updates[`qrCodes/${item.code}/holdExpiresAt`] = null;
        }
      });
      await this._updateMulti(updates);
    }

    // --- Cart Hold (複数端末での同一QR同時読込ブロック) & Atomic Checkout ---
    async holdQrForCart(rawText, existingCartItems = [], { deviceId, staffName } = {}) {
      const code = normalizeQrCode(rawText);
      if (!code) return { ok: false, reason: 'empty', message: 'QRコードが空です' };

      let qrRec = this._state.qrCodes[code];
      if (!qrRec && this.useFirebase) {
        const snap = await this._ref(`qrCodes/${code}`).once('value');
        qrRec = snap.val();
      }
      if (!qrRec) {
        return { ok: false, reason: 'not_found', code, message: `未登録のQRコードです（${code}）` };
      }

      const prod = this._state.products[qrRec.productId];
      const variant = prod && prod.variants && prod.variants[qrRec.variantId];
      if (!prod || !variant) {
        return { ok: false, reason: 'product_missing', code, message: '対象の商品または種類が削除されています' };
      }
      if (prod.archived) {
        return { ok: false, reason: 'archived', code, product: prod, variant, message: `アーカイブ中の商品は販売できません（${prod.name}）` };
      }
      if (qrRec.status === 'void') {
        return { ok: false, reason: 'void', code, product: prod, variant, message: `無効化されたQRコードです（${code}）` };
      }
      if (qrRec.kind === 'unique' && qrRec.status === 'sold') {
        return {
          ok: false,
          reason: 'already_sold',
          code,
          product: prod,
          variant,
          soldAt: qrRec.soldAt,
          soldBy: qrRec.soldBy,
          message: `すでに販売済みです（${qrRec.soldBy || '不明'} / ${formatTimeShort(qrRec.soldAt)}）`
        };
      }
      if (qrRec.kind === 'unique' && existingCartItems.some(it => it.qrCode === code)) {
        return {
          ok: false,
          reason: 'in_cart',
          code,
          product: prod,
          variant,
          message: `このQRコードはすでに今回のお会計に入っています（${code}）`
        };
      }

      const devId = deviceId || 'dev_local';
      const staff = (staffName || 'スタッフ').trim();
      const inMyCartSame = existingCartItems.filter(it => it.productId === prod.id && it.variantId === variant.id).length;
      const otherHeld = this.getOtherHeldCount(prod.id, variant.id, devId);
      const avail = prod.type === 'random' ? (Number(variant.boxStock) || 0) : (Number(variant.stock) || 0);

      // ユニークQRは Firebase / Local トランザクションで即座に仮確保（held）し、他端末の重複読込を完全に防ぐ
      if (qrRec.kind === 'unique') {
        // 先に他端末仮確保チェック（箱在庫不足より先に「他レジで読取中」を明確に返すため）
        const nowCheck = Date.now();
        if (this.isActiveHold(qrRec, nowCheck) && qrRec.heldByDevice && qrRec.heldByDevice !== devId) {
          return {
            ok: false,
            reason: 'held_by_other',
            code,
            product: prod,
            variant,
            heldByStaff: qrRec.heldByStaff,
            heldAt: qrRec.heldAt,
            message: `別の端末で読み取り済みです（${qrRec.heldByStaff || '他レジ'} が会計中）`
          };
        }

        if (avail - inMyCartSame - otherHeld <= 0) {
          return {
            ok: false,
            reason: 'out_of_stock',
            code,
            product: prod,
            variant,
            remain: 0,
            message: prod.type === 'random'
              ? `箱在庫が不足しています（箱在庫 ${avail}枚 / 自カート ${inMyCartSame}枚${otherHeld > 0 ? ` / 他レジ会計中 ${otherHeld}枚` : ''}）`
              : `在庫が不足しています（在庫 ${avail} / カート ${inMyCartSame}）`
          };
        }

        const now = Date.now();
        let conflict = null;
        const tx = await this._transact(`qrCodes/${code}`, (cur) => {
          if (!cur) return undefined;
          if (cur.status === 'sold' || cur.status === 'void') {
            conflict = cur;
            return undefined;
          }
          const activeOther = cur.status === 'held' && (Number(cur.holdExpiresAt) || 0) > now && cur.heldByDevice && cur.heldByDevice !== devId;
          if (activeOther) {
            conflict = cur;
            return undefined;
          }
          return {
            ...cur,
            status: 'held',
            heldByDevice: devId,
            heldByStaff: staff,
            heldAt: now,
            holdExpiresAt: now + QR_HOLD_TTL_MS
          };
        });

        if (!tx.committed) {
          const info = conflict || this._state.qrCodes[code] || qrRec;
          if (info.status === 'sold') {
            return {
              ok: false,
              reason: 'already_sold',
              code,
              product: prod,
              variant,
              soldAt: info.soldAt,
              soldBy: info.soldBy,
              message: `すでに販売済みです（${info.soldBy || '不明'} / ${formatTimeShort(info.soldAt)}）`
            };
          }
          if (info.status === 'void') {
            return { ok: false, reason: 'void', code, product: prod, variant, message: `無効化されたQRコードです（${code}）` };
          }
          if (info.status === 'held') {
            return {
              ok: false,
              reason: 'held_by_other',
              code,
              product: prod,
              variant,
              heldByStaff: info.heldByStaff,
              heldAt: info.heldAt,
              message: `別の端末で読み取り済みです（${info.heldByStaff || '他レジ'} が会計中）`
            };
          }
          return { ok: false, reason: 'conflict', code, message: '読み取りが競合しました。もう一度お試しください' };
        }

        // Firebase切断時（ブラウザ強制終了・電池切れ等）にサーバー側で自動解放する保険
        if (this.useFirebase) {
          try {
            const ref = this._ref(`qrCodes/${code}`);
            if (typeof ref.onDisconnect === 'function') {
              ref.onDisconnect().update({
                status: 'available',
                heldByDevice: null,
                heldByStaff: null,
                heldAt: null,
                holdExpiresAt: null
              });
            }
          } catch (_) { /* ignore in mock */ }
        }
      } else {
        // 固定QR（通常グッズ用）は複数端末共用なので在庫のみ検証
        if (avail - inMyCartSame - otherHeld <= 0) {
          return {
            ok: false,
            reason: 'out_of_stock',
            code,
            product: prod,
            variant,
            remain: 0,
            message: `在庫が不足しています（在庫 ${avail} / カート ${inMyCartSame}）`
          };
        }
      }

      return {
        ok: true,
        item: {
          cartItemId: genId('ci'),
          productId: prod.id,
          variantId: variant.id,
          productName: prod.name,
          productType: prod.type,
          variantName: variant.name,
          variantColor: variant.color || '#7cb9cc',
          price: this.getVariantPrice(prod, variant),
          qrCode: code,
          qrKind: qrRec.kind,
          method: 'qr'
        },
        product: prod,
        variant,
        remainAfterCart: Math.max(0, avail - inMyCartSame - otherHeld - 1)
      };
    }

    async releaseQrHold(code, deviceId, force = false) {
      const clean = normalizeQrCode(code);
      if (!clean) return false;
      if (this.useFirebase) {
        try {
          const ref = this._ref(`qrCodes/${clean}`);
          if (typeof ref.onDisconnect === 'function') ref.onDisconnect().cancel();
        } catch (_) { /* ignore */ }
      }
      const tx = await this._transact(`qrCodes/${clean}`, (cur) => {
        if (!cur || cur.status !== 'held') return undefined;
        if (!force && deviceId && cur.heldByDevice && cur.heldByDevice !== deviceId) return undefined;
        return {
          ...cur,
          status: 'available',
          heldByDevice: null,
          heldByStaff: null,
          heldAt: null,
          holdExpiresAt: null
        };
      });
      return tx.committed;
    }

    async releaseDeviceHolds(deviceId, excludeCodes = []) {
      if (!deviceId) return 0;
      const excl = new Set(excludeCodes);
      const targets = Object.values(this._state.qrCodes || [])
        .filter(q => q.status === 'held' && q.heldByDevice === deviceId && !excl.has(q.code))
        .map(q => q.code);
      let released = 0;
      for (const code of targets) {
        const ok = await this.releaseQrHold(code, deviceId, false);
        if (ok) released++;
      }
      return released;
    }

    // 同期版バリデーション（互換維持）
    validateQrForCart(rawText, existingCartItems = [], deviceId = '') {
      const code = normalizeQrCode(rawText);
      if (!code) return { ok: false, reason: 'empty', message: 'QRコードが空です' };

      const qrRec = this._state.qrCodes[code];
      if (!qrRec) {
        return { ok: false, reason: 'not_found', code, message: `未登録のQRコードです（${code}）` };
      }

      const prod = this._state.products[qrRec.productId];
      const variant = prod && prod.variants && prod.variants[qrRec.variantId];
      if (!prod || !variant) {
        return { ok: false, reason: 'product_missing', code, message: '対象の商品または種類が削除されています' };
      }
      if (prod.archived) {
        return { ok: false, reason: 'archived', code, product: prod, variant, message: `アーカイブ中の商品は販売できません（${prod.name}）` };
      }
      if (qrRec.status === 'void') {
        return { ok: false, reason: 'void', code, product: prod, variant, message: `無効化されたQRコードです（${code}）` };
      }
      if (qrRec.kind === 'unique' && qrRec.status === 'sold') {
        return {
          ok: false,
          reason: 'already_sold',
          code,
          product: prod,
          variant,
          soldAt: qrRec.soldAt,
          soldBy: qrRec.soldBy,
          message: `すでに販売済みです（${qrRec.soldBy || '不明'} / ${formatTimeShort(qrRec.soldAt)}）`
        };
      }
      if (qrRec.kind === 'unique' && this.isActiveHold(qrRec) && qrRec.heldByDevice && qrRec.heldByDevice !== deviceId) {
        return {
          ok: false,
          reason: 'held_by_other',
          code,
          product: prod,
          variant,
          heldByStaff: qrRec.heldByStaff,
          heldAt: qrRec.heldAt,
          message: `別の端末で読み取り済みです（${qrRec.heldByStaff || '他レジ'} が会計中）`
        };
      }
      if (qrRec.kind === 'unique' && existingCartItems.some(it => it.qrCode === code)) {
        return {
          ok: false,
          reason: 'in_cart',
          code,
          product: prod,
          variant,
          message: `このQRコードはすでに今回のお会計に入っています（${code}）`
        };
      }

      const inCartSameVariant = existingCartItems.filter(it => it.productId === prod.id && it.variantId === variant.id).length;
      const otherHeld = this.getOtherHeldCount(prod.id, variant.id, deviceId);
      const avail = prod.type === 'random' ? (Number(variant.boxStock) || 0) : (Number(variant.stock) || 0);
      if (avail - inCartSameVariant - otherHeld <= 0) {
        return {
          ok: false,
          reason: 'out_of_stock',
          code,
          product: prod,
          variant,
          remain: Math.max(0, avail - inCartSameVariant - otherHeld),
          message: prod.type === 'random'
            ? `箱在庫が不足しています（箱在庫 ${avail}枚 / カート内 ${inCartSameVariant}枚）`
            : `在庫が不足しています（在庫 ${avail} / カート内 ${inCartSameVariant}）`
        };
      }

      return {
        ok: true,
        item: {
          cartItemId: genId('ci'),
          productId: prod.id,
          variantId: variant.id,
          productName: prod.name,
          productType: prod.type,
          variantName: variant.name,
          variantColor: variant.color || '#7cb9cc',
          price: this.getVariantPrice(prod, variant),
          qrCode: code,
          qrKind: qrRec.kind,
          method: 'qr'
        },
        product: prod,
        variant,
        remainAfterCart: Math.max(0, avail - inCartSameVariant - otherHeld - 1)
      };
    }

    validateDirectForCart({ productId, variantId, method = 'tap' }, existingCartItems = [], deviceId = '') {
      const prod = this._state.products[productId];
      const variant = prod && prod.variants && prod.variants[variantId];
      if (!prod || !variant) {
        return { ok: false, reason: 'product_missing', message: '対象の商品が見つかりません' };
      }
      if (prod.archived) {
        return { ok: false, reason: 'archived', product: prod, variant, message: 'アーカイブ中の商品は販売できません' };
      }
      const inCartSameVariant = existingCartItems.filter(it => it.productId === prod.id && it.variantId === variant.id).length;
      const otherHeld = this.getOtherHeldCount(prod.id, variant.id, deviceId);
      const avail = prod.type === 'random' ? (Number(variant.boxStock) || 0) : (Number(variant.stock) || 0);
      if (avail - inCartSameVariant - otherHeld <= 0) {
        return {
          ok: false,
          reason: 'out_of_stock',
          product: prod,
          variant,
          remain: 0,
          message: prod.type === 'random'
            ? `箱在庫が不足しています（箱在庫 ${avail}枚 / カート内 ${inCartSameVariant}枚${otherHeld > 0 ? ` / 他レジ会計中 ${otherHeld}枚` : ''}）`
            : `在庫が不足しています（在庫 ${avail} / カート内 ${inCartSameVariant}）`
        };
      }
      return {
        ok: true,
        item: {
          cartItemId: genId('ci'),
          productId: prod.id,
          variantId: variant.id,
          productName: prod.name,
          productType: prod.type,
          variantName: variant.name,
          variantColor: variant.color || '#7cb9cc',
          price: this.getVariantPrice(prod, variant),
          qrCode: null,
          qrKind: null,
          method
        },
        product: prod,
        variant,
        remainAfterCart: Math.max(0, avail - inCartSameVariant - otherHeld - 1)
      };
    }

    async checkoutCart({ items, receivedCash, sessionId, staffName, deviceId = '' }) {
      if (!Array.isArray(items) || items.length === 0) {
        return { ok: false, reason: 'empty_cart', message: 'お会計する商品がカートに入っていません' };
      }

      // 最新の単価で合計金額を再計算（カート待機中の価格変更にも対応）
      let totalAmount = 0;
      const normalizedItems = [];
      for (const it of items) {
        const prod = this._state.products[it.productId];
        const variant = prod && prod.variants && prod.variants[it.variantId];
        if (!prod || !variant) {
          return { ok: false, reason: 'product_missing', failedItem: it, message: `「${it.productName || '商品'}」が見つかりません` };
        }
        if (prod.archived) {
          return { ok: false, reason: 'archived', failedItem: it, message: `「${prod.name}」はアーカイブ中のため購入できません` };
        }
        const latestPrice = this.getVariantPrice(prod, variant);
        totalAmount += latestPrice;
        normalizedItems.push({ ...it, price: latestPrice, product: prod, variant });
      }

      // お預かり金額の厳格チェック（不足・未入力は絶対に決済させない！）
      const cashProvided = receivedCash !== '' && receivedCash !== null && receivedCash !== undefined;
      const parsedCash = cashProvided ? Math.floor(Number(receivedCash)) : NaN;
      if (totalAmount > 0) {
        if (!cashProvided || isNaN(parsedCash) || parsedCash < 0) {
          return {
            ok: false,
            reason: 'cash_missing',
            totalAmount,
            shortage: totalAmount,
            message: 'お預かり金額を入力してください'
          };
        }
        if (parsedCash < totalAmount) {
          const shortage = totalAmount - parsedCash;
          return {
            ok: false,
            reason: 'insufficient_cash',
            totalAmount,
            receivedCash: parsedCash,
            shortage,
            message: `お預かり金額が ${formatYen(shortage)} 不足しています`
          };
        }
      }
      const finalCash = totalAmount === 0 && (!cashProvided || isNaN(parsedCash) || parsedCash < 0) ? 0 : parsedCash;
      const changeAmount = Math.max(0, finalCash - totalAmount);

      // カート内重複QRの最終チェック
      const seenUnique = new Set();
      for (const it of normalizedItems) {
        if (it.qrCode && it.qrKind === 'unique') {
          if (seenUnique.has(it.qrCode)) {
            return { ok: false, reason: 'duplicate_in_cart', failedItem: it, message: `同じQRコードが重複しています（${it.qrCode}）` };
          }
          seenUnique.add(it.qrCode);
        }
      }

      // 全件トランザクション確保（1件でも失敗したら確保済みの全アイテムを自動ロールバック！）
      const receiptId = genId('rcpt');
      const now = Date.now();
      const staff = (staffName || 'スタッフ未設定').trim();
      const committedSteps = []; // { saleId, item, qrCommitted, wasHeldBySelf, prevHold, stockCommitted }

      const rollbackAll = async () => {
        for (const step of committedSteps.reverse()) {
          if (step.stockCommitted) {
            await this._transact(`products/${step.item.productId}/variants/${step.item.variantId}`, (cur) => {
              if (!cur) return undefined;
              const next = { ...cur, soldCount: Math.max(0, (Number(cur.soldCount) || 0) - 1) };
              if (step.item.product.type === 'random') {
                next.boxStock = (Number(cur.boxStock) || 0) + 1;
              } else {
                next.stock = (Number(cur.stock) || 0) + 1;
              }
              return next;
            });
          }
          if (step.qrCommitted && step.item.qrCode && step.item.qrKind === 'unique') {
            await this._transact(`qrCodes/${step.item.qrCode}`, (cur) => {
              if (!cur || cur.saleId !== step.saleId) return undefined;
              if (step.wasHeldBySelf && deviceId) {
                return {
                  ...cur,
                  status: 'held',
                  heldByDevice: deviceId,
                  heldByStaff: staff,
                  heldAt: step.prevHold ? step.prevHold.heldAt : now,
                  holdExpiresAt: now + QR_HOLD_TTL_MS,
                  soldAt: null,
                  saleId: null,
                  soldBy: null,
                  sessionId: null
                };
              }
              return {
                ...cur,
                status: 'available',
                heldByDevice: null,
                heldByStaff: null,
                heldAt: null,
                holdExpiresAt: null,
                soldAt: null,
                saleId: null,
                soldBy: null,
                sessionId: null
              };
            });
          }
        }
      };

      const builtSales = [];
      for (const it of normalizedItems) {
        const saleId = genId('sale');
        const step = { saleId, item: it, qrCommitted: false, wasHeldBySelf: false, prevHold: null, stockCommitted: false };

        if (it.qrCode && it.qrKind === 'unique') {
          let conflictInfo = null;
          const qrTx = await this._transact(`qrCodes/${it.qrCode}`, (cur) => {
            if (!cur) return undefined;
            const heldByOther = cur.status === 'held' && (Number(cur.holdExpiresAt) || 0) > now && cur.heldByDevice && cur.heldByDevice !== deviceId;
            if (cur.status === 'sold' || cur.status === 'void' || heldByOther) {
              conflictInfo = cur;
              return undefined;
            }
            if (cur.status === 'held' && deviceId && cur.heldByDevice === deviceId) {
              step.wasHeldBySelf = true;
              step.prevHold = { heldAt: cur.heldAt };
            }
            return {
              ...cur,
              status: 'sold',
              heldByDevice: null,
              heldByStaff: null,
              heldAt: null,
              holdExpiresAt: null,
              soldAt: now,
              saleId,
              soldBy: staff,
              sessionId: sessionId || ''
            };
          });
          if (!qrTx.committed) {
            await rollbackAll();
            const info = conflictInfo || this._state.qrCodes[it.qrCode] || {};
            const reason = info.status === 'sold' ? 'already_sold' : (info.status === 'held' ? 'held_by_other' : (info.status === 'void' ? 'void' : 'conflict'));
            const msg = reason === 'already_sold'
              ? `「${it.variant.name}」は別レジで販売済みになりました（${info.soldBy || '不明'}）`
              : (reason === 'held_by_other'
                ? `「${it.variant.name}」は別レジで会計中です（${info.heldByStaff || '他レジ'}）`
                : (reason === 'void' ? `無効化されたQRが含まれています（${it.qrCode}）` : 'QR状態の確定に失敗しました'));
            return { ok: false, reason, failedItem: it, message: msg };
          }
          step.qrCommitted = true;
        }

        let stockOut = false;
        const vTx = await this._transact(`products/${it.productId}/variants/${it.variantId}`, (cur) => {
          if (!cur) return undefined;
          const avail = it.product.type === 'random' ? (Number(cur.boxStock) || 0) : (Number(cur.stock) || 0);
          if (avail <= 0) {
            stockOut = true;
            return undefined;
          }
          const next = { ...cur, soldCount: (Number(cur.soldCount) || 0) + 1 };
          if (it.product.type === 'random') next.boxStock = avail - 1;
          else next.stock = avail - 1;
          return next;
        });

        if (!vTx.committed) {
          committedSteps.push(step);
          await rollbackAll();
          return {
            ok: false,
            reason: stockOut ? 'out_of_stock' : 'tx_failed',
            failedItem: it,
            message: stockOut
              ? `「${it.product.name} / ${it.variant.name}」の在庫が不足しているため会計を中止しました`
              : '在庫の更新に失敗しました。もう一度お試しください'
          };
        }

        step.stockCommitted = true;
        committedSteps.push(step);

        builtSales.push({
          id: saleId,
          receiptId,
          sessionId: sessionId || '',
          sessionName: this.getSessionName(sessionId, ''),
          productId: it.productId,
          productName: it.product.name,
          productType: it.product.type,
          variantId: it.variantId,
          variantName: it.variant.name,
          variantColor: it.variant.color || '#7cb9cc',
          price: it.price,
          receiptTotal: totalAmount,
          receivedCash: finalCash,
          changeAmount,
          staffName: staff,
          qrCode: it.qrCode || null,
          qrKind: it.qrKind || null,
          method: it.method || (it.qrCode ? 'qr' : 'tap'),
          timestamp: now,
          cancelled: false
        });
      }

      // 全アイテムの確保に成功したら onDisconnect 解放予約をキャンセルし、売上履歴を一括書き込み
      if (this.useFirebase) {
        for (const step of committedSteps) {
          if (step.qrCommitted && step.item.qrCode) {
            try {
              const ref = this._ref(`qrCodes/${step.item.qrCode}`);
              if (typeof ref.onDisconnect === 'function') ref.onDisconnect().cancel();
            } catch (_) { /* ignore */ }
          }
        }
      }
      const saleUpdates = {};
      for (const s of builtSales) {
        saleUpdates[`sales/${s.id}`] = s;
      }
      await this._updateMulti(saleUpdates);

      return {
        ok: true,
        receiptId,
        sales: builtSales,
        count: builtSales.length,
        totalAmount,
        receivedCash: finalCash,
        changeAmount
      };
    }

    // --- Sales (QRスキャン販売 / 確認モード / タップ販売 / 取り消し) ---
    lookupQr(rawText) {
      const code = normalizeQrCode(rawText);
      if (!code) return { found: false, code: '' };
      const rec = this._state.qrCodes[code];
      if (!rec) return { found: false, code };
      const prod = this._state.products[rec.productId] || null;
      const variant = (prod && prod.variants && prod.variants[rec.variantId]) || null;
      return { found: true, code, qr: rec, product: prod, variant };
    }

    async sellByQr(rawText, { sessionId, staffName }) {
      const code = normalizeQrCode(rawText);
      if (!code) return { ok: false, reason: 'empty', message: 'QRコードが空です' };

      // 事前に存在チェック（未登録なら即リターン）
      let qrRec = this._state.qrCodes[code];
      if (!qrRec && this.useFirebase) {
        const snap = await this._ref(`qrCodes/${code}`).once('value');
        qrRec = snap.val();
      }
      if (!qrRec) {
        return { ok: false, reason: 'not_found', code, message: `未登録のQRコードです（${code}）` };
      }

      const prod = this._state.products[qrRec.productId];
      const variant = prod && prod.variants && prod.variants[qrRec.variantId];
      if (!prod || !variant) {
        return { ok: false, reason: 'product_missing', code, message: '対象の商品または種類が削除されています' };
      }

      if (prod.archived) {
        return { ok: false, reason: 'archived', code, product: prod, variant, message: `アーカイブ中の商品は販売できません（${prod.name}）` };
      }

      if (qrRec.status === 'void') {
        return { ok: false, reason: 'void', code, product: prod, variant, message: `無効化されたQRコードです（${code}）` };
      }

      // 高速事前チェック：在庫不足ならQRにも在庫にも触れずに即ブロック
      if (qrRec.status === 'available') {
        const preStock = prod.type === 'random' ? (Number(variant.boxStock) || 0) : (Number(variant.stock) || 0);
        if (preStock <= 0) {
          return {
            ok: false,
            reason: 'out_of_stock',
            code,
            product: prod,
            variant,
            remain: preStock,
            message: prod.type === 'random'
              ? `箱在庫が0枚のため販売できません（在庫・箱管理から投入してください）`
              : `在庫が0のため販売できません`
          };
        }
      }

      const price = this.getVariantPrice(prod, variant);
      const saleId = genId('sale');
      const now = Date.now();
      const staff = (staffName || 'スタッフ未設定').trim();

      if (qrRec.kind === 'unique') {
        // Phase 1: QRコードをトランザクションで排他確保（複数端末同時スキャン防止）
        let conflictInfo = null;
        const tx = await this._transact(`qrCodes/${code}`, (cur) => {
          if (!cur) return undefined;
          if (cur.status !== 'available') {
            conflictInfo = cur;
            return undefined;
          }
          return {
            ...cur,
            status: 'sold',
            soldAt: now,
            saleId,
            soldBy: staff,
            sessionId: sessionId || ''
          };
        });

        if (!tx.committed) {
          const info = conflictInfo || qrRec;
          if (info.status === 'sold') {
            return {
              ok: false,
              reason: 'already_sold',
              code,
              product: prod,
              variant,
              soldAt: info.soldAt,
              soldBy: info.soldBy,
              message: `すでに販売済みです（${info.soldBy || '不明'} / ${formatTimeShort(info.soldAt)}）`
            };
          }
          if (info.status === 'void') {
            return { ok: false, reason: 'void', code, product: prod, variant, message: `無効化されたQRコードです（${code}）` };
          }
          return { ok: false, reason: 'conflict', code, message: '読み取りが競合しました。もう一度お試しください' };
        }
      }

      // Phase 2: 在庫を原子的にチェック＆減算（在庫0以下なら絶対に売らない！）
      let stockInsufficient = false;
      const vTx = await this._transact(`products/${prod.id}/variants/${variant.id}`, (cur) => {
        if (!cur) return undefined;
        const curAvail = prod.type === 'random' ? (Number(cur.boxStock) || 0) : (Number(cur.stock) || 0);
        if (curAvail <= 0) {
          stockInsufficient = true;
          return undefined;
        }
        const next = { ...cur, soldCount: (Number(cur.soldCount) || 0) + 1 };
        if (prod.type === 'random') {
          next.boxStock = curAvail - 1;
        } else {
          next.stock = curAvail - 1;
        }
        return next;
      });

      if (!vTx.committed) {
        // Phase 1 で確保したユニークQRを確実に available へロールバック（幽霊販売済QRを完全防止）
        if (qrRec.kind === 'unique') {
          await this._transact(`qrCodes/${code}`, (cur) => {
            if (!cur || cur.saleId !== saleId) return undefined;
            return {
              ...cur,
              status: 'available',
              soldAt: null,
              saleId: null,
              soldBy: null,
              sessionId: null
            };
          });
        }
        if (stockInsufficient) {
          return {
            ok: false,
            reason: 'out_of_stock',
            code,
            product: prod,
            variant,
            remain: 0,
            message: prod.type === 'random'
              ? `箱在庫が0枚のため販売できません（在庫・箱管理から投入してください）`
              : `在庫が0のため販売できません`
          };
        }
        return { ok: false, reason: 'tx_failed', code, message: '在庫の更新に失敗しました。もう一度お試しください' };
      }

      const sale = {
        id: saleId,
        sessionId: sessionId || '',
        sessionName: this.getSessionName(sessionId, ''),
        productId: prod.id,
        productName: prod.name,
        productType: prod.type,
        variantId: variant.id,
        variantName: variant.name,
        variantColor: variant.color || '#7cb9cc',
        price,
        staffName: staff,
        qrCode: code,
        qrKind: qrRec.kind,
        method: 'qr',
        timestamp: now,
        cancelled: false
      };
      await this._write(`sales/${saleId}`, sale);

      const updatedVariant = vTx.value || variant;
      const remain = prod.type === 'random' ? updatedVariant.boxStock : updatedVariant.stock;
      return {
        ok: true,
        sale,
        product: prod,
        variant: updatedVariant,
        remain,
        warningNegative: false
      };
    }

    async sellDirect({ productId, variantId, sessionId, staffName, method = 'tap' }) {
      const prod = this._state.products[productId];
      const variant = prod && prod.variants && prod.variants[variantId];
      if (!prod || !variant) {
        return { ok: false, reason: 'product_missing', message: '対象の商品が見つかりません' };
      }
      if (prod.archived) {
        return { ok: false, reason: 'archived', product: prod, variant, message: `アーカイブ中の商品は販売できません` };
      }

      const price = this.getVariantPrice(prod, variant);
      const saleId = genId('sale');
      const now = Date.now();
      const staff = (staffName || 'スタッフ未設定').trim();

      let stockInsufficient = false;
      const vTx = await this._transact(`products/${prod.id}/variants/${variant.id}`, (cur) => {
        if (!cur) return undefined;
        const curAvail = prod.type === 'random' ? (Number(cur.boxStock) || 0) : (Number(cur.stock) || 0);
        if (curAvail <= 0) {
          stockInsufficient = true;
          return undefined;
        }
        const next = { ...cur, soldCount: (Number(cur.soldCount) || 0) + 1 };
        if (prod.type === 'random') {
          next.boxStock = curAvail - 1;
        } else {
          next.stock = curAvail - 1;
        }
        return next;
      });

      if (!vTx.committed) {
        if (stockInsufficient) {
          return {
            ok: false,
            reason: 'out_of_stock',
            product: prod,
            variant,
            remain: 0,
            message: prod.type === 'random'
              ? `箱在庫が0枚のため販売できません（在庫・箱管理から投入してください）`
              : `在庫が0のため販売できません`
          };
        }
        return { ok: false, reason: 'tx_failed', message: '在庫の更新に失敗しました' };
      }

      const sale = {
        id: saleId,
        sessionId: sessionId || '',
        sessionName: this.getSessionName(sessionId, ''),
        productId: prod.id,
        productName: prod.name,
        productType: prod.type,
        variantId: variant.id,
        variantName: variant.name,
        variantColor: variant.color || '#7cb9cc',
        price,
        staffName: staff,
        qrCode: null,
        qrKind: null,
        method,
        timestamp: now,
        cancelled: false
      };
      await this._write(`sales/${saleId}`, sale);

      const updatedVariant = vTx.value || variant;
      const remain = prod.type === 'random' ? updatedVariant.boxStock : updatedVariant.stock;
      return {
        ok: true,
        sale,
        product: prod,
        variant: updatedVariant,
        remain,
        warningNegative: false
      };
    }

    async cancelSale(saleId, cancelledBy) {
      const staff = (cancelledBy || 'スタッフ').trim();
      let saleData = null;

      // トランザクションで二重取り消し防止
      const tx = await this._transact(`sales/${saleId}`, (cur) => {
        if (!cur || cur.cancelled) return undefined;
        saleData = cur;
        return {
          ...cur,
          cancelled: true,
          cancelledAt: Date.now(),
          cancelledBy: staff
        };
      });

      if (!tx.committed || !saleData) {
        return { ok: false, message: 'すでに取り消し済みか、履歴が見つかりません' };
      }

      // 在庫を戻す
      await this._transact(`products/${saleData.productId}/variants/${saleData.variantId}`, (cur) => {
        if (!cur) return undefined;
        const next = { ...cur, soldCount: Math.max(0, (Number(cur.soldCount) || 0) - 1) };
        if (saleData.productType === 'random') {
          next.boxStock = (Number(cur.boxStock) || 0) + 1;
        } else {
          next.stock = (Number(cur.stock) || 0) + 1;
        }
        return next;
      });

      // ユニークQRなら再び販売可能（available）に戻す（void済QRは復活させない）
      if (saleData.qrCode && saleData.qrKind === 'unique') {
        await this._transact(`qrCodes/${saleData.qrCode}`, (cur) => {
          if (!cur) return undefined;
          if (cur.status !== 'sold' || (cur.saleId && cur.saleId !== saleId)) return undefined;
          return {
            ...cur,
            status: 'available',
            heldByDevice: null,
            heldByStaff: null,
            heldAt: null,
            holdExpiresAt: null,
            soldAt: null,
            saleId: null,
            soldBy: null,
            sessionId: null
          };
        });
      }

      return { ok: true, sale: saleData };
    }

    // --- Backup / Export ---
    exportSalesCsv(filter = {}) {
      const sales = this.getSales({ ...filter, includeCancelled: false });
      const headers = ['販売日時', '開催回', '商品名', '種類・サイズ', '販売方法', 'QRコード', '金額(円)', '担当レジ'];
      const rows = sales.map(s => [
        formatDateTime(s.timestamp),
        this.getSessionName(s.sessionId, s.sessionName),
        s.productName,
        s.variantName,
        s.method === 'qr' ? 'QRスキャン' : (s.method === 'tap' ? 'タップ販売' : '手動記録'),
        s.qrCode || '',
        s.price,
        s.staffName
      ]);
      downloadCsv(`smilert_merch_sales_${todayStr()}.csv`, headers, rows);
      return rows.length;
    }

    exportTepraCsv(batchId) {
      const batch = this._state.qrBatches[batchId];
      if (!batch) throw new Error('バッチが見つかりません');
      const prod = this._state.products[batch.productId];
      const headers = ['QRコード', '貼付用メモ(種類)', '連番', '商品名'];
      const rows = (batch.codes || []).map(item => {
        const v = prod && prod.variants && prod.variants[item.variantId];
        return [
          item.code,
          v ? v.name : item.variantId,
          item.seq,
          prod ? prod.name : batch.productName
        ];
      });
      downloadCsv(`smilert_qr_tepra_${batch.id}.csv`, headers, rows);
      return rows.length;
    }
  }

  // --- Audio & Haptic Feedback (ライブ会場向け大音量・高明瞭度レジ音) ---
  const Feedback = {
    _ctx: null,
    _comp: null,
    // 'loud'（デフォルト：大音量） | 'normal'（標準） | 'off'（消音）
    getLevel() {
      const v = localStorage.getItem(MERCH_SOUND_KEY);
      if (v === 'off' || v === 'normal' || v === 'loud') return v;
      return 'loud';
    },
    setLevel(level) {
      localStorage.setItem(MERCH_SOUND_KEY, level);
    },
    enabled() {
      return this.getLevel() !== 'off';
    },
    setEnabled(on) {
      this.setLevel(on ? 'loud' : 'off');
    },
    cycleLevel() {
      const cur = this.getLevel();
      const next = cur === 'loud' ? 'normal' : (cur === 'normal' ? 'off' : 'loud');
      this.setLevel(next);
      return next;
    },
    _masterScale() {
      const lv = this.getLevel();
      if (lv === 'off') return 0;
      return lv === 'normal' ? 0.45 : 1.0;
    },
    _ensureCtx() {
      if (!this._ctx && (global.AudioContext || global.webkitAudioContext)) {
        const AC = global.AudioContext || global.webkitAudioContext;
        this._ctx = new AC();
        // リミッター付きコンプレッサーで音割れを防ぎつつ最大音圧を引き出す
        if (typeof this._ctx.createDynamicsCompressor === 'function') {
          this._comp = this._ctx.createDynamicsCompressor();
          this._comp.threshold.setValueAtTime(-6, this._ctx.currentTime);
          this._comp.knee.setValueAtTime(12, this._ctx.currentTime);
          this._comp.ratio.setValueAtTime(8, this._ctx.currentTime);
          this._comp.attack.setValueAtTime(0.002, this._ctx.currentTime);
          this._comp.release.setValueAtTime(0.08, this._ctx.currentTime);
          this._comp.connect(this._ctx.destination);
        }
      }
      if (this._ctx && this._ctx.state === 'suspended') {
        this._ctx.resume().catch(() => {});
      }
      return this._ctx;
    },
    // iOS Safari / Android Chrome でカメラ自動スキャン時に確実に鳴らすためのアンロック
    unlock() {
      try {
        const ctx = this._ensureCtx();
        if (!ctx) return;
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      } catch (_) { /* ignore */ }
    },
    _tone(freq, durMs, type = 'triangle', gainVal = 0.9, delayMs = 0) {
      const scale = this._masterScale();
      if (scale <= 0) return;
      try {
        const ctx = this._ensureCtx();
        if (!ctx) return;
        const dest = this._comp || ctx.destination;
        const start = ctx.currentTime + delayMs / 1000;
        const end = start + durMs / 1000;
        const peak = Math.min(1.0, gainVal * scale);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        // 瞬時立ち上げ＋後半減衰でキレのある音圧を出す
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(peak, start + 0.005);
        gain.gain.setValueAtTime(peak, Math.max(start + 0.006, end - 0.025));
        gain.gain.exponentialRampToValueAtTime(0.001, end);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(end + 0.01);
      } catch (_) { /* ignore audio errors */ }
    },
    success() {
      // スマホスピーカーで最も抜ける 2.4kHz -> 3.2kHz レジ音（倍音重ね）
      this._tone(2400, 80, 'triangle', 0.95, 0);
      this._tone(4800, 75, 'sine', 0.35, 0);
      this._tone(3200, 145, 'triangle', 1.0, 68);
      this._tone(3200, 130, 'square', 0.25, 68);
      if (navigator.vibrate) navigator.vibrate(90);
    },
    checkout() {
      // 会計確定チャイム（明るい3連音でスキャン音と即区別）
      this._tone(2200, 75, 'triangle', 0.95, 0);
      this._tone(2800, 75, 'triangle', 0.95, 75);
      this._tone(3520, 180, 'triangle', 1.0, 150);
      this._tone(3520, 160, 'square', 0.22, 150);
      if (navigator.vibrate) navigator.vibrate([70, 40, 110]);
    },
    warn() {
      // 販売成功だが投入漏れ警告など（少し高低差のある3音）
      this._tone(2400, 75, 'triangle', 0.95, 0);
      this._tone(1850, 95, 'triangle', 0.9, 80);
      this._tone(2800, 130, 'triangle', 0.95, 175);
      if (navigator.vibrate) navigator.vibrate([70, 40, 90]);
    },
    inspect() {
      // 中身確認用のクリアな単音
      this._tone(1560, 140, 'triangle', 0.9, 0);
      this._tone(3120, 120, 'sine', 0.3, 0);
      if (navigator.vibrate) navigator.vibrate(50);
    },
    error() {
      // 二重スキャン・未登録時の明確な低中音ブザー2連打
      this._tone(340, 160, 'sawtooth', 0.95, 0);
      this._tone(680, 150, 'square', 0.45, 0);
      this._tone(260, 220, 'sawtooth', 1.0, 180);
      this._tone(520, 200, 'square', 0.45, 180);
      if (navigator.vibrate) navigator.vibrate([120, 60, 120, 60, 160]);
    }
  };

  // --- QR SVG Generator Wrapper (qrcode-generator) ---
  function generateQrSvg(text, ecc = 'M') {
    if (typeof global.qrcode !== 'function') {
      return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100" fill="#eee"/><text x="50" y="55" font-size="10" text-anchor="middle">QR Error</text></svg>`;
    }
    const qr = global.qrcode(0, ecc);
    qr.addData(String(text));
    qr.make();
    const count = qr.getModuleCount();
    const quiet = 2; // 印刷読み取り精度を上げるクワイエットゾーン
    const total = count + quiet * 2;
    let paths = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${paths}" fill="#000000"/></svg>`;
  }

  // Export
  global.SmileRTMerch = {
    MerchStore,
    Feedback,
    BUILTIN_QR_TEMPLATES,
    QR_STYLE_TEMPLATES,
    DEFAULT_COLORS,
    MERCH_STAFF_KEY,
    MERCH_SESSION_KEY,
    MERCH_AUTH_KEY,
    ADMIN_AUTH_KEY,
    MERCH_AUTH_PASS,
    MERCH_AUTH_DURATION,
    MERCH_DEVICE_KEY,
    QR_HOLD_TTL_MS,
    genId,
    formatYen,
    formatDateTime,
    formatTimeShort,
    todayStr,
    escHtml,
    normalizeQrCode,
    downloadCsv,
    generateQrSvg
  };
})(window);
