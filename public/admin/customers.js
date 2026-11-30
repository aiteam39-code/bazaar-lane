// admin/customers.js - the Customers page: customer accounts (when there are any) and guest buyers grouped by email,
// each with their orders on request ("Show orders"). Refreshes every 5 seconds, but not while an order list is open.

const customerMessage = document.getElementById('message');
let customerWords = '';

// Loads both lists for the current search.
async function loadCustomers() {
  const asked = customerWords;
  try {
    const data = await api('GET', '/api/admin/customers?search=' + encodeURIComponent(asked));
    if (asked !== customerWords) return;
    clearLoadProblem(customerMessage);
    if (!dataChanged('customers', data)) return;
    drawAccounts(data);
    drawGuests(data.guests);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    forgetDrawnData('customers');
    showLoadProblem(customerMessage, error);
  }
}

// The accounts, or a plain sentence when there are none yet.
function drawAccounts(data) {
  const list = document.getElementById('account-list');
  if (data.account_count === 0) return list.replaceChildren(make('p', 'muted', 'No customer accounts yet.'));
  if (data.accounts.length === 0) return list.replaceChildren(make('p', 'muted', 'No account matches this search.'));
  list.replaceChildren(...data.accounts.map((account) => customerBox({
    title: account.name || account.email,
    lines: [account.email, account.phone, `Joined ${formatDateTime(account.created_at)}`].filter(Boolean),
    orders: account.orders, spent: account.spent, query: 'account=' + account.id,
  })));
}

// The guest buyers, or a plain sentence.
function drawGuests(guests) {
  const list = document.getElementById('guest-list');
  if (guests.length === 0) return list.replaceChildren(make('p', 'muted', customerWords ? 'No guest buyer matches this search.' : 'No guest orders yet.'));
  list.replaceChildren(...guests.map((guest) => customerBox({
    title: guest.name, lines: [guest.email, guest.phone, `Last order ${formatDateTime(guest.last_order_at)}`],
    orders: guest.orders, spent: guest.spent, query: 'email=' + encodeURIComponent(guest.email), guest: true,
  })));
}

// One customer: name, details, orders and spent, and "Show orders".
function customerBox(person) {
  const box = make('article', 'customer-row');
  const top = make('div', 'card-top');
  top.append(make('h3', '', person.title));
  if (person.guest) top.append(make('span', 'badge badge-rejected', 'Guest'));
  box.append(top, make('p', 'muted small', person.lines.join(' · ')));
  box.append(make('p', 'small', `${person.orders} order${person.orders === 1 ? '' : 's'} · spent ${formatMoney(person.spent)}`));
  if (person.orders > 0) {
    const holder = make('div');
    const button = make('button', 'secondary', 'Show orders');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => toggleOrders(button, holder, person.query));
    box.append(button, holder);
  }
  return box;
}

// Shows (or hides again) one customer's orders. While a list is open, the page does not refresh (data-busy).
async function toggleOrders(button, holder, query) {
  if (button.getAttribute('aria-expanded') === 'true') {
    holder.replaceChildren();
    delete holder.dataset.busy;
    button.setAttribute('aria-expanded', 'false');
    button.textContent = 'Show orders';
    return;
  }
  try {
    const data = await api('GET', '/api/admin/customers/orders?' + query);
    const list = make('ul', 'plain-list');
    for (const order of data.orders) {
      const parts = order.parts.map((part) => `${part.shop_name}: ${ORDER_STATUS_WORDS[part.status] || part.status}`).join(', ');
      const item = make('li', 'small');
      const link = make('a', '', order.code);
      link.href = '/admin/orders.html?q=' + encodeURIComponent(order.code);
      item.append(link, document.createTextNode(` · ${formatDateTime(order.created_at)} · ${formatMoney(order.grand_total)} · ${parts}`));
      list.append(item);
    }
    holder.replaceChildren(list);
    holder.dataset.busy = 'yes';
    button.setAttribute('aria-expanded', 'true');
    button.textContent = 'Hide orders';
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(customerMessage, error.message, 'error');
  }
}

// Search: Enter or the Search button. Empty shows everyone (the newest 200 of each list).
document.getElementById('customer-search').addEventListener('submit', (event) => {
  event.preventDefault();
  customerWords = document.getElementById('customer-words').value.trim();
  forgetDrawnData('customers');
  loadCustomers();
});

refreshEvery5Seconds(loadCustomers);
