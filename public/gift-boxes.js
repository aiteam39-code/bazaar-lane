// gift-boxes.js - the Gift boxes page: the ready-made boxes (each made of real products from several shops) and
// "Build your own box" (3 to 6 products). The browser never works out a price: every box is priced by the server
// like a bag (POST /api/cart), with each shop's own delivery. Each shop sends its own part; there is no combined delivery.
// A gift note per box is kept in this browser and, while a festival season offers gift options, is filled in at
// checkout as the gift message of each shop's part (the customer can change it there).

const giftPageMessage = document.getElementById('message');
const NOTES_KEY = 'bazaarGiftNotes'; // { boxes: { <box slug>: note }, shops: { <shop slug>: note } }
const OWN_BOX_KEY = 'bazaarOwnBox';  // the product numbers picked for "Build your own box"
const OWN_BOX_SLUG = 'own-box';      // the note of the customer's own box
const OWN_FEWEST = 3;
const OWN_MOST = 6;
const NOTE_MOST = 200;
let giftOptionsOn = false; // true while a festival season offers gift messages (the server says so)
let ownDrawCount = 0;      // only the newest drawing of "Your box" is shown
let ownPriced = null;      // the newest priced "Your box", for "Add your box to bag"

// ---------- Saved in this browser ----------

// The saved gift notes (broken values give empty lists).
function readGiftNotes() {
  try {
    const saved = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}');
    const clean = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    return { boxes: clean(saved.boxes), shops: clean(saved.shops) };
  } catch (error) {
    return { boxes: {}, shops: {} };
  }
}

// Saves the gift notes (nothing happens when the browser blocks saving).
function saveGiftNotes(notes) {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
  } catch (error) {
    // saving is blocked (for example in some private windows): the note is only on this page
  }
}

