// StudyMEDIC Course Calendar — Light / Dark mode switch
// Light is the default. The choice is saved on this device (localStorage "sm_theme") and applied on
// every page load before anything is drawn (see the small script right after <body> in index.html).
// Dark mode = the "theme-prime" class on <body>; all dark colours live in theme.css.

const THEME_KEY = 'sm_theme';
const THEME_BAR = { light: '#172554', dark: '#0f171e' };

function currentTheme() { return document.body.classList.contains('theme-prime') ? 'dark' : 'light'; }

function applyTheme(mode) {
  const dark = mode === 'dark';
  document.body.classList.toggle('theme-prime', dark);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? THEME_BAR.dark : THEME_BAR.light);
  document.querySelectorAll('.theme-toggle').forEach(btn => {
    btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    const ico = btn.querySelector('.tt-ico'), txt = btn.querySelector('.tt-txt');
    if (ico) ico.textContent = dark ? '☀️' : '🌙';
    if (txt) txt.textContent = dark ? 'Light mode' : 'Dark mode';
  });
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* storage unavailable: applies for this visit only */ }
  applyTheme(next);
}

applyTheme(currentTheme());   // sync buttons and the phone's status-bar colour with what the early script set
