// Runs before the page is drawn, so a chosen look doesn't flash.
'use strict';
function setTheme() {
  let v = 'system';
  try { v = JSON.parse(localStorage.getItem('mp-theme')) || v; } catch { /* storage is off */ }
  const root = document.documentElement;
  if (v === 'system') delete root.dataset.theme; else root.dataset.theme = v;
  const dark = v === 'dark' || (v === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]').content = dark ? '#141414' : '#f6f6f6';
}
setTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', setTheme);
