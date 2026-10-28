// Applies the saved theme before first paint (external file so the CSP needs no inline scripts).
try {
  var t = localStorage.getItem('cf-theme');
  document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : 'dark');
} catch (e) { /* storage unavailable: keep dark default */ }
