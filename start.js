(() => {
  const path = location.pathname;
  const isWatch = /^\/watch(?:\/|$)/.test(path);
  const isLive = /^\/live(?:\/|$)/.test(path);
  const cls = document.documentElement.classList;
  if (isWatch) cls.add('ytlite-comments-hide');
  if (isLive) cls.add('ytlite-live', 'ytlite-sidebar-active');
  if (isWatch || isLive) {
    try {
      if (localStorage.getItem('ytlite-block-video') === 'true') {
        cls.add('ytlite-video-blocked');
      }
    } catch (_) {}
  }
})();
