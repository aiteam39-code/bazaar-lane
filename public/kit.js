// kit.js - puts the Interaction Kit's pieces (window.IK, React 18) into the plain HTML pages, without JSX or a build
// step. Pages load React, ReactDOM, the kit's bundle, common.js and then this file.
// It also builds the header and footer of every customer page, the bag count, toasts and the wishlist.
// Rule: text from people always goes in as React text or textContent, never as HTML.

const h = React.createElement;

// The shared finish (polish.css) is added after style.css on every page that loads this file.
(function addPolishStyles() {
  if (document.querySelector('link[href="/polish.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/polish.css';
  const season = document.querySelector('link[href^="/seasons/"]');
  document.head.insertBefore(link, season || null);
})();
const kitRoots = new WeakMap();

// Draws a kit component into an element (again, when called again for the same element).
function mountKit(element, component, props) {
  let root = kitRoots.get(element);
  if (!root) {
    root = ReactDOM.createRoot(element);
    kitRoots.set(element, root);
  }
  root.render(h(component, props));
}

// Money in paise as the kit shows it: ₹1,299 (paise only when there are some).
const rupeesOf = (paise) => paise / 100;

// Plays one of the kit's four sounds ('tick', 'add', 'paid', 'error'). The kit stays silent unless the shopper
// turned sound on with the footer's "Play sounds" switch (sound is off by default).
function playSound(name) {
  if (window.IK && IK.sound && IK.sound.isEnabled()) IK.sound.play(name);
}

// A kit ConfirmButton (asks once, then a second press confirms) in an element, for a destructive action without a
// typed reason, like Delete or Switch off. label and confirmLabel start with a verb ("Delete", "Delete product?").
function mountConfirm(element, { label, confirmLabel, hint, onConfirm }) {
  mountKit(element, IK.ConfirmButton, { label, confirmLabel, hint: hint || 'Press again to confirm', onConfirm });
}

// ---------- Toasts: "Added to bag" and other short notes, one stack per page ----------

let toastList = [];
let toastCounter = 0;
let toastHost = null;

// Shows a toast: { title, body, tone ('neutral' | 'success' | 'danger'), thumb (a photo), action ({ label, onClick }) }.
function showToast(toast) {
  toastCounter += 1;
  toastList = [...toastList, { ...toast, id: 'toast-' + toastCounter }].slice(-5);
  drawToasts();
}

// Draws the toast stack (bottom centre on a phone, bottom right on a laptop).
function drawToasts() {
  if (!toastHost) {
    toastHost = make('div', 'toast-host');
    document.body.append(toastHost);
  }
  const placement = window.matchMedia('(max-width: 640px)').matches ? 'bottom-center' : 'bottom-right';
  mountKit(toastHost, IK.ToastStack, {
    toasts: toastList,
    placement,
    onDismiss: (id) => { toastList = toastList.filter((toast) => toast.id !== id); drawToasts(); },
  });
}

// ---------- The bag ----------

// Adds a product to the bag (in this browser) and shows the "Added to bag" toast with its photo and View bag.
// Returns a promise, so the kit's add button shows its tick. When nothing could be added (the bag holds 50 different
// products, or already 20 of this one) a toast says why and what to do, and the promise is refused.
function addToBag(product, quantity = 1) {
  let inBag = 0;
  let addedAny = false;
  for (let i = 0; i < quantity; i += 1) {
    const result = addToCart(product.id);
    inBag = result.quantity;
    if (result.added) addedAny = true;
  }
  if (!addedAny) return refuseAdd(product, inBag);
  playSound('add');
  showToast({
    title: (window.SEASON_WORDS && SEASON_WORDS.added) || 'Added to bag', // a season may warm the words
    body: inBag === MOST_OF_ONE ? `${product.name} · ${MOST_OF_ONE} in your bag, the most for one order` : product.name,
    thumb: product.photo_url || placeholderArt(product.id),
    action: { label: 'View bag', onClick: () => { location.href = '/cart.html'; } },
  });
  return Promise.resolve(inBag);
}

// Says why a product could not go in the bag (a toast and the error sound) and refuses the promise.
function refuseAdd(product, inBag) {
  const full = inBag === 0;
  const words = full
    ? `Your bag has ${MOST_LINES} different products, the most it can hold. Remove one to add this.`
    : `You already have ${MOST_OF_ONE} of ${product.name} in your bag, the most for one order.`;
  showToast({
    title: full ? 'Bag is full' : 'Nothing added',
    body: words,
    tone: full ? 'danger' : 'neutral',
    action: { label: 'View bag', onClick: () => { location.href = '/cart.html'; } },
  });
  playSound('error');
  return Promise.reject(new Error(words));
}

// The bag in the header: the item count rolls when it changes; the button is greyed out while the bag is empty.
// The header shows only the count (never a total with shipping): the bag page shows every price, worked out by the server.
function drawBagCount() {
  const count = cartCount();
  document.querySelectorAll('[data-bag-count]').forEach((element) => {
    mountKit(element, IK.RollingNumber, { value: count, animateOnMount: false, live: true });
  });
  document.querySelectorAll('[data-bag-link]').forEach((link) => {
    link.classList.toggle('is-empty', count === 0);
    link.setAttribute('aria-label', count === 0 ? 'Bag, empty' : `Bag, ${count} item${count === 1 ? '' : 's'}`);
  });
}

// Sets how many of one product are in the bag (0 takes it out). Returns the new quantity.
function setBagQuantity(productId, quantity) {
  const cart = readCart();
  const line = cart.find((l) => l.product_id === productId);
  const wanted = Math.max(0, Math.min(MOST_OF_ONE, quantity));
  if (!line && wanted > 0) cart.push({ product_id: productId, quantity: wanted });
  if (line) line.quantity = wanted;
  saveCart(cart.filter((l) => l.quantity > 0));
  return wanted;
}

// How many of one product are in the bag now.
function bagQuantityOf(productId) {
  const line = readCart().find((l) => l.product_id === productId);
  return line ? line.quantity : 0;
}

// ---------- The wishlist (kept in this browser; for a signed-in customer also saved to their account) ----------

const WISHLIST_KEY = 'bazaarWishlist';
const SIGNED_IN_KEY = 'bazaarSignedIn'; // '1' after a customer signed in here: only a hint, the server always decides

// The saved product numbers in this browser's wishlist (broken values are left out).
function readWishlist() {
  try {
    const saved = JSON.parse(localStorage.getItem(WISHLIST_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 200) : [];
  } catch (e) {
    return [];
  }
}

// Replaces this browser's copy of the wishlist.
function writeWishlist(list) {
  try {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(list));
  } catch (e) {
    // Saving is blocked: the heart still works on this page.
  }
}

// Saves or forgets one product in the wishlist. A signed-in customer's account is told too (if the session has
// ended, this browser keeps it and it joins the account at the next sign-in).
function setWishlisted(productId, saved) {
  const list = readWishlist().filter((id) => id !== productId);
  if (saved) list.push(productId);
  writeWishlist(list);
  if (customerSignedInHint()) api(saved ? 'PUT' : 'DELETE', '/api/account/wishlist/' + productId).catch(() => {});
}

// True when a customer signed in on this browser (and has not logged out).
function customerSignedInHint() {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  } catch (e) {
    return false;
  }
}

// Remembers (or forgets) that a customer is signed in on this browser.
function setSignedInHint(signedIn) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch (e) {
    // storage switched off: the header then just shows "Sign in"
  }
}

