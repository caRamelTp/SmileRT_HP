/* ============================================================
   SmileRT LIVE Manager — Mobile Zoom & Gesture Guard
   iOS Safari ignores viewport user-scalable=no; guard pinch
   and double-tap zoom without blocking button taps or table scroll.
   ============================================================ */
(function () {
  if (window.__smilertMobileLockInstalled) return;
  window.__smilertMobileLockInstalled = true;

  // iOS Safari: block 2-finger pinch gesture zoom
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      e.preventDefault();
    }, { passive: false });
  });

  // Block multi-touch pinch zoom (2+ fingers) across mobile browsers
  document.addEventListener('touchstart', function (e) {
    if (e.touches && e.touches.length > 1) {
      e.preventDefault();
    }
  }, { passive: false });

  document.addEventListener('touchmove', function (e) {
    if ((e.touches && e.touches.length > 1) || (typeof e.scale === 'number' && e.scale !== 1)) {
      e.preventDefault();
    }
  }, { passive: false });

  // Block double-tap zoom on non-interactive areas while allowing rapid taps on controls
  var lastTouchEnd = 0;
  var lastTouchTarget = null;
  document.addEventListener('touchend', function (e) {
    if (e.touches && e.touches.length > 0) return;
    var now = Date.now();
    var target = e.target;
    var interactive = target && target.closest && target.closest(
      'button, a, input, select, textarea, label, summary, [role="button"], [onclick], ' +
      '.event-pick, .performer-pick, .event-list-item, .inst-chip, .tap-item-btn, ' +
      '.qr-tpl-card, .mode-btn, .cash-chip, .tool-chip, .demo-pill'
    );
    if (!interactive && target === lastTouchTarget && now - lastTouchEnd <= 320) {
      e.preventDefault();
    }
    lastTouchEnd = now;
    lastTouchTarget = target;
  }, { passive: false });
})();
