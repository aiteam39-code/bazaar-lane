// routes/storefront.js - what customers see: the open shops, the categories, search with filters, a shop's page and a
// product's page, each page with its own title and description written in by the server (pages.js).
// Customers only ever see products that are on sale, not deleted, not hidden by the admin, and from an open (active) shop.
const express = require('express');
const { productGallery } = require('./gallery');
const { db, photoUrl, nowIso, OLD_CATEGORY_SLUGS } = require('../db');
const auth = require('../auth');
const { sendPage, slugify, pageTitle, escapeHtml, MARKETPLACE_NAME } = require('../pages');
const { siteUrl } = require('../site-url');
const { formatMoney } = require('../money');
const { currentSeason, seasonNow } = require('../seasons');
const { rankProducts, nameMatches } = require('../searchWords');

const router = express.Router();
const { HttpError } = auth;
const MOST_RESULTS = 100;   // search and category lists show at most this many products
const FEW_LEFT = 5;         // "Only 3 left" shows at this stock or below (it is true: it is the real stock)
const SORTS = ['relevance', 'newest', 'price_asc', 'price_desc', 'top_rated', 'name'];
const NEW_ARRIVAL_DAYS = 14; // "New arrivals": added in the last 14 days

// "A customer may see this product." A product with 0 stock still shows on its shop and its own page, marked Sold out,
// but never in search or category lists, because it cannot be bought.
const CUSTOMER_CAN_SEE = `products.active = 1 AND products.deleted = 0 AND products.hidden = 0 AND sellers.status = 'active'`;

// A product's rating: the average and the count of its VISIBLE reviews (hidden reviews count for nothing).
const RATING_FIELDS = `
  (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.product_id = products.id AND reviews.hidden = 0) AS rating,
  (SELECT COUNT(*) FROM reviews WHERE reviews.product_id = products.id AND reviews.hidden = 0) AS review_count`;

// The product fields customers get: no stock numbers (only "few_left" when it is 5 or fewer), no seller email or
// phone, nothing about hiding.
const CUSTOMER_FIELDS = `
  products.id, products.name, products.description, NULLIF(products.photo, '') AS photo, products.price, products.created_at, products.giftable,
  products.size_label, products.handmade, sellers.dispatch_days,
  products.stock = 0 AS sold_out, CASE WHEN products.stock BETWEEN 1 AND ${FEW_LEFT} THEN products.stock END AS few_left,
  products.category_id, categories.name AS category_name,
  sellers.shop_name, sellers.slug AS shop_slug, sellers.city, sellers.state, ${RATING_FIELDS}`;

const FROM_PRODUCTS = `
  FROM products
  JOIN sellers ON sellers.id = products.seller_id
  JOIN categories ON categories.id = products.category_id`;

// The marketplace name for every page header. Set MARKETPLACE_NAME to rename it.
router.get('/api/info', (req, res) => {
  res.json({ name: MARKETPLACE_NAME });
});

// Home page and filters: only shops that are open (active), with their city and rating.
router.get('/api/shops', async (req, res) => {
  const shops = await db.all(`
    SELECT shop_name, slug, description, city, state, shipping_fee, free_shipping_over, dispatch_days, return_days,
      (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS rating,
      (SELECT COUNT(*) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS review_count
    FROM sellers
    WHERE status = 'active'
    ORDER BY shop_name COLLATE NOCASE`);
  res.json({ shops });
});

// Every category, with its clean address and how many of its products can be bought right now,
// and one product photo for the home page's category panels.
router.get('/api/categories', async (req, res) => {
  const categories = await db.all(`
    SELECT categories.id, categories.name,
      (SELECT COUNT(*) FROM products JOIN sellers ON sellers.id = products.seller_id
       WHERE products.category_id = categories.id AND products.stock > 0 AND ${CUSTOMER_CAN_SEE}) AS product_count,
      (SELECT products.id FROM products JOIN sellers ON sellers.id = products.seller_id
       WHERE products.category_id = categories.id AND products.stock > 0 AND ${CUSTOMER_CAN_SEE}
       ORDER BY products.photo IS NULL, products.created_at DESC LIMIT 1) AS cover_product_id
    FROM categories
    WHERE categories.merged_into IS NULL
    ORDER BY categories.name COLLATE NOCASE`);
  const withPhotos = [];
  for (const category of categories) {
    const cover = category.cover_product_id
      ? await db.get('SELECT photo FROM products WHERE id = ?', category.cover_product_id)
      : null;
    withPhotos.push({ ...category, slug: slugify(category.name), cover_photo_url: cover ? photoUrl(cover.photo) : null });
  }
  res.json({ categories: withPhotos });
});