// Right after a customer signs in or creates an account: the products saved here as a guest join the account's
// wishlist, and the account's whole list becomes this browser's copy.
async function mergeWishlistIntoAccount() {
  setSignedInHint(true);
  const answer = await api('POST', '/api/account/wishlist/merge', { product_ids: readWishlist() });
  writeWishlist(answer.product_ids);
}

// After a customer logs out: this browser forgets the account's wishlist and the sign-in hint (a shared computer
// keeps nothing of theirs).
function forgetAccountOnThisBrowser() {
  setSignedInHint(false);
  writeWishlist([]);
}

// Asks the server once per page whether a customer is signed in (only when one signed in here before, so guests
// never wait for it). { signed_in, first_name }.
let accountStatusAnswer = null;
function accountStatus() {
  if (!accountStatusAnswer) {
    accountStatusAnswer = customerSignedInHint()
      ? api('GET', '/api/account/status').catch(() => ({ signed_in: false, unknown: true }))
      : Promise.resolve({ signed_in: false });
  }
  return accountStatusAnswer;
}

// On every customer page: a signed-in customer's wishlist is fetched from the account (so it matches on every
// device); when the session has ended, the hint is dropped and the list stays here as a guest list.
async function syncAccountWishlist() {
  const status = await accountStatus();
  if (status.unknown) return; // the server could not be reached: try again on the next page
  if (!status.signed_in) return setSignedInHint(false);
  try {
    writeWishlist((await api('GET', '/api/account/wishlist')).product_ids);
  } catch (e) {
    // keep this browser's copy
  }
}

// The header's account link: "Sign in" for a guest, "Account" once a customer is signed in.
function accountLink(className) {
  const link = make('a', className, 'Sign in');
  link.href = '/login.html';
  accountStatus().then((status) => {
    if (!status.signed_in) return;
    link.textContent = 'Account';
    link.href = '/account';
  });
  return link;
}

// ---------- Product cards ----------

// "Chilli Lane Pantry · Jaipur": every product names its maker.
function vendorLine(product) {
  return product.city ? `${product.shop_name} · ${product.city}` : product.shop_name;
}

