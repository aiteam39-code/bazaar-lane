// seller/products.js - the seller's Products page: add, edit, switch off and on, delete, and change stock with + and -.
// The server only ever shows and changes this seller's OWN products.
// The list refreshes every 5 seconds, but waits while the seller is typing, choosing, editing, or has typed an amount,
// and it is only drawn again when something really changed.

const productsMessage = document.getElementById('message');
const shopNote = document.getElementById('shop-note');
const productForm = document.getElementById('product-form');
const formMessage = document.getElementById('form-message');
let editingId = null;  // the product being edited, or null when the form adds a new product
let canChange = false; // an open shop, or a pending shop getting its drafts ready, can change its products
let isDraftShop = false; // a pending shop: its products are drafts until the admin approves the shop

// Asks the server for this seller's products and shows them (only when something changed since last time).
async function loadMyProducts() {
  try {
    const data = await api('GET', '/api/seller/products');
    clearLoadProblem(productsMessage);
    if (!dataChanged('my-products', data)) return;
    canChange = data.shop.status === 'active' || data.shop.status === 'pending';
    isDraftShop = data.shop.status === 'pending';
    showShopNote(data.shop);
    fillCategoryList(data.categories);
    showLowBanner(data.products.filter((product) => product.low));
    showProductList(data.products);
    productForm.classList.toggle('hidden', !canChange);
    document.getElementById('bulk-box').classList.toggle('hidden', !canChange);
    document.getElementById('bulk-categories').textContent = data.categories.map((category) => category.name).join(', ');
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('my-products'); // draw everything again once loading works
    if (error.status === 403) {
      canChange = false;
      productForm.classList.add('hidden');
    }
    showLoadProblem(productsMessage, error); // for example "Your shop is waiting for approval."
  }
}

// A calm note for a pending shop (its products are drafts) and a red one for a suspended shop (it cannot change them).
function showShopNote(shop) {
  if (shop.status === 'pending') {
    shopNote.className = 'message info';
    shopNote.textContent = 'Your shop is waiting for approval. Add your products now as drafts: customers see them once the admin approves your shop.';
  } else if (shop.status === 'suspended') {
    shopNote.className = 'message error';
    shopNote.textContent = 'Your shop is suspended, so you cannot change products now.' + (shop.status_reason ? ' Reason: ' + shop.status_reason : '');
  } else {
    shopNote.className = 'message hidden';
    shopNote.textContent = '';
  }
}

// Fills the category list in the form (only once).
function fillCategoryList(categories) {
  const select = document.getElementById('category');
  if (select.options.length > 1) return;
  for (const category of categories) {
    const option = make('option', '', category.name);
    option.value = String(category.id);
    select.append(option);
  }
}

// The red banner listing every LOW product.
function showLowBanner(lowProducts) {
  const banner = document.getElementById('low-banner');
  banner.textContent = 'LOW stock: ' + lowProducts.map((product) => `${product.name} (${product.stock} left)`).join(', ');
  banner.classList.toggle('hidden', lowProducts.length === 0);
}

// One card per product, or "No products yet".
function showProductList(products) {
  document.getElementById('product-list').replaceChildren(...products.map(productCard));
  document.getElementById('product-count').textContent = `(${products.length})`;
  document.getElementById('no-products').classList.toggle('hidden', products.length > 0);
}

// One product: photo and name, status, category and price, the admin's reason if hidden, the stock row and the buttons.
function productCard(product) {
  const card = make('article', 'card');
  card.dataset.productId = product.id;
  const top = make('div', 'card-top');
  top.append(productPicture(product, 'staff-photo'), make('h3', '', product.name), statusBadge(product));
  card.append(top);
  card.append(make('p', 'muted', `${product.category_name} · ${formatMoney(product.price)}`));
  if (product.hidden) card.append(make('p', 'reason', 'Hidden by the admin: ' + product.hidden_reason));
  if (product.handmade) card.append(make('p', 'small', 'Handmade (as stated by you)'));
  card.append(stockRow(product));
  card.append(cardMessageBox(product.id));
  if (canChange) card.append(actionButtons(product));
  card.append(historyToggle(product));
  return card;
}

// On sale / Sold out / Switched off / Hidden by admin / Draft (a pending shop's product).
function statusBadge(product) {
  if (product.hidden) return make('span', 'badge badge-suspended', 'Hidden by admin');
  if (!product.active) return make('span', 'badge badge-rejected', 'Switched off');
  if (isDraftShop) return make('span', 'badge badge-pending', 'Draft');
  if (product.stock === 0) return make('span', 'badge badge-soldout', 'Sold out');
  return make('span', 'badge badge-active', 'On sale');
}