// Search and category lists: only products that can be bought right now (in stock, on sale, from an open shop).
// Filters (all optional, all kept in the page address): search (or q), category (id or slug), price_min and price_max
// (rupees), shop (its slug), city, state, rating (at least this many stars), handmade=1 (the shop says it is made by
// hand), new=1 (added in the last 14 days), availability=all (sold-out products too, shown last; the usual is in stock
// only), sort (relevance, newest, price_asc, price_desc, top_rated, name), limit (1 to 100). Filters combine (AND).
// With search words the default sort is relevance (searchWords.js): the best matches first; without them it is A to Z.
// At most 100 products; "total" is how many match in all and "more" says if there were more than were sent.
router.get('/api/products', async (req, res) => {
  const filters = await readFilters(req.query);
  const where = [`${CUSTOMER_CAN_SEE}`];
  const values = [];
  if (!filters.includeSoldOut) where.push('products.stock > 0');
  if (filters.handmade) where.push('products.handmade = 1');
  if (filters.newArrivals) { where.push('products.created_at >= ?'); values.push(daysAgoIso(NEW_ARRIVAL_DAYS)); }
  if (filters.state) { where.push('search_text(sellers.state) = ?'); values.push(filters.state.toLowerCase()); }
  if (filters.giftable) where.push('products.giftable = 1');
  if (filters.category) { where.push('products.category_id = ?'); values.push(filters.category.id); }
  if (filters.priceMin !== null) { where.push('products.price >= ?'); values.push(filters.priceMin); }
  if (filters.priceMax !== null) { where.push('products.price <= ?'); values.push(filters.priceMax); }
  if (filters.shop) { where.push('sellers.slug = ?'); values.push(filters.shop); }
  if (filters.city) { where.push('search_text(sellers.city) = ?'); values.push(filters.city.toLowerCase()); }
  if (filters.rating) {
    where.push('(SELECT AVG(rating) FROM reviews WHERE reviews.product_id = products.id AND reviews.hidden = 0) >= ?');
    values.push(filters.rating);
  }
  const order = {
    relevance: 'products.name COLLATE NOCASE', // the real order comes from rankProducts below
    newest: 'products.created_at DESC, products.id DESC',
    price_asc: 'products.price ASC, products.name COLLATE NOCASE',
    price_desc: 'products.price DESC, products.name COLLATE NOCASE',
    top_rated: 'rating DESC NULLS LAST, review_count DESC, products.name COLLATE NOCASE', // unrated products last
    name: 'products.name COLLATE NOCASE',
  }[filters.sort];
  const soldOutLast = filters.includeSoldOut ? 'products.stock = 0, ' : '';
  const sql = `SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS} WHERE ${where.join(' AND ')} ORDER BY ${soldOutLast}${order}`;
  // With search words every product that passes the filters is read, then searchWords.js keeps the ones that match.
  let rows;
  let total;
  if (filters.search) {
    rows = rankProducts(filters.search, await db.all(sql, ...values), filters.sort !== 'relevance');
    if (filters.includeSoldOut) rows = [...rows.filter((row) => row.sold_out !== 1), ...rows.filter((row) => row.sold_out === 1)];
    total = rows.length;
  } else {
    rows = await db.all(`${sql} LIMIT ?`, ...values, filters.limit + 1);
    total = Number((await db.get(`SELECT COUNT(*) AS count ${FROM_PRODUCTS} WHERE ${where.join(' AND ')}`, ...values)).count);
  }
  res.json({
    search: filters.search,
    category: filters.category,
    filters: { ...filters, category: filters.category ? filters.category.id : null },
    products: rows.slice(0, filters.limit).map(customerProduct),
    total,
    more: rows.length > filters.limit,
  });
});

