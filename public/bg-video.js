// bg-video.js - plays the small background videos on the home page only while they are on screen. Nothing is
// downloaded until a video is near the screen; nothing plays for people who prefer reduced motion or have data saving on
// (they keep the still photo); everything pauses when the tab is hidden.
(function backgroundVideos() {
  const layers = Array.from(document.querySelectorAll('.bg-video'));
  if (layers.length === 0 || !('IntersectionObserver' in window)) return;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const saveData = Boolean(navigator.connection && navigator.connection.saveData);
  const onScreen = new Set();

  // Starts one video (loading it the first time).
  function play(layer) {
    const video = layer.querySelector('video');
    if (!video || reduceMotion.matches || saveData || document.hidden) return;
    if (!video.getAttribute('src')) video.setAttribute('src', video.dataset.src);
    const started = video.play();
    if (started && started.then) started.then(() => layer.classList.add('is-playing')).catch(() => {});
  }

  // Stops one video.
  function pause(layer) {
    const video = layer.querySelector('video');
    if (video) video.pause();
  }

  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) { onScreen.add(entry.target); play(entry.target); } else { onScreen.delete(entry.target); pause(entry.target); }
    }
  }, { rootMargin: '120px 0px' });
  layers.forEach((layer) => watcher.observe(layer));

  document.addEventListener('visibilitychange', () => onScreen.forEach((layer) => (document.hidden ? pause(layer) : play(layer))));
  reduceMotion.addEventListener('change', () => layers.forEach((layer) => {
    if (reduceMotion.matches) { pause(layer); layer.classList.remove('is-playing'); } else if (onScreen.has(layer)) play(layer);
  }));
}());