// One kit ProductCard (photo, heart, vendor line, name, price, Quick add), in its own element.
function productCard(product) {
  const box = make('div', 'card-slot');
  mountKit(box, IK.ProductCard, {
    title: product.name,
    vendor: vendorLine(product),
    price: rupeesOf(product.price),
    images: [product.photo_url || placeholderArt(product.id)],
    alt: product.name,
    badge: product.few_left ? `Only ${product.few_left} left` : undefined,
    href: product.url || '/product/' + product.id,
    soldOut: product.sold_out,
    defaultWishlisted: readWishlist().includes(product.id),
    onWishlistChange: (saved) => setWishlisted(product.id, saved),
    onAdd: () => addToBag(product),
  });
  giveSizeHints(box, 320, 400);
  return box;
}

// Once the kit has drawn a card, gives its pictures their size (so nothing jumps while they load) and lets the browser
// load them only when they come near the screen. The CSS still decides the size on the page.
function giveSizeHints(box, width, height) {
  const apply = () => box.querySelectorAll('img').forEach((image) => {
    if (!image.getAttribute('width')) { image.width = width; image.height = height; }
    image.loading = 'lazy';
    image.decoding = 'async';
  });
  const watcher = new MutationObserver(apply);
  watcher.observe(box, { childList: true, subtree: true });
  setTimeout(() => watcher.disconnect(), 5000); // the kit draws a card at once; stop watching after that
}

// SkeletonCards while products load: exactly as many as the page will show.
function showSkeletons(grid, count) {
  const slots = Array.from({ length: count }, () => {
    const box = make('div', 'card-slot');
    mountKit(box, IK.SkeletonCard, {});
    return box;
  });
  grid.replaceChildren(...slots);
}

// ---------- Stars (inline SVG in the kit's colours, with the number written beside them) ----------

// "4.6 out of 5 (12 reviews)" with 5 stars. With no reviews yet it gives nothing at all (an empty fragment, so
// append and replaceChildren still work): a row of "No reviews yet" everywhere only looks empty.
function ratingLine(rating, count, small) {
  if (!count) return document.createDocumentFragment();
  const line = make('p', small ? 'rating-line small' : 'rating-line');
  line.append(starRow(rating), make('span', '', `${Number(rating).toFixed(1)} out of 5 (${count} review${count === 1 ? '' : 's'})`));
  return line;
}

