// admin/gift-boxes.js - the admin's Gift boxes page: add a box, and for each box change its name and words, switch it on
// or off, move it up or down, take products out and add products found by search. A box never has a price: the
// customer page asks the server to price its products. Like the Promo cards page, it does not refresh by itself while
// someone is changing a box: it loads again after each change.

const boxNote = document.getElementById('message');
let mostProducts = 8;

// Loads every box and draws an editor for each.
async function loadGiftBoxes() {
  try {
    const data = await api('GET', '/api/admin/gift-boxes');
    mostProducts = data.most_products;
    const list = document.getElementById('box-list');
    if (data.boxes.length === 0) return list.replaceChildren(make('p', 'muted', 'No gift boxes yet. Add one above.'));
    list.replaceChildren(...data.boxes.map((box, index) => boxEditor(box, index, data.boxes.length)));
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showLoadProblem(boxNote, error);
  }
}

// One box: shown or switched off, name, description, Save, Move up / Move down, its products and "Add a product".
function boxEditor(box, index, count) {
  const card = make('article', 'card giftbox-admin');
  const top = make('div', 'card-top');
  top.append(make('h2', '', box.name), make('span', box.enabled ? 'badge badge-active' : 'badge badge-pending', box.enabled ? 'Shown' : 'Switched off'));
  const note = make('div', 'message');
  note.setAttribute('role', 'status');
  card.append(top, wordsForm(box, note), moveButtons(box, index, count, note),
    make('h3', '', `Products (${box.items.length} of ${mostProducts})`), productList(box, note), productFinder(box, note), note);
  return card;
}

// The box's name, description and "Shown on the Gift boxes page", with Save.
function wordsForm(box, note) {
  const form = make('form', 'giftbox-admin-fields');
  const name = textField(form, 'Name', `name-${box.id}`, box.name, 50, 'input');
  const description = textField(form, 'Short description', `description-${box.id}`, box.description, 300, 'textarea');
  const shown = make('input');
  shown.type = 'checkbox';
  shown.id = `shown-${box.id}`;
  shown.checked = box.enabled === 1;
  const shownLabel = make('label', 'choice');
  shownLabel.append(shown, document.createTextNode(' Shown on the Gift boxes page'));
  const save = make('button', '', 'Save box');
  save.type = 'submit';
  form.append(shownLabel, save);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const answer = await api('PUT', `/api/admin/gift-boxes/${box.id}`, { name: name.value, description: description.value, enabled: shown.checked });
      showMessage(boxNote, answer.message, 'ok');
      loadGiftBoxes();
    } catch (error) {
      showMessage(note, error.message, 'error');
    }
  });
  return form;
}

// "Move up" and "Move down" (the first box cannot go up, the last cannot go down).
function moveButtons(box, index, count, note) {
  const row = make('div', 'actions');
  for (const [words, direction, blocked] of [['Move up', 'up', index === 0], ['Move down', 'down', index === count - 1]]) {
    const button = make('button', 'secondary', words);
    button.type = 'button';
    button.disabled = blocked;
    button.setAttribute('aria-label', `${words}: ${box.name}`);
    button.addEventListener('click', async () => {
      try {
        await api('POST', `/api/admin/gift-boxes/${box.id}/move`, { direction });
        showMessage(boxNote, `${box.name} moved ${direction}.`, 'ok');
        loadGiftBoxes();
      } catch (error) {
        showMessage(note, error.message, 'error');
      }
    });
    row.append(button);
  }
  return row;
}

