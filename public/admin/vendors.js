// admin/vendors.js - the Vendor performance page: one row per shop with its sales, orders, rating, cancellation rate,
// late-delivery rate and complaints, sortable by any column. The server counts everything; this page only shows it.
// Refreshes every 5 seconds.

const vendorMessage = document.getElementById('message');
const VENDOR_COLUMNS = [
  ['shop_name', 'Shop'], ['sales', 'Total sales'], ['orders', 'Orders'], ['rating', 'Rating'],
  ['cancel_rate', 'Cancellation rate'], ['late_rate', 'Late-delivery rate'], ['complaints', 'Complaints'],
];
const SHOP_STATUS_WORDS = { active: 'Open', suspended: 'Suspended', rejected: 'Not approved' };
let vendorSort = { sort: 'sales', dir: 'desc' };

// Loads the shops in the chosen order and draws the table.
async function loadVendors() {
  try {
    const data = await api('GET', `/api/admin/vendor-performance?sort=${vendorSort.sort}&dir=${vendorSort.dir}`);
    clearLoadProblem(vendorMessage);
    if (!dataChanged('vendors', data)) return;
    drawVendorHead();
    document.getElementById('vendor-rows').replaceChildren(...data.shops.map(vendorRow));
    document.getElementById('vendor-empty').classList.toggle('hidden', data.shops.length > 0);
    drawDefinitions(data.definitions);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('vendors');
    showLoadProblem(vendorMessage, error);
  }
}

// The column names, each a button that sorts by it. The sorted one says which way (aria-sort and words).
function drawVendorHead() {
  const cells = VENDOR_COLUMNS.map(([key, words]) => {
    const cell = make('th');
    cell.scope = 'col';
    const button = make('button', 'sort-button', words);
    button.type = 'button';
    if (vendorSort.sort === key) {
      const up = vendorSort.dir === 'asc';
      cell.setAttribute('aria-sort', up ? 'ascending' : 'descending');
      button.append(make('span', 'sort-words', up ? ' (low to high)' : ' (high to low)'));
    }
    button.addEventListener('click', () => sortVendorsBy(key));
    cell.append(button);
    return cell;
  });
  document.getElementById('vendor-head').replaceChildren(...cells);
}

// Sorts by a column: a new column starts high to low (names A to Z); the same column turns round.
function sortVendorsBy(key) {
  if (vendorSort.sort === key) vendorSort.dir = vendorSort.dir === 'asc' ? 'desc' : 'asc';
  else vendorSort = { sort: key, dir: key === 'shop_name' ? 'asc' : 'desc' };
  forgetDrawnData('vendors');
  loadVendors().then(() => {
    const again = [...document.querySelectorAll('#vendor-head .sort-button')][VENDOR_COLUMNS.findIndex(([k]) => k === key)];
    if (again) again.focus(); // keyboard users stay on the column they pressed
  });
}

// "12.5% (1 of 8)", or "No data yet" when there is nothing to divide by.
function rateWords(rate, part, whole) {
  return rate === null ? 'No data yet' : `${rate}% (${part} of ${whole})`;
}

// One shop's row.
function vendorRow(shop) {
  const row = make('tr');
  const name = make('td');
  const link = make('a', '', shop.shop_name);
  link.href = '/store/' + encodeURIComponent(shop.slug);
  name.append(link, make('span', 'muted small', ` · ${shop.city || 'no city'} · ${SHOP_STATUS_WORDS[shop.status] || shop.status}`));
  row.append(
    name,
    make('td', '', formatMoney(shop.sales)),
    make('td', '', String(shop.orders)),
    make('td', '', shop.rating === null ? 'No reviews yet' : `${shop.rating} of 5 (${shop.review_count})`),
    make('td', '', rateWords(shop.cancel_rate, shop.cancelled, shop.orders)),
    make('td', '', rateWords(shop.late_rate, shop.late, shop.shipped)),
    make('td', '', `${shop.complaints} (${shop.help_requests} help, ${shop.reports} reports)`),
  );
  return row;
}

// The definitions under the table, from the server (the same rules it counted with).
function drawDefinitions(definitions) {
  const items = [];
  for (const [term, meaning] of definitions) items.push(make('dt', '', term), make('dd', '', meaning));
  document.getElementById('definitions').replaceChildren(...items);
}

refreshEvery5Seconds(loadVendors);