// Suggestions while typing in the search box: up to 5, matching categories and shops first, then the best matching
// products, each with its label and address (and a photo for products). Fewer than 2 letters: no suggestions.
// Answer: { suggestions: [{ type: 'category' | 'shop' | 'product', label, url, photo_url? }] }
router.get('/api/search/suggest', async (req, res) => {
  const search = auth.cleanSearch(req.query.q || req.query.search);
  if (Array.from(search).length < 2) return res.json({ suggestions: [] });
  const categories = (await db.all('SELECT name FROM categories WHERE merged_into IS NULL ORDER BY name'))
    .filter((category) => nameMatches(search, category.name)).slice(0, 2)
    .map((category) => ({ type: 'category', label: category.name, url: '/category/' + slugify(category.name) }));
  const shops = (await db.all("SELECT shop_name, slug FROM sellers WHERE status = 'active' ORDER BY shop_name"))
    .filter((shop) => nameMatches(search, shop.shop_name)).slice(0, 1)
    .map((shop) => ({ type: 'shop', label: shop.shop_name, url: '/store/' + shop.slug }));
  const rows = await db.all(`SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS} WHERE ${CUSTOMER_CAN_SEE} AND products.stock > 0`);
  const products = rankProducts(search, rows).slice(0, 5 - categories.length - shops.length)
    .map((row) => ({ type: 'product', label: row.name, url: productAddress(row), photo_url: photoUrl(row.photo) }));
  res.json({ suggestions: [...categories, ...shops, ...products] });
});

// One product, for its page: the shop's city, shipping, dispatch days and returns, the stock in words, a delivery
// estimate, its newest visible reviews, "More from this shop" and "Similar products". "Not available" when it is
// switched off, deleted, hidden, or its shop is not open. A customer opening it adds 1 view (logged-in staff do not).
router.get('/api/products/:id', async (req, res) => {
  const row = await findVisibleProduct(req.params.id);
  if (!row) throw new HttpError(404, 'This product is not available.');
  if (!req.user) await countView(row.id);
  const shop = await db.get(`
    SELECT id, shop_name, slug, city, state, story, how_made, shipping_fee, free_shipping_over, dispatch_days, return_days,
      (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS rating,
      (SELECT COUNT(*) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS review_count
    FROM sellers WHERE slug = ?`, row.shop_slug);
  // The maker card shows the shop's own pictures: up to 3 photos of its products that customers may see.
  const shopPhotos = await db.all(`SELECT products.photo FROM products JOIN sellers ON sellers.id = products.seller_id
    WHERE products.seller_id = ? AND ${CUSTOMER_CAN_SEE} AND NULLIF(products.photo, '') IS NOT NULL ORDER BY products.id LIMIT 3`, shop.id);
  shop.photos = shopPhotos.map((entry) => photoUrl(entry.photo));
  const product = customerProduct(row);
  const { id: shopId, ...shopForCustomers } = shop;
  res.json({
    product,
    shop: shopForCustomers,
    delivery: { from_days: shop.dispatch_days + 2, to_days: shop.dispatch_days + 5 },
    arrives_before_christmas: await arrivesBeforeChristmas(shop.dispatch_days),
    reviews: await visibleReviews(row.id),
    more_from_shop: await relatedProducts('products.seller_id = ?', shopId, row.id),
    similar: await relatedProducts('products.category_id = ? AND products.seller_id <> ' + Number(shopId), row.category_id, row.id),
    ...(await productGallery(row.id)), // details: { label: value }, photos: the extra photos' addresses (routes/gallery.js)
  });
});

// A shop's storefront: its name, city, description, shipping, dispatch days, returns and rating, and the products
// customers may see (sold out ones last). A pending, rejected or suspended shop, or an address that does not exist,
// gets "This shop is not available."
router.get('/api/store/:slug', async (req, res) => {
  const shop = await findOpenShop(req.params.slug);
  if (!shop) throw new HttpError(404, 'This shop is not available.');
  const rows = await db.all(`
    SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS}
    WHERE products.seller_id = ? AND ${CUSTOMER_CAN_SEE}
    ORDER BY products.stock = 0, products.name COLLATE NOCASE`, shop.id);
  const { id, ...shopForCustomers } = shop;
  res.json({ shop: shopForCustomers, products: rows.map(customerProduct) });
});

// ---------- The customer pages, each with its own title and description ----------

