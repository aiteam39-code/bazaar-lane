// cart.js - the bag page (the kit says "bag"). The cart (product ids and quantities) is saved in this browser. The server prices it
// (POST /api/cart), so every price, shipping fee and total on this page is the server's. Grouped by shop:
// each shop's items, a FreeShippingMeter, its shipping (free at that shop's limit or more), its delivery estimate and its
// total, then the grand total (a RollingNumber). Remove asks once (ConfirmButton), then offers Undo in place.

const cartMessage = document.getElementById('message');
let latestAsk = 0; // only the answer to the newest question is drawn, when the quantity is changed quickly
let removedLines = []; // lines just removed, drawn in their old place with Undo for 8 seconds
let undoToFocus = null; // the product whose Undo button gets the keyboard focus after the bag is drawn again

// Asks the server to price the cart, then draws it.
async function loadCart() {
  const cart = readCart();
  if (cart.length === 0) return showEmptyCart();
  const ask = ++latestAsk;
  try {
    const priced = await api('POST', '/api/cart', { items: cart });
    if (ask !== latestAsk) return;
    clearMessage(cartMessage);
    showCart(priced);
  } catch (error) {
    if (ask === latestAsk) showMessage(cartMessage, error.message, 'error');
  }
}

// "Your bag is empty" (with Undo for a product just removed, so it can come back).
function showEmptyCart() {
  latestAsk++;
  document.getElementById('cart-groups').replaceChildren(...removedLines.map(removedShopGroup));
  focusUndo();
  document.getElementById('problems').classList.add('hidden');
  document.getElementById('cart-summary').classList.add('hidden');
  document.getElementById('cart-empty').classList.remove('hidden');
}

// Draws the products that need attention, one box per shop, and the totals.
function showCart(priced) {
  document.getElementById('cart-empty').classList.add('hidden');
  showProblems(priced.problems);
  const shopsShown = new Set(priced.groups.map((group) => group.shop_slug));
  const emptiedShops = removedLines.filter((removed) => !shopsShown.has(removed.shop_slug)).map(removedShopGroup);
  document.getElementById('cart-groups').replaceChildren(...priced.groups.map(shopGroup), ...emptiedShops);
  focusUndo();
  document.getElementById('sum-items').textContent = formatMoney(priced.items_total);
  document.getElementById('sum-shipping').textContent = priced.shipping_total === 0 ? 'Free' : formatMoney(priced.shipping_total);
  mountKit(document.getElementById('sum-grand'), IK.RollingNumber, {
    value: priced.grand_total / 100, format: (n) => formatMoney(Math.round(n * 100)), animateOnMount: false, live: true,
  });
  const canCheckOut = priced.problems.length === 0 && priced.groups.length > 0;
  document.getElementById('to-checkout').classList.toggle('hidden', !canCheckOut);
  document.getElementById('fix-first').classList.toggle('hidden', canCheckOut);
  document.getElementById('cart-summary').classList.toggle('hidden', priced.groups.length === 0 && priced.problems.length === 0);
}

// Products that cannot be bought as they are: the server's message, with Remove (and "Change to N" when only N are left).
function showProblems(problems) {
  const box = document.getElementById('problems');
  box.classList.toggle('hidden', problems.length === 0);
  document.getElementById('problem-list').replaceChildren(...problems.map((problem) => {
    const row = make('div', 'problem-row');
    row.append(make('p', '', problem.message));
    const buttons = make('div', 'actions');
    if (problem.left) buttons.append(cartButton(`Change to ${problem.left}`, '', () => setQuantity(problem.product_id, problem.left)));
    buttons.append(cartButton('Remove', 'secondary', () => removeFromCart(problem.product_id)));
    row.append(buttons);
    return row;
  }));
}

// One shop's box: its maker line ("Shop · City"), its products (a product just removed keeps its place with Undo),
// its items total, shipping and shop total.
function shopGroup(group) {
  const box = make('section', 'card cart-group');
  box.append(shopTitle(group));
  if (group.free_shipping_over !== null && group.shipping_fee > 0) box.append(freeShippingMeter(group));
  const rows = group.lines.map((line, place) => cartLine(line, group, place));
  for (const removed of removedLines.filter((r) => r.shop_slug === group.shop_slug).sort((a, b) => a.place - b.place)) {
    rows.splice(Math.min(removed.place, rows.length), 0, undoRow(removed));
  }
  box.append(...rows);
  box.append(totalRow('Items', formatMoney(group.items_total)));
  box.append(totalRow('Shipping', group.shipping === 0 ? 'Free shipping' : formatMoney(group.shipping)));
  box.append(make('p', 'muted small', `Arrives in ${group.delivery.from_days} to ${group.delivery.to_days} days`));
  box.append(totalRow(`Total from ${group.shop_name}`, formatMoney(group.total), 'shop-total'));
  return box;
}

// The kit's meter: "Add ₹500 more for free delivery" from this shop. Shipping is free when the items come to the
// shop's limit or more, so the meter aims exactly at the limit (₹499 in the bag, ₹999 limit -> "Add ₹500 more").
// The shop's name is already the box's heading, so it is not repeated here.
function freeShippingMeter(group) {
  const box = make('div', 'meter-slot');
  const meter = make('div');
  box.append(meter);
  mountKit(meter, IK.FreeShippingMeter, {
    subtotal: group.items_total / 100,
    threshold: group.free_shipping_over / 100,
    unlockedLabel: `Free delivery from ${group.shop_name} unlocked`,
  });
  return box;
}

// The shop's heading: "Chilli Lane Pantry · Jaipur", a link to its shop page.
function shopTitle(group) {
  const title = make('h2');
  const shopLink = make('a', '', vendorLine({ shop_name: group.shop_name, city: group.city }));
  shopLink.href = '/store/' + encodeURIComponent(group.shop_slug);
  title.append(shopLink);
  return title;
}