// Stock: the number, a LOW tag, and (for an open shop) an amount box with + and - buttons.
function stockRow(product) {
  const row = make('div', 'stock-row');
  row.append(make('span', 'stock-number', 'Stock: ' + product.stock));
  if (product.low) row.append(make('span', 'badge badge-low', 'LOW'));
  if (!canChange) return row;

  const amountBox = make('input', 'amount-box');
  amountBox.type = 'number';
  amountBox.min = '1';
  amountBox.step = '1';
  amountBox.inputMode = 'numeric';
  amountBox.placeholder = '1';
  amountBox.setAttribute('aria-label', 'Amount for ' + product.name);
  // A typed amount keeps the 5-second refresh from wiping it.
  amountBox.addEventListener('input', () => {
    if (amountBox.value || amountBox.validity.badInput) amountBox.dataset.busy = 'yes';
    else delete amountBox.dataset.busy;
  });
  const plus = iconButton('plus', 'small-button', () => changeStock(product, 'add', amountBox));
  plus.setAttribute('aria-label', 'Add to the stock of ' + product.name);
  const minus = iconButton('minus', 'small-button secondary', () => changeStock(product, 'remove', amountBox));
  minus.setAttribute('aria-label', 'Take away from the stock of ' + product.name);
  const controls = make('div', 'stock-controls');
  controls.append(amountBox, plus, minus);
  row.append(controls);
  return row;
}

// Edit, Switch off or Switch on, and Delete. Switch off and Delete use the kit's ConfirmButton: the first press asks, the second does it.
function actionButtons(product) {
  const row = make('div', 'actions');
  row.append(actionButton('Edit', 'secondary', () => startEditing(product)));
  row.append(photoButton(product));
  const extras = make('a', 'button secondary', 'Details and photos'); // more photos and the details list (product-extras.html)
  extras.href = '/seller/product-extras.html?id=' + product.id;
  row.append(extras);
  if (product.active) {
    row.append(confirmButton('Switch off', 'Switch off?', `Press again to hide ${product.name} from customers`, () => switchProduct(product, 'switch-off')));
  } else if (!product.hidden) {
    row.append(actionButton('Switch on', '', () => switchProduct(product, 'switch-on')));
  }
  row.append(confirmButton('Delete', 'Delete product?', `Press again to delete ${product.name}. Old orders keep its name.`, () => deleteProduct(product)));
  return row;
}

// The kit's two-step ConfirmButton in its own small box.
function confirmButton(label, confirmLabel, hint, onConfirm) {
  const box = make('span', 'confirm-slot');
  mountKit(box, IK.ConfirmButton, { label, confirmLabel, hint, onConfirm });
  return box;
}

// The kit's plus and minus icons (the same lines as its QuantityStepper), added here if common.js does not have them yet.
KIT_ICONS.plus = KIT_ICONS.plus || ['M5.5 12h13', 'M12 5.5v13'];
KIT_ICONS.minus = KIT_ICONS.minus || ['M5.5 12h13'];

// A button that shows only a kit icon (its aria-label says what it does).
function iconButton(iconName, style, onClick) {
  const button = actionButton('', style, onClick);
  button.append(kitIcon(iconName));
  return button;
}

// "Add photo" or "Change photo": picks a JPEG, PNG or WebP file of at most 2 MB and sends it to the server,
// which checks it again (the type by its first bytes) and gives it a new random name.
function photoButton(product) {
  const label = make('label', 'button secondary photo-button', product.photo_url ? 'Change photo' : 'Add photo');
  const input = make('input', 'visually-hidden');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.addEventListener('change', () => uploadPhoto(product, input));
  label.append(input);
  return label;
}

// Sends the chosen photo, then draws the list again with it.
async function uploadPhoto(product, input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return showCardMessage(product.id, 'The photo must be 2 MB or smaller.', 'error');
  try {
    const response = await fetch(`/api/seller/products/${product.id}/photo`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || 'The photo could not be saved. Please try again.');
    forgetDrawnData('my-products');
    await loadMyProducts();
    showCardMessage(product.id, answer.message, 'ok');
  } catch (error) {
    showCardMessage(product.id, error.message, 'error');
  }
}

