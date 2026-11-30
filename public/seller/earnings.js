// seller/earnings.js - the seller's own money: the balance (a RollingNumber; "You owe ₹N" when it is below 0), the
// breakdown (gross sales, commission, net earnings, cash kept, return adjustments, paid out, pending settlement), each
// delivered order with its calculation and payout status, the payout history, and the rate they get today and why.
// Every number comes from the server; the page only shows it. Refreshes every 5 seconds.

const earningsMessage = document.getElementById('message');
const openCalculations = new Set(); // the orders whose calculation is open (kept open when the table is drawn again)

async function loadEarnings() {
  try {
    const [data, summary] = await Promise.all([api('GET', '/api/seller/earnings'), api('GET', '/api/seller/earnings/summary')]);
    clearLoadProblem(earningsMessage);
    if (!dataChanged('earnings', { data, summary })) return;
    mountKit(document.getElementById('balance'), IK.RollingNumber, { value: data.balance / 100, format: (n) => formatMoney(Math.round(n * 100)), animateOnMount: false });
    document.getElementById('balance-words').textContent = data.balance < 0 ? `You owe ${formatMoney(-data.balance)} in commission from cash-on-delivery orders.`
      : data.balance > 0 ? 'The marketplace owes you this. It is paid out by the admin.' : 'Nothing owed either way.';
    const rate = data.rate;
    document.getElementById('rate-line').textContent = `Your commission on new orders: ${rate.bps / 100}% (${rate.why === 'early bird' ? 'early bird until ' + formatDateTime(rate.until) : rate.why}).`;
    showSchedule(data);
    // Nothing booked yet (for example a shop waiting for approval): one friendly line instead of empty tables.
    const nothingYet = summary.orders.length === 0 && summary.payouts.length === 0 && summary.adjustments.length === 0;
    document.getElementById('so-far').textContent = formatMoney(Math.max(data.balance, 0));
    document.getElementById('first-payout').classList.toggle('hidden', !nothingYet);
    document.getElementById('history').classList.toggle('hidden', nothingYet);
    document.getElementById('breakdown').classList.toggle('hidden', nothingYet);
    showBreakdown(summary.totals);
    showOrders(summary.orders);
    showAdjustments(summary.adjustments);
    document.getElementById('payout-list').replaceChildren(...summary.payouts.map((p) => make('li', '', `${formatDateTime(p.created_at)} · ${formatMoney(p.amount)} · ${p.note}`)));
    document.getElementById('no-payouts').classList.toggle('hidden', summary.payouts.length > 0);
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showLoadProblem(earningsMessage, error);
  }
}

// When payouts happen, and a worked example with this shop's rate today: "₹1,000 order → ₹100 commission → ₹900 to you".
function showSchedule(data) {
  if (data.payout_schedule) document.getElementById('schedule-line').textContent = data.payout_schedule;
  const example = data.example;
  if (!example) return;
  document.getElementById('example-line').textContent =
    `For example, at ${example.rate_bps / 100}%: ${formatMoney(example.order)} order → ${formatMoney(example.commission)} commission → ${formatMoney(example.to_you)} to you (shipping is yours too).`;
}

// The breakdown tiles and the sum that ties them together.
function showBreakdown(totals) {
  const tiles = [
    moneyTile('Gross sales', totals.gross_sales),
    moneyTile('Commission', totals.commission),
    moneyTile('Net earnings', totals.net_earnings),
    moneyTile('Cash you kept', totals.cash_kept, 'Cash-on-delivery orders'),
  ];
  if (totals.adjustments !== 0) tiles.push(moneyTile('Return adjustments', totals.adjustments));
  tiles.push(moneyTile('Paid out', totals.paid_out), moneyTile(totals.balance < 0 ? 'You owe' : 'Pending settlement', Math.abs(totals.balance)));
  document.getElementById('breakdown-tiles').replaceChildren(...tiles);
  const adjustments = totals.adjustments !== 0 ? ` ${totals.adjustments < 0 ? '-' : '+'} return adjustments ${formatMoney(Math.abs(totals.adjustments))}` : '';
  document.getElementById('breakdown-sum').textContent =
    `Net earnings ${formatMoney(totals.net_earnings)} - cash you kept ${formatMoney(totals.cash_kept)}${adjustments} - paid out ${formatMoney(totals.paid_out)} = `
    + (totals.balance < 0 ? `you owe ${formatMoney(-totals.balance)}.` : `pending settlement ${formatMoney(totals.balance)}.`);
}

// One tile with an amount (and a short note).
function moneyTile(label, paise, note) {
  const box = make('div', 'tile');
  box.append(make('p', 'tile-label', label), make('p', 'kpi tile-value', formatMoney(paise)));
  if (note) box.append(make('p', 'small muted', note));
  return box;
}