// The home page. Its HTML also carries the categories and the newest products as plain links (inside <noscript>),
// so search engines and link previews see real content before any script runs.
router.get(['/', '/index.html'], async (req, res) => {
  await sendPage(res, 'index.html', {
    title: `${MARKETPLACE_NAME}: hand-made goods from independent shops`,
    description: 'Pickles, clay pots, hand-woven cloth and gifts from small independent shops across India. One bag, many shops, one payment.',
    canonical: '/',
    bodyExtra: await homeLinksHtml(),
  });
});

// Search results: /search?search=pickle or /search?q=pickle (with any filters).
router.get('/search', async (req, res) => {
  const search = auth.cleanSearch(req.query.search || req.query.q);
  await sendPage(res, 'search.html', {
    title: pageTitle(search ? `Search: ${search}` : 'Search all products'),
    description: search ? `Products matching "${search}" from independent shops.` : 'Search every product from every open shop.',
  });
});

// A shop's storefront page: /store/<slug>.
router.get('/store/:slug', async (req, res) => {
  const shop = await findOpenShop(req.params.slug);
  if (!shop) {
    return await sendPage(res, 'store.html', { status: 404, title: pageTitle('Shop not available'), description: 'This shop is not available.' });
  }
  await sendPage(res, 'store.html', {
    title: pageTitle(shop.city ? `${shop.shop_name} · ${shop.city}` : shop.shop_name),
    description: shop.description || `${shop.shop_name} on ${MARKETPLACE_NAME}.`,
  });
});

// A category's page: /category/<slug>. An old /category/<id> address moves to the clean one.
router.get('/category/:slug', async (req, res) => {
  const category = await findCategory(req.params.slug);
  if (!category) {
    return await sendPage(res, 'category.html', { status: 404, title: pageTitle('Category not found'), description: 'This category does not exist.' });
  }
  const slug = slugify(category.name);
  if (req.params.slug !== slug) return res.redirect(301, '/category/' + slug + queryPart(req));
  await sendPage(res, 'category.html', {
    title: pageTitle(category.name),
    description: `${category.name} from independent shops on ${MARKETPLACE_NAME}.`,
    image: photoUrl(category.photo) || undefined,
  });
});

// A product's page: /product/<id>-<slug>. An old /product/<id> address (or a wrong slug) moves to the clean one.
router.get('/product/:idAndSlug', async (req, res) => {
  const idText = String(req.params.idAndSlug).split('-')[0];
  const row = await findVisibleProduct(idText);
  if (!row) {
    return await sendPage(res, 'product.html', { status: 404, title: pageTitle('Product not available'), description: 'This product is not available.' });
  }
  const address = productAddress(row);
  if ('/product/' + req.params.idAndSlug !== address) return res.redirect(301, address + queryPart(req));
  await sendPage(res, 'product.html', {
    title: pageTitle(`${row.name} by ${row.shop_name}`),
    description: `${formatMoney(row.price)}. ${row.description}`,
    image: photoUrl(row.photo) || undefined,
    type: 'product',
    canonical: address,
    jsonLd: productJsonLd(row, siteUrl(req)),
  });
});

// The other customer pages, sent by the server so they can wear the season too (they keep their own titles).
router.get(['/cart.html', '/checkout.html', '/orders.html', '/find-my-orders.html', '/login.html'], async (req, res) => {
  await sendPage(res, req.path.slice(1));
});

// "Sell with us": why sell here, the 3 steps, the commission and the early-bird offer.
router.get('/sell', async (req, res) => {
  await sendPage(res, 'sell.html', {
    title: pageTitle('Sell with us'),
    description: `Open your own shop on ${MARKETPLACE_NAME}: sign up, get approved, add your products. We only earn when you sell.`,
  });
});

// ---------- Helpers ----------

// "Arrives before Christmas", only while the Christmas season is on and only when it is TRUE: today + the shop's
// dispatch days + 5 days (the slowest delivery) is on or before 24 December.
async function arrivesBeforeChristmas(dispatchDays) {
  const season = await currentSeason();
  if (!season || season.key !== 'christmas') return false;
  const today = seasonNow();
  const latest = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dispatchDays + 5);
  return latest <= new Date(today.getFullYear(), 11, 24);
}