// A button with a click action.
function actionButton(text, style, onClick) {
  const button = make('button', style, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

// The message box inside a product's card.
function cardMessageBox(productId) {
  const box = make('div', 'message');
  box.dataset.cardMessage = String(productId);
  return box;
}

// Shows a message inside one product's card (found again after the list was drawn again).
function showCardMessage(productId, text, kind) {
  const box = document.querySelector(`[data-card-message="${productId}"]`);
  showMessage(box || productsMessage, text, kind);
}

// + or -: sends the amount to the server. An empty amount box means 1.
async function changeStock(product, direction, amountBox) {
  if (amountBox.validity.badInput) {
    showCardMessage(product.id, 'Please type a whole number, like 5.', 'error');
    return;
  }
  const amount = amountBox.value.trim() === '' ? '1' : amountBox.value.trim();
  try {
    const result = await api('POST', `/api/seller/products/${product.id}/stock/${direction}`, { amount });
    await loadMyProducts();
    showCardMessage(product.id, result.message, 'ok');
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showCardMessage(product.id, error.message, 'error');
  }
}

// Switch off (customers stop seeing it) or switch on again.
async function switchProduct(product, action) {
  try {
    const result = await api('POST', `/api/seller/products/${product.id}/${action}`);
    await loadMyProducts();
    showCardMessage(product.id, result.message, 'ok');
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showCardMessage(product.id, error.message, 'error');
  }
}

// Delete (after the second press of the ConfirmButton): the product is hidden for good, old orders keep its name.
async function deleteProduct(product) {
  try {
    const result = await api('DELETE', '/api/seller/products/' + product.id);
    if (editingId === product.id) stopEditing();
    showMessage(productsMessage, result.message, 'ok');
    await loadMyProducts();
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showCardMessage(product.id, error.message, 'error');
  }
}

// Fills the form with a product so the seller can change it. Stock is not in the form: it only changes with + and -.
function startEditing(product) {
  editingId = product.id;
  document.getElementById('form-title').textContent = 'Edit ' + product.name;
  document.getElementById('name').value = product.name;
  document.getElementById('category').value = String(product.category_id);
  document.getElementById('price').value = paiseToRupeesText(product.price);
  document.getElementById('description').value = product.description;
  document.getElementById('giftable').checked = product.giftable === 1;
  document.getElementById('handmade').checked = product.handmade === 1;
  document.getElementById('size-label').value = product.size_label || '';
  document.getElementById('low-stock').value = String(product.low_stock_level);
  document.getElementById('stock-field').classList.add('hidden');
  document.getElementById('save-button').textContent = 'Save changes';
  document.getElementById('cancel-edit').classList.remove('hidden');
  productForm.dataset.busy = 'yes'; // the list waits while a product is being edited
  clearMessage(formMessage);
  productForm.scrollIntoView({ block: 'start' });
  document.getElementById('name').focus();
}

// Back to "Add a product" with an empty form.
function stopEditing() {
  editingId = null;
  productForm.reset();
  document.getElementById('form-title').textContent = 'Add a product';
  document.getElementById('stock-field').classList.remove('hidden');
  document.getElementById('save-button').textContent = 'Add product';
  document.getElementById('cancel-edit').classList.add('hidden');
  delete productForm.dataset.busy;
}

// "Write it for me": Claude drafts a name, description, size and handmade tick from a few words. It only fills the
// boxes (the seller edits, then saves as usual); the text goes in as values, never as HTML.
document.getElementById('ai-draft').addEventListener('click', async () => {
  const aiMessage = document.getElementById('ai-message');
  const aiButton = document.getElementById('ai-draft');
  aiButton.disabled = true;
  aiMessage.textContent = 'Writing a draft...';
  try {
    const { draft } = await api('POST', '/api/seller/ai/listing', {
      notes: document.getElementById('ai-notes').value, category_id: document.getElementById('category').value,
    });
    document.getElementById('name').value = draft.name;
    document.getElementById('description').value = draft.description;
    if (draft.size_label) document.getElementById('size-label').value = draft.size_label;
    document.getElementById('handmade').checked = draft.handmade === true;
    if (draft.category_id && !document.getElementById('category').value) document.getElementById('category').value = String(draft.category_id);
    aiMessage.textContent = 'Draft ready. Please check every word before you add the product.';
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    aiMessage.textContent = error.message;
  } finally {
    aiButton.disabled = false;
  }
});

// The values typed in the form. Stock is only sent when adding a product.
function readProductForm() {
  const values = {
    name: document.getElementById('name').value,
    category_id: document.getElementById('category').value,
    price: document.getElementById('price').value,
    description: document.getElementById('description').value,
    giftable: document.getElementById('giftable').checked,
    handmade: document.getElementById('handmade').checked,
    size_label: document.getElementById('size-label').value,
    low_stock_level: numberBoxValue('low-stock'),
  };
  if (editingId === null) values.stock = numberBoxValue('stock');
  return values;
}

// The text in a number box. Something that is not a number is sent as it is, so the server explains the problem.
function numberBoxValue(id) {
  const box = document.getElementById(id);
  return box.validity.badInput ? 'not a number' : box.value;
}

// Add product / Save changes.
productForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage(formMessage);
  const saveButton = document.getElementById('save-button');
  saveButton.disabled = true;
  try {
    const values = readProductForm();
    const result = editingId === null
      ? await api('POST', '/api/seller/products', values)
      : await api('PUT', '/api/seller/products/' + editingId, values);
    stopEditing();
    showMessage(formMessage, result.message, 'ok');
    await loadMyProducts();
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(formMessage, error.message, 'error');
  } finally {
    saveButton.disabled = false;
  }
});

