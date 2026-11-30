// admin/products.js - the admin's All products page: find any product from every shop by words, shop, category and
// status (on sale, sold out, switched off, hidden, draft, shop not open, deleted), and Hide or Unhide one.
// The admin cannot change prices: this page has no button for it, and the server refuses it too.
// The list refreshes every 5 seconds, but waits while the admin is typing or has a Hide box open,
// and it is only drawn again when something really changed.

const allProductsMessage = document.getElementById('message');
const PRODUCT_FILTERS = { search: 'search', shop: 'filter-shop', category: 'filter-category', status: 'filter-status' };
let currentQuery = '';

// The filters in the form as address text, like "shop=2&status=sold_out".
function productQuery() {
  const params = new URLSearchParams();
  for (const [key, id] of Object.entries(PRODUCT_FILTERS)) {
    const box = document.getElementById(id);
    const value = (box.value || box.dataset.wanted || '').trim();
    if (value) params.set(key, value);
  }
  return params.toString();
}

// Loads the products for the current filters (and draws them only when something changed since last time).
async function loadAllProducts() {
  const asked = currentQuery;
  try {
    const data = await api('GET', '/api/admin/insights/products?' + asked);
    if (asked !== currentQuery) return; // a newer search started while this one was loading
    clearLoadProblem(allProductsMessage);
    if (!dataChanged('all-products', data)) return;
    fillChoices('filter-shop', 'All shops', data.shops.map((shop) => [String(shop.id), shop.shop_name]));
    fillChoices('filter-category', 'All categories', data.categories.map((category) => [String(category.id), category.name]));
    fillChoices('filter-status', 'Every status', Object.entries(data.statuses));
    showCounts(data.counts, data.statuses);
    showAllProducts(data.products);
    document.getElementById('more').classList.toggle('hidden', !data.more);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('all-products'); // draw everything again once loading works
    showLoadProblem(allProductsMessage, error);
  }
}

// Keeps a select's choices up to date without losing what is chosen.
function fillChoices(id, firstWords, choices) {
  const select = document.getElementById(id);
  const chosen = select.value || select.dataset.wanted || '';
  delete select.dataset.wanted;
  select.replaceChildren(new Option(firstWords, ''), ...choices.map(([value, words]) => new Option(words, value)));
  select.value = choices.some(([value]) => value === chosen) ? chosen : '';
}

// "24 products found · On sale 18 · Sold out 3 · Hidden 1" (for the words, shop and category chosen; every status)
function showCounts(counts, statuses) {
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const parts = Object.keys(statuses).filter((key) => counts[key]).map((key) => `${statuses[key]} ${counts[key]}`);
  document.getElementById('counts').textContent = [`${total} product${total === 1 ? '' : 's'} found`, ...parts].join(' · ');
}

// One card per product, or "No products match these filters."
function showAllProducts(products) {
  document.getElementById('product-list').replaceChildren(...products.map(adminProductCard));
  document.getElementById('empty').classList.toggle('hidden', products.length > 0);
}

// The badge colour for each status (the badge always says the status in words too).
const STATUS_BADGES = {
  on_sale: 'badge-active', sold_out: 'badge-soldout', switched_off: 'badge-rejected', hidden: 'badge-suspended',
  draft: 'badge-pending', shop_closed: 'badge-rejected', deleted: 'badge-rejected',
};

// One product: photo and name, what customers see, shop, category, price, stock (LOW), the hide reason, Hide or Unhide.
function adminProductCard(product) {
  const card = make('article', 'card');
  const top = make('div', 'card-top');
  top.append(productPicture(product, 'staff-photo'), make('h3', '', product.name), make('span', 'badge ' + (STATUS_BADGES[product.status] || ''), product.status_words));
  card.append(top);
  card.append(make('p', 'muted', `${product.shop_name} · ${product.category_name} · ${formatMoney(product.price)}`));
  const stock = make('div', 'stock-row');
  stock.append(make('span', 'stock-number', 'Stock: ' + product.stock));
  if (product.low) stock.append(make('span', 'badge badge-low', 'LOW'));
  card.append(stock);
  if (product.hidden) card.append(make('p', 'reason', 'Hidden: ' + product.hidden_reason));
  const row = make('div', 'actions');
  if (product.deleted) row.append(make('p', 'muted small', 'Deleted by the shop. Old orders keep its name.'));
  else if (product.hidden) row.append(adminButton('Unhide', '', () => unhideProduct(product)));
  else row.append(adminButton('Hide', 'secondary', () => askHide(product, card)));
  card.append(row);
  return card;
}