// The product numbers picked for the customer's own box (at most 6, no repeats).
function readOwnBox() {
  try {
    const saved = JSON.parse(localStorage.getItem(OWN_BOX_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    return [...new Set(saved.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, OWN_MOST);
  } catch (error) {
    return [];
  }
}

// Saves the customer's own box.
function saveOwnBox(ids) {
  try {
    localStorage.setItem(OWN_BOX_KEY, JSON.stringify(ids));
  } catch (error) {
    // saving is blocked: the box is only on this page
  }
}

// ---------- Loading ----------

// Loads whether gift messages are offered right now, the ready-made boxes, the suggestions and the customer's own box.
async function loadGiftBoxPage() {
  try {
    const options = await api('GET', '/api/checkout/options');
    giftOptionsOn = Boolean(options.gift_options);
  } catch (error) {
    giftOptionsOn = false;
  }
  loadReadyMadeBoxes();
  loadSuggestions('');
  drawOwnBox();
  document.getElementById('own-add').addEventListener('click', addOwnBoxToBag);
  document.getElementById('build-search').addEventListener('submit', (event) => {
    event.preventDefault();
    loadSuggestions(document.getElementById('build-search-box').value.trim());
  });
  document.getElementById('own-note').replaceChildren(noteField(OWN_BOX_SLUG, 'Your box'));
}

// The ready-made boxes, each priced by the server.
async function loadReadyMadeBoxes() {
  const list = document.getElementById('boxes');
  try {
    const data = await api('GET', '/api/gift-boxes');
    if (data.boxes.length === 0) {
      list.replaceChildren(make('p', 'muted', 'There are no ready-made boxes right now. Build your own below.'));
    } else {
      list.replaceChildren(...data.boxes.map(boxCard));
    }
  } catch (error) {
    list.replaceChildren();
    showMessage(giftPageMessage, error.message, 'error');
  }
  list.setAttribute('aria-busy', 'false');
}

// ---------- One ready-made box ----------

// A box: its name, words, products (each naming its shop), the server's prices, the gift note and "Add the box to bag".
function boxCard(box) {
  const card = make('article', 'card giftbox');
  const heading = make('h3', '', box.name);
  heading.id = 'box-' + box.slug;
  card.setAttribute('aria-labelledby', heading.id);
  const shops = `From ${box.shop_count} shop${box.shop_count === 1 ? '' : 's'}`;
  card.append(heading);
  if (box.description) card.append(make('p', '', box.description));
  card.append(make('p', 'small muted', shops));
  const list = make('ul', 'giftbox-items');
  list.setAttribute('aria-label', `In ${box.name}`);
  list.append(...box.items.map(itemRow));
  const totals = make('div', 'giftbox-totals');
  totals.append(make('p', 'muted', 'Working out the price.'));
  const button = make('button', '', 'Add the box to bag');
  button.type = 'button';
  button.disabled = true;
  const done = make('p', 'small muted');
  done.setAttribute('role', 'status');
  card.append(list, totals, noteField(box.slug, box.name), button, done);
  priceBox(box.items, totals).then((priced) => {
    if (!priced || priced.groups.length === 0) return;
    button.disabled = false;
    button.addEventListener('click', () => {
      const added = addBoxToBag(box.name, priced, box.slug);
      if (added) done.textContent = `${box.name} is in your bag.`;
    });
  });
  return card;
}

// One product in a box: its photo, name (a link), size, "Shop · City" and price; a product that cannot be bought now
// says so and that it will be skipped.
function itemRow(item) {
  const row = make('li', item.available ? 'giftbox-item' : 'giftbox-item is-unavailable');
  const words = make('div', 'giftbox-item-words');
  const link = make('a', 'giftbox-item-name', item.name);
  link.href = item.url;
  words.append(link);
  if (item.size_label) words.append(make('span', 'small muted', item.size_label));
  words.append(make('span', 'small', item.city ? `${item.shop_name} · ${item.city}` : item.shop_name));
  words.append(make('span', 'giftbox-price', formatMoney(item.price)));
  if (!item.available) words.append(make('span', 'giftbox-skip small', `Not available: ${item.unavailable_reason} It will be skipped.`));
  row.append(productPicture({ ...item, id: item.product_id }, 'giftbox-photo'), words);
  return row;
}

// Asks the server to price the products of a box that can be bought (1 of each), then shows the prices.
// Returns the priced box, or null when nothing in it can be bought.
async function priceBox(items, totals) {
  const available = items.filter((item) => item.available);
  if (available.length === 0) {
    totals.replaceChildren(make('p', 'giftbox-skip', 'None of these products can be bought right now.'));
    return null;
  }
  try {
    const priced = await api('POST', '/api/cart', { items: available.map((item) => ({ product_id: item.product_id, quantity: 1 })) });
    const skipped = items.filter((item) => !item.available).map((item) => item.name)
      .concat(priced.problems.map((problem) => problem.name).filter(Boolean));
    drawTotals(totals, priced, skipped);
    return priced;
  } catch (error) {
    totals.replaceChildren(make('p', 'giftbox-skip', error.message));
    return null;
  }
}

// The server's prices for a box: each shop's part (items, its own delivery, when it arrives), the box total, a
// plain note that each shop sends its own parcel, and which products are skipped.
function drawTotals(totals, priced, skippedNames) {
  const parts = make('ul', 'giftbox-parts');
  for (const group of priced.groups) {
    const part = make('li', 'giftbox-part');
    const shop = group.city ? `${group.shop_name} · ${group.city}` : group.shop_name;
    const delivery = group.shipping ? `delivery ${formatMoney(group.shipping)}` : 'free delivery';
    part.append(make('span', 'giftbox-part-shop', shop),
      make('span', 'small muted', `${formatMoney(group.items_total)} + ${delivery}. Sends its own parcel, in ${group.delivery.from_days} to ${group.delivery.to_days} days.`));
    parts.append(part);
  }
  const total = make('div', 'total-row grand');
  total.append(make('span', '', 'Box total'), make('span', '', formatMoney(priced.grand_total)));
  const children = [parts, total,
    make('p', 'small muted', 'Each shop sends its own part; no combined delivery. Your bag works out delivery again with everything else in it.')];
  if (skippedNames.length > 0) {
    children.push(make('p', 'giftbox-skip small', `Skipped, because it cannot be bought right now: ${skippedNames.join(', ')}.`));
  }
  totals.replaceChildren(...children);
}

// The gift note of one box (up to 200 characters), kept in this browser. While a season offers gift messages, it goes
// to each shop's part at checkout. Otherwise the box is switched off with a plain explanation.
function noteField(slug, boxName) {
  const field = make('div', 'field giftbox-note');
  const label = make('label', '', 'Gift note (up to 200 characters)');
  const box = make('textarea');
  box.id = 'note-' + slug;
  box.rows = 2;
  box.maxLength = NOTE_MOST;
  label.htmlFor = box.id;
  const hint = make('p', 'hint small muted');
  hint.id = 'note-hint-' + slug;
  box.setAttribute('aria-describedby', hint.id);
  if (giftOptionsOn) {
    box.value = readGiftNotes().boxes[slug] || '';
    hint.textContent = `At checkout this note is filled in as the gift message for each shop in ${boxName}. You can change it there.`;
    box.addEventListener('input', () => {
      const notes = readGiftNotes();
      notes.boxes[slug] = box.value.slice(0, NOTE_MOST);
      saveGiftNotes(notes);
    });
  } else {
    box.disabled = true;
    hint.textContent = 'Shops print gift notes only while a festival season is on, and none is on right now. You can still add the box to your bag.';
  }
  field.append(label, box, hint);
  return field;
}

// Puts one of each product of a priced box in the bag, and (while gift messages are offered) keeps the box's note for
// each of its shops, so checkout fills it in. Shows one "Added to bag" toast. Returns how many products went in.
function addBoxToBag(boxName, priced, slug) {
  const lines = priced.groups.flatMap((group) => group.lines);
  let added = 0;
  for (const line of lines) if (addToCart(line.product_id).added) added += 1;
  if (added === 0) {
    playSound('error');
    showToast({ title: 'Nothing added', tone: 'neutral',
      body: 'Your bag is full, or it already holds 20 of these products. Open your bag to make room.',
      action: { label: 'View bag', onClick: () => { location.href = '/cart.html'; } } });
    return 0;
  }
  const notes = readGiftNotes();
  const note = (notes.boxes[slug] || '').trim();
  if (giftOptionsOn && note) {
    for (const group of priced.groups) notes.shops[group.shop_slug] = note;
    saveGiftNotes(notes);
  }
  playSound('add');
  showToast({
    title: 'Added to bag',
    body: `${boxName}: ${added} product${added === 1 ? '' : 's'} from ${priced.groups.length} shop${priced.groups.length === 1 ? '' : 's'}`,
    thumb: lines[0].photo_url || placeholderArt(lines[0].product_id),
    action: { label: 'View bag', onClick: () => { location.href = '/cart.html'; } },
  });
  return added;
}

// ---------- Build your own box ----------

// The products to pick from: giftable ones (newest first), or the ones matching the search words.
async function loadSuggestions(searchText) {
  const list = document.getElementById('pick-list');
  const heading = document.getElementById('pick-heading');
  const address = searchText
    ? '/api/products?limit=8&search=' + encodeURIComponent(searchText)
    : '/api/products?giftable=1&sort=newest&limit=8';
  heading.textContent = searchText ? `Products matching "${searchText}"` : 'Suggested gifts';
  try {
    const data = await api('GET', address);
    if (data.products.length === 0) {
      list.replaceChildren(make('li', 'muted', 'Nothing matches those words. Try other words, or clear the search to see the suggestions.'));
      return;
    }
    list.replaceChildren(...data.products.map(pickRow));
  } catch (error) {
    showMessage(giftPageMessage, error.message, 'error');
  }
}

// One product to pick: photo, name, "Shop · City", price, and "Add to box" (or "Take out" once it is in the box).
function pickRow(product) {
  const row = make('li', 'giftbox-pick');
  const words = make('div', 'giftbox-item-words');
  const link = make('a', 'giftbox-item-name', product.name);
  link.href = product.url;
  words.append(link, make('span', 'small', vendorLine(product)), make('span', 'giftbox-price', formatMoney(product.price)));
  const button = make('button', 'secondary small-button');
  button.type = 'button';
  button.dataset.pick = String(product.id);
  showPickState(button, readOwnBox().includes(product.id), product.name);
  button.addEventListener('click', () => togglePick(product.id, product.name));
  words.append(button);
  row.append(productPicture(product, 'giftbox-photo'), words);
  return row;
}

// The words and state of a pick button.
function showPickState(button, inBox, name) {
  button.textContent = inBox ? 'Take out' : 'Add to box';
  button.setAttribute('aria-pressed', inBox ? 'true' : 'false');
  button.setAttribute('aria-label', inBox ? `Take ${name} out of your box` : `Add ${name} to your box`);
}

// Puts a product in the customer's own box, or takes it out. A full box (6) says so.
function togglePick(productId, name) {
  const ids = readOwnBox();
  const count = document.getElementById('own-count');
  if (ids.includes(productId)) {
    saveOwnBox(ids.filter((id) => id !== productId));
  } else if (ids.length >= OWN_MOST) {
    count.textContent = `Your box is full (${OWN_MOST} products). Take one out first.`;
    return;
  } else {
    saveOwnBox([...ids, productId]);
  }
  document.querySelectorAll(`[data-pick="${productId}"]`).forEach((button) => showPickState(button, readOwnBox().includes(productId), name));
  drawOwnBox();
}

// "Your box": the picked products grouped by shop and priced by the server, how many more to pick, and the totals.
async function drawOwnBox() {
  const drawing = ++ownDrawCount;
  const ids = readOwnBox();
  const count = document.getElementById('own-count');
  const items = document.getElementById('own-items');
  const totals = document.getElementById('own-totals');
  const button = document.getElementById('own-add');
  button.disabled = true;
  if (ids.length === 0) {
    count.textContent = `Your box is empty. Pick ${OWN_FEWEST} to ${OWN_MOST} products.`;
    items.replaceChildren();
    totals.replaceChildren();
    return;
  }
  let priced;
  try {
    priced = await api('POST', '/api/cart', { items: ids.map((id) => ({ product_id: id, quantity: 1 })) });
  } catch (error) {
    showMessage(giftPageMessage, error.message, 'error');
    return;
  }
  if (drawing !== ownDrawCount) return; // a newer drawing started meanwhile
  const usable = priced.groups.reduce((sum, group) => sum + group.lines.length, 0);
  const more = OWN_FEWEST - usable;
  count.textContent = `${ids.length} of ${OWN_MOST} products picked.` + (more > 0 ? ` Pick ${more} more to add the box.` : '');
  const rows = priced.groups.flatMap((group) => group.lines.map((line) => ownRow(line, group)));
  rows.push(...priced.problems.map(problemRow));
  items.replaceChildren(...rows);
  if (priced.groups.length > 0) drawTotals(totals, priced, priced.problems.map((problem) => problem.name).filter(Boolean));
  else totals.replaceChildren();
  button.disabled = more > 0;
  ownPriced = priced;
}

// One picked product in "Your box", with "Take out".
function ownRow(line, group) {
  const row = make('li', 'giftbox-item');
  const words = make('div', 'giftbox-item-words');
  words.append(make('span', 'giftbox-item-name', line.name),
    make('span', 'small', group.city ? `${group.shop_name} · ${group.city}` : group.shop_name),
    make('span', 'giftbox-price', formatMoney(line.unit_price)), takeOutButton(line.product_id, line.name));
  row.append(productPicture({ id: line.product_id, name: line.name, photo_url: line.photo_url }, 'giftbox-photo'), words);
  return row;
}

// A picked product that cannot be bought now: the server's message and "Take out".
function problemRow(problem) {
  const row = make('li', 'giftbox-item is-unavailable');
  const words = make('div', 'giftbox-item-words');
  words.append(make('span', 'giftbox-skip small', problem.message), takeOutButton(problem.product_id, problem.name || 'this product'));
  row.append(words);
  return row;
}

// "Take out" for a product in "Your box".
function takeOutButton(productId, name) {
  const button = make('button', 'secondary small-button', 'Take out');
  button.type = 'button';
  button.setAttribute('aria-label', `Take ${name} out of your box`);
  button.addEventListener('click', () => togglePick(productId, name));
  return button;
}

// "Add your box to bag": only with at least 3 products that can be bought.
function addOwnBoxToBag() {
  if (!ownPriced) return;
  const usable = ownPriced.groups.reduce((sum, group) => sum + group.lines.length, 0);
  if (usable < OWN_FEWEST) return;
  const added = addBoxToBag('Your box', ownPriced, OWN_BOX_SLUG);
  if (added) document.getElementById('own-added').textContent = 'Your box is in your bag.';
}

document.addEventListener('DOMContentLoaded', loadGiftBoxPage);
