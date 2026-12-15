/* ============================================================
   SmileRT LIVE Manager — Guide Interactive Helpers
   Theme toggle, scrollspy TOC, interactive demo tabs & toggles
   ============================================================ */

(function () {
  // --- Theme toggle (syncs with site-wide smilert-theme) ---
  function updateThemeButton() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const icon = document.getElementById('guideThemeIcon');
    const label = document.getElementById('guideThemeLabel');
    if (icon) icon.textContent = isDark ? '☀️' : '🌙';
    if (label) label.textContent = isDark ? 'ライト' : 'ダーク';
  }

  window.toggleGuideTheme = function () {
    const html = document.documentElement;
    const isDark = html.getAttribute('data-theme') === 'dark';
    if (isDark) {
      html.removeAttribute('data-theme');
      localStorage.setItem('smilert-theme', 'light');
    } else {
      html.setAttribute('data-theme', 'dark');
      localStorage.setItem('smilert-theme', 'dark');
    }
    updateThemeButton();
  };

  // --- Generic tab switcher ([data-tab-group] + [data-tab-target]) ---
  function initTabs() {
    document.querySelectorAll('[data-tab-group]').forEach(group => {
      const groupName = group.dataset.tabGroup;
      const buttons = group.querySelectorAll('[data-tab-target]');
      buttons.forEach(btn => {
        btn.addEventListener('click', () => {
          const targetId = btn.dataset.tabTarget;
          buttons.forEach(b => {
            const active = b === btn;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          document.querySelectorAll(`[data-tab-panel="${groupName}"]`).forEach(panel => {
            panel.classList.toggle('active', panel.id === targetId);
          });
        });
      });
    });
  }

  // --- Desktop TOC ScrollSpy ---
  function initScrollSpy() {
    const tocLinks = Array.from(document.querySelectorAll('.guide-toc a[href^="#"]'));
    if (!tocLinks.length) return;
    const pairs = tocLinks
      .map(link => ({ link, el: document.querySelector(link.getAttribute('href')) }))
      .filter(p => p.el);
    if (!pairs.length) return;

    function setActive(id) {
      pairs.forEach(p => {
        p.link.classList.toggle('is-active', p.el.id === id);
      });
    }

    if ('IntersectionObserver' in window) {
      const visible = new Set();
      const io = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        });
        const first = pairs.find(p => visible.has(p.el.id));
        if (first) setActive(first.el.id);
      }, { rootMargin: '-120px 0px -55% 0px', threshold: 0 });
      pairs.forEach(p => io.observe(p.el));
    }
    setActive(pairs[0].el.id);
  }

  // --- Mobile TOC auto-close on link tap ---
  function initMobileToc() {
    const mobileToc = document.querySelector('.guide-mobile-toc');
    if (!mobileToc) return;
    mobileToc.querySelectorAll('a[href^="#"]').forEach(a => {
      a.addEventListener('click', () => {
        mobileToc.open = false;
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    updateThemeButton();
    initTabs();
    initScrollSpy();
    initMobileToc();
  });
})();
