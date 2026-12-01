// product.js - one product's page (/product/<id>-<name>): the photo (and its extra photos as thumbnails), the maker ("Shop · City") and its rating, the
// name, the price (a RollingNumber), the stock in words, the quantity, the kit's Add to bag (the ONLY accent on this
// page), the heart, the shipping, a delivery estimate and the return window, the description, the details list
// (material, size, care; for food: ingredients, shelf life, the veg mark and the FSSAI licence), the reviews,
// "More from this shop", "Similar products" and "Report this listing".
// A product that is switched off, deleted, hidden, or from a shop that is not open shows "This product is not available".

const productId = pagePathPart(2).split('-')[0]; // /product/12-green-chilli-pickle -> "12"
let chosenQuantity = 1;

// Asks the server for the product and everything around it.
async function loadProduct() {
  try {
    const data = await api('GET', '/api/products/' + encodeURIComponent(productId));
    showProduct(data);
  } catch (error) {
    if (error.status === 404) return showProductNotAvailable();
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// Fills the page.
function showProduct(data) {
  const { product, shop, delivery, reviews, more_from_shop: more, similar } = data;
  showGallery(product, data.photos || []);
  mountKit(document.getElementById('product-heart'), IK.WishlistHeart, {
    onMedia: true, defaultPressed: readWishlist().includes(product.id),
    onChange: (saved) => setWishlisted(product.id, saved), label: 'Save ' + product.name,
  });
  const shopLink = document.getElementById('product-shop');
  shopLink.textContent = vendorLine({ shop_name: shop.shop_name, city: shop.city });
  shopLink.href = '/store/' + encodeURIComponent(shop.slug);
  document.getElementById('product-name').textContent = product.name;
  document.getElementById('crumb-name').textContent = product.name;
  const crumb = document.getElementById('crumb-category');
  crumb.textContent = product.category_name;
  crumb.href = '/category/' + slugOf(product.category_name);
  document.getElementById('product-rating').replaceChildren(ratingLine(product.rating, product.review_count));
  mountKit(document.getElementById('product-price'), IK.RollingNumber, {
    value: product.price / 100, format: (n) => formatMoney(Math.round(n * 100)), animateOnMount: false,
  });
  const stock = document.getElementById('product-stock');
  stock.textContent = product.stock_words;
  stock.classList.toggle('is-few', Boolean(product.few_left));
  showBuyRow(product);
  showFacts(shop, delivery);
  showMakerCard(product, shop);
  document.getElementById('arrives-christmas').classList.toggle('hidden', !data.arrives_before_christmas);
  document.getElementById('product-description').textContent = product.description || 'No description yet.';
  showDetails(data.details || {});
  showReviews(product, reviews);
  showRelated('more', more);
  showRelated('similar', similar);
  setUpReport(product);
  document.getElementById('product').classList.remove('hidden');
  loadPickedForYou(product.id);
}

// "Picked for you" under Similar products (picked-for-you.js, loaded only now): this product is remembered as
// recently viewed in this browser, and is not shown in the row itself.
function loadPickedForYou(id) {
  const script = document.createElement('script');
  script.src = '/picked-for-you.js';
  script.addEventListener('load', () => {
    rememberViewed(id);
    showPickedForYou({ afterId: 'similar-section', exclude: [id], limit: 4 });
  });
  document.head.append(script);
}

// ---------- Photos and details ----------

// The main photo and, when the seller added more, a row of thumbnails under it. Each thumbnail is a button (Tab to it,
// Enter or Space shows it; the left and right arrow keys move between them). The big photo's text label says which one
// it is: "Cotton Stole, photo 2 of 3" (the first one is just the product's name).
function showGallery(product, extraPhotos) {
  const urls = [product.photo_url || placeholderArt(product.id), ...extraPhotos];
  const thumbs = document.getElementById('product-thumbs');
  const buttons = urls.map((url, index) => {
    const button = make('button', 'gallery-thumb');
    button.type = 'button';
    const picture = make('img');
    picture.src = url;
    picture.alt = photoLabel(product.name, index, urls.length);
    picture.loading = 'lazy';
    button.append(picture);
    button.addEventListener('click', () => showPhoto(product.name, urls, index, buttons));
    button.addEventListener('keydown', (event) => moveBetweenThumbs(event, index, buttons));
    return button;
  });
  thumbs.replaceChildren(...buttons.map((button) => {
    const item = make('li');
    item.append(button);
    return item;
  }));
  thumbs.classList.toggle('hidden', urls.length < 2);
  showPhoto(product.name, urls, 0, buttons);
}

// "Cotton Stole" for the first photo, "Cotton Stole, photo 2 of 3" for the others.
function photoLabel(name, index, count) {
  return index === 0 ? name : `${name}, photo ${index + 1} of ${count}`;
}

// Shows one photo big and marks its thumbnail as the one showing.
function showPhoto(name, urls, index, buttons) {
  const photo = document.getElementById('product-photo');
  const changed = photo.getAttribute('src') && photo.getAttribute('src') !== urls[index];
  if (changed) { // a soft crossfade (dropped with reduced motion by the CSS)
    photo.classList.remove('is-fading');
    void photo.offsetWidth;
    photo.classList.add('is-fading');
  }
  photo.src = urls[index];
  photo.alt = photoLabel(name, index, urls.length);
  buttons.forEach((button, at) => button.setAttribute('aria-pressed', String(at === index)));
}

// Left and right arrows (and Home, End) move the focus between the thumbnails.
function moveBetweenThumbs(event, index, buttons) {
  const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 };
  if (!(event.key in moves)) return;
  event.preventDefault();
  const next = (moves[event.key] + buttons.length) % buttons.length;
  buttons[next].focus();
  buttons[next].click();
}

// "Made by": the maker's own pictures, name, place, a short story, the handmade label (as stated by the shop), how it is
// made, and links to the shop. Everything typed by the shop goes in with textContent.
function showMakerCard(product, shop) {
  const place = [shop.city, shop.state].filter(Boolean).join(', ');
  document.getElementById('maker-card-title').textContent = shop.shop_name;
  document.getElementById('maker-place').textContent = place;
  document.getElementById('maker-rating').replaceChildren(ratingLine(shop.rating, shop.review_count, true));
  const photos = (shop.photos || []).slice(0, 1);
  const holder = document.getElementById('maker-photo');
  if (photos.length) {
    const picture = make('img');
    picture.src = photos[0];
    picture.alt = '';
    picture.loading = 'lazy';
    holder.replaceChildren(picture);
  } else {
    holder.replaceChildren(document.createTextNode((shop.shop_name || '?').trim().charAt(0).toUpperCase()));
  }
  const story = (shop.story || '').trim();
  const storyLine = document.getElementById('maker-story');
  storyLine.textContent = story;
  storyLine.classList.toggle('hidden', !story);
  const how = (shop.how_made || '').trim();
  document.getElementById('maker-how-text').textContent = how;
  document.getElementById('maker-how').classList.toggle('hidden', !how);
  document.getElementById('maker-handmade').classList.toggle('hidden', !product.handmade);
  const address = '/store/' + encodeURIComponent(shop.slug);
  document.getElementById('maker-meet').href = address;
  document.getElementById('maker-more').href = address + '#products-title';
  document.getElementById('maker-more').textContent = 'More from ' + shop.shop_name;
  document.getElementById('maker-card').classList.remove('hidden');
}

// The seller's details as a list of "label: value". Food shows "Diet: Vegetarian" with the green-square veg mark
// (drawn as inline SVG; the word is always there too).
function showDetails(details) {
  const list = document.getElementById('product-details');
  const rows = Object.entries(details).map(([label, value]) => {
    const row = make('div', 'details-row');
    const description = make('dd');
    if (label === 'Diet' && /^vegetarian$/i.test(value)) description.append(vegMark());
    description.append(document.createTextNode(value));
    row.append(make('dt', '', label), description);
    return row;
  });
  list.replaceChildren(...rows);
  document.getElementById('details-section').classList.toggle('hidden', rows.length === 0);
}

// The vegetarian mark: a filled dot inside a square, as on Indian food packs. Decorative: the word says it.
function vegMark() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'veg-mark');
  svg.setAttribute('aria-hidden', 'true');
  const square = document.createElementNS(ns, 'rect');
  for (const [name, value] of [['x', '1'], ['y', '1'], ['width', '14'], ['height', '14'], ['rx', '1.5'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.6']]) square.setAttribute(name, value);
  const dot = document.createElementNS(ns, 'circle');
  for (const [name, value] of [['cx', '8'], ['cy', '8'], ['r', '3.6'], ['fill', 'currentColor']]) dot.setAttribute(name, value);
  svg.append(square, dot);
  return svg;
}

// The kit's size picker. Each product is sold in one size: its size label (like "250 g"), or "One size".
// It is shown even when sold out, marked as such (the screen map: show every size, sold out included).
function showVariant(product) {
  const size = product.size_label || 'One size';
  mountKit(document.getElementById('product-variant'), IK.VariantPicker, {
    label: 'Size', kind: 'size', value: size,
    options: [{ value: size, label: size, soldOut: Boolean(product.sold_out) }],
  });
}

// Quantity and the kit's Add to bag (the one accent on this page). A sold-out product gets the kit's sold-out
// button (it cannot be pressed) and no quantity.
function showBuyRow(product) {
  const row = document.getElementById('product-buy');
  showVariant(product);
  if (product.sold_out) {
    const soldOut = make('span', 'add-slot');
    mountKit(soldOut, IK.AddToCartButton, { tone: 'accent', soldOut: true, soldOutLabel: 'Sold out' });
    return row.replaceChildren(soldOut);
  }
  const most = product.few_left || MOST_OF_ONE;
  const stepper = make('span', 'stepper-slot');
  const add = make('span', 'add-slot');
  const drawStepper = () => mountKit(stepper, IK.QuantityStepper, {
    value: chosenQuantity, min: 1, max: most, label: 'Quantity',
    maxHint: most === MOST_OF_ONE ? `Max ${MOST_OF_ONE} per order` : `Only ${most} left`,
    onChange: (quantity) => { chosenQuantity = quantity; drawStepper(); },
  });
  drawStepper();
  mountKit(add, IK.AddToCartButton, { tone: 'accent', onAdd: () => addToBag(product, chosenQuantity) });
  const view = make('a', 'button secondary', 'View bag');
  view.href = '/cart.html';
  row.replaceChildren(stepper, add, view);
}

// Shipping, the delivery estimate and the return window, before anything is added.
function showFacts(shop, delivery) {
  const shipping = shop.shipping_fee === 0 ? 'Free shipping from this shop'
    : shop.free_shipping_over === null ? `Shipping ${formatMoney(shop.shipping_fee)} from this shop`
    : `Shipping ${formatMoney(shop.shipping_fee)}, free delivery on ${formatMoney(shop.free_shipping_over)} or more from this shop`;
  const arrives = `Arrives in ${delivery.from_days} to ${delivery.to_days} days (the shop sends it within ${shop.dispatch_days} day${shop.dispatch_days === 1 ? '' : 's'})`;
  const returns = shop.return_days === 0 ? 'This shop does not take returns' : `Returns within ${shop.return_days} days of delivery`;
  document.getElementById('product-facts').replaceChildren(...[shipping, arrives, returns].map((fact) => make('li', '', fact)));
}

// The average, the count and the newest reviews, each "Verified buyer", with any reply from the shop.
function showReviews(product, reviews) {
  document.getElementById('reviews-summary').replaceChildren(ratingLine(product.rating, product.review_count));
  document.getElementById('review-list').replaceChildren(...reviews.map((review) => {
    const item = make('li', 'review');
    const top = make('p', 'review-top');
    top.append(starRow(review.rating), make('strong', '', `${review.rating} out of 5`), make('span', 'muted', ` · ${review.first_name} · Verified buyer`));
    item.append(top);
    if (review.text) item.append(make('p', 'description', review.text));
    if (review.seller_reply) item.append(make('p', 'reason', 'Reply from the shop: ' + review.seller_reply));
    return item;
  }));
}

// "More from this shop" or "Similar products": up to 4 product cards (the section stays hidden when empty).
function showRelated(which, products) {
  document.getElementById(which + '-products').replaceChildren(...products.map(productCard));
  document.getElementById(which + '-section').classList.toggle('hidden', products.length === 0);
}

// "Report this listing": opens a small form; the admin sees the report.
function setUpReport(product) {
  const box = document.getElementById('report');
  document.getElementById('report-link').addEventListener('click', (event) => {
    event.preventDefault();
    box.classList.remove('hidden');
    document.getElementById('report-reason').focus();
  });
  document.getElementById('report-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = document.getElementById('report-message');
    try {
      const answer = await api('POST', `/api/products/${product.id}/report`, { reason: document.getElementById('report-reason').value });
      showMessage(message, answer.message, 'ok');
      document.getElementById('report-reason').value = '';
    } catch (error) {
      showMessage(message, error.message, 'error');
    }
  });
}

// The clean address of a category name: "Home and kitchen" -> "home-and-kitchen".
function slugOf(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// Shows "This product is not available".
function showProductNotAvailable() {
  document.getElementById('not-available').classList.remove('hidden');
}

loadProduct();
