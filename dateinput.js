// ---------------------------------------------------------------------------
// Date boxes in DD-MMM-YYYY.
// Browsers draw <input type="date"> in the computer's own format (often
// mm/dd/yyyy). This swaps every date box for a small calendar picker (flatpickr)
// that shows and accepts 05-Dec-2026, while the hidden value the app reads and
// writes stays 2026-12-05, so no other code has to change.
// If the picker library can't load (no internet), the browser's own box stays.
// ---------------------------------------------------------------------------
(function () {
  const VER = '4.6.13';
  const BASE = `https://cdn.jsdelivr.net/npm/flatpickr@${VER}/dist/`;
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

  // Typed text: accept 05-Dec-2026, 5 dec 2026, 05/12/2026, 2026-12-05.
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function parseTyped(str) {
    const s = String(str || '').trim().toLowerCase();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return new Date(+m[1], +m[2] - 1, +m[3]);
    if ((m = s.match(/^(\d{1,2})[\s\-\/.]+([a-z]{3,})[\s\-\/.,]+(\d{2,4})$/))) {
      const mi = MON.indexOf(m[2].slice(0, 3)); if (mi < 0) return undefined;
      const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      return new Date(y, mi, +m[1]);
    }
    if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) {
      const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      return new Date(y, +m[2] - 1, +m[1]);   // day first, as used in India / UK
    }
    return undefined;
  }

  function enhance(el) {
    if (el._fp || el.dataset.nativeDate !== undefined || !window.flatpickr) return;
    const fp = window.flatpickr(el, {
      dateFormat: 'Y-m-d', altInput: true, altFormat: 'd-M-Y', allowInput: true, disableMobile: true,
      locale: { firstDayOfWeek: 1 }, monthSelectorType: 'static',
      minDate: el.min || null, maxDate: el.max || null,
      parseDate: (str, fmt) => {
        if (fmt === 'Y-m-d' && /^\d{4}-\d{2}-\d{2}$/.test(str)) { const [y, m, d] = str.split('-').map(Number); return new Date(y, m - 1, d); }
        return parseTyped(str);
      },
    });
    if (!fp || !fp.altInput) return;
    el._fp = fp;
    fp.altInput.placeholder = 'DD-MMM-YYYY';
    fp.altInput.autocomplete = 'off';
    if (el.title) fp.altInput.title = el.title;
    // Code that sets  box.value = '2026-12-05'  (or '') keeps the picker in step.
    Object.defineProperty(el, 'value', {
      configurable: true,
      get() { return nativeValue.get.call(el); },
      set(v) {
        nativeValue.set.call(el, v);
        const cur = fp.selectedDates.length ? fp.formatDate(fp.selectedDates[0], 'Y-m-d') : '';
        if ((v || '') === cur) return;
        if (v) fp.setDate(v, false, 'Y-m-d'); else fp.clear(false);
      }
    });
  }
  function enhanceAll(root) {
    (root.querySelectorAll ? root : document).querySelectorAll('input[type="date"]').forEach(enhance);
  }

  function start() {
    enhanceAll(document);
    new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches && n.matches('input[type="date"]')) enhance(n); else enhanceAll(n);
    }))).observe(document.body, { childList: true, subtree: true });
  }

  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = BASE + 'flatpickr.min.css';
  document.head.appendChild(css);
  const js = document.createElement('script');
  js.src = BASE + 'flatpickr.min.js';
  js.onload = () => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start) : start());
  document.head.appendChild(js);
})();