// 5 star outlines, the ones up to the rating (rounded to the nearest whole star) marked is-on, drawn like the kit's
// icons (outline only, 1.75 stroke, round caps, the text colour). Hidden from screen readers: the words beside them
// always say the rating, so it is never shown by colour alone.
function starRow(rating) {
  const svgSpace = 'http://www.w3.org/2000/svg';
  const row = make('span', 'stars');
  row.setAttribute('aria-hidden', 'true');
  const settings = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false' };
  for (let i = 1; i <= 5; i += 1) {
    const svg = document.createElementNS(svgSpace, 'svg');
    for (const [name, value] of Object.entries(settings)) svg.setAttribute(name, value);
    svg.setAttribute('class', i <= Math.round(rating) ? 'star is-on' : 'star');
    const path = document.createElementNS(svgSpace, 'path');
    path.setAttribute('d', 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z');
    svg.append(path);
    row.append(svg);
  }
  return row;
}

// ---------- The customer header and footer ----------

// The header of every customer page (it stays on top while scrolling): the name and the delivery line (the real
// range from the open shops' dispatch days, from the server), a big search box with suggestions while typing, whose
// example word changes every 3 seconds, and the bag with its rolling item count (greyed out when empty). Beside them:
// the Categories menu, "Sell on Bazaar Lane", My orders and Menu. On a phone only Menu stays beside the name (the
// categories and My orders are inside Menu), so the sticky header is two short rows.
function buildCustomerHeader(host) {
  const bar = make('div', 'bar shop-bar');
  const brand = make('a', 'brand', siteName());
  brand.href = '/';
  brand.classList.add('site-name');
  const brandBox = make('div', 'brand-box');
  brandBox.append(brand, deliveryLine());

  const search = make('form', 'header-search');
  search.action = '/search';
  search.method = 'get';
  search.setAttribute('role', 'search');
  const label = make('label', 'visually-hidden', 'Search products');
  label.htmlFor = 'header-search-box';
  const box = make('input');
  box.id = 'header-search-box';
  box.name = 'search';
  box.type = 'search';
  box.maxLength = 60;
  box.autocomplete = 'off';
  box.placeholder = 'Search pickles, pots, stoles';
  const query = new URLSearchParams(location.search);
  box.value = query.get('search') || query.get('q') || '';
  const go = make('button', 'secondary', 'Search');
  go.type = 'submit';
  search.append(label, box, go);
  attachSuggestions(search, box);

  const right = make('div', 'header-right');
  const bag = make('a', 'bag-link');
  bag.href = '/cart.html';
  bag.dataset.bagLink = '';
  const count = make('span', 'bag-count');
  count.dataset.bagCount = '';
  bag.append(kitIcon('bag'), make('span', 'bag-word', 'Bag'), count);
  right.append(bag);

  const nav = make('nav', 'header-links');
  nav.setAttribute('aria-label', 'Shop');
  const menu = make('details', 'category-menu');
  const summary = make('summary', '', 'Categories');
  const list = make('ul', 'category-menu-list');
  menu.append(summary, list);
  const sell = make('a', 'sell-link', 'Sell on ' + siteName());
  sell.href = '/sell';
  const orders = make('a', 'orders-link', 'My orders');
  orders.href = '/orders.html';
  const concierge = make('a', 'concierge-link', 'Ask the concierge');
  concierge.href = '/concierge';
  nav.append(menu, concierge, sell, orders, accountLink('account-link'), sideMenuButton());

  bar.append(brandBox, search, nav, right);
  host.replaceChildren(bar);
  drawBagCount();
  fillHeaderFacts(host, box, list);
  compactOnScroll(host);
}

// On a phone the header drops its delivery line once the customer has scrolled down (CSS decides the width), so the
// sticky header never covers much of the page. The space it gives up is kept below it as a margin, so the page itself
// never jumps.
function compactOnScroll(host) {
  let compact = false;
  const update = () => {
    const wanted = window.scrollY > 120 || (compact && window.scrollY > 40); // a gap, so it never flickers
    if (wanted === compact) return;
    compact = wanted;
    const before = host.offsetHeight;
    host.classList.toggle('is-compact', compact);
    host.style.marginBottom = compact ? Math.max(before - host.offsetHeight, 0) + 'px' : '';
  };
  window.addEventListener('scroll', update, { passive: true });
  update();
}

// "Delivery in 4 to 8 days": the real range from the server. Until it is known the line stays empty (it keeps its
// height), so there is never a "few days" that changes a moment later.
function deliveryLine() {
  const line = make('p', 'delivery-line');
  const days = make('strong', 'delivery-days', '');
  const saved = savedHeaderFacts();
  if (saved) days.textContent = deliveryWords(saved.delivery);
  line.append(days);
  return line;
}

// The delivery line's words ('' when no shop sells anything right now).
function deliveryWords(delivery) {
  return delivery ? `Delivery in ${delivery.from_days} to ${delivery.to_days} days` : '';
}

// Fills the delivery line, the search box's example words and the Categories menu from the ONE header call.
async function fillHeaderFacts(host, box, list) {
  let facts = null;
  try {
    facts = await headerFacts();
  } catch (e) {
    list.replaceChildren(make('li', 'muted', 'Categories could not load. Reload the page to try again.'));
    return;
  }
  host.querySelector('.delivery-days').textContent = deliveryWords(facts.delivery);
  rotateSearchWords(box, facts.search_words || []);
  list.replaceChildren(...categoryLinks(facts.categories || [], true));
}

// One list item with a link for each category (with its count when asked).
function categoryLinks(categories, withCount) {
  return categories.map((category) => {
    const item = make('li');
    const link = make('a', '', withCount ? `${category.name} (${category.product_count})` : category.name);
    link.href = '/category/' + category.slug;
    item.append(link);
    return item;
  });
}

// The search box's example word ('Search "pickle"') changes every 3 seconds (the owner's rule in CLAUDE.md). Only the
// words change, nothing moves. It stops for good once the box gets the focus, never runs with reduced motion, and
// waits while the tab is hidden.
const SEARCH_WORD_EVERY = 3000;
function rotateSearchWords(box, words) {
  if (words.length === 0) return;
  let index = 0;
  box.placeholder = `Search "${words[0]}"`;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (words.length < 2 || still.matches || document.activeElement === box) return;
  const timer = setInterval(() => {
    if (document.hidden || still.matches) return;
    index = (index + 1) % words.length;
    box.placeholder = `Search "${words[index]}"`;
  }, SEARCH_WORD_EVERY);
  box.addEventListener('focus', () => clearInterval(timer), { once: true });
}

// ---------- Search suggestions while typing (a combobox with a listbox, up to 5) ----------

const SUGGEST_WAIT_MS = 150;  // waits until the typing pauses for 150 ms
const MOST_SUGGESTIONS = 5;
const SUGGESTION_KINDS = { product: 'Product', category: 'Category', shop: 'Shop' };

// Gives the header search a list of up to 5 suggestions from GET /api/search/suggest?q=... Arrow keys move through
// them, Enter opens the chosen one (or searches for the words), Escape closes the list. Names go in as text only.
function attachSuggestions(form, box) {
  const list = make('ul', 'suggest-list hidden');
  list.id = 'header-search-suggestions';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Suggestions');
  form.append(list);
  box.setAttribute('role', 'combobox');
  box.setAttribute('aria-autocomplete', 'list');
  box.setAttribute('aria-controls', list.id);
  box.setAttribute('aria-expanded', 'false');
  const state = { items: [], active: -1, timer: 0, ask: 0 };

  const close = () => {
    list.classList.add('hidden');
    list.replaceChildren();
    state.items = [];
    state.active = -1;
    box.setAttribute('aria-expanded', 'false');
    box.removeAttribute('aria-activedescendant');
  };
  const choose = (index) => {
    list.querySelectorAll('[role=option]').forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    state.active = index;
    if (index < 0) box.removeAttribute('aria-activedescendant');
    else box.setAttribute('aria-activedescendant', `${list.id}-${index}`);
  };
  const show = (items) => {
    state.items = items;
    state.active = -1;
    if (items.length === 0) return close();
    list.replaceChildren(...items.map((item, index) => suggestionOption(item, `${list.id}-${index}`)));
    list.classList.remove('hidden');
    box.setAttribute('aria-expanded', 'true');
  };
  const ask = async () => {
    const words = box.value.trim();
    if (words.length < 2) return close();
    const askNumber = ++state.ask;
    let items = [];
    try {
      const answer = await api('GET', '/api/search/suggest?q=' + encodeURIComponent(words));
      items = (answer.suggestions || []).filter((item) => safeAddress(item.url)).slice(0, MOST_SUGGESTIONS);
    } catch (e) {
      items = []; // no suggestions: the search button still works
    }
    if (askNumber === state.ask && document.activeElement === box) show(items);
  };

  box.addEventListener('input', () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(ask, SUGGEST_WAIT_MS);
  });
  box.addEventListener('keydown', (event) => {
    const open = state.items.length > 0;
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault();
      choose((state.active + 1) % state.items.length);
    } else if (event.key === 'ArrowUp' && open) {
      event.preventDefault();
      choose(state.active <= 0 ? state.items.length - 1 : state.active - 1);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && open && state.active >= 0) {
      event.preventDefault();
      location.href = state.items[state.active].url;
    }
  });
  box.addEventListener('blur', () => setTimeout(close, 150)); // a click on a suggestion lands first
  list.addEventListener('mousedown', (event) => event.preventDefault()); // keeps the focus in the box
  list.addEventListener('click', (event) => {
    const option = event.target.closest('[role=option]');
    if (option) location.href = state.items[Number(option.dataset.index)].url;
  });
}

