// seasons/winter.js - the Winter season (mid-November to February; Christmas takes over 1 to 26 December).
// 1. ONE seasonal touch: gentle light snow on one canvas that sits BELOW the page's content (behind every card,
//    heading, price and button) and never takes a click. It pauses when the tab is hidden and never runs with reduced
//    motion. It starts off on the product, bag, checkout and payment pages. The "Show snow" switch is in the header's
//    Menu (remembered in this browser as bazaarSnow).
// 2. The home page gets one Christmas card under the banner that opens the Christmas shop (the category).
(function winterSeason() {
  const SNOW_KEY = 'bazaarSnow'; // 'on', 'off', or empty (the page decides)
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let snow = null;

  // Pages where a shopper decides or pays: no snow unless they switched it on themselves.
  function isQuietPage() {
    return /^\/(product\/|cart\.html|checkout\.html|pay\/)/.test(location.pathname);
  }

  // Is snow wanted? Never with reduced motion; else the shopper's own choice; else on, except on the quiet pages.
  function snowWanted() {
    if (reduceMotion.matches) return false;
    let saved = '';
    try { saved = localStorage.getItem(SNOW_KEY) || ''; } catch (e) { saved = ''; }
    if (saved === 'off') return false;
    if (saved === 'on') return true;
    return !isQuietPage();
  }

  // Starts the snowfall: few small flakes, slow, on a canvas under the content.
  function startSnow() {
    if (snow || !snowWanted()) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'winter-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    const pen = canvas.getContext('2d');
    const size = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
    size();
    const count = Math.round(Math.min(40, Math.max(14, innerWidth / 32)));
    const flakes = Array.from({ length: count }, () => ({
      x: Math.random() * innerWidth, y: Math.random() * innerHeight, r: 1 + Math.random() * 2, speed: 0.2 + Math.random() * 0.4, drift: Math.random() * Math.PI * 2,
    }));
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--line-strong').trim() || 'gray'; // visible on a light page
    let frame = 0;
    const draw = () => {
      pen.clearRect(0, 0, canvas.width, canvas.height);
      pen.fillStyle = colour;
      pen.globalAlpha = 0.6;
      for (const flake of flakes) {
        flake.drift += 0.01;
        flake.y += flake.speed;
        flake.x += Math.sin(flake.drift) * 0.3;
        if (flake.y > canvas.height + 4) { flake.y = -4; flake.x = Math.random() * canvas.width; }
        pen.beginPath();
        pen.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        pen.fill();
      }
      frame = requestAnimationFrame(draw);
    };
    const pauseWhenHidden = () => {
      if (document.hidden) cancelAnimationFrame(frame);
      else frame = requestAnimationFrame(draw);
    };
    window.addEventListener('resize', size);
    document.addEventListener('visibilitychange', pauseWhenHidden);
    frame = requestAnimationFrame(draw);
    snow = {
      stop() {
        cancelAnimationFrame(frame);
        window.removeEventListener('resize', size);
        document.removeEventListener('visibilitychange', pauseWhenHidden);
        canvas.remove();
        snow = null;
      },
    };
  }

  // Stops the snowfall.
  function stopSnow() {
    if (snow) snow.stop();
  }

  // The Menu's "Show snow" switch (kit.js draws it) uses these.
  window.SEASON_SNOW = {
    isOn: () => snowWanted(),
    blocked: () => reduceMotion.matches,
    set(on) {
      try { localStorage.setItem(SNOW_KEY, on ? 'on' : 'off'); } catch (e) { /* not saved: still works on this page */ }
      if (on) startSnow(); else stopSnow();
    },
  };
  reduceMotion.addEventListener('change', () => (snowWanted() ? startSnow() : stopSnow()));

  // The home page: one Christmas card under the banner, from the home page's own data (no second call).
  async function christmasRow() {
    const banner = document.querySelector('.home-banner');
    if (location.pathname !== '/' || !banner || document.querySelector('.winter-row')) return;
    let tile = null;
    try {
      const home = await (window.homeData || api('GET', '/api/home'));
      tile = home.categories.find((category) => category.slug === 'christmas');
    } catch (e) {
      return;
    }
    if (!tile) return; // no Christmas products to show: no card
    const link = make('a', 'winter-row christmas-tile');
    link.href = '/category/christmas';
    const words = make('div', 'christmas-tile-words');
    words.append(make('h2', '', 'The Christmas shop'),
      make('p', '', `${tile.product_count} handmade gifts: crochet Santas, star lanterns, plum cake and more.`),
      make('span', 'button christmas-tile-open', 'Open the Christmas shop'));
    const photo = make('img', 'christmas-tile-photo');
    photo.src = tile.photo_url || placeholderArt(tile.id);
    photo.alt = 'Christmas gifts';
    link.append(words, photo);
    banner.after(link);
  }

  document.addEventListener('DOMContentLoaded', () => {
    startSnow();
    christmasRow();
  });
}());