document.getElementById('cancel-edit').addEventListener('click', () => {
  stopEditing();
  clearMessage(formMessage);
});

// ---------- Stock history ----------

const openHistories = new Set(); // the products whose stock history is open (kept open when the list is drawn again)

// "Stock history" under a product: opens or closes its list of stock changes.
function historyToggle(product) {
  const box = make('div', 'stock-history');
  const button = actionButton('', 'secondary', () => {
    if (openHistories.has(product.id)) openHistories.delete(product.id);
    else openHistories.add(product.id);
    drawHistory(product, box, button);
  });
  button.setAttribute('aria-expanded', 'false');
  box.append(button, make('div', 'stock-history-panel'));
  drawHistory(product, box, button);
  return box;
}

// Shows (or hides) one product's stock history, asked fresh from the server each time it opens.
async function drawHistory(product, box, button) {
  const open = openHistories.has(product.id);
  button.textContent = open ? 'Hide stock history' : 'Stock history';
  button.setAttribute('aria-expanded', String(open));
  const panel = box.querySelector('.stock-history-panel');
  if (!open) return panel.replaceChildren();
  panel.replaceChildren(make('p', 'small muted', 'Loading the history...'));
  try {
    const data = await api('GET', `/api/seller/products/${product.id}/stock-history`);
    panel.replaceChildren(historyTable(data));
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    panel.replaceChildren(make('p', 'message error', error.message));
  }
}

// The history as a table: when, the change (+ or -), the stock after it, and why (with the order code).
function historyTable(data) {
  if (data.changes.length === 0) {
    return make('p', 'small muted', `No stock changes recorded yet (stock now: ${data.product.stock}). Every change from now on is listed here.`);
  }
  const table = make('table', 'split stock-history-table');
  const caption = make('caption', 'small muted', `Stock changes of ${data.product.name}, newest first`);
  const head = make('tr');
  for (const word of ['When', 'Change', 'Stock after', 'Why']) head.append(make('th', '', word));
  table.append(caption, head);
  for (const change of data.changes) {
    const row = make('tr');
    const amount = change.quantity_change > 0 ? '+' + change.quantity_change : String(change.quantity_change);
    const why = change.order_code ? `${change.reason_words} (${change.order_code})` : change.reason_words;
    row.append(make('td', '', formatDateTime(change.at)), make('td', 'number', amount), make('td', 'number', String(change.stock_after)), make('td', '', why));
    table.append(row);
  }
  const scroll = make('div', 'table-scroll');
  scroll.append(table);
  return scroll;
}

// ---------- Bulk upload from a CSV file ----------

const bulkMessage = document.getElementById('bulk-message');
const MOST_BULK_BYTES = 300 * 1024;
let checkedCsv = null; // the text of the file that was checked last (the import sends exactly this)

// "Check the file": sends the CSV to the server, which checks every row with the same rules as "Add a product".
document.getElementById('bulk-check').addEventListener('click', async () => {
  clearMessage(bulkMessage);
  document.getElementById('bulk-result').classList.add('hidden');
  checkedCsv = null;
  const file = document.getElementById('bulk-file').files[0];
  if (!file) return showMessage(bulkMessage, 'Please choose a CSV file first.', 'error');
  if (file.size > MOST_BULK_BYTES) return showMessage(bulkMessage, 'The file must be 300 KB or smaller. Split it into smaller files.', 'error');
  const text = await file.text();
  try {
    const result = await sendCsv('/api/seller/bulk/check', text);
    if (result.file_problems.length > 0) return showMessage(bulkMessage, result.file_problems[0], 'error');
    checkedCsv = text;
    showBulkResult(result);
  } catch (error) {
    showMessage(bulkMessage, error.message, 'error');
  }
});

