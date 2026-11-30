// fulfilment-tables.js - the fulfilment team's tables and one-time changes to older tables (db.js calls
// addFulfilmentTables() while it sets the database up, inside its set-up transaction). Every step can run again safely:
// a table or column that exists is left alone, and a widened rule is only rewritten while it is still the old one.
//
// What it adds:
//   - the status out_for_delivery (seller_orders.status and status_log.status may now hold it)
//   - return_requests, return_items and return_refunds: returns after delivery (routes/returns.js)
//   - ledger type return_reversal and ledger.return_request_id: a return takes back the seller's earning for the
//     returned items (minus the commission on them), booked once per return
//   - notifications: the seller's in-app notifications (notifications.js)

const ORDER_STATUSES = ['pending_payment', 'placed', 'accepted', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'rejected', 'cancelled'];
const LEDGER_TYPES = ['earning', 'commission_owed', 'payout', 'return_reversal'];

const TABLES_SQL = `
  -- A customer's return of some items of one delivered shop's part. status: requested (waiting for the shop),
  -- accepted or declined (by the shop, a decline needs a reason), received (the shop has the items back; the refund
  -- is made now, or for cash on delivery recorded for the admin to pay), refunded (the money went back).
  -- refund_amount = the returned items at the prices copied into the order (shipping and gift wrap are not returned).
  -- commission_reversed = the commission on those items, which the platform gives back too.
  CREATE TABLE IF NOT EXISTS return_requests (
    id SERIAL PRIMARY KEY,
    seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id),
    seller_id INTEGER NOT NULL REFERENCES sellers(id),
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'accepted', 'declined', 'received', 'refunded')),
    reason TEXT NOT NULL,
    decline_reason TEXT,
    refund_amount INTEGER NOT NULL CHECK (refund_amount > 0),
    commission_reversed INTEGER NOT NULL DEFAULT 0 CHECK (commission_reversed >= 0),
    refund_method TEXT NOT NULL CHECK (refund_method IN ('online', 'cod')),
    restocked INTEGER NOT NULL DEFAULT 0 CHECK (restocked IN (0, 1)),
    created_at TEXT NOT NULL,
    decided_at TEXT,
    received_at TEXT,
    refunded_at TEXT
  );
  -- Only one return in progress per shop's part at a time.
  CREATE UNIQUE INDEX IF NOT EXISTS return_one_open_per_part ON return_requests(seller_order_id)
    WHERE status IN ('requested', 'accepted', 'received');
  CREATE INDEX IF NOT EXISTS return_requests_by_seller ON return_requests(seller_id, status);

  -- The items of one return and how many of each (amount = unit price copied into the order x quantity).
  CREATE TABLE IF NOT EXISTS return_items (
    id SERIAL PRIMARY KEY,
    return_request_id INTEGER NOT NULL REFERENCES return_requests(id),
    order_item_id INTEGER NOT NULL REFERENCES order_items(id),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
    amount INTEGER NOT NULL CHECK (amount >= 0),
    UNIQUE (return_request_id, order_item_id)
  );

  -- The money back for one return: return_request_id is UNIQUE, so a return is refunded only once.
  -- online: refunded through the payment provider (payment_id), status paid at once.
  -- cod: the customer paid cash, so the refund is recorded as due and the admin marks it paid (paid_note says how).
  CREATE TABLE IF NOT EXISTS return_refunds (
    id SERIAL PRIMARY KEY,
    return_request_id INTEGER NOT NULL UNIQUE REFERENCES return_requests(id),
    seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id),
    payment_id INTEGER REFERENCES payments(id),
    method TEXT NOT NULL CHECK (method IN ('online', 'cod')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL CHECK (status IN ('due', 'paid')),
    provider_ref TEXT,
    paid_note TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT
  );
  CREATE INDEX IF NOT EXISTS return_refunds_by_payment ON return_refunds(payment_id);

  -- A seller's in-app notifications (new order, return request, help request, payout). read_at is empty until read.
  CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    seller_id INTEGER NOT NULL REFERENCES sellers(id),
    kind TEXT NOT NULL CHECK (kind IN ('new_order', 'return_request', 'help_request', 'payout')),
    message TEXT NOT NULL,
    link TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS notifications_by_seller ON notifications(seller_id, id);

  ALTER TABLE ledger ADD COLUMN IF NOT EXISTS return_request_id INTEGER REFERENCES return_requests(id);
  CREATE UNIQUE INDEX IF NOT EXISTS ledger_one_reversal_per_return ON ledger(return_request_id) WHERE return_request_id IS NOT NULL;
`;

// Adds the tables above and widens the older rules. db is db.js's db object.
async function addFulfilmentTables(db) {
  await db.exec(TABLES_SQL);
  await widenCheck(db, 'seller_orders', 'status', ORDER_STATUSES);
  await widenCheck(db, 'status_log', 'status', ORDER_STATUSES);
  await widenCheck(db, 'ledger', 'type', LEDGER_TYPES);
  await allowManyReturnReversals(db);
}

// Replaces the CHECK rule "column IN (...)" of one table with one that also allows the new values. It only acts while
// the rule does not mention the last new value yet, so it runs once. Rows are not touched (every old value is still
// allowed), and Postgres checks every row against the new rule as it is added.
async function widenCheck(db, table, column, values) {
  const rules = await db.all(`
    SELECT conname AS name, pg_get_constraintdef(oid) AS rule FROM pg_constraint
    WHERE conrelid = to_regclass(?) AND contype = 'c'`, table);
  const old = rules.filter((r) => r.rule.includes(`(${column} = ANY`) || r.rule.includes(`${column} IN`));
  if (old.length === 1 && values.every((value) => old[0].rule.includes(`'${value}'`))) return; // already wide enough
  for (const rule of old) await db.exec(`ALTER TABLE ${table} DROP CONSTRAINT ${rule.name}`);
  const list = values.map((value) => `'${value}'`).join(', ');
  await db.exec(`ALTER TABLE ${table} ADD CONSTRAINT ${table}_${column}_check CHECK (${column} IN (${list}))`);
}

// The ledger's "one booking per order and type" rule stays for earnings and commission owed, but a part can have
// more than one return over time, so return reversals are left out of it (each return is booked once by its own rule).
async function allowManyReturnReversals(db) {
  const index = await db.get("SELECT indexdef FROM pg_indexes WHERE indexname = 'ledger_one_booking_per_order'");
  if (index && index.indexdef.includes('return_reversal')) return;
  await db.exec('DROP INDEX IF EXISTS ledger_one_booking_per_order');
  await db.exec(`CREATE UNIQUE INDEX ledger_one_booking_per_order ON ledger(seller_order_id, type)
    WHERE seller_order_id IS NOT NULL AND type <> 'return_reversal'`);
}

module.exports = { addFulfilmentTables, ORDER_STATUSES, LEDGER_TYPES };