// One suggestion: a small picture (decoration: the words say what it is), the name, and what kind of thing it is.
function suggestionOption(item, id) {
  const option = make('li', 'suggest-option');
  option.id = id;
  option.dataset.index = id.split('-').pop();
  option.setAttribute('role', 'option');
  option.setAttribute('aria-selected', 'false');
  if (item.photo_url && safeAddress(item.photo_url)) {
    const image = make('img', 'suggest-photo');
    image.src = item.photo_url;
    image.alt = '';
    image.width = 32;
    image.height = 32;
    option.append(image);
  }
  option.append(make('span', 'suggest-label', item.label));
  if (SUGGESTION_KINDS[item.type]) option.append(make('span', 'suggest-kind', SUGGESTION_KINDS[item.type]));
  return option;
}

// True only for an address on this site ("/product/1-pickle"), never another website ("//x" or "https:").
function safeAddress(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
}

// ---------- The footer and the side menu ----------

// Every help and policy page (the side menu lists them all; the footer sorts them into columns).
const FOOTER_LINKS = [
  ['About', '/about'], ['How it works', '/how-it-works'], ['Sell with us', '/sell'], ['FAQ', '/faq'], ['Contact', '/contact'],
  ['Terms', '/terms'], ['Privacy', '/privacy'], ['Refunds and returns', '/refunds'], ['Shipping', '/shipping'],
  ['Seller guidelines', '/seller-guidelines'], ['Find my orders', '/find-my-orders.html'], ['Seller or admin log in', '/login.html'],
];
const SUPPORT_EMAIL = 'support@bazaarlane.test'; // the demo's support address
const FOOTER_SHOP_CATEGORIES = 5;                 // the biggest categories in the footer's Shop column

// The footer of every customer page: four columns (Shop, Sell, Help, Company), then the support email and the year.
function buildCustomerFooter(host) {
  const columns = make('div', 'footer-columns');
  const shop = footerColumn('Shop', [['Discover makers', '/makers'], ['Find by photo', '/find-by-photo'], ['My orders', '/orders.html']]);
  columns.append(
    shop,
    footerColumn('Sell', [['Sell on ' + siteName(), '/sell'], ['Seller guidelines', '/seller-guidelines'], ['Seller log in', '/login.html']]),
    footerColumn('Help', [['FAQ', '/faq'], ['Shipping', '/shipping'], ['Refunds and returns', '/refunds'], ['Find my orders', '/find-my-orders.html'], ['Contact', '/contact']]),
    footerColumn('Company', [['About', '/about'], ['How it works', '/how-it-works'], ['Terms', '/terms'], ['Privacy', '/privacy']]),
  );
  const brandBox = make('div', 'footer-brand');
  brandBox.append(make('p', 'footer-brand-name', siteName()), make('p', 'footer-brand-line', 'Handmade India, direct from the maker.'));
  const contact = make('p', 'footer-contact');
  const mail = make('a', '', SUPPORT_EMAIL);
  mail.href = 'mailto:' + SUPPORT_EMAIL;
  contact.append('Write to us: ', mail);
  const line = make('p', 'footer-line', `\u00A9 2026 ${siteName()} · handmade by independent makers`);
  host.replaceChildren(brandBox, columns, contact, line);
  fillFooterShop(shop.querySelector('ul'));
}