// A button with a click action.
function adminButton(text, style, onClick) {
  const button = make('button', style, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

// Hide opens a box under the product: the admin types the reason (the seller will see it), then confirms with the
// kit's two-step ConfirmButton ("Hide product?"). Cancel closes the box.
function askHide(product, card) {
  closeConfirmBoxes();
  const box = make('div', 'reason-box confirm-box');
  box.dataset.busy = 'yes'; // stops the 5-second refresh while the box is open
  const input = make('textarea');
  input.id = 'confirm-box-reason';
  input.rows = 3;
  input.maxLength = 200;
  const label = make('label', '', `Why hide ${product.name}? The seller will see this.`);
  label.htmlFor = input.id;
  const boxMessage = make('div', 'message');
  const confirm = make('span');
  mountKit(confirm, IK.ConfirmButton, {
    label: 'Hide product', confirmLabel: 'Hide product?', hint: 'Press again to hide this product from customers',
    onConfirm: () => hideProduct(product, input.value, boxMessage),
  });
  const cancel = adminButton('Cancel', 'secondary', closeConfirmBoxes);
  const row = make('div', 'actions');
  row.append(confirm, cancel);
  box.append(label, input, boxMessage, row);
  card.append(box);
  input.focus();
}

// Sends Hide with the reason; a problem (for example no reason) shows inside the box.
async function hideProduct(product, reason, boxMessage) {
  try {
    const result = await api('POST', `/api/admin/products/${product.id}/hide`, { reason });
    closeConfirmBoxes();
    showMessage(allProductsMessage, result.message, 'ok');
    await loadAllProducts();
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(boxMessage, error.message, 'error');
  }
}

// Unhide: customers can see the product again (unless its seller switched it off).
async function unhideProduct(product) {
  try {
    const result = await api('POST', `/api/admin/products/${product.id}/unhide`);
    showMessage(allProductsMessage, result.message, 'ok');
    await loadAllProducts();
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(allProductsMessage, error.message, 'error');
  }
}

// Search: press Enter or the Search button. The filters stay in the address, so the view can be shared.
document.getElementById('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  useFilters();
});

// Changing a shop, category or status searches straight away.
for (const id of ['filter-shop', 'filter-category', 'filter-status']) {
  document.getElementById(id).addEventListener('change', useFilters);
}

// Clear filters: every product again.
document.getElementById('clear-filters').addEventListener('click', () => {
  for (const id of Object.values(PRODUCT_FILTERS)) document.getElementById(id).value = '';
  useFilters();
});

// Reads the form, keeps it in the address and loads the products.
function useFilters() {
  currentQuery = productQuery();
  history.replaceState(null, '', location.pathname + (currentQuery ? '?' + currentQuery : ''));
  closeConfirmBoxes();
  clearMessage(allProductsMessage);
  forgetDrawnData('all-products');
  loadAllProducts();
}

// The filters from the address (when the page opens). The select boxes get their choices with the first load.
(function readFiltersFromAddress() {
  const params = new URLSearchParams(location.search);
  for (const [key, id] of Object.entries(PRODUCT_FILTERS)) {
    const box = document.getElementById(id);
    box.value = params.get(key) || '';
    if (box.tagName === 'SELECT') box.dataset.wanted = params.get(key) || '';
  }
  currentQuery = productQuery();
}());

refreshEvery5Seconds(loadAllProducts);