// The filters from the page address. Bad values are refused with a plain message.
async function readFilters(query) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const rupeesFilter = (value, label) => {
    if (!text(value)) return null;
    if (!/^\d{1,7}$/.test(text(value))) throw new HttpError(400, `${label} must be a whole number of rupees, like 500.`);
    return Number(text(value)) * 100;
  };
  const search = auth.cleanSearch(query.search || query.q); // ?q= works too, like most shops
  const sort = SORTS.includes(text(query.sort)) && (search || text(query.sort) !== 'relevance')
    ? text(query.sort) : (search ? 'relevance' : 'name');
  const rating = text(query.rating) ? Number(text(query.rating)) : null;
  if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    throw new HttpError(400, 'Rating must be 1 to 5 stars.');
  }
  const limitText = text(query.limit);
  const limit = /^\d{1,3}$/.test(limitText) ? Math.min(Math.max(Number(limitText), 1), MOST_RESULTS) : MOST_RESULTS;
  return {
    search,
    category: await readCategoryFilter(query.category),
    priceMin: rupeesFilter(query.price_min, 'Price from'),
    priceMax: rupeesFilter(query.price_max, 'Price to'),
    shop: text(query.shop).slice(0, 60) || null,
    city: auth.cleanSearch(query.city) || null,
    state: auth.cleanSearch(query.state) || null,
    handmade: text(query.handmade) === '1',
    newArrivals: text(query.new) === '1',
    includeSoldOut: text(query.availability) === 'all',
    rating,
    sort,
    limit,
    giftable: text(query.giftable) === '1',
  };
}

// The time n days ago, as ISO text the database compares with created_at.
function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// The ?category= filter: empty means every category; anything else must be a real category, by id or slug (404 if not).
async function readCategoryFilter(value) {
  if (value === undefined || value === '') return null;
  const category = await findCategory(typeof value === 'string' ? value : '');
  if (!category) throw new HttpError(404, 'That category does not exist.');
  return { id: category.id, name: category.name, slug: slugify(category.name) };
}

// A category by its id ("2") or its slug ("home-and-kitchen"), or undefined. A category that was merged into another
// one (or renamed) gives the one that took its products, so old addresses still lead somewhere (and move with 301).
async function findCategory(idOrSlug) {
  const all = await db.all('SELECT id, name, photo, merged_into FROM categories');
  const id = auth.readId(idOrSlug);
  const slug = OLD_CATEGORY_SLUGS[idOrSlug] || idOrSlug;
  let found = all.find((category) => (id ? category.id === id : slugify(category.name) === slug && !category.merged_into));
  while (found && found.merged_into) found = all.find((category) => category.id === found.merged_into);
  return found;
}

// An open shop by its slug, or undefined.
async function findOpenShop(slug) {
  return db.get(`
    SELECT id, shop_name, slug, description, city, state, story, how_made, shipping_fee, free_shipping_over, dispatch_days, return_days,
      (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS rating,
      (SELECT COUNT(*) FROM reviews WHERE reviews.seller_id = sellers.id AND reviews.hidden = 0) AS review_count
    FROM sellers WHERE slug = ? AND status = 'active'`, String(slug));
}

// A product customers may see (sold out ones too), by the id in the address, or undefined.
async function findVisibleProduct(idText) {
  const id = auth.readId(idText);
  return id ? db.get(`SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS} WHERE products.id = ? AND ${CUSTOMER_CAN_SEE}`, id) : undefined;
}

// Up to 4 other products that can be bought, matching the condition (same shop, or same category from other shops).
async function relatedProducts(condition, value, notThisId) {
  const rows = await db.all(`
    SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS}
    WHERE ${condition} AND products.id <> ? AND products.stock > 0 AND ${CUSTOMER_CAN_SEE}
    ORDER BY products.created_at DESC LIMIT 4`, value, notThisId);
  return rows.map(customerProduct);
}

// The newest 20 visible reviews of a product: the first name only, "Verified buyer", the stars, the text, any reply.
async function visibleReviews(productId) {
  const rows = await db.all(`
    SELECT reviews.id, reviews.rating, reviews.text, reviews.seller_reply, reviews.created_at, customer_orders.customer_name
    FROM reviews
    JOIN order_items ON order_items.id = reviews.order_item_id
    JOIN seller_orders ON seller_orders.id = order_items.seller_order_id
    JOIN customer_orders ON customer_orders.id = seller_orders.customer_order_id
    WHERE reviews.product_id = ? AND reviews.hidden = 0
    ORDER BY reviews.created_at DESC LIMIT 20`, productId);
  return rows.map(({ customer_name, ...review }) => ({ ...review, first_name: customer_name.split(' ')[0], verified: true }));
}

