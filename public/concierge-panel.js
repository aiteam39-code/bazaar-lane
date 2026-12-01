// concierge-panel.js - the gift concierge's results, shared by the home page panel and the /concierge page.
// The server (POST /api/concierge) chooses the products, prices them and works out shipping and totals; this file only
// draws the answer. Everything that came from the server or a model is put on the page with textContent.
// "Add all to bag" uses the usual bag in this browser (readCart / saveCart in common.js), one of each, then opens the bag.

const CONCIERGE_NO_MATCH = "We couldn't find a good match. Try mentioning who it's for, or a budget.";
let conciergeRun = 0; // the newest question wins when someone asks twice quickly

// Asks the server and draws the answer (or the loading state, or a friendly problem) in "region".
async function askConcierge(query, region) {
  const text = String(query || '').trim();
  if (text.length < 3) { drawConciergeMessage(region, 'Tell us a little about what you are looking for.'); return; }
  const run = ++conciergeRun;
  drawConciergeLoading(region);
  try {
    const answer = await api('POST', '/api/concierge', { query: text });
    if (run === conciergeRun) drawConciergeAnswer(region, answer);
  } catch (error) {
    if (run === conciergeRun) drawConciergeMessage(region, error.message);
  } finally {
    if (run === conciergeRun) region.setAttribute('aria-busy', 'false');
  }
}

// A calm skeleton and the words "Finding gifts from our makers..." (the CSS stops the shimmer with reduced motion).
function drawConciergeLoading(region) {
  region.setAttribute('aria-busy', 'true');
  const box = make('div', 'concierge-skeleton');
  box.setAttribute('role', 'status');
  box.append(make('p', 'concierge-skeleton-text', 'Finding gifts from our makers...'));
  const cards = make('div', 'concierge-skeleton-cards');
  cards.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i++) cards.append(make('span', 'concierge-skeleton-card'));
  box.append(cards);
  region.replaceChildren(box);
}

function drawConciergeMessage(region, text) {
  region.replaceChildren(make('p', 'concierge-empty', text));
}

// Draws the intro, the picks (photo, name, maker and city, price, reason, View), the totals and "Add all to bag".
function drawConciergeAnswer(region, answer) {
  const picks = answer.picks || [];
  if (picks.length === 0) {
    const none = [make('p', 'concierge-empty', CONCIERGE_NO_MATCH)];
    if (answer.unavailable && answer.note) none.push(make('p', 'small muted', answer.note));
    region.replaceChildren(...none);
    return;
  }
  const parts = [];
  if (answer.intro) parts.push(make('p', 'concierge-lead', answer.intro));
  // only say an AI chose them when the AI really did
  if (answer.mode === 'ai') parts.push(make('p', 'small muted', 'Chosen by AI from products that are in stock. Prices and stock come from our database.'));
  if (answer.note) parts.push(make('p', 'small muted', answer.note));
  const list = make('ul', 'concierge-cards');
  for (const pick of picks) list.append(conciergeCard(pick, answer.mode));
  parts.push(list);
  if (answer.cart) parts.push(conciergeTotals(answer.cart, picks));
  region.replaceChildren(...parts);
}

function conciergeCard(pick, mode) {
  const item = make('li', 'concierge-card');
  const photoLink = make('a', 'concierge-card-photo');
  photoLink.href = pick.url;
  photoLink.tabIndex = -1;
  photoLink.setAttribute('aria-hidden', 'true');
  photoLink.append(productPicture(pick, 'product-photo'));
  const title = make('h3', 'concierge-card-name');
  const link = make('a', '', pick.name);
  link.href = pick.url;
  title.append(link);
  const maker = make('p', 'concierge-card-maker small muted', `${pick.shop_name} · ${pick.city}`);
  const price = make('p', 'price', formatMoney(pick.price));
  item.append(photoLink, title, maker, price);
  if (pick.reason) item.append(make('p', 'concierge-reason', pick.reason));
  const view = make('a', 'button secondary concierge-view', 'View');
  view.href = pick.url;
  view.setAttribute('aria-label', 'View ' + pick.name);
  item.append(view);
  return item;
}

// The bag as the server priced it: each maker's items and delivery, the grand total, and the Add all button.
function conciergeTotals(cart, picks) {
  const box = make('div', 'concierge-totals');
  box.append(make('h3', 'concierge-totals-title', 'Your bag from these makers'));
  for (const group of cart.groups) {
    const row = make('p', 'concierge-total-row');
    row.append(make('span', '', `${group.shop_name} · ${group.city}`),
      make('span', 'concierge-total-money', `${formatMoney(group.items_total)} + ${group.shipping === 0 ? 'free delivery' : 'delivery ' + formatMoney(group.shipping)}`));
    box.append(row);
  }
  const total = make('p', 'concierge-total-row concierge-grand');
  total.append(make('span', '', 'Total with delivery'), make('span', 'concierge-total-money', formatMoney(cart.grand_total)));
  box.append(total);
  const button = make('button', 'concierge-add-all', 'Add all to bag');
  button.type = 'button';
  button.addEventListener('click', () => addAllToBag(picks));
  box.append(button);
  return box;
}

// Puts one of each pick in the bag (a product already there stays as it is) and opens the bag.
function addAllToBag(picks) {
  const cart = readCart();
  for (const pick of picks) {
    if (cart.some((line) => line.product_id === pick.product_id)) continue;
    if (cart.length >= MOST_LINES) break;
    cart.push({ product_id: pick.product_id, quantity: 1 });
  }
  saveCart(cart);
  window.location.href = '/cart.html';
}

// The home page panel: a form, three example chips and the result region.
function startConciergePanel() {
  const panel = document.getElementById('concierge-panel');
  if (!panel) return;
  const form = panel.querySelector('form');
  const input = panel.querySelector('input[name=query]');
  const region = panel.querySelector('.concierge-region');
  const run = () => askConcierge(input.value, region);
  form.addEventListener('submit', (event) => { event.preventDefault(); run(); });
  for (const chip of panel.querySelectorAll('button.chip')) {
    chip.addEventListener('click', () => { input.value = chip.textContent; run(); });
  }
}
startConciergePanel();