// One footer column: a heading and its links.
function footerColumn(title, links) {
  const column = make('nav', 'footer-column');
  column.setAttribute('aria-label', title);
  const list = make('ul');
  for (const [text, address] of links) {
    const item = make('li');
    const link = make('a', '', text);
    link.href = address;
    item.append(link);
    list.append(item);
  }
  column.append(make('p', 'footer-title', title), list);
  return column;
}

// The Shop column: the biggest categories and, while it is open, the Christmas shop (before My orders).
async function fillFooterShop(list) {
  let categories = [];
  try {
    categories = (await headerFacts()).categories || [];
  } catch (e) {
    return; // the column keeps My orders
  }
  const christmas = christmasShopAddress(categories);
  const biggest = categories.filter((category) => !christmas || category.slug !== 'christmas') // shown once, as the Christmas shop
    .sort((a, b) => b.product_count - a.product_count).slice(0, FOOTER_SHOP_CATEGORIES);
  const items = categoryLinks(biggest, false);
  if (christmas) {
    const item = make('li');
    const link = make('a', '', 'Christmas shop');
    link.href = christmas;
    item.append(link);
    items.unshift(item);
  }
  list.prepend(...items);
}

// Where the Christmas shop is while it is open: the season's collection page in December, else the Christmas
// category when it has products; '' when neither.
function christmasShopAddress(categories) {
  if (document.documentElement.dataset.season === 'christmas') return '/christmas';
  return categories.some((category) => category.slug === 'christmas') ? '/category/christmas' : '';
}

// "Menu": a button in the header that slides in a side panel with the categories, My orders, every help and policy
// link, the newsletter, and the Light/Dark, sound and (in a snowy season) snow switches. Escape, the close button or a
// click outside closes it; focus goes back to the button.
function sideMenuButton() {
  const button = make('button', 'menu-button', 'Menu');
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => openSideMenu(button));
  return button;
}

// Opens the side menu (see sideMenuButton).
function openSideMenu(button) {
  const shade = make('div', 'side-shade');
  const panel = make('aside', 'side-menu');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Menu');
  const close = make('button', 'side-close', 'Close');
  close.type = 'button';
  const shopList = make('ul', 'side-links');
  for (const [text, address] of [['My orders', '/orders.html'], ['Ask the concierge', '/concierge'], ['Gift boxes', '/gift-boxes'], ['Discover makers', '/makers'], ['Find by photo', '/find-by-photo'], ['Sell on ' + siteName(), '/sell']]) {
    const item = make('li');
    const link = make('a', '', text);
    link.href = address;
    item.append(link);
    shopList.append(item);
  }
  const accountItem = make('li');
  accountItem.append(accountLink(''));
  shopList.prepend(accountItem);
  const categoryList = make('ul', 'side-links');
  headerFacts().then((facts) => categoryList.replaceChildren(...categoryLinks(facts.categories || [], false))).catch(() => {});
  const list = make('ul', 'side-links');
  for (const [text, address] of FOOTER_LINKS) {
    const item = make('li');
    const link = make('a', '', text);
    link.href = address;
    item.append(link);
    list.append(item);
  }
  panel.append(close, make('p', 'side-title', 'Shop'), shopList, make('p', 'side-title', 'Categories'), categoryList,
    make('p', 'side-title', 'Help and information'), list);
  buildFooterExtras(panel); // the newsletter, theme, sound and snow
  const shut = () => {
    shade.remove();
    panel.remove();
    document.removeEventListener('keydown', onKey);
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  };
  const onKey = (event) => { if (event.key === 'Escape') shut(); };
  close.addEventListener('click', shut);
  shade.addEventListener('click', shut);
  document.addEventListener('keydown', onKey);
  document.body.append(shade, panel);
  button.setAttribute('aria-expanded', 'true');
  close.focus();
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-customer-header]').forEach(buildCustomerHeader);
  document.querySelectorAll('[data-customer-footer]').forEach(buildCustomerFooter);
  if (document.querySelector('[data-customer-header]')) syncAccountWishlist();
});
window.addEventListener('storage', (event) => {
  if (event.key === CART_KEY) drawBagCount();
});

// ---------- The staff header (seller and admin pages) ----------

