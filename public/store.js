// store.js - one shop's page (/store/<shop address>): its name, city, rating, description, shipping and returns; a row of chips for the
// categories it sells; and the chosen category's products in a grid of the kit's product cards (the same cards as
// search), each with Add to bag (a sold-out product says so and has no Add). "Turn the carousel" (?view=carousel)
// shows the same products on the 3D ring (carousel.js) instead. Picking another chip shows its products without
// loading a new page. A pending, rejected or suspended shop (or a wrong address) shows "This shop is not available".
// The address says what to show: /store/<shop>?category=1 and ?view=carousel (?view=list is the grid, as before).

const shopAddress = pagePathPart(2); // /store/chilli-lane-pantry -> "chilli-lane-pantry"
let shopProducts = [];
let storeCarousel = null;

// Asks the server for the shop and the products customers may see.
async function loadShop() {
  const loading = document.getElementById('loading-cards');
  showSkeletons(loading, 8); // two rows of SkeletonCards while the shop loads
  try {
    const data = await api('GET', '/api/store/' + encodeURIComponent(shopAddress));
    loading.remove();
    shopProducts = data.products;
    showShop(data.shop);
    showChosenCategory(false);
  } catch (error) {
    loading.remove();
    if (error.status === 404) return showShopNotAvailable();
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// The shop's name, city, rating, description, shipping, dispatch days and returns.
function showShop(shop) {
  document.getElementById('shop-name').textContent = shop.shop_name;
  document.getElementById('crumb-name').textContent = shop.shop_name;
  showMadeIn(shop);
  document.getElementById('shop-rating').replaceChildren(ratingLine(shop.rating, shop.review_count));
  document.getElementById('shop-description').textContent = shop.description;
  showFactsRow(shop);
  showCover();
  showMeetTheMaker(shop);
  document.getElementById('shop').classList.remove('hidden');
}

// The facts row: when the shop sends, returns, shipping, and how many of its products are stated as handmade.
function showFactsRow(shop) {
  const handmade = shopProducts.filter((product) => product.handmade).length;
  const facts = [
    ['Dispatch', dispatchText(shop.dispatch_days)],
    ['Returns', returnsText(shop.return_days)],
    ['Shipping', shippingText(shop)],
  ];
  if (handmade) facts.push(['Handmade', `${handmade} of ${shopProducts.length} products, as stated by the shop`]);
  document.getElementById('shop-facts').replaceChildren(...facts.map(([label, value]) => {
    const item = make('li');
    item.append(make('span', 'fact-label', label), document.createTextNode(value));
    return item;
  }));
}

// The cover: a mosaic of up to 5 of the shop's real product photos (no photos, no cover; the page still reads well).
function showCover() {
  const urls = [...new Set(shopProducts.map((product) => product.photo_url).filter(Boolean))].slice(0, 5);
  const cover = document.getElementById('shop-cover');
  cover.className = 'store-cover hidden';
  if (!urls.length) return cover.replaceChildren();
  cover.replaceChildren(...urls.map((url, index) => {
    const picture = make('img', 'tile-' + index);
    picture.src = url;
    picture.alt = index === 0 ? 'Products from this shop' : '';
    if (index > 0) picture.setAttribute('aria-hidden', 'true');
    picture.loading = index === 0 ? 'eager' : 'lazy';
    return picture;
  }));
  cover.classList.add('count-' + urls.length);
  cover.classList.remove('hidden');
}

// "Made in Jaipur, Rajasthan", the city a link to the other makers there (/makers/jaipur).
function showMadeIn(shop) {
  const line = document.getElementById('shop-city');
  if (!shop.city) return line.replaceChildren(shop.state ? 'Made in ' + shop.state : '');
  const city = make('a', '', shop.city);
  city.href = '/makers/' + slugOf(shop.city);
  city.title = 'More makers in ' + shop.city;
  line.replaceChildren('Made in ', city, shop.state ? ', ' + shop.state : '');
}

// "Meet the maker": the shop's story and how its things are made, in the shop's own words (shown only when written).
function showMeetTheMaker(shop) {
  const story = (shop.story || '').trim();
  const how = (shop.how_made || '').trim();
  document.getElementById('maker-story').textContent = story;
  document.getElementById('maker-how').textContent = how;
  document.getElementById('maker-story-block').classList.toggle('hidden', !story);
  document.getElementById('maker-how-block').classList.toggle('hidden', !how);
  document.getElementById('meet-maker').classList.toggle('hidden', !story && !how);
}

// A place name in an address: "Navi Mumbai" -> "navi-mumbai" (the same rule as the server's slugify).
function slugOf(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

// "Ships within 2 days".
function dispatchText(days) {
  return `Ships within ${days} day${days === 1 ? '' : 's'}`;
}

// "Returns within 7 days", or "No returns".
function returnsText(days) {
  return days === 0 ? 'No returns' : `Returns within ${days} days`;
}

// "Shipping ₹40, free delivery on ₹499 or more", or "Free shipping" when the fee is 0.
function shippingText(shop) {
  if (shop.shipping_fee === 0) return 'Free shipping';
  if (shop.free_shipping_over === null) return `Shipping ${formatMoney(shop.shipping_fee)}`;
  return `Shipping ${formatMoney(shop.shipping_fee)}, free delivery on ${formatMoney(shop.free_shipping_over)} or more`;
}

// What the address asks for: one category (or all of them), and the grid (the usual) or the carousel.
function storeChoice() {
  const address = new URLSearchParams(location.search);
  return { category: address.get('category') || '', asList: address.get('view') !== 'carousel' };
}

// The categories this shop sells, with how many of its products are in each: [{ id, name, count }], by name.
function shopCategories() {
  const byId = new Map();
  for (const product of shopProducts) {
    const id = String(product.category_id);
    if (!byId.has(id)) byId.set(id, { id, name: product.category_name, count: 0 });
    byId.get(id).count += 1;
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Shows the chosen category: its chip highlighted, and its products in the grid (or on the carousel).
function showChosenCategory(swing) {
  const choice = storeChoice();
  const categories = shopCategories();
  const chosen = categories.find((category) => category.id === choice.category) || null;
  const products = chosen ? shopProducts.filter((product) => String(product.category_id) === chosen.id) : shopProducts;
  showChips(categories, chosen);
  document.getElementById('products-title').textContent = chosen ? chosen.name : 'All products';
  showViewLinks(chosen, !choice.asList);

  const host = document.getElementById('carousel-host');
  host.classList.toggle('hidden', choice.asList);
  if (!choice.asList) {
    if (!storeCarousel) storeCarousel = new ProductCarousel(host, '');
    storeCarousel.setLabel(`${chosen ? chosen.name : 'All products'} in this shop`);
    storeCarousel.show(products, swing);
  }
  const cards = choice.asList ? products.map(productCard) : [];
  document.getElementById('products').replaceChildren(...cards);
  document.getElementById('no-products').classList.toggle('hidden', !choice.asList || products.length > 0);
}

// The chips: "All" and one for each category the shop sells, with its count. A plain click shows that category.
function showChips(categories, chosen) {
  const all = chipLink('All', '', shopProducts.length, !chosen);
  const chips = categories.map((category) => chipLink(category.name, category.id, category.count, chosen === category));
  const strip = document.getElementById('shop-categories');
  strip.replaceChildren(all, ...chips);
  const active = strip.querySelector('.active');
  if (active) strip.scrollLeft += active.getBoundingClientRect().left - strip.getBoundingClientRect().left - 16; // the chosen category is in view
}

// One chip: a link to ?category=<id> (keeping the carousel when it shows) that the page follows without loading again.
function chipLink(name, id, count, isChosen) {
  const link = make('a', isChosen ? 'chip active' : 'chip', `${name} (${count})`);
  const address = new URLSearchParams();
  if (id) address.set('category', id);
  if (!storeChoice().asList) address.set('view', 'carousel');
  link.href = location.pathname + (address.toString() ? '?' + address : '');
  if (isChosen) link.setAttribute('aria-current', 'page');
  link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // a new tab or window
    event.preventDefault();
    history.pushState(null, '', link.href);
    showChosenCategory(true);
  });
  return link;
}

// "Turn the carousel" under the grid, or "See all as a grid" while the carousel shows.
function showViewLinks(chosen, turning) {
  const address = new URLSearchParams();
  if (chosen) address.set('category', chosen.id);
  if (!turning) address.set('view', 'carousel');
  const link = make('a', '', turning ? 'See all as a grid' : 'Turn the carousel');
  link.href = location.pathname + (address.toString() ? '?' + address : '');
  document.getElementById('view-links').replaceChildren(link);
}

// Shows "This shop is not available".
function showShopNotAvailable() {
  document.getElementById('not-available').classList.remove('hidden');
}

window.addEventListener('popstate', () => showChosenCategory(true));

loadShop();