// Sends CSV text to the server and returns its answer (or throws its message).
async function sendCsv(address, text) {
  const response = await fetch(address, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'text/csv' }, body: text });
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401) location.href = '/login.html?next=' + encodeURIComponent(location.pathname);
  if (!response.ok) throw new Error(answer.error || 'The file could not be checked. Please try again.');
  return answer;
}

// The check's result: a summary, a table of every row (Ready, or each of its problems), and the seller's choices.
function showBulkResult(result) {
  const blank = result.blank_lines ? ` ${result.blank_lines} empty line${result.blank_lines === 1 ? ' was' : 's were'} left out (they hold no product).` : '';
  document.getElementById('bulk-summary').textContent =
    `${result.total} row${result.total === 1 ? '' : 's'} checked: ${result.valid_count} ready, ${result.invalid_count} with problems.${blank}`;
  const table = document.getElementById('bulk-table');
  const head = make('tr');
  for (const word of ['Line', 'Product', 'Result']) head.append(make('th', '', word));
  table.replaceChildren(head, ...result.rows.map(bulkRow));
  drawBulkChoices(result);
  document.getElementById('bulk-result').classList.remove('hidden');
}

// One row of the check: "Ready: ₹250 · stock 20" or "Problems:" with each problem (words, never colour alone).
function bulkRow(row) {
  const tr = make('tr');
  const result = make('td');
  if (row.problems.length === 0) {
    const extras = [row.preview.giftable === 1 ? 'giftable' : '', row.preview.handmade === 1 ? 'handmade' : ''].filter(Boolean);
    result.append(make('span', 'badge badge-active', 'Ready'),
      make('span', 'small', ` ${formatMoney(row.preview.price)} · stock ${row.preview.stock}${extras.length ? ' · ' + extras.join(', ') : ''}`));
  } else {
    result.append(make('span', 'badge badge-rejected', 'Problems'));
    const list = make('ul', 'plain-list small');
    list.append(...row.problems.map((problem) => make('li', '', problem)));
    result.append(list);
  }
  tr.append(make('td', 'number', String(row.line)), make('td', '', row.name || '(no name)'), result);
  return tr;
}

// The choices: import everything (only when every row is ready), or explicitly only the ready rows, or fix the file.
function drawBulkChoices(result) {
  const actions = document.getElementById('bulk-actions');
  const note = document.getElementById('bulk-choice-note');
  actions.replaceChildren();
  if (result.valid_count === 0) {
    note.textContent = 'No row is ready, so nothing can be imported. Fix the problems in your file, save it and check it again.';
    return;
  }
  if (result.invalid_count === 0) {
    note.textContent = 'Every row is ready.';
    actions.append(actionButton(`Import all ${result.valid_count} products`, '', (event) => importCsv('all', result.valid_count, event.target)));
    return;
  }
  const badLines = result.rows.filter((row) => row.problems.length > 0).map((row) => row.line);
  note.textContent = `Rows with problems are not imported (line${badLines.length === 1 ? '' : 's'} ${badLines.join(', ')}). `
    + 'Fix them in your file and check it again, or import only the ready rows now and add the others later.';
  actions.append(actionButton(`Import the ${result.valid_count} ready rows`, 'secondary', (event) => importCsv('valid', result.valid_count, event.target)));
}

// Imports the checked file. The server checks the whole file again before saving anything.
async function importCsv(mode, expected, button) {
  if (!checkedCsv) return;
  button.disabled = true;
  try {
    const answer = await sendCsv(`/api/seller/bulk/import?mode=${mode}&expect=${expected}`, checkedCsv);
    checkedCsv = null;
    document.getElementById('bulk-result').classList.add('hidden');
    document.getElementById('bulk-file').value = '';
    showMessage(bulkMessage, answer.message, 'ok');
    forgetDrawnData('my-products');
    await loadMyProducts();
  } catch (error) {
    button.disabled = false;
    showMessage(bulkMessage, error.message, 'error');
  }
}

refreshEvery5Seconds(loadMyProducts);