const STAFF_LINKS = {
  seller: [
    ['Home', '/seller/'], ['Orders', '/seller/orders.html'], ['Products', '/seller/products.html'],
    ['Reviews', '/seller/reviews.html'], ['Earnings', '/seller/earnings.html'], ['Shop settings', '/seller/settings.html'],
    ['Notifications', '/seller/notifications.html'],
  ],
  admin: [
    ['Home', '/admin/'], ['Shops', '/admin/shops.html'], ['Products', '/admin/products.html'], ['Orders', '/admin/orders.html'],
    ['Payments', '/admin/payments.html'], ['Commissions', '/admin/commissions.html'], ['Payouts', '/admin/payouts.html'],
    ['Returns and complaints', '/admin/returns.html'], ['Help requests', '/admin/help.html'], ['Reviews', '/admin/reviews.html'], ['Reports', '/admin/reports.html'],
    ['Messages', '/admin/messages.html'], ['Outbox', '/admin/outbox.html'], ['Seasons', '/admin/seasons.html'],
    ['Promo cards', '/admin/promo-cards.html'], ['Gift boxes', '/admin/gift-boxes.html'], ['Photo index', '/admin/photo-index.html'],
    ['Vendors', '/admin/vendors.html'], ['Customers', '/admin/customers.html'], ['Audit log', '/admin/audit.html'], // admin team
  ],
};

// The header of every seller and admin page: the name, "Seller" or "Admin", the pages, and Log out.
function buildStaffHeader(host) {
  const role = host.dataset.staffHeader;
  const bar = make('div', 'bar staff-bar');
  const brand = make('a', 'brand site-name', siteName());
  brand.href = role === 'admin' ? '/admin/' : '/seller/';
  const tag = make('span', 'role-tag', role === 'admin' ? 'Admin' : 'Seller');
  const nav = make('nav', 'staff-links');
  nav.setAttribute('aria-label', role === 'admin' ? 'Admin pages' : 'Seller pages');
  const here = location.pathname.replace(/index\.html$/, '');
  for (const [text, address] of STAFF_LINKS[role]) {
    const link = make('a', '', text);
    link.href = address;
    if (address === here) link.setAttribute('aria-current', 'page');
    link.dataset.navFor = address;
    nav.append(link);
  }
  const logout = make('button', 'secondary', 'Log out');
  logout.type = 'button';
  logout.dataset.logout = '';
  bar.append(brand, tag, nav, logout);
  host.replaceChildren(bar);
  if (role === 'seller') watchSellerNotifications();
}

// The seller's unread notifications as a badge on Notifications (fulfilment team): asked now and every 15 seconds while
// the page is visible. A problem (for example while logged out) simply leaves the badge as it was.
function watchSellerNotifications() {
  const update = () => {
    if (document.hidden) return;
    api('GET', '/api/seller/notifications/count')
      .then((data) => setNavBadge('/seller/notifications.html', data.unread, 'unread notifications'))
      .catch(() => {});
  };
  update();
  setInterval(update, 15000);
  document.addEventListener('visibilitychange', update);
}

// A small count badge on a staff link, like Orders (3); 0 removes it. The words say what it counts.
function setNavBadge(address, count, words) {
  const link = document.querySelector(`[data-nav-for="${address}"]`);
  if (!link) return;
  let badge = link.querySelector('.count');
  if (!count) return badge && badge.remove();
  if (!badge) {
    badge = make('span', 'count');
    link.append(badge);
  }
  badge.textContent = String(count);
  badge.setAttribute('aria-label', `${count} ${words}`);
}

const STAFF_SEASON_KEY = 'bazaarStaffSeason'; // the last season this browser saw, so the next staff page paints right away

// Staff pages wear the same colours as the storefront: while a season is on, its stylesheet (its colour tokens) is
// loaded too, but never its script (no snow or decorations here). The customer pages get this from the server.
function dressStaffPageLikeStore() {
  document.documentElement.dataset.staff = 'yes';
  let remembered = null;
  try { remembered = localStorage.getItem(STAFF_SEASON_KEY); } catch (e) { /* no storage: the server's answer decides */ }
  useStaffSeason(remembered);
  fetch('/api/season').then((answer) => answer.json()).then((data) => {
    useStaffSeason(data.season);
    try { localStorage.setItem(STAFF_SEASON_KEY, data.season || ''); } catch (e) { /* not needed to work */ }
  }).catch(() => {});
}

// Puts one season's look on this staff page (or none). Only plain season keys like "winter" are used.
function useStaffSeason(key) {
  const html = document.documentElement;
  const wanted = typeof key === 'string' && /^[a-z]+$/.test(key) ? key : '';
  if ((html.dataset.season || '') === wanted) return;
  document.querySelectorAll('link[data-staff-season]').forEach((link) => link.remove());
  if (!wanted) {
    delete html.dataset.season;
    return;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `/seasons/${wanted}.css`;
  link.dataset.staffSeason = '';
  document.head.append(link);
  html.dataset.season = wanted;
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-staff-header]').forEach(buildStaffHeader);
  if (document.querySelector('[data-staff-header]')) {
    setUpLogoutButtons(); // the header's Log out was made after common.js looked
    dressStaffPageLikeStore();
  }
}, { once: true });

// ---------- The footer extras: the newsletter, the Light/Dark switch and the sound switch ----------

const THEME_KEY = 'bazaarTheme';  // 'lane' (Light), 'night' (Dark) or empty (follow the device until the person chooses)
const SOUND_KEY = 'bazaarSound';  // 'on' or empty (off: the kit's sound is off by default)