// A customer opened a product page: one more view for today.
async function countView(productId) {
  await db.run(`
    INSERT INTO product_views (product_id, day, count) VALUES (?, ?, 1)
    ON CONFLICT (product_id, day) DO UPDATE SET count = product_views.count + 1`, productId, nowIso().slice(0, 10));
}

// Structured data for a product page (schema.org Product), so search engines can show its name, picture, price in
// rupees, whether it is in stock and which shop sells it. site: the site's full address, for complete links.
function productJsonLd(row, site) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: row.name,
    description: row.description || undefined,
    sku: String(row.id),
    category: row.category_name,
    offers: {
      '@type': 'Offer',
      url: site + productAddress(row),
      priceCurrency: 'INR',
      price: rupeesText(row.price),
      availability: row.sold_out === 1 ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: row.shop_name },
    },
  };
  if (row.photo) data.image = [site + photoUrl(row.photo)];
  if (row.review_count > 0) {
    data.aggregateRating = { '@type': 'AggregateRating', ratingValue: String(row.rating), reviewCount: row.review_count };
  }
  return data;
}

// Paise as a rupees number in text, for structured data: 15000 -> "150.00" (whole-number maths, no decimals).
function rupeesText(paise) {
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}

// The home page's plain links (in <noscript>): every category with products, and the 12 newest products with their
// price and shop. Every name is escaped, because sellers type them.
async function homeLinksHtml() {
  const categories = await db.all(`
    SELECT categories.name FROM categories
    WHERE EXISTS (SELECT 1 FROM products JOIN sellers ON sellers.id = products.seller_id
                  WHERE products.category_id = categories.id AND products.stock > 0 AND ${CUSTOMER_CAN_SEE})
    ORDER BY categories.name`);
  const products = await db.all(`
    SELECT ${CUSTOMER_FIELDS} ${FROM_PRODUCTS}
    WHERE ${CUSTOMER_CAN_SEE} AND products.stock > 0
    ORDER BY products.created_at DESC, products.id DESC LIMIT 12`);
  const link = (url, text) => `<li><a href="${escapeHtml(url)}">${escapeHtml(text)}</a></li>`;
  return [
    '<noscript>',
    '  <section class="shop-main" aria-label="Shop by category"><h2>Shop by category</h2><ul>',
    ...categories.map((category) => '    ' + link('/category/' + slugify(category.name), category.name)),
    '  </ul><h2>New from makers</h2><ul>',
    ...products.map((row) => '    ' + link(productAddress(row), `${row.name}, ${formatMoney(row.price)}, ${row.shop_name} · ${row.city || ''}`.replace(/ · $/, ''))),
    '  </ul></section>',
    '</noscript>',
  ].join('\n');
}

// /product/12-green-chilli-pickle
function productAddress(product) {
  return `/product/${product.id}-${slugify(product.name)}`;
}

// The "?..." part of the address, kept when a page moves to its clean address.
function queryPart(req) {
  const index = req.originalUrl.indexOf('?');
  return index === -1 ? '' : req.originalUrl.slice(index);
}

// What customers get for one product: sold_out as true or false, the photo's web address, its clean address and the
// stock in words ("In stock", "Only 3 left", "Sold out").
function customerProduct(row) {
  const { photo, ...product } = row;
  const soldOut = row.sold_out === 1;
  const { dispatch_days: dispatchDays, ...rest } = product;
  return {
    ...rest,
    delivery: dispatchDays ? { from_days: dispatchDays + 2, to_days: dispatchDays + 5 } : undefined,
    sold_out: soldOut,
    photo_url: photoUrl(photo),
    url: productAddress(row),
    stock_words: soldOut ? 'Sold out' : row.few_left ? `Only ${row.few_left} left` : 'In stock',
  };
}

module.exports = router;
module.exports.productAddress = productAddress;
// For routes/discover.js (recommendations, find by photo, makers): the same customer rules and fields.
Object.assign(module.exports, { CUSTOMER_CAN_SEE, CUSTOMER_FIELDS, FROM_PRODUCTS, customerProduct, daysAgoIso, NEW_ARRIVAL_DAYS });
