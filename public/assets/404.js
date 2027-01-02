// 同步主题并兼容 GitHub Pages /<仓库名>/ 深层错误路径
try {
  const t = localStorage.getItem('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch { /* ignore */ }
if (location.hostname.endsWith('github.io')) {
  const seg = location.pathname.split('/')[1];
  const home = document.getElementById('home');
  if (seg && home) home.href = '/' + seg + '/';
}
