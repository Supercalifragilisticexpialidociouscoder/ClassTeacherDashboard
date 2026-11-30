// Applies a forced theme before first paint. Without one, the CSS follows the device setting.
try {
  var t = localStorage.getItem('cf-theme');
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
} catch (e) { /* storage unavailable: follow the device */ }