// The payout status of one order, in words.
function payoutWords(order) {
  if (order.payout === 'paid') return 'Paid';
  if (order.payout === 'part_paid') return `Part paid (${formatMoney(order.paid_amount)})`;
  if (order.payout === 'cash') return 'Cash kept by you';
  if (order.payout === 'nothing_due') return 'Nothing due';
  return 'Waiting for payout';
}

// The table of delivered orders: what each one made, its payout status, and a button to show its calculation.
function showOrders(orders) {
  const table = document.getElementById('order-table');
  const head = make('tr');
  for (const word of ['Order', 'Paid by', 'Gross', 'Rate', 'Commission', 'Net', 'Payout', 'Calculation']) head.append(make('th', '', word));
  const rows = [head];
  for (const order of orders) {
    const row = make('tr');
    const key = String(order.part_id);
    const button = make('button', 'secondary small-button', openCalculations.has(key) ? 'Hide' : 'Show');
    button.type = 'button';
    button.setAttribute('aria-expanded', String(openCalculations.has(key)));
    button.setAttribute('aria-label', `Calculation for ${order.code}`);
    const cell = make('td');
    cell.append(button);
    row.append(make('td', '', order.code), make('td', '', order.payment_method === 'cod' ? 'Cash' : 'Online'),
      make('td', 'number', formatMoney(order.gross)), make('td', 'number', `${order.commission_bps / 100}%`),
      make('td', 'number', formatMoney(order.commission)), make('td', 'number', formatMoney(order.net)), make('td', '', payoutWords(order)), cell);
    const detailRow = make('tr', 'calculation-row');
    const detailCell = make('td');
    detailCell.colSpan = 8;
    detailRow.append(detailCell);
    detailRow.classList.toggle('hidden', !openCalculations.has(key));
    if (openCalculations.has(key)) drawCalculation(order, detailCell);
    button.addEventListener('click', () => {
      const open = !openCalculations.has(key);
      if (open) openCalculations.add(key); else openCalculations.delete(key);
      button.textContent = open ? 'Hide' : 'Show';
      button.setAttribute('aria-expanded', String(open));
      detailRow.classList.toggle('hidden', !open);
      if (open) drawCalculation(order, detailCell);
    });
    rows.push(row, detailRow);
  }
  table.replaceChildren(...rows);
  document.getElementById('no-orders').classList.toggle('hidden', orders.length > 0);
}

// One order's calculation, step by step. It asks the server for the order's full breakdown (with any returns); if
// that is not available, it shows the same steps from the numbers the earnings summary already gave.
async function drawCalculation(order, cell) {
  cell.replaceChildren(make('p', 'small muted', 'Loading the calculation...'));
  let breakdown = null;
  try {
    breakdown = await api('GET', `/api/seller/orders/${order.part_id}/breakdown`);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
  }
  const lines = [
    `Items ${formatMoney(order.items_total)} + shipping ${formatMoney(order.shipping)}${order.gift_wrap ? ' + gift wrap ' + formatMoney(order.gift_wrap) : ''} = ${formatMoney(order.gross)}`,
    breakdown ? 'Commission: ' + breakdown.commission_formula
      : `Commission: ${formatMoney(order.items_total)} x ${order.commission_bps / 100}% = ${formatMoney(order.commission)} (on the items only, rounded to the nearest paisa)`,
    `Your share: ${formatMoney(order.gross)} - ${formatMoney(order.commission)} = ${formatMoney(order.net)}`,
    order.payment_method === 'cod'
      ? `Cash on delivery: you collected ${formatMoney(order.gross)} yourself, so ${formatMoney(order.commission)} commission came off your balance.`
      : `Paid online: the marketplace holds the money and owes you ${formatMoney(order.booked)}. Payout: ${payoutWords(order)}.`,
  ];
  if (breakdown) {
    for (const item of breakdown.returns || []) {
      lines.push(`Return ${item.id} (${item.status}): ${formatMoney(item.refund_amount)} back to the customer, of which you give back ${formatMoney(item.shop_gives_back)} and the marketplace ${formatMoney(item.commission_reversed)}.`);
    }
    if ((breakdown.returns || []).length) lines.push(`Your share after returns: ${formatMoney(breakdown.result.shop_net)}`);
  }
  const list = make('ul', 'plain-list small calculation');
  list.append(...lines.map((line) => make('li', '', line)));
  cell.replaceChildren(list);
}

// Return adjustments (and any other ledger line that is not an order or a payout).
function showAdjustments(adjustments) {
  document.getElementById('adjustment-box').classList.toggle('hidden', adjustments.length === 0);
  document.getElementById('adjustment-list').replaceChildren(...adjustments.map((a) =>
    make('li', '', `${formatDateTime(a.created_at)} · ${a.code || ''} · ${a.amount < 0 ? '-' : '+'}${formatMoney(Math.abs(a.amount))} · ${a.note}`)));
}

refreshEvery5Seconds(loadEarnings);
