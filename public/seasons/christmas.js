// seasons/christmas.js - the Christmas season's script, loaded ONLY while the season is on (the server writes it into
// the page). It adds what CSS cannot: gentle snowfall on one canvas in front of the page that never takes a click (the season's one moving decoration;
// never blocks a click, paused when the tab is hidden, off with reduced motion, off at first on the product, bag,
// checkout and payment pages, with a "Show snow" switch in the header's Menu), the gift-sack bag icon, the warm words for the
// toast and the order tracker, a soft bell instead of the kit's "add" sound (only if the shopper turned sound on),
// and on the home page the Christmas hero band and gift rows chosen by real prices and categories.
// Delete this file (with christmas.css) and the store is simply normal.

(function christmasSeason() {
  if (document.documentElement.dataset.season !== 'christmas') return;
  const SNOW_KEY = 'bazaarSnow';                    // 'on', 'off', or empty (the page decides)
  const lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---------- The warm words (also used by the server's emails) ----------
  fetch('/seasons/christmas-words.json').then((r) => r.json()).then((words) => {
    window.SEASON_WORDS = {
      added: words.added,
      // One plain, warm sentence for the order tracker, or null to keep the normal one.
      sentence(part) {
        // "wrapped" only when this part really paid for gift wrap; otherwise the plain sentence.
        const template = (part.gift_wrap > 0 && words.sentences[part.status + '_wrapped']) || words.sentences[part.status];
        if (!template) return null;
        const item = part.items[0] ? part.items[0].name : 'order'; // the name exactly as the seller wrote it
        return template.replace('{shop}', part.shop_name).replace('{item}', item).replace('{courier}', part.courier || 'the courier');
      },
    };
    // The tracking page may have drawn before the words arrived: draw it again with them.
    if (typeof loadOrder === 'function' && typeof forgetDrawnData === 'function') {
      forgetDrawnData('order');
      loadOrder();
    }
  }).catch(() => {});

  // ---------- The bag becomes a gift sack (the same rolling count) ----------
  function giftSack() {
    const svgSpace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgSpace, 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(name, value);
    for (const d of ['M8 7c-2 2-3 5-3 8a6 6 0 0 0 6 6h2a6 6 0 0 0 6-6c0-3-1-6-3-8', 'M8 7h8', 'M9 7c0-2 1-3 3-3s3 1 3 3', 'M9 4l3 3 3-3']) {
      const path = document.createElementNS(svgSpace, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }
  function dressTheBag() {
    document.querySelectorAll('.bag-link').forEach((link) => {
      const old = link.querySelector('svg');
      if (old && !old.dataset.sack) {
        const sack = giftSack();
        sack.dataset.sack = 'yes';
        old.replaceWith(sack);
      }
    });
  }

  // ---------- A soft bell for "added to bag" (only when the shopper turned sound on) ----------
  function ringBell() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    const context = new Audio();
    const start = context.currentTime;
    for (const [frequency, volume] of [[1318.5, 0.08], [2637, 0.03], [3955, 0.015]]) {
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.type = 'sine';
      tone.frequency.value = frequency;
      level.gain.setValueAtTime(volume, start);
      level.gain.exponentialRampToValueAtTime(0.0001, start + 1.2);
      tone.connect(level).connect(context.destination);
      tone.start(start);
      tone.stop(start + 1.25);
    }
    setTimeout(() => context.close(), 1400);
  }
  function swapTheAddSound() {
    if (!window.IK || !IK.sound || IK.sound.christmasBell) return;
    const play = IK.sound.play.bind(IK.sound);
    IK.sound.play = (name, options) => {
      if (name === 'add' && IK.sound.isEnabled()) return ringBell();
      return play(name, options);
    };
    IK.sound.christmasBell = true;
  }

  // ---------- Gentle snowfall: few flakes, slow, one canvas under the content that never takes a click ----------
  let snow = null;
  // Pages where a shopper decides or pays: no snow unless they switched it on themselves.
  function isQuietPage() {
    return /^\/(product\/|cart\.html|checkout\.html|pay\/)/.test(location.pathname);
  }
  // Is snow wanted? Never with reduced motion; else the shopper's own choice; else on, except on the quiet pages.
  function snowWanted() {
    if (lessMotion.matches) return false;
    let saved = '';
    try { saved = localStorage.getItem(SNOW_KEY) || ''; } catch (e) { saved = ''; }
    if (saved === 'off') return false;
    if (saved === 'on') return true;
    return !isQuietPage();
  }
  // Starts the snowfall.
  function startSnow() {
    if (snow || !snowWanted()) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'xmas-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    const pen = canvas.getContext('2d');
    const flakes = [];
    const size = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
    size();
    // A few flakes only: some soft dots, some six-armed crystals (drawn with lines), all slow and small.
    const count = Math.round(Math.min(34, Math.max(14, innerWidth / 40)));
    for (let i = 0; i < count; i += 1) {
      const crystal = Math.random() < 0.45;
      flakes.push({
        x: Math.random() * innerWidth, y: Math.random() * innerHeight, crystal,
        r: crystal ? 4 + Math.random() * 4 : 1.5 + Math.random() * 2.2,
        speed: 0.25 + Math.random() * 0.45, drift: Math.random() * Math.PI * 2, spin: Math.random() * Math.PI, turn: (Math.random() - 0.5) * 0.012,
      });
    }
    // White flakes with a thin soft edge so they show on the light pages and on the dark ones.
    let fill = 'white';
    let edge = 'gray';
    const readColours = () => {
      const style = getComputedStyle(document.documentElement);
      fill = style.getPropertyValue('--season-snow').trim() || 'white';
      edge = style.getPropertyValue('--line-strong').trim() || 'gray';
    };
    readColours();
    let frame = 0;
    let ticks = 0;
    // One six-armed crystal: three lines through the centre, each with a small branch pair near its tip.
    const drawCrystal = (flake) => {
      pen.save();
      pen.translate(flake.x, flake.y);
      pen.rotate(flake.spin);
      pen.lineCap = 'round';
      for (const [width, colour] of [[2.6, edge], [1.3, fill]]) {
        pen.lineWidth = width;
        pen.strokeStyle = colour;
        pen.beginPath();
        for (let arm = 0; arm < 3; arm += 1) {
          pen.rotate(Math.PI / 3);
          pen.moveTo(-flake.r, 0); pen.lineTo(flake.r, 0);
          for (const end of [-1, 1]) {
            pen.moveTo(end * flake.r * 0.55, 0); pen.lineTo(end * flake.r * 0.8, flake.r * 0.3);
            pen.moveTo(end * flake.r * 0.55, 0); pen.lineTo(end * flake.r * 0.8, -flake.r * 0.3);
          }
        }
        pen.stroke();
      }
      pen.restore();
    };
    const draw = () => {
      ticks += 1;
      if (ticks % 90 === 0) readColours(); // the theme (light or night) may have changed
      pen.clearRect(0, 0, canvas.width, canvas.height);
      for (const flake of flakes) {
        flake.y += flake.speed;
        flake.drift += 0.01;
        flake.x += Math.sin(flake.drift) * 0.35;
        flake.spin += flake.turn;
        if (flake.y > canvas.height + 10) { flake.y = -10; flake.x = Math.random() * canvas.width; }
        pen.globalAlpha = flake.crystal ? 0.9 : 0.8;
        if (flake.crystal) {
          drawCrystal(flake);
        } else {
          pen.beginPath();
          pen.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
          pen.fillStyle = fill;
          pen.fill();
          pen.lineWidth = 0.8;
          pen.strokeStyle = edge;
          pen.stroke();
        }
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
    snow = { stop() { cancelAnimationFrame(frame); window.removeEventListener('resize', size); document.removeEventListener('visibilitychange', pauseWhenHidden); canvas.remove(); snow = null; } };
  }
  // Stops the snowfall.
  function stopSnow() {
    if (snow) snow.stop();
  }
  lessMotion.addEventListener('change', () => (snowWanted() ? startSnow() : stopSnow()));

  // The Menu's "Show snow" switch (kit.js draws it) uses these; the choice is remembered in this browser.
  window.SEASON_SNOW = {
    isOn: () => snowWanted(),
    blocked: () => lessMotion.matches,
    set(on) {
      try { localStorage.setItem(SNOW_KEY, on ? 'on' : 'off'); } catch (e) { /* the switch still works on this page */ }
      if (on) startSnow(); else stopSnow();
    },
  };

  // ---------- The home page: the hero band and the gift rows ----------
  // Each heading says exactly what its query finds (prices in whole rupees, both ends included).
  const ROWS = [
    ['Gifts up to ' + formatMoney(49900), 'giftable=1&price_max=499&sort=price_asc&limit=4'],
    ['Gifts from ' + formatMoney(50000) + ' to ' + formatMoney(99900), 'giftable=1&price_min=500&price_max=999&sort=price_asc&limit=4'],
    ['Gifts for the kitchen', 'giftable=1&category=home-and-kitchen&limit=4'],
  ];
  async function dressTheHomePage() {
    const banner = document.querySelector('.home-banner');
    if (location.pathname !== '/' || !banner || banner.classList.contains('is-christmas')) return;
    // The hero keeps its own words, button and link (home.js guards them); the season only marks the card and its eyebrow.
    banner.classList.add('is-christmas');
    const eyebrow = banner.querySelector('.hero-eyebrow');
    if (eyebrow && !/Christmas/.test(eyebrow.textContent)) eyebrow.textContent = 'Handmade India \u00B7 Christmas edition';
    const rows = [];
    for (const [heading, query] of ROWS) {
      const data = await api('GET', '/api/products?' + query).catch(() => ({ products: [] }));
      if (data.products.length === 0) continue; // never a fake pick: an empty row is left out
      const section = make('section', 'xmas-row');
      section.append(make('h2', '', heading));
      const grid = make('div', 'product-grid');
      grid.append(...data.products.map(productCard));
      section.append(grid);
      rows.push(section);
    }
    const promos = document.querySelector('.promo-section');
    (promos || banner).after(...rows);
  }

  // ---------- The footer's greeting: one warm line under the brand line (kit.js draws the footer, so wait for it) ----------
  function greetInTheFooter() {
    const footer = document.querySelector('[data-customer-footer]');
    if (!footer) return;
    const addLine = () => {
      const brandLine = footer.querySelector('.footer-brand-line');
      if (!brandLine || footer.querySelector('.footer-season')) return;
      const greeting = document.createElement('p');
      greeting.className = 'footer-season';
      greeting.textContent = "Season's greetings from every maker";
      brandLine.after(greeting);
    };
    addLine();
    new MutationObserver(addLine).observe(footer, { childList: true }); // the footer is drawn again now and then
  }

  document.addEventListener('DOMContentLoaded', () => {
    greetInTheFooter();
    setTimeout(dressTheBag, 0); // after kit.js has drawn the header
    swapTheAddSound();
    startSnow();
    dressTheHomePage();
  });
})();