// Adds the newsletter form, the Light/Dark switch, the sound switch and (while a snowy season is on) the snow switch.
function buildFooterExtras(host) {
  const extras = make('div', 'footer-extras');
  extras.append(newsletterForm(), themeSwitch(), soundSwitch());
  if (window.SEASON_SNOW) extras.append(snowSwitch(window.SEASON_SNOW));
  host.append(extras);
}

// "Show snow" (aria-pressed says on or off): only while a season with snow is on. The season's script gives
// window.SEASON_SNOW = { isOn(), set(on), blocked() }. With reduced motion the switch is off and says why.
function snowSwitch(snow) {
  const wrap = make('div', 'footer-switch snow-switch-row');
  const button = make('button', 'secondary snow-switch', 'Show snow');
  button.type = 'button';
  const note = make('p', 'small muted', 'Snow stays off because your device asks for less motion.');
  note.id = 'snow-switch-note';
  const draw = () => {
    const on = snow.isOn();
    button.replaceChildren(make('span', '', 'Show snow'));
    if (on) button.prepend(kitIcon('check'));
    button.setAttribute('aria-pressed', String(on));
    button.disabled = snow.blocked();
    note.hidden = !snow.blocked();
    if (snow.blocked()) button.setAttribute('aria-describedby', note.id);
    else button.removeAttribute('aria-describedby');
  };
  button.addEventListener('click', () => {
    snow.set(!snow.isOn());
    draw();
  });
  draw();
  wrap.append(button, note);
  return wrap;
}

// The newsletter: an email and a consent box; the server saves it and emails a link to stop.
function newsletterForm() {
  const form = make('form', 'newsletter');
  form.noValidate = true;
  form.append(make('p', 'footer-title', 'News from the makers, about once a month'));
  const label = make('label', 'visually-hidden', 'Your email for the newsletter');
  const email = make('input');
  email.id = 'newsletter-email';
  email.type = 'email';
  email.maxLength = 100;
  email.placeholder = 'Your email';
  email.autocomplete = 'email';
  label.htmlFor = email.id;
  const consent = make('label', 'choice small');
  const box = make('input');
  box.type = 'checkbox';
  consent.append(box, ' Yes, you may email me. I can stop at any time.');
  const note = make('div', 'message');
  const send = make('button', 'secondary', 'Sign up');
  send.type = 'submit';
  const row = make('div', 'search-row');
  row.append(label, email, send);
  form.append(row, consent, note);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const answer = await api('POST', '/api/newsletter', { email: email.value, consent: box.checked });
      showMessage(note, answer.message, 'ok');
      form.reset();
    } catch (error) {
      showMessage(note, error.message, 'error');
    }
  });
  return form;
}

// Theme: two choices, Light (lane) and Dark (night). Until the person picks one, the page follows the device and the
// switch shows which one that is; a pick is remembered in this browser (bazaarTheme).
function themeSwitch() {
  const group = make('fieldset', 'footer-switch theme-switch');
  group.append(make('legend', '', 'Theme'));
  const radios = [['lane', 'Light'], ['night', 'Dark']].map(([value, text]) => {
    const choice = make('label', 'choice');
    const radio = make('input');
    radio.type = 'radio';
    radio.name = 'theme-choice';
    radio.value = value;
    radio.addEventListener('change', () => {
      saveSetting(THEME_KEY, value);
      followDarkMode();
      playSound('tick');
    });
    choice.append(radio, ' ' + text);
    group.append(choice);
    return radio;
  });
  const show = () => radios.forEach((radio) => { radio.checked = radio.value === document.documentElement.dataset.theme; });
  document.addEventListener('bazaar-theme', show);
  show();
  return group;
}

// Sound: off by default. "Play sounds" (aria-pressed says on or off, and a tick shows it is on) turns the kit's four
// short sounds on or off: tick (a choice), add (added to bag), paid (payment or code checked) and error.
function soundSwitch() {
  const button = make('button', 'secondary sound-switch');
  button.type = 'button';
  const draw = () => {
    const on = readSetting(SOUND_KEY) === 'on';
    button.replaceChildren(make('span', '', 'Play sounds'));
    if (on) button.prepend(kitIcon('check'));
    button.setAttribute('aria-pressed', String(on));
    if (window.IK && IK.sound) { if (on) IK.sound.enable(); else IK.sound.disable(); }
  };
  button.addEventListener('click', () => {
    saveSetting(SOUND_KEY, readSetting(SOUND_KEY) === 'on' ? '' : 'on');
    draw();
    playSound('tick'); // only heard when sound was just turned on
  });
  draw();
  return button;
}

// Reads one setting saved in this browser ('' when there is none or saving is blocked).
function readSetting(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch (e) {
    return '';
  }
}

// Saves one setting in this browser ('' forgets it).
function saveSetting(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch (e) {
    // Saving is blocked: the choice still works on this page.
  }
}