// The box of a shop whose last product was just removed: its heading and the Undo row, until Undo runs out.
function removedShopGroup(removed) {
  const box = make('section', 'card cart-group');
  box.append(shopTitle({ shop_name: removed.shop_name, city: removed.city, shop_slug: removed.shop_slug }), undoRow(removed));
  return box;
}

// One product in the bag: photo, name, price each, - quantity +, line total and Remove.
function cartLine(line, group, place) {
  const row = make('div', 'cart-line');
  const picture = productPicture(line, 'line-photo');
  const name = make('a', 'line-name', line.name);
  name.href = '/product/' + line.product_id;
  const details = make('div', 'line-details');
  details.append(name, make('p', 'muted small', `${formatMoney(line.unit_price)} each`));

  const quantity = make('div', 'qty-row');
  const stepper = make('span', 'stepper-slot');
  const most = Number.isInteger(line.max) ? Math.min(line.max, MOST_OF_ONE) : MOST_OF_ONE;
  const limitWords = line.max_reason === 'stock' ? `Only ${most} available` : `Max ${MOST_OF_ONE} per order`;
  mountKit(stepper, IK.QuantityStepper, {
    value: line.quantity, min: 1, max: most, size: 'sm', label: 'Quantity of ' + line.name,
    maxHint: limitWords, onChange: (count) => setQuantity(line.product_id, Math.min(count, most)),
  });
  const remove = make('span', 'remove-slot');
  mountKit(remove, IK.ConfirmButton, {
    label: 'Remove', confirmLabel: 'Remove item?', hint: `Press again to remove ${line.name} from your bag`,
    onConfirm: () => removeFromCart(line, group, place),
  });
  quantity.append(stepper, make('strong', 'line-total', formatMoney(line.line_total)), remove);

  row.append(picture, details, quantity);
  if (line.quantity >= most) row.append(limitNote(stepper, limitWords));
  return row;
}

// At the limit the + button is switched off and the line says why: "Only 3 available" (the shop's real stock) or
// "Max 20 per order".
function limitNote(stepper, words) {
  const note = make('p', 'small muted qty-limit', words);
  note.id = 'qty-limit-' + Math.random().toString(36).slice(2);
  requestAnimationFrame(() => {
    const plus = stepper.querySelector('.ik-qty-btn:last-of-type');
    if (!plus) return;
    plus.disabled = true;
    plus.setAttribute('aria-describedby', note.id);
  });
  return note;
}

// A row like "Items ...... Rs 580".
function totalRow(label, value, extraClass) {
  const row = make('div', 'total-row' + (extraClass ? ' ' + extraClass : ''));
  row.append(make('span', '', label), make('span', '', value));
  return row;
}

// A button with a click action.
function cartButton(text, style, onClick) {
  const button = make('button', style, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

// Sets how many of a product are in the cart (1 to 20), then prices the cart again.
function setQuantity(productId, quantity) {
  const cart = readCart();
  const line = cart.find((l) => l.product_id === productId);
  if (!line) return;
  line.quantity = Math.max(1, Math.min(MOST_OF_ONE, quantity));
  saveCart(cart);
  loadCart();
}

// Takes a product out of the bag, then prices the bag again. A line from a shop box (with its group and place)
// leaves "Removed <name>. Undo" in its own place for 8 seconds. (A problem row passes just the product id.)
function removeFromCart(lineOrId, group, place) {
  const productId = typeof lineOrId === 'object' ? lineOrId.product_id : lineOrId;
  const saved = readCart().find((l) => l.product_id === productId);
  saveCart(readCart().filter((l) => l.product_id !== productId));
  if (saved && group) rememberRemoved(lineOrId, group, place, saved);
  loadCart();
}

// Remembers a removed line (its saved cart entry, its shop and its place) and forgets it after 8 seconds.
function rememberRemoved(line, group, place, saved) {
  forgetRemoved(line.product_id);
  const removed = { product_id: line.product_id, name: line.name, saved, place,
    shop_slug: group.shop_slug, shop_name: group.shop_name, city: group.city };
  removed.timer = setTimeout(() => { forgetRemoved(removed.product_id); loadCart(); }, 8000);
  removedLines.push(removed);
  undoToFocus = removed.product_id;
}

// Stops offering Undo for this product.
function forgetRemoved(productId) {
  const old = removedLines.find((r) => r.product_id === productId);
  if (old) clearTimeout(old.timer);
  removedLines = removedLines.filter((r) => r.product_id !== productId);
}

// "Removed Hot Chilli Sauce. Undo", drawn where the line was. Undo puts the line back as it was.
function undoRow(removed) {
  const row = make('div', 'undo-row');
  row.setAttribute('role', 'status');
  const undo = cartButton('Undo', 'secondary', () => {
    const cart = readCart();
    if (!cart.some((l) => l.product_id === removed.product_id)) cart.push(removed.saved);
    saveCart(cart);
    forgetRemoved(removed.product_id);
    loadCart();
  });
  undo.dataset.undoFor = removed.product_id;
  undo.setAttribute('aria-label', `Undo: put ${removed.name} back in your bag`);
  row.append(make('span', '', `Removed ${removed.name}.`), undo);
  return row;
}

// After a Remove, the keyboard focus goes to that line's Undo button (the Remove button is gone).
function focusUndo() {
  if (undoToFocus === null) return;
  const button = document.querySelector(`[data-undo-for="${undoToFocus}"]`);
  undoToFocus = null;
  if (button) button.focus();
}

// If the cart changes in another tab, show the new cart here too.
window.addEventListener('storage', (event) => {
  if (event.key === CART_KEY) loadCart();
});

loadCart();
