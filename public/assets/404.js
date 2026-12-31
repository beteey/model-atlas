// GitHub Pages 项目站点部署在 /<仓库名>/ 子路径下
if (location.hostname.endsWith('github.io')) {
  const seg = location.pathname.split('/')[1];
  if (seg) document.getElementById('home').href = '/' + seg + '/';
}