// The box's products, each with its shop, price, whether customers can buy it now (in words), and "Take out".
function productList(box, note) {
  const list = make('ul', 'giftbox-admin-items');
  if (box.items.length === 0) list.append(make('li', 'muted', 'No products yet. Find one below.'));
  for (const item of box.items) {
    const row = make('li');
    const state = item.available ? make('span', 'badge badge-active', 'Can be bought')
      : make('span', 'badge badge-soldout', `Skipped: ${item.unavailable_reason}`);
    const takeOut = make('button', 'secondary small-button', 'Take out');
    takeOut.type = 'button';
    takeOut.setAttribute('aria-label', `Take ${item.name} out of ${box.name}`);
    takeOut.addEventListener('click', async () => {
      try {
        const answer = await api('DELETE', `/api/admin/gift-boxes/${box.id}/items/${item.product_id}`);
        showMessage(boxNote, answer.message, 'ok');
        loadGiftBoxes();
      } catch (error) {
        showMessage(note, error.message, 'error');
      }
    });
    const words = make('span', 'giftbox-admin-item-words');
    words.append(make('strong', '', item.name), make('span', 'small', ` ${item.shop_name}${item.city ? ' · ' + item.city : ''} · ${formatMoney(item.price)}`));
    row.append(words, state, takeOut);
    list.append(row);
  }
  return list;
}

// "Add a product": search by part of a product's or shop's name, then Add.
function productFinder(box, note) {
  const form = make('form', 'giftbox-admin-find');
  form.setAttribute('role', 'search');
  const label = make('label', '', 'Find a product to add');
  const input = make('input');
  input.type = 'search';
  input.id = label.htmlFor = `find-${box.id}`;
  input.maxLength = 60;
  const button = make('button', 'secondary', 'Find');
  button.type = 'submit';
  const results = make('ul', 'giftbox-admin-items');
  const row = make('div', 'giftbox-search-row');
  row.append(input, button);
  form.append(label, row, results);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const data = await api('GET', '/api/admin/gift-boxes/products?search=' + encodeURIComponent(input.value.trim()));
      if (data.products.length === 0) return results.replaceChildren(make('li', 'muted', 'Nothing found. Type at least 2 letters of a product or shop name.'));
      const inBox = new Set(box.items.map((item) => item.product_id));
      results.replaceChildren(...data.products.map((product) => foundRow(box, product, inBox.has(product.product_id), note)));
    } catch (error) {
      showMessage(note, error.message, 'error');
    }
  });
  return form;
}

// One product found: name, shop, price, and Add (or "In this box").
function foundRow(box, product, alreadyIn, note) {
  const row = make('li');
  const words = make('span', 'giftbox-admin-item-words');
  words.append(make('strong', '', product.name), make('span', 'small', ` ${product.shop_name} · ${formatMoney(product.price)}`));
  const add = make('button', 'secondary small-button', alreadyIn ? 'In this box' : 'Add');
  add.type = 'button';
  add.disabled = alreadyIn;
  add.setAttribute('aria-label', alreadyIn ? `${product.name} is in this box` : `Add ${product.name} to ${box.name}`);
  add.addEventListener('click', async () => {
    try {
      const answer = await api('POST', `/api/admin/gift-boxes/${box.id}/items`, { product_id: product.product_id });
      showMessage(boxNote, answer.message, 'ok');
      loadGiftBoxes();
    } catch (error) {
      showMessage(note, error.message, 'error');
    }
  });
  row.append(words, add);
  return row;
}

// Adds one labelled text box (an input or a textarea) to a form and returns it.
function textField(form, labelText, id, value, maxLength, tag) {
  const box = make('div', 'field');
  const label = make('label', '', labelText);
  const input = make(tag);
  input.id = label.htmlFor = id;
  input.value = value || '';
  input.maxLength = maxLength;
  if (tag === 'textarea') input.rows = 2;
  box.append(label, input);
  form.append(box);
  return input;
}

// "Add a box": a name and a short description; the new box starts switched off.
document.getElementById('new-box').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('new-box-name');
  const description = document.getElementById('new-box-description');
  try {
    const answer = await api('POST', '/api/admin/gift-boxes', { name: name.value, description: description.value });
    name.value = '';
    description.value = '';
    showMessage(boxNote, answer.message, 'ok');
    loadGiftBoxes();
  } catch (error) {
    showMessage(boxNote, error.message, 'error');
  }
});

loadGiftBoxes();
