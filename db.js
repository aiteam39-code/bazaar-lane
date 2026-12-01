// db.js - the database: Postgres. Live, the app uses the Supabase database named in the DATABASE_URL environment
// variable (a secret: it is set in Netlify's settings, never written in code). On a laptop with no DATABASE_URL, the app
// starts its own small Postgres in the pgdata folder (the embedded-postgres package), so `npm run dev` works offline.
// Every query waits for the database:  await db.get(sql, ...values)  (one row or undefined),  await db.all(...)
// (every row),  await db.run(...)  ({ changes, lastInsertRowid }),  await db.tx(async () => { ... })  (one transaction:
// every query inside it, even in other functions it calls, belongs to it; a thrown error undoes all of it).
// SQL is written with ? for each value, as before; db.js turns it into Postgres's $1, $2 ...
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const pg = require('pg');
const { rupees } = require('./money');

// Numbers come back as JavaScript numbers (whole paise fit easily), and true/false as 1/0 like the rest of the code.
pg.types.setTypeParser(20, (value) => Number(value));    // bigint (COUNT, SUM)
pg.types.setTypeParser(1700, (value) => Number(value));  // numeric (AVG, ROUND)
pg.types.setTypeParser(16, (value) => (value === 't' ? 1 : 0)); // boolean

const LOCAL_DIR = process.env.DB_DIR || path.join(__dirname, 'pgdata'); // the laptop's own database folder
const LOCAL_PORT = Number(process.env.DB_PORT) || 54329;
const LOCAL_URL = `postgres://bazaar:bazaar-local@127.0.0.1:${LOCAL_PORT}/bazaar`;
// Live, the address comes from DATABASE_URL, or from SUPABASE_DATABASE_URL, which Netlify's Supabase extension sets.
if (!process.env.DATABASE_URL && /^postgres/.test(process.env.SUPABASE_DATABASE_URL || "")) process.env.DATABASE_URL = process.env.SUPABASE_DATABASE_URL;
const IS_LOCAL = !process.env.DATABASE_URL;
const DB_LABEL = IS_LOCAL ? `the local database in ${LOCAL_DIR}` : 'the database in DATABASE_URL';

let pool = null;
const transactionClient = new AsyncLocalStorage(); // the connection of the transaction we are inside, if any

// ---------- Connecting ----------

// Starts the laptop's own Postgres (once), creating its folder and database the first time.
let localServer = null;
async function startLocalPostgres() {
  const EmbeddedPostgres = require('embedded-' + 'postgres').default; // only on a laptop, never in the live function
  const firstTime = !fs.existsSync(path.join(LOCAL_DIR, 'PG_VERSION'));
  localServer = new EmbeddedPostgres({
    databaseDir: LOCAL_DIR, user: 'bazaar', password: 'bazaar-local', port: LOCAL_PORT, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C', '--locale-provider=icu', '--icu-locale=und'], onLog: () => {}, onError: () => {},
  });
  if (firstTime) await localServer.initialise();
  await localServer.start();
  if (firstTime) await localServer.createDatabase('bazaar');
}

// Stops the laptop's Postgres (tests use this; a running app keeps it until it ends).
async function close() {
  if (pool) await pool.end();
  pool = null;
  if (localServer) await localServer.stop();
  localServer = null;
}

// The pool of connections, made on first use and then kept for the life of this process (live: one Netlify function
// instance answers many requests one after another and reuses it). Live, each instance needs only a few connections:
// Supabase's pooler (DATABASE_URL on port 6543) shares them out between all instances.
function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL || LOCAL_URL;
    const ssl = /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
    pool = new pg.Pool({
      connectionString: url, ssl, max: Number(process.env.DB_POOL_SIZE) || (IS_LOCAL ? 10 : 3),
      idleTimeoutMillis: IS_LOCAL ? 10000 : 30000, // an unused connection is closed after a while
      connectionTimeoutMillis: 10000, // give up (with an error) rather than wait for ever for a connection
    });
    // A connection the database closed while it was unused (for example after the function slept) is simply dropped;
    // without this, the error would stop the whole app.
    pool.on('error', (err) => console.error('A database connection closed:', err.message));
  }
  return pool;
}

// On Vercel many copies of the app run at once and a sleeping copy cannot close its idle connections, which used up
// Supabase's pooler (EMAXCONN). So there each statement (or transaction) opens its own short connection and closes it
// straight away: Supabase's transaction pooler (port 6543) is made for exactly this.
const SERVERLESS = Boolean(process.env.VERCEL);

// A fresh single connection (serverless only).
async function openClient() {
  const url = process.env.DATABASE_URL || LOCAL_URL;
  const ssl = /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
  const client = new pg.Client({ connectionString: url, ssl, connectionTimeoutMillis: 10000 });
  client.on('error', (err) => console.error('A database connection closed:', err.message));
  await client.connect();
  return client;
}

// Runs work(client) on a one-off connection that is always closed afterwards (serverless), or on the shared pool.
async function withConnection(work) {
  if (!SERVERLESS) return work(getPool());
  const client = await openClient();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// ---------- Running SQL ----------

// Tables whose rows have no numeric id (an INSERT into them does not ask for one back).
const NO_ID = new Set(['settings', 'product_views', 'phone_codes', 'sessions', 'photos']);

// Turns the SQL the app writes into Postgres SQL: ? -> $1 $2 ..., LIKE -> ILIKE (letter case ignored, as before),
// "x COLLATE NOCASE" -> lower(x), "INSERT OR IGNORE" -> ON CONFLICT DO NOTHING, and an INSERT gets RETURNING id.
function toPostgres(sql) {
  let text = sql.replace(/([\w.]+) COLLATE NOCASE/g, 'lower($1)').replace(/\bLIKE\b/g, 'ILIKE');
  const ignore = /^\s*INSERT OR IGNORE INTO/i.test(text);
  if (ignore) text = text.replace(/INSERT OR IGNORE INTO/i, 'INSERT INTO') + ' ON CONFLICT DO NOTHING';
  const insert = /^\s*INSERT INTO\s+(\w+)/i.exec(text);
  if (insert && !NO_ID.has(insert[1]) && !/\bRETURNING\b/i.test(text)) text += ' RETURNING id';
  let number = 0;
  let inQuote = false;
  let out = '';
  for (const ch of text) {
    if (ch === "'") inQuote = !inQuote;
    out += ch === '?' && !inQuote ? '$' + (number += 1) : ch;
  }
  return out;
}

// Runs one statement on the transaction's connection, or on the pool. Errors get plain codes the routes check.
async function query(sql, values) {
  const inTransaction = transactionClient.getStore();
  const run = (client) => client.query(toPostgres(sql), values.map((v) => (v === undefined ? null : v)));
  try {
    return await (inTransaction ? run(inTransaction) : withConnection(run));
  } catch (err) {
    if (err.code === '23505') err.code = 'UNIQUE_VIOLATION';
    else if (err.code === '23514') err.code = 'CHECK_VIOLATION';
    else if (err.code === '23503') err.code = 'FOREIGN_KEY_VIOLATION';
    throw err;
  }
}

const db = {
  // The first row, or undefined.
  async get(sql, ...values) { return (await query(sql, values)).rows[0]; },
  // Every row.
  async all(sql, ...values) { return (await query(sql, values)).rows; },
  // A change: how many rows it touched and, for an INSERT, the new row's id.
  async run(sql, ...values) {
    const result = await query(sql, values);
    return { changes: result.rowCount, lastInsertRowid: result.rows[0] ? result.rows[0].id : undefined, rows: result.rows };
  },
  // Several statements with no values (table set-up).
  async exec(sql) {
    const inTransaction = transactionClient.getStore();
    await (inTransaction ? inTransaction.query(sql) : withConnection((client) => client.query(sql)));
  },
  // One transaction. Inside another transaction it becomes a savepoint, so the outer one still decides.
  async tx(work) {
    const outer = transactionClient.getStore();
    if (outer) {
      const name = 'sp_' + crypto.randomBytes(4).toString('hex');
      await outer.query(`SAVEPOINT ${name}`);
      try {
        const result = await work();
        await outer.query(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (err) {
        await outer.query(`ROLLBACK TO SAVEPOINT ${name}`);
        throw err;
      }
    }
    const client = SERVERLESS ? await openClient() : await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await transactionClient.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      if (SERVERLESS) await client.end().catch(() => {});
      else client.release();
    }
  },
  // Inside a transaction: waits for, then holds until the end, a lock on one named thing (for example one shop's payouts).
  async lock(name, id = 0) {
    await query('SELECT pg_advisory_xact_lock(hashtext(?), ?)', [name, id]);
  },
};

// The time right now as text the database can sort and compare (UTC, ISO format).
function nowIso() {
  return new Date().toISOString();
}

// The form of a name that search compares: small letters in every alphabet, so CRÈME finds Crème.
function searchForm(text) {
  return String(text).normalize('NFC').toLowerCase();
}

// ---------- The tables ----------

// Every table from CLAUDE.md (created only if missing). All money columns are whole paise. Photos are kept in the
// photos table, so the live site needs no file storage.
const SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS sellers (
      id SERIAL PRIMARY KEY,
      shop_name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'rejected', 'suspended')),
      status_reason TEXT,
      commission_bps INTEGER CHECK (commission_bps IS NULL OR commission_bps BETWEEN 0 AND 10000),
      shipping_fee INTEGER NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
      free_shipping_over INTEGER CHECK (free_shipping_over IS NULL OR free_shipping_over >= 0),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'seller')),
      seller_id INTEGER REFERENCES sellers(id),
      failed_logins INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      CHECK ((role = 'admin' AND seller_id IS NULL) OR (role = 'seller' AND seller_id IS NOT NULL))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      commission_bps INTEGER CHECK (commission_bps IS NULL OR commission_bps BETWEEN 0 AND 10000)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      seller_id INTEGER NOT NULL REFERENCES sellers(id),
      category_id INTEGER NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      emoji TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL CHECK (price > 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      low_stock_level INTEGER NOT NULL DEFAULT 0 CHECK (low_stock_level >= 0),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
      created_at TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      hidden_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS customer_orders (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      tracking_token TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      address TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('online', 'cod')),
      items_total INTEGER NOT NULL CHECK (items_total >= 0),
      shipping_total INTEGER NOT NULL CHECK (shipping_total >= 0),
      grand_total INTEGER NOT NULL CHECK (grand_total >= 0),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS seller_orders (
      id SERIAL PRIMARY KEY,
      customer_order_id INTEGER NOT NULL REFERENCES customer_orders(id),
      seller_id INTEGER NOT NULL REFERENCES sellers(id),
      status TEXT NOT NULL CHECK (status IN ('pending_payment', 'placed', 'accepted', 'packed', 'shipped', 'delivered', 'rejected', 'cancelled')),
      reason TEXT,
      courier TEXT,
      tracking_number TEXT,
      items_total INTEGER NOT NULL CHECK (items_total >= 0),
      shipping INTEGER NOT NULL CHECK (shipping >= 0),
      commission_bps INTEGER NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
      commission INTEGER NOT NULL CHECK (commission >= 0),
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id SERIAL PRIMARY KEY,
      seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      name TEXT NOT NULL,
      unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
      line_total INTEGER NOT NULL CHECK (line_total >= 0)
    );

    CREATE TABLE IF NOT EXISTS status_log (
      id SERIAL PRIMARY KEY,
      seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id),
      status TEXT NOT NULL CHECK (status IN ('pending_payment', 'placed', 'accepted', 'packed', 'shipped', 'delivered', 'rejected', 'cancelled')),
      by_role TEXT NOT NULL CHECK (by_role IN ('system', 'customer', 'seller', 'admin')),
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      customer_order_id INTEGER NOT NULL REFERENCES customer_orders(id),
      provider TEXT NOT NULL CHECK (provider IN ('fake', 'razorpay')),
      provider_ref TEXT,
      amount INTEGER NOT NULL CHECK (amount > 0),
      status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
      created_at TEXT NOT NULL
    );

    -- seller_order_id is UNIQUE: a seller order can be refunded only once, even if two requests arrive together.
    CREATE TABLE IF NOT EXISTS refunds (
      id SERIAL PRIMARY KEY,
      payment_id INTEGER NOT NULL REFERENCES payments(id),
      seller_order_id INTEGER NOT NULL UNIQUE REFERENCES seller_orders(id),
      amount INTEGER NOT NULL CHECK (amount > 0),
      provider_ref TEXT,
      created_at TEXT NOT NULL
    );

    -- amount is + when the platform owes the seller, - when the seller owes or was paid.
    CREATE TABLE IF NOT EXISTS ledger (
      id SERIAL PRIMARY KEY,
      seller_id INTEGER NOT NULL REFERENCES sellers(id),
      seller_order_id INTEGER REFERENCES seller_orders(id),
      type TEXT NOT NULL CHECK (type IN ('earning', 'commission_owed', 'payout')),
      amount INTEGER NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );

    -- Sector 6: verified reviews. order_item_id is UNIQUE: one review per product per order.
    CREATE TABLE IF NOT EXISTS reviews (
      id SERIAL PRIMARY KEY,
      order_item_id INTEGER NOT NULL UNIQUE REFERENCES order_items(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      seller_id INTEGER NOT NULL REFERENCES sellers(id),
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      text TEXT NOT NULL DEFAULT '',
      seller_reply TEXT,
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      created_at TEXT NOT NULL
    );

    -- Sector 5: "Help with this order". Only one open request per seller order (the index below).
    CREATE TABLE IF NOT EXISTS help_requests (
      id SERIAL PRIMARY KEY,
      seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id),
      message TEXT NOT NULL,
      seller_reply TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      resolution TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS help_one_open_per_order ON help_requests(seller_order_id) WHERE status = 'open';

    -- Sector 6: "Report this listing".
    CREATE TABLE IF NOT EXISTS reports (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'hidden', 'dismissed')),
      created_at TEXT NOT NULL
    );

    -- Sector 9: the contact form and the newsletter.
    CREATE TABLE IF NOT EXISTS contact_messages (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      message TEXT NOT NULL,
      handled INTEGER NOT NULL DEFAULT 0 CHECK (handled IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS newsletter (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      consent_at TEXT NOT NULL,
      unsubscribe_token TEXT NOT NULL UNIQUE
    );

    -- The outbox: every email the app "sends" (mail.js). Nothing is really sent.
    CREATE TABLE IF NOT EXISTS emails (
      id SERIAL PRIMARY KEY,
      to_address TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- How many times customers opened each product page, per day (sellers and the admin do not count).
    CREATE TABLE IF NOT EXISTS product_views (
      product_id INTEGER NOT NULL REFERENCES products(id),
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
      PRIMARY KEY (product_id, day)
    );

    -- Sector 4: a one-time code checks the phone before a cash-on-delivery order.
    CREATE TABLE IF NOT EXISTS phone_codes (
      phone TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      tries INTEGER NOT NULL DEFAULT 0,
      verify_token TEXT,
      verified_until TEXT
    );

    -- Seasons (festival looks): the store dresses up between starts_at and ends_at (local time, 'YYYY-MM-DD HH:MM')
    -- while enabled. Nothing about prices, stock or orders depends on a season, apart from the optional gift wrap.
    CREATE TABLE IF NOT EXISTS seasons (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
    );

    -- The home page's promo cards (the admin switches each on or off and changes its words, photo and link).
    CREATE TABLE IF NOT EXISTS promo_cards (
      id SERIAL PRIMARY KEY,
      position INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      line TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL,
      tone TEXT NOT NULL DEFAULT 'sunk' CHECK (tone IN ('accent', 'success', 'sunk', 'danger')),
      photo TEXT,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
    );

    -- A delivered seller order is booked in the ledger only once.
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_one_booking_per_order ON ledger(seller_order_id, type) WHERE seller_order_id IS NOT NULL;

    -- Indexes so lists stay fast as the data grows.
    CREATE INDEX IF NOT EXISTS products_by_seller ON products(seller_id);
    CREATE INDEX IF NOT EXISTS products_by_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS seller_orders_by_seller ON seller_orders(seller_id, status);
    CREATE INDEX IF NOT EXISTS seller_orders_by_customer_order ON seller_orders(customer_order_id);
    CREATE INDEX IF NOT EXISTS order_items_by_seller_order ON order_items(seller_order_id);
    CREATE INDEX IF NOT EXISTS status_log_by_seller_order ON status_log(seller_order_id);
    CREATE INDEX IF NOT EXISTS payments_by_customer_order ON payments(customer_order_id);
    CREATE INDEX IF NOT EXISTS ledger_by_seller ON ledger(seller_id);
  
    CREATE TABLE IF NOT EXISTS photos (
      name TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      bytes BYTEA NOT NULL,
      created_at TEXT NOT NULL
    );

    -- search_text(name): the form of a name that search compares (small letters in every alphabet).
    -- Catalogue team: up to 4 extra photos per product (the main one stays in products.photo), shown in order.
    CREATE TABLE IF NOT EXISTS product_photos (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id),
      photo TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS product_photos_by_product ON product_photos(product_id, position);

    -- Discovery team: "Find by photo". For each product photo, a short summary worked out in a browser (the admin's
    -- "Index photos", or a visitor's page filling missing ones): a 64-part colour histogram (JSON numbers) and an 8x8
    -- brightness hash (16 hex letters). photo = the file it was worked out from (a new photo makes it out of date).
    CREATE TABLE IF NOT EXISTS product_photo_features (
      product_id INTEGER PRIMARY KEY REFERENCES products(id),
      photo TEXT NOT NULL,
      colours TEXT NOT NULL,
      shape_hash TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('admin', 'visitor')),
      created_at TEXT NOT NULL
    );

    -- Vendor team: every change to a product's stock (stockLog.js writes it): how much, the stock after it, why, which
    -- order (if any), who and when. reason: product_added, seller_added, seller_removed, bulk_import, order_placed,
    -- order_cancelled, order_rejected, return_restocked. Rows are never changed.
    CREATE TABLE IF NOT EXISTS stock_changes (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id),
      seller_id INTEGER NOT NULL REFERENCES sellers(id),
      quantity_change INTEGER NOT NULL,
      stock_after INTEGER NOT NULL,
      reason TEXT NOT NULL,
      seller_order_id INTEGER REFERENCES seller_orders(id),
      by_role TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS stock_changes_by_product ON stock_changes(product_id, id);

    -- Admin team: the audit trail. One line for every admin action (who, what, on what, details, when). Never changed.
    CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      user_id INTEGER,
      user_email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_log_by_time ON audit_log(at);

    -- Gift box team: curated gift boxes (/gift-boxes) and the products in each. Prices are never kept here: the
    -- server prices a box like any bag (/api/cart). Products are never removed from a box when they sell out; the
    -- page shows them and skips them.
    CREATE TABLE IF NOT EXISTS gift_boxes (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gift_box_items (
      id SERIAL PRIMARY KEY,
      box_id INTEGER NOT NULL REFERENCES gift_boxes(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      position INTEGER NOT NULL DEFAULT 0,
      UNIQUE (box_id, product_id)
    );

    CREATE OR REPLACE FUNCTION search_text(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$ SELECT lower(normalize(value, NFC)) $$;
`;

// Creates every table that is missing, then adds any column a newer version needs.
async function createTables() {
  await db.exec(SCHEMA_SQL);
  await addMissingColumns();
  await require('./fulfilment-tables').addFulfilmentTables(db); // fulfilment team: out_for_delivery, returns, notifications
  await lockTablesFromTheWebApi();
}

// Supabase also offers every table through its own web API. Row-level security with no rules closes that door: only
// this app (which owns the tables and connects with DATABASE_URL) can read or change the data.
async function lockTablesFromTheWebApi() {
  const tables = await db.all("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND NOT rowsecurity");
  for (const { tablename } of tables) await db.exec(`ALTER TABLE ${tablename} ENABLE ROW LEVEL SECURITY`);
}

// Columns added after the first tables (each is added only when missing; rows and values are kept).
const ADDED_COLUMNS = [
  ['products', 'hidden', 'INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))'],
  ['products', 'hidden_reason', 'TEXT'],
  ['products', 'photo', 'TEXT'],
  ['products', 'giftable', 'INTEGER NOT NULL DEFAULT 0 CHECK (giftable IN (0, 1))'],
  ['products', 'size_label', "TEXT NOT NULL DEFAULT ''"],
  ['sellers', 'gift_wrap_price', 'INTEGER NOT NULL DEFAULT 0 CHECK (gift_wrap_price >= 0)'],
  ['sellers', 'city', "TEXT NOT NULL DEFAULT ''"],
  ['sellers', 'dispatch_days', 'INTEGER NOT NULL DEFAULT 2 CHECK (dispatch_days BETWEEN 1 AND 7)'],
  ['sellers', 'return_days', 'INTEGER NOT NULL DEFAULT 7 CHECK (return_days IN (0, 7, 10, 15, 30))'],
  ['sellers', 'approved_at', 'TEXT'],
  ['sellers', 'early_bird', 'INTEGER NOT NULL DEFAULT 0 CHECK (early_bird IN (0, 1))'],
  ['seller_orders', 'gift_wrap', 'INTEGER NOT NULL DEFAULT 0 CHECK (gift_wrap >= 0)'],
  ['seller_orders', 'gift_message', 'TEXT'],
  ['customer_orders', 'gift_wrap_total', 'INTEGER NOT NULL DEFAULT 0 CHECK (gift_wrap_total >= 0)'],
  ['categories', 'photo', 'TEXT'],
  ['payments', 'paid_ref', 'TEXT'],
  // Catalogue team: a product's details list (JSON text, { "Material": "Cotton", ... }) and, for a category that was
  // merged into another one, the id of the category that took its products (it is hidden everywhere, never deleted).
  ['products', 'details', "TEXT NOT NULL DEFAULT ''"],
  ['categories', 'merged_into', 'INTEGER REFERENCES categories(id)'],
  ['payments', 'public_id', 'TEXT'], // a random 32-letter id used in payment addresses (never the counting id)
  // Sellers team: where a shop's payouts go and where couriers pick up (seller and admin only, never customers).
  ['sellers', 'payout_name', "TEXT NOT NULL DEFAULT ''"],    // account holder name
  ['sellers', 'payout_upi', "TEXT NOT NULL DEFAULT ''"],     // UPI ID, like name@bank (or empty when a bank account is given)
  ['sellers', 'payout_account', "TEXT NOT NULL DEFAULT ''"], // bank account number, 9 to 18 digits
  ['sellers', 'payout_ifsc', "TEXT NOT NULL DEFAULT ''"],    // the bank branch's IFSC code
  ['sellers', 'pan', "TEXT NOT NULL DEFAULT ''"],
  ['sellers', 'gstin', "TEXT NOT NULL DEFAULT ''"],          // optional
  ['sellers', 'pickup_address', "TEXT NOT NULL DEFAULT ''"],
  ['sellers', 'pickup_pin', "TEXT NOT NULL DEFAULT ''"],
  // Discovery team: "Handmade (as stated by the shop)", set by the seller per product; and the shop's "Meet the maker"
  // words and its state (for /makers and the state filter). The vendor team's seller settings page edits them.
  ['products', 'handmade', 'INTEGER NOT NULL DEFAULT 0 CHECK (handmade IN (0, 1))'],
  ['sellers', 'state', "TEXT NOT NULL DEFAULT ''"],
  ['sellers', 'story', "TEXT NOT NULL DEFAULT ''"],     // the maker's background, in their own words
  ['sellers', 'how_made', "TEXT NOT NULL DEFAULT ''"],  // how their products are made
  // Vendor team (shared with the discovery team, same names): the maker's profile and the handmade flag.
  ['sellers', 'story', "TEXT NOT NULL DEFAULT ''"],      // the maker's story or background (up to 1000 characters)
  ['sellers', 'how_made', "TEXT NOT NULL DEFAULT ''"],   // how the products are made (up to 1000 characters)
  ['sellers', 'state', "TEXT NOT NULL DEFAULT ''"],      // the Indian state or union territory, like Rajasthan
  ['sellers', 'maker_since', 'INTEGER'],                 // the year the maker started (optional)
  ['products', 'handmade', 'INTEGER NOT NULL DEFAULT 0 CHECK (handmade IN (0, 1))'], // as stated by the shop
  // Accounts team: customer accounts. An order placed while signed in is linked to the account (customer_id; guests
  // leave it empty). checkout_key is the checkout page's one-time key, so a repeated "Place order" gives the first order.
  ['users', 'name', "TEXT NOT NULL DEFAULT ''"],
  ['users', 'phone', "TEXT NOT NULL DEFAULT ''"],
  ['users', 'saved_address', "TEXT NOT NULL DEFAULT ''"], // JSON { house, street, city, state, pin } or ''
  ['customer_orders', 'customer_id', 'INTEGER REFERENCES users(id)'],
  ['customer_orders', 'checkout_key', 'TEXT'],
];
async function addMissingColumns() {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
  }
  await fillPaymentPublicIds();
  await addCustomerAccounts();
}

// Accounts team: lets users.role be 'customer' too, and adds the wishlist table and the order indexes. Safe to run
// again and again: the old role rules are only swapped (in the set-up's transaction) while they do not know
// 'customer' yet, and every existing row already fits the new rules, so no row is ever changed or lost.
async function addCustomerAccounts() {
  const rules = await db.all(`
    SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'users'::regclass AND contype = 'c'`);
  const knowsCustomers = rules.some((rule) => rule.conname === 'users_role_with_customer');
  if (!knowsCustomers) {
    for (const rule of rules.filter((r) => r.definition.includes('role'))) {
      await db.exec(`ALTER TABLE users DROP CONSTRAINT "${rule.conname.replace(/"/g, '')}"`);
    }
    await db.exec(`ALTER TABLE users ADD CONSTRAINT users_role_with_customer CHECK (role IN ('admin', 'seller', 'customer'))`);
    await db.exec(`ALTER TABLE users ADD CONSTRAINT users_role_shop_with_customer CHECK (
      (role = 'admin' AND seller_id IS NULL) OR (role = 'seller' AND seller_id IS NOT NULL) OR (role = 'customer' AND seller_id IS NULL))`);
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS wishlist (
      user_id INTEGER NOT NULL REFERENCES users(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS customer_orders_by_customer ON customer_orders(customer_id);
    CREATE UNIQUE INDEX IF NOT EXISTS customer_orders_checkout_key ON customer_orders(checkout_key);`);
}

// Gives every payment without one a random public id (32 hex letters), and makes public ids unique.
async function fillPaymentPublicIds() {
  await db.exec("UPDATE payments SET public_id = replace(gen_random_uuid()::text, '-', '') WHERE public_id IS NULL");
  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payments_public_id ON payments (public_id)');
}

// The sample products that make good gifts (tagged giftable), and the sample shops' gift-wrap prices.
const SAMPLE_GIFTS = ['Chilli Pickle Gift Box', 'Red Chilli Garlic Chutney', 'Chilli Masala Spice Mix', 'Hanging Clay Lamp',
  'Clay Diya Set (12)', 'Clay Tea Cups (set of 4)', 'Clay Planter', 'Cotton Stole', 'Cotton Tote Bag', 'Hand-woven Scarf'];
const SAMPLE_GIFT_WRAP = { 'Chilli Lane Pantry': 3000, 'Terracotta Corner': 5000, 'Handloom Nook': 4000 };

// The sizes of the 18 first sample products (filled in once, when the size column is added).
const SAMPLE_SIZES = {
  'Green Chilli Pickle': '300 g', 'Red Chilli Garlic Chutney': '200 g', 'Hot Chilli Sauce': '250 ml', 'Smoky Chilli Oil': '200 ml',
  'Chilli Masala Spice Mix': '100 g', 'Chilli Pickle Gift Box': 'Set of 3', 'Clay Water Bottle': '1 litre', 'Terracotta Cooking Pot': '2 litres',
  'Clay Tea Cups (set of 4)': 'Set of 4', 'Hanging Clay Lamp': '1 piece', 'Clay Planter': '15 cm', 'Clay Diya Set (12)': 'Set of 12',
  'Cotton Stole': '2 m', 'Handloom Bath Towel': '140 x 70 cm', 'Cotton Tote Bag': '1 bag', 'Hand-woven Scarf': '1.8 m',
  'Cotton Kitchen Towels (set of 3)': 'Set of 3', 'Woollen Shawl': '2 m',
};

// More categories for the home page's category grid, each with its rate, and sample products from the sample shops so
// none is empty. Added once: a category that already exists is left alone (and so are its products).
const MORE_CATEGORIES = [
  ['Snacks and sweets', 800], ['Tea and coffee', 800], ['Home decor', 1000], ['Jewellery', 1500],
  ['Beauty and wellness', 1200], ['Kids and pets', 1000], ['Plants and garden', 1000], ['Christmas', 1500],
];
// [shop, category, name, price in rupees, stock, low-stock level, size, description, giftable]
const MORE_PRODUCTS = [
  ['Chilli Lane Pantry', 'Pantry and spices', 'Whole Cumin Seeds', 140, 30, 6, '200 g', 'Bold, sun-dried cumin seeds for tempering.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Turmeric Powder', 120, 35, 6, '250 g', 'Bright, earthy turmeric, stone-ground in small batches.', 0],
  ['Chilli Lane Pantry', 'Snacks and sweets', 'Spicy Banana Chips', 110, 40, 8, '200 g', 'Thin banana chips with a little chilli and salt.', 0],
  ['Chilli Lane Pantry', 'Snacks and sweets', 'Jaggery Peanut Chikki', 130, 30, 6, '250 g', 'Crunchy peanut brittle made with jaggery.', 1],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Masala Chai Blend', 210, 25, 5, '250 g', 'Assam tea with ginger, cardamom and a pinch of pepper.', 1],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Filter Coffee Powder', 260, 20, 5, '250 g', 'A medium roast with chicory, for a strong filter coffee.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Organic Jaggery Block', 150, 25, 5, '500 g', 'Unrefined jaggery from organic sugarcane.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Organic Red Chilli Flakes', 160, 25, 5, '100 g', 'Sun-dried organic red chillies, roughly crushed.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Mango Chilli Jam', 230, 20, 4, '250 g', 'Sweet mango jam with a gentle chilli warmth.', 1],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Roasted Peanut Butter', 240, 20, 4, '300 g', 'Just roasted peanuts and a little salt.', 0],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Tulsi Ginger Tea', 180, 25, 5, '100 g', 'Holy basil and dried ginger, caffeine-free.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Turmeric Honey', 260, 18, 4, '250 g', 'Raw honey stirred with turmeric and black pepper.', 1],
  ['Terracotta Corner', 'Home decor', 'Terracotta Wall Plate', 480, 10, 2, '25 cm', 'A hand-painted clay plate to hang on the wall.', 1],
  ['Terracotta Corner', 'Home decor', 'Clay Bud Vase', 260, 15, 3, '12 cm', 'A small vase for a single flower.', 1],
  ['Chooda Lane', 'Jewellery', 'Terracotta Bead Necklace', 390, 12, 3, '45 cm', 'Hand-rolled clay beads, painted and fired.', 1],
  ['Chooda Lane', 'Jewellery', 'Clay Stud Earrings', 220, 20, 4, '1 pair', 'Light clay studs with a matt glaze.', 1],
  ['Terracotta Corner', 'Kids and pets', 'Clay Pet Water Bowl', 340, 15, 3, '18 cm', 'A heavy clay bowl that keeps water cool.', 0],
  ['Terracotta Corner', 'Kids and pets', 'Clay Spinning Tops', 180, 20, 4, 'Set of 3', 'Painted clay tops, the old-fashioned way.', 1],
  ['Terracotta Corner', 'Kids and pets', 'Terracotta Whistle Bird', 150, 20, 4, '1 piece', 'A little clay bird that whistles when you blow.', 1],
  ['Neem Leaf Naturals', 'Home and kitchen', 'Coconut Fibre Scrubbers', 120, 30, 6, 'Set of 3', 'Tough scrubbers for clay and iron pots.', 0],
  ['Terracotta Corner', 'Plants and garden', 'Small Clay Herb Pots', 280, 15, 3, 'Set of 2', 'Two small pots with saucers, for a kitchen window.', 1],
  ['Terracotta Corner', 'Plants and garden', 'Clay Bird Feeder', 330, 10, 2, '1 piece', 'A hanging clay feeder for seeds and water.', 0],
  ['Terracotta Corner', 'Gifts and festive', 'Painted Rangoli Diyas', 200, 25, 5, 'Set of 4', 'Bright, hand-painted clay lamps for festivals.', 1],
  ['Terracotta Corner', 'Gifts and festive', 'Clay Puja Thali', 450, 10, 2, '25 cm', 'A clay plate with small bowls for offerings.', 1],
  ['Handloom Nook', 'Clothing and accessories', 'Handloom Sling Bag', 520, 12, 3, '1 bag', 'A woven sling bag with a long strap.', 1],
  ['Bagru Block Prints', 'Clothing and accessories', 'Cotton Coin Pouches', 180, 25, 5, 'Set of 3', 'Small zip pouches in block-printed cotton.', 1],
  ['Handloom Nook', 'Beauty and wellness', 'Cotton Face Towels', 240, 25, 5, 'Set of 4', 'Soft, small towels for the face.', 0],
  ['Handloom Nook', 'Beauty and wellness', 'Handloom Hair Wrap', 210, 20, 4, '1 piece', 'A light cotton wrap for drying hair.', 0],
  ['Handloom Nook', 'Kids and pets', 'Soft Cotton Baby Swaddle', 390, 15, 3, '100 x 100 cm', 'A breathable muslin swaddle for babies.', 1],
  ['Handloom Nook', 'Kids and pets', 'Muslin Baby Bibs', 260, 20, 4, 'Set of 3', 'Soft, washable bibs.', 1],
  ['Handloom Nook', 'Kids and pets', 'Cotton Pet Bed Cover', 450, 10, 2, '60 x 80 cm', 'A washable cover for a medium pet bed.', 0],
  ['Bagru Block Prints', 'Gifts and festive', 'Block-printed Notebook', 230, 20, 4, 'A5, 120 pages', 'A notebook with a hand-block printed kraft cover and plain pages.', 1],
  ['Mithila Rang', 'Gifts and festive', 'Handmade Paper Cards', 190, 25, 5, 'Set of 6', 'Cards and envelopes made from cotton rag paper.', 1],
  ['Handloom Nook', 'Home and kitchen', 'Cotton Cleaning Cloths', 160, 30, 6, 'Set of 6', 'Thick cloths that wash well again and again.', 0],
];

// The home page's promo cards, added once (when there are none): each links to a real category or collection page.
const SAMPLE_PROMO_CARDS = [
  ['Pantry staples at your doorstep', 'Spices, pickles and oils from small kitchens', '/category/pantry-and-spices', 'accent'],
  ['Home and kitchen, handmade', 'Pots, mugs and planters from family potteries', '/category/home-and-kitchen', 'success'],
  ['Gifts for every occasion', 'Things makers marked as giftable', '/search?giftable=1', 'danger'],
  ['Pet care supplies at your door', 'Cool clay bowls and washable bed covers', '/category/kids-and-pets', 'sunk'],
  ['No time to shop for the baby?', 'Baby essentials, delivered', '/category/kids-and-pets', 'success'],
  ['Get prints and stationery delivered', 'Notebooks and cards on handmade paper', '/category/gifts-and-festive', 'accent'],
];

// The sample shops' city, dispatch days and return window (only filled in while a sample shop has no city yet).
const SAMPLE_SHOP_DETAILS = {
  'Chilli Lane Pantry': { city: 'Jaipur', dispatch_days: 2, return_days: 7 },
  'Terracotta Corner': { city: 'Khurja', dispatch_days: 3, return_days: 10 },
  'Handloom Nook': { city: 'Kannur', dispatch_days: 2, return_days: 15 },
  'Brass Bell Crafts': { city: 'Moradabad', dispatch_days: 3, return_days: 0 },
};

const ADMIN_PASSWORD_MIN = 12; // an admin password must be at least 12 characters

// Demo logins. TEST passwords only, for trying the app on this laptop. They are also listed in DEMO_LOGINS.md.
const DEMO_ACCOUNTS = [
  { email: 'admin@bazaarlane.test', password: 'admin-test-2026', role: 'admin', shop: null },
  { email: 'pantry@bazaarlane.test', password: 'pantry-test-2026', role: 'seller', shop: 'Chilli Lane Pantry' },
  { email: 'terracotta@bazaarlane.test', password: 'terracotta-test-2026', role: 'seller', shop: 'Terracotta Corner' },
  { email: 'handloom@bazaarlane.test', password: 'handloom-test-2026', role: 'seller', shop: 'Handloom Nook' },
  { email: 'brassbell@bazaarlane.test', password: 'brassbell-test-2026', role: 'seller', shop: 'Brass Bell Crafts' },
];

// The first 4 categories (MORE_CATEGORIES adds the other 8), each with its own commission rate (basis points: 800 = 8%).
const SAMPLE_CATEGORIES = [
  { name: 'Pantry and spices', commission_bps: 800 },
  { name: 'Home and kitchen', commission_bps: 1000 },
  { name: 'Clothing and accessories', commission_bps: 1200 },
  { name: 'Gifts and festive', commission_bps: 1500 },
];

// 3 active shops and 1 pending shop. Terracotta Corner has its own 9% rate, the others use their category's rate.
const SAMPLE_SHOPS = [
  {
    shop_name: 'Chilli Lane Pantry', slug: 'chilli-lane-pantry', status: 'active', phone: '9000000101',
    description: 'Pickles, chutneys, spices and pantry staples from our own kitchen in Jaipur, plus the teas and coffee we blend and pack ourselves.',
    commission_bps: null, shipping_fee: rupees(40), free_shipping_over: rupees(499),
  },
  {
    shop_name: 'Terracotta Corner', slug: 'terracotta-corner', status: 'active', phone: '9000000102',
    description: 'Hand-made clay pots, cups, lamps, planters, puja pieces and little clay toys from a family pottery in Khurja.',
    commission_bps: 900, shipping_fee: rupees(80), free_shipping_over: rupees(999),
  },
  {
    shop_name: 'Handloom Nook', slug: 'handloom-nook', status: 'active', phone: '9000000103',
    description: 'Hand-woven cotton for every day: stoles, shirts, towels, bags, baby wraps and soft things for pets, from looms in Kannur.',
    commission_bps: null, shipping_fee: rupees(60), free_shipping_over: rupees(799),
  },
  {
    shop_name: 'Brass Bell Crafts', slug: 'brass-bell-crafts', status: 'pending', phone: '9000000104',
    description: 'Hand-polished brass bells, lamps and small gifts.',
    commission_bps: null, shipping_fee: rupees(50), free_shipping_over: rupees(599),
  },
];

// 18 products, 6 per active shop. Prices are in whole rupees here and saved as paise.
// LOW on purpose: Green Chilli Pickle (3, low at 5), Terracotta Cooking Pot (2, low at 3), Chilli Pickle Gift Box (0 = sold out).
// Switched off on purpose: Woollen Shawl.
const SAMPLE_PRODUCTS = {
  'Chilli Lane Pantry': [
    { name: 'Green Chilli Pickle', category: 'Pantry and spices', price: 180, stock: 3, low: 5, description: 'Whole green chillies in mustard oil with lemon and spices. 300 g jar.' },
    { name: 'Red Chilli Garlic Chutney', category: 'Pantry and spices', price: 150, stock: 25, low: 5, description: 'A hot, garlicky chutney for snacks and sandwiches. 200 g jar.' },
    { name: 'Hot Chilli Sauce', category: 'Pantry and spices', price: 220, stock: 18, low: 5, description: 'Fiery red chilli sauce with a little vinegar. 250 ml bottle.' },
    { name: 'Smoky Chilli Oil', category: 'Pantry and spices', price: 260, stock: 12, low: 4, description: 'Dried red chillies and garlic in hot oil. Great on noodles. 200 ml.' },
    { name: 'Chilli Masala Spice Mix', category: 'Pantry and spices', price: 120, stock: 40, low: 10, description: 'Our everyday blend of red chilli, coriander and cumin. 100 g pack.' },
    { name: 'Chilli Pickle Gift Box', category: 'Gifts and festive', price: 599, stock: 0, low: 2, description: 'Three small jars of our best pickles in a gift box.' },
  ],
  'Terracotta Corner': [
    { name: 'Clay Water Bottle', category: 'Home and kitchen', price: 450, stock: 10, low: 3, description: 'Keeps water cool the natural way. 1 litre.' },
    { name: 'Terracotta Cooking Pot', category: 'Home and kitchen', price: 650, stock: 2, low: 3, description: 'A deep clay pot for slow-cooked curries and dal. 2 litres.' },
    { name: 'Clay Tea Cups (set of 4)', category: 'Home and kitchen', price: 380, stock: 20, low: 5, description: 'Small hand-made cups for hot chai.' },
    { name: 'Hanging Clay Lamp', category: 'Home decor', price: 520, stock: 8, low: 2, description: 'A painted clay lamp with a hook for hanging.' },
    { name: 'Clay Planter', category: 'Home and kitchen', price: 300, stock: 15, low: 4, description: 'A round planter with a drainage hole. 15 cm wide.' },
    { name: 'Clay Diya Set (12)', category: 'Gifts and festive', price: 240, stock: 30, low: 10, description: 'Twelve hand-shaped oil lamps for festivals.' },
  ],
  'Handloom Nook': [
    { name: 'Cotton Stole', category: 'Clothing and accessories', price: 550, stock: 14, low: 4, description: 'A light hand-woven cotton stole in indigo stripes.' },
    { name: 'Handloom Bath Towel', category: 'Home and kitchen', price: 420, stock: 20, low: 5, description: 'Soft, quick-drying cotton bath towel.' },
    { name: 'Cotton Tote Bag', category: 'Clothing and accessories', price: 280, stock: 25, low: 5, description: 'A strong tote bag woven from thick cotton.' },
    { name: 'Hand-woven Scarf', category: 'Clothing and accessories', price: 480, stock: 9, low: 3, description: 'A warm cotton scarf with tassels.' },
    { name: 'Cotton Kitchen Towels (set of 3)', category: 'Home and kitchen', price: 250, stock: 30, low: 6, description: 'Checked kitchen towels that soak up well.' },
    { name: 'Woollen Shawl', category: 'Clothing and accessories', price: 1200, stock: 6, low: 2, description: 'A thick woollen shawl for cold evenings.', switchedOff: true },
  ],
};


// ---------- Filling in the sample data ----------

// Tags the sample gift products and sets the sample shops' gift-wrap prices (only where not set yet).
async function tagSampleGifts() {
  for (const name of SAMPLE_GIFTS) await db.run('UPDATE products SET giftable = 1 WHERE name = ?', name);
}
async function addSampleGiftWrap() {
  for (const [shop, paise] of Object.entries(SAMPLE_GIFT_WRAP)) {
    await db.run('UPDATE sellers SET gift_wrap_price = ? WHERE shop_name = ? AND gift_wrap_price = 0', paise, shop);
  }
}
async function addSampleSizes() {
  for (const [name, size] of Object.entries(SAMPLE_SIZES)) {
    await db.run("UPDATE products SET size_label = ? WHERE name = ? AND size_label = ''", size, name);
  }
}

// Adds the extra categories that are missing. Returns the names it added.
async function addMoreCategories() {
  const added = [];
  for (const [name, rate] of MORE_CATEGORIES) {
    if (await db.get('SELECT 1 FROM categories WHERE name = ?', name)) continue;
    await db.run('INSERT INTO categories (name, commission_bps) VALUES (?, ?)', name, rate);
    added.push(name);
  }
  return added;
}

// Adds the sample products of these categories (only for sample shops that exist, and never a product twice).
async function addMoreSampleProducts(categoryNames) {
  for (const [shop, category, name, price, stock, low, size, description, giftable] of MORE_PRODUCTS) {
    if (!categoryNames.includes(category)) continue;
    const seller = await db.get('SELECT id FROM sellers WHERE shop_name = ?', shop);
    const categoryRow = await db.get('SELECT id FROM categories WHERE name = ?', category);
    if (!seller || !categoryRow || await db.get('SELECT 1 FROM products WHERE name = ?', name)) continue;
    await db.run(`
      INSERT INTO products (seller_id, category_id, name, description, emoji, price, stock, low_stock_level, active, deleted,
                            created_at, giftable, size_label)
      VALUES (?, ?, ?, ?, '', ?, ?, ?, 1, 0, ?, ?, ?)`,
    seller.id, categoryRow.id, name, description, rupees(price), stock, low, nowIso(), giftable, size);
  }
}

// More makers (added 2026-11-27): five women-run shops in the style the owner asked for, with our own names and words
// (no brand-name products). Each gets a seller login (TEST passwords, see DEMO_ACCOUNTS) and its products, added once.
const MAKER_SHOPS = [
  { shop_name: 'Thekua Ghar', slug: 'thekua-ghar', city: 'Aurangabad', dispatch_days: 2, return_days: 0, phone: '9000000201',
    description: 'Bihari sweets and snacks fried in desi ghee, festive bakes, and sattu, flours, grains and oils from nearby farms, packed in a home kitchen.', shipping_fee: 4000, free_shipping_over: 59900,
    email: 'thekua@bazaarlane.test', password: 'thekua-test-2026' },
  { shop_name: 'Mithila Rang', slug: 'mithila-rang', city: 'Madhubani', dispatch_days: 4, return_days: 7, phone: '9000000202',
    description: 'Hand-painted Madhubani art on wood, paper and cloth, plus painted wooden toys and games, by women artists from Mithila.', shipping_fee: 8000, free_shipping_over: 99900,
    email: 'mithila@bazaarlane.test', password: 'mithila-test-2026' },
  { shop_name: 'Woolly Hook Studio', slug: 'woolly-hook-studio', city: 'Veraval', dispatch_days: 3, return_days: 7, phone: '9000000203',
    description: 'Crochet flowers, bags and baby wear, hooked by hand one stitch at a time.', shipping_fee: 5000, free_shipping_over: 69900,
    email: 'crochet@bazaarlane.test', password: 'crochet-test-2026' },
  { shop_name: 'Chooda Lane', slug: 'chooda-lane', city: 'Aurangabad', dispatch_days: 3, return_days: 7, phone: '9000000204',
    description: 'Bridal chooda, festive jewellery in kundan, oxidised metal and hand-painted terracotta, rakhis and puja thalis, finished by hand.', shipping_fee: 6000, free_shipping_over: 149900,
    email: 'chooda@bazaarlane.test', password: 'chooda-test-2026' },
  { shop_name: 'Bagru Block Prints', slug: 'bagru-block-prints', city: 'Jaipur', dispatch_days: 3, return_days: 10, phone: '9000000205',
    description: 'Hand-block printed sarees, dupattas, clothes and small cotton goods in natural dyes.', shipping_fee: 0, free_shipping_over: null,
    email: 'bagru@bazaarlane.test', password: 'bagru-test-2026' },
  { shop_name: 'Neem Leaf Naturals', slug: 'neem-leaf-naturals', city: 'Kannauj', dispatch_days: 2, return_days: 7, phone: '9000000206',
    description: 'Cold-process soaps, hair oils, ubtan, attars and plant-based home care, made in small batches.', shipping_fee: 5000, free_shipping_over: 49900,
    email: 'neem@bazaarlane.test', password: 'neemleaf-test-2026' },
  { shop_name: 'Green Thumb Nursery', slug: 'green-thumb-nursery', city: 'Pune', dispatch_days: 3, return_days: 7, phone: '9000000207',
    description: 'Healthy indoor plants, seeds and garden tools, packed with care.', shipping_fee: 7000, free_shipping_over: 79900,
    email: 'plants@bazaarlane.test', password: 'greenthumb-test-2026' },
];
// [shop, category, name, price in rupees, stock, low-stock level, size, description, giftable]
const MAKER_PRODUCTS = [
  ['Thekua Ghar', 'Snacks and sweets', 'Desi Ghee Thekua', 340, 40, 8, '500 g', 'Crisp wheat and jaggery thekua fried in pure desi ghee, the Chhath way.', 1],
  ['Thekua Ghar', 'Snacks and sweets', 'Coconut Ghee Thekua', 390, 30, 6, '500 g', 'Thekua with grated coconut and fennel, fried in desi ghee.', 1],
  ['Thekua Ghar', 'Snacks and sweets', 'Salted Nimki', 180, 40, 8, '400 g', 'Flaky diamond-cut nimki with ajwain, a tea-time favourite.', 0],
  ['Thekua Ghar', 'Snacks and sweets', 'Khaja Layered Sweet', 260, 25, 5, '400 g', 'Many-layered crisp khaja dipped in light sugar syrup.', 1],
  ['Thekua Ghar', 'Pantry and spices', 'Roasted Sattu Flour', 160, 50, 10, '1 kg', 'Stone-ground roasted gram flour for sattu drinks and litti.', 0],
  ['Thekua Ghar', 'Snacks and sweets', 'Sesame Tilkut', 280, 30, 6, '500 g', 'Pounded sesame and jaggery tilkut, made in winter batches.', 1],
  ['Mithila Rang', 'Home decor', 'Madhubani Fish Coaster Set', 799, 15, 3, 'Set of 6 with stand', 'Six wooden coasters hand-painted with Madhubani fish, in a matching stand.', 1],
  ['Mithila Rang', 'Home decor', 'Madhubani Desk Organiser Tray', 1690, 6, 2, 'Tray and 3 holders', 'A painted wooden tray with pen and card holders for a desk.', 1],
  ['Mithila Rang', 'Home decor', 'Madhubani Peacock Painting', 1450, 8, 2, 'A3 on handmade paper', 'An original peacock painting in natural colours on handmade paper.', 1],
  ['Mithila Rang', 'Gifts and festive', 'Madhubani Greeting Cards', 260, 30, 6, 'Set of 6', 'Hand-painted folded cards with envelopes.', 1],
  ['Woolly Hook Studio', 'Gifts and festive', 'Crochet Rose Bouquet', 340, 20, 4, '5 roses', 'Five crochet roses with leaves that never wilt.', 1],
  ['Woolly Hook Studio', 'Clothing and accessories', 'Crochet Rose Potli Bag', 689, 12, 3, '1 bag', 'A small drawstring potli bag with a crochet rose on the front.', 1],
  ['Woolly Hook Studio', 'Clothing and accessories', 'Crochet Rose Handbag with Pearl Handle', 890, 8, 2, '1 bag', 'A structured crochet bag covered in 3D roses, with a pearl handle.', 1],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Baby Booties and Cap', 290, 15, 3, '0 to 6 months', 'Soft cotton booties and a matching cap.', 1],
  ['Woolly Hook Studio', 'Jewellery', 'Crochet Flower Earrings', 190, 25, 5, '1 pair', 'Light crochet flower drops on hypoallergenic hooks.', 1],
  ['Woolly Hook Studio', 'Gifts and festive', 'Crochet Daisy Keychain', 190, 30, 6, '1 piece', 'A cheerful crochet daisy on a steel key ring.', 1],
  ['Woolly Hook Studio', 'Home decor', 'Crochet Table Mat', 289, 20, 4, '30 cm round', 'A round crochet mat for a puja table or a side table.', 0],
  ['Chooda Lane', 'Jewellery', 'Maroon Velvet Bridal Chooda', 2539, 10, 2, 'Size 2.4 and 2.6', 'Maroon velvet chooda with stone work and golden hanging latkans.', 1],
  ['Chooda Lane', 'Jewellery', 'Emerald and Maroon Chooda Set with Latkans', 5939, 5, 1, 'Size 2.4 and 2.6', 'A full bridal chooda set in emerald and maroon with jhumki latkans.', 1],
  ['Chooda Lane', 'Gifts and festive', 'Karwa Chauth Thali Set', 2939, 8, 2, 'Thali with 7 pieces', 'A decorated thali with karwa, diya, sieve and small bowls.', 1],
  ['Bagru Block Prints', 'Clothing and accessories', 'Red Hand-block Mulmul Saree', 1539, 10, 2, '5.5 m with blouse piece', 'A soft cotton mulmul saree hand-block printed in Bagru in red and black.', 1],
  ['Bagru Block Prints', 'Clothing and accessories', 'Indigo Bagru Print Saree', 1239, 10, 2, '5.5 m with blouse piece', 'A mulmul cotton saree in indigo with hand-block prints in natural dyes.', 1],
  ['Bagru Block Prints', 'Clothing and accessories', 'Block-printed Cotton Dupatta', 590, 20, 4, '2.25 m', 'A light cotton dupatta with a small Bagru motif all over.', 1],
  ['Woolly Hook Studio', 'Christmas', 'Crochet Christmas Santa Doll', 549, 15, 3, '22 cm', 'A soft crochet Santa with a red coat and a woolly beard.', 1],
  ['Woolly Hook Studio', 'Christmas', 'Crochet Christmas Tree Ornaments', 449, 20, 4, 'Set of 6', 'Stars, bells and snowflakes in crochet, with hanging loops.', 1],
  ['Woolly Hook Studio', 'Christmas', 'Crochet Christmas Snowman', 399, 15, 3, '15 cm', 'A cheerful crochet snowman with a knitted scarf.', 1],
  ['Terracotta Corner', 'Christmas', 'Clay Christmas Tree Tealight Holder', 499, 12, 3, '18 cm', 'A cut-work clay tree that glows when a tealight sits inside.', 1],
  ['Terracotta Corner', 'Christmas', 'Terracotta Christmas Star Lantern', 650, 10, 2, '25 cm', 'A hanging clay star lantern for doors and windows.', 1],
  ['Handloom Nook', 'Christmas', 'Handloom Christmas Stocking', 349, 25, 5, '45 cm', 'A red and white woven stocking with a hanging loop.', 1],
  ['Handloom Nook', 'Christmas', 'Christmas Table Runner', 699, 12, 3, '150 cm', 'A woven runner in deep green and berry red.', 1],
  ['Thekua Ghar', 'Christmas', 'Christmas Plum Cake', 549, 20, 4, '500 g', 'A rich fruit cake with rum-soaked raisins and nuts.', 1],
  ['Thekua Ghar', 'Christmas', 'Christmas Gingerbread Cookies', 299, 25, 5, 'Box of 12', 'Spiced gingerbread stars and trees, iced by hand.', 1],
  ['Chilli Lane Pantry', 'Christmas', 'Christmas Hot Chocolate Mix', 349, 20, 4, '250 g', 'Cocoa with cinnamon and a pinch of nutmeg.', 1],
  ['Mithila Rang', 'Christmas', 'Madhubani Christmas Cards', 299, 30, 6, 'Set of 6', 'Christmas cards hand-painted in the Madhubani style.', 1],
  ['Neem Leaf Naturals', 'Christmas', 'Cinnamon Christmas Soy Candle', 399, 25, 5, '200 g', 'A soy candle in a clay cup that smells of cinnamon and orange.', 1],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Baby Rattle Set', 399, 15, 3, 'Set of 2', 'Soft crochet rattles with a gentle bell inside.', 1],
  ['Handloom Nook', 'Kids and pets', 'Organic Cotton Baby Jhabla Set', 549, 20, 4, '0 to 6 months, set of 3', 'Breathable front-open cotton jhablas for newborns.', 1],
  ['Handloom Nook', 'Kids and pets', 'Muslin Baby Wrap Blanket', 699, 15, 3, '110 x 110 cm', 'A four-layer muslin blanket that gets softer with every wash.', 1],
  ['Bagru Block Prints', 'Kids and pets', 'Cotton Baby Nappies', 449, 25, 5, 'Pack of 6', 'Reusable cloth nappies in soft cotton.', 0],
  ['Neem Leaf Naturals', 'Kids and pets', 'Baby Massage Oil', 299, 30, 6, '200 ml', 'Cold-pressed sesame and almond oil for a gentle daily massage.', 0],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Baby Mittens', 249, 20, 4, '0 to 6 months', 'Warm crochet mittens with a drawstring cuff.', 1],
  ['Handloom Nook', 'Clothing and accessories', 'Jute Shopping Tote', 349, 30, 6, '1 bag', 'A sturdy jute tote with cotton handles for daily shopping.', 0],
  ['Bagru Block Prints', 'Clothing and accessories', 'Block-printed Laptop Sleeve', 799, 12, 3, 'Fits 14 inch', 'A padded cotton sleeve with a Bagru print.', 1],
  ['Mithila Rang', 'Clothing and accessories', 'Madhubani Painted Clutch', 990, 8, 2, '1 clutch', 'A silk clutch hand-painted with a Madhubani lotus.', 1],
  ['Handloom Nook', 'Clothing and accessories', 'Cotton Lunch Bag', 299, 25, 5, '1 bag', 'An insulated cotton lunch bag with a zip.', 0],
  ['Woolly Hook Studio', 'Clothing and accessories', 'Crochet Mobile Pouch', 349, 20, 4, 'Fits most phones', 'A crochet sling pouch for your phone and cards.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Neem and Tulsi Soap', 149, 50, 10, '100 g', 'A cold-process soap with neem and tulsi for daily use.', 0],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Rose and Sandalwood Soap', 179, 40, 8, '100 g', 'A gentle soap with rose petals and sandalwood.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Bhringraj Hair Oil', 349, 30, 6, '200 ml', 'Coconut oil slow-cooked with bhringraj and amla.', 0],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Haldi Chandan Ubtan', 249, 30, 6, '100 g', 'A face pack of turmeric, sandalwood and gram flour.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Rose Attar Roll-on', 399, 20, 4, '8 ml', 'A traditional rose attar made in Kannauj.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Beeswax Lip Balm', 149, 40, 8, '10 g', 'Beeswax and shea butter for dry lips.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Aloe Vera Gel', 199, 30, 6, '150 g', 'Fresh aloe vera gel for skin and hair.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Mixed Fruit Jam', 220, 25, 5, '250 g', 'Jam from seasonal fruits with no added colour.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Wild Forest Honey', 360, 20, 4, '500 g', 'Raw honey collected from forest hives.', 1],
  ['Thekua Ghar', 'Pantry and spices', 'Roasted Poha', 90, 40, 8, '500 g', 'Thick poha flakes, ready for a quick breakfast.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Millet Muesli', 280, 25, 5, '400 g', 'Ragi and jowar flakes with nuts and seeds.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Almond Butter', 420, 15, 3, '250 g', 'Roasted almonds ground smooth, nothing added.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Amla Murabba', 240, 20, 4, '500 g', 'Whole gooseberries slow-cooked in jaggery syrup.', 1],
  ['Neem Leaf Naturals', 'Home and kitchen', 'Microfibre Kitchen Cloths', 249, 30, 6, 'Pack of 4', 'Quick-drying cloths that wipe without streaks.', 0],
  ['Neem Leaf Naturals', 'Home and kitchen', 'Coconut Coir Brush', 149, 30, 6, '1 brush', 'A stiff coir brush for clay pots and tiles.', 0],
  ['Neem Leaf Naturals', 'Home and kitchen', 'Soapnut Dish Wash Liquid', 199, 30, 6, '500 ml', 'A gentle dish wash made from soapnuts.', 0],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Orange and Clove Soap Gift Box', 449, 25, 5, 'Box of 4', 'Four cold-process soaps with orange peel and clove, tied with twine and dried orange.', 1],
  ['Handloom Nook', 'Home and kitchen', 'Cotton Mop Refill', 299, 20, 4, '1 refill', 'A thick cotton mop head that fits most handles.', 0],
  ['Neem Leaf Naturals', 'Home and kitchen', 'Loofah Dish Scrubbers', 129, 40, 8, 'Pack of 3', 'Natural loofah scrubbers that compost after use.', 0],
  ['Bagru Block Prints', 'Clothing and accessories', 'Cotton Kurta Set', 1299, 12, 3, 'Sizes S to XL', 'A block-printed kurta with straight pants.', 1],
  ['Handloom Nook', 'Clothing and accessories', 'Handloom Cotton Shirt', 999, 12, 3, 'Sizes S to XL', 'A breathable handloom shirt for men.', 0],
  ['Bagru Block Prints', 'Clothing and accessories', 'Block-printed Night Suit', 899, 15, 3, 'Sizes S to XL', 'A soft cotton night suit with a small print.', 0],
  ['Handloom Nook', 'Clothing and accessories', 'Khadi Kurta', 849, 15, 3, 'Sizes S to XL', 'A hand-spun khadi kurta for everyday wear.', 0],
  ['Terracotta Corner', 'Gifts and festive', 'Brass-finish Puja Bell', 349, 15, 3, '1 piece', 'A clay bell with a brass finish for daily puja.', 1],
  ['Chooda Lane', 'Gifts and festive', 'Decorated Rakhi Set', 299, 30, 6, 'Set of 3', 'Handmade rakhis with beads and threads.', 1],
  ['Mithila Rang', 'Gifts and festive', 'Hand-painted Kalash', 599, 10, 2, '15 cm', 'A clay kalash painted with Madhubani motifs.', 1],
  ['Terracotta Corner', 'Gifts and festive', 'Dhoop Stick Holder', 199, 25, 5, '1 piece', 'A clay holder for dhoop sticks and cones.', 0],
  ['Neem Leaf Naturals', 'Gifts and festive', 'Cow Dung Dhoop Cones', 149, 40, 8, 'Pack of 40', 'Natural dhoop cones with camphor and guggal.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Mango Pickle', 220, 30, 6, '500 g', 'Raw mango pieces in mustard oil and spices.', 1],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Lemon Pickle', 190, 30, 6, '400 g', 'Sweet and sour lemon pickle, sun-cured.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Garam Masala', 140, 40, 8, '100 g', 'Freshly ground whole spices for curries.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Mixed Vegetable Pickle', 210, 25, 5, '400 g', 'Carrot, cauliflower and chilli in mustard oil.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Organic Brown Rice', 180, 30, 6, '1 kg', 'Unpolished brown rice from small farms.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Cold-pressed Mustard Oil', 290, 25, 5, '1 litre', 'Kachi ghani mustard oil, pressed slowly.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Organic Moong Dal', 160, 30, 6, '1 kg', 'Split green gram, cleaned and sorted by hand.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'A2 Cow Ghee', 899, 15, 3, '500 ml', 'Ghee churned the bilona way from curd.', 1],
  ['Thekua Ghar', 'Pantry and spices', 'Organic Wheat Atta', 120, 40, 8, '2 kg', 'Stone-ground whole wheat flour.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Ragi Flour', 110, 30, 6, '1 kg', 'Finger millet flour for rotis and porridge.', 0],
  ['Mithila Rang', 'Gifts and festive', 'Madhubani Painted Bookmark Set', 199, 30, 6, 'Set of 4', 'Hand-painted paper bookmarks with tassels.', 1],
  ['Terracotta Corner', 'Gifts and festive', 'Clay Ganesha Idol', 450, 12, 3, '12 cm', 'A small hand-shaped Ganesha in natural clay.', 1],
  ['Woolly Hook Studio', 'Home decor', 'Crochet Sunflower Pot', 399, 15, 3, '1 pot', 'A forever sunflower in a small pot.', 1],
  ['Thekua Ghar', 'Gifts and festive', 'Festive Sweets Hamper', 999, 10, 2, '1 hamper', 'Thekua, khaja and tilkut in a reusable basket.', 1],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Ashwagandha Powder', 249, 30, 6, '100 g', 'Pure ashwagandha root powder.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Moringa Leaf Powder', 199, 30, 6, '100 g', 'Shade-dried moringa leaves, finely powdered.', 0],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Triphala Churna', 149, 30, 6, '100 g', 'A classic blend of amla, haritaki and bibhitaki.', 0],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Kadha Immunity Mix', 220, 25, 5, '100 g', 'Tulsi, ginger, pepper and cinnamon for a warm kadha.', 0],
  ['Thekua Ghar', 'Pantry and spices', 'Chia and Flax Seed Mix', 260, 25, 5, '250 g', 'Roasted flax and chia seeds for salads and smoothies.', 0],
  ['Neem Leaf Naturals', 'Beauty and wellness', 'Pain Relief Herbal Oil', 299, 20, 4, '100 ml', 'Mustard oil with camphor, ajwain and garlic.', 0],
  ['Terracotta Corner', 'Home and kitchen', 'Clay Dahi Handi', 320, 15, 3, '1 litre', 'A clay pot that sets thick, cool curd.', 0],
  ['Terracotta Corner', 'Home and kitchen', 'Clay Tawa', 540, 10, 2, '25 cm', 'An unglazed clay tawa for rotis and dosas.', 0],
  ['Bagru Block Prints', 'Home and kitchen', 'Cotton Apron', 349, 20, 4, 'Free size', 'A block-printed cotton apron with a front pocket.', 1],
  ['Mithila Rang', 'Home decor', 'Madhubani Wall Plate', 899, 8, 2, '30 cm', 'A wooden wall plate painted with a tree of life.', 1],
  ['Terracotta Corner', 'Home decor', 'Terracotta Wind Chime', 450, 12, 3, '50 cm', 'Clay bells that ring softly in the breeze.', 1],
  ['Woolly Hook Studio', 'Home decor', 'Crochet Cushion Cover', 599, 15, 3, '40 x 40 cm', 'A crochet cover in cotton yarn.', 1],
  ['Bagru Block Prints', 'Home decor', 'Block-printed Cotton Table Runner', 699, 12, 3, '150 cm', 'A table runner with a Bagru floral print.', 1],
  ['Chooda Lane', 'Jewellery', 'Oxidised Silver Jhumkas', 349, 25, 5, '1 pair', 'Oxidised jhumkas with small ghungroos.', 1],
  ['Mithila Rang', 'Jewellery', 'Madhubani Painted Pendant', 299, 20, 4, '45 cm chain', 'A wooden pendant painted with a Madhubani fish.', 1],
  ['Chooda Lane', 'Jewellery', 'Kundan Maang Tikka', 599, 12, 3, '1 piece', 'A kundan maang tikka for weddings and festivals.', 1],
  ['Chooda Lane', 'Jewellery', 'Terracotta Jhumka Earrings', 249, 20, 4, '1 pair', 'Light clay jhumkas painted by hand.', 1],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Kashmiri Red Chilli Powder', 160, 30, 6, '200 g', 'Bright and mild chilli powder for colour.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Coriander Powder', 90, 40, 8, '200 g', 'Stone-ground coriander seeds.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Black Pepper Whole', 240, 25, 5, '100 g', 'Bold whole pepper from Kerala farms.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Green Cardamom', 340, 20, 4, '50 g', 'Fragrant green cardamom pods.', 1],
  ['Thekua Ghar', 'Pantry and spices', 'Panch Phoron', 90, 30, 6, '100 g', 'A Bihari five-seed tempering mix.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Hing Powder', 190, 25, 5, '50 g', 'Strong asafoetida for dal and sabzi.', 0],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Pet Toy Ball', 199, 25, 5, '1 ball', 'A soft crochet ball with a squeaker.', 0],
  ['Handloom Nook', 'Kids and pets', 'Cotton Pet Collar', 249, 20, 4, 'Sizes S to L', 'A padded cotton collar with a steel buckle.', 0],
  ['Terracotta Corner', 'Kids and pets', 'Clay Pet Food Bowl', 299, 20, 4, '15 cm', 'A heavy clay bowl that does not tip over.', 0],
  ['Neem Leaf Naturals', 'Kids and pets', 'Neem Pet Shampoo', 299, 20, 4, '200 ml', 'A mild neem shampoo for dogs and cats.', 0],
  ['Handloom Nook', 'Kids and pets', 'Handwoven Pet Blanket', 549, 12, 3, '70 x 90 cm', 'A soft, washable blanket for a pet bed or sofa.', 0],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Cat Toy Mice', 249, 20, 4, 'Set of 3', 'Small crochet mice filled with catnip.', 0],
  ['Green Thumb Nursery', 'Plants and garden', 'Money Plant in Ceramic Pot', 349, 20, 4, 'Pot 12 cm', 'An easy indoor money plant in a white pot.', 1],
  ['Green Thumb Nursery', 'Plants and garden', 'Snake Plant', 449, 15, 3, 'Pot 15 cm', 'A hardy plant that cleans indoor air.', 1],
  ['Green Thumb Nursery', 'Plants and garden', 'Tulsi Plant', 199, 25, 5, 'Pot 12 cm', 'A healthy holy basil plant for your courtyard.', 1],
  ['Green Thumb Nursery', 'Plants and garden', 'Vegetable Seeds Kit', 299, 30, 6, '10 varieties', 'Tomato, chilli, spinach and more for a kitchen garden.', 1],
  ['Green Thumb Nursery', 'Plants and garden', 'Organic Vermicompost', 249, 30, 6, '5 kg', 'Rich compost for pots and garden beds.', 0],
  ['Green Thumb Nursery', 'Plants and garden', 'Garden Tool Set', 499, 15, 3, 'Set of 3', 'A trowel, a rake and a weeder with wooden handles.', 1],
  ['Thekua Ghar', 'Snacks and sweets', 'Makhana Roasted Peri Peri', 220, 30, 6, '100 g', 'Crunchy fox nuts roasted with a peri peri spice.', 0],
  ['Thekua Ghar', 'Snacks and sweets', 'Litti Chokha Ready Mix', 240, 25, 5, 'Serves 4', 'Sattu filling and spices for homemade litti.', 0],
  ['Mithila Rang', 'Gifts and festive', 'Handmade Paper Diary', 349, 25, 5, 'A5, 160 pages', 'A diary of handmade paper with a printed cover.', 1],
  ['Bagru Block Prints', 'Clothing and accessories', 'Fabric Pencil Pouch', 199, 25, 5, '1 pouch', 'A zip pouch in block-printed cotton.', 0],
  ['Mithila Rang', 'Gifts and festive', 'Madhubani Art Postcards', 199, 30, 6, 'Set of 10', 'Postcards printed from original Madhubani paintings.', 1],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Darjeeling Leaf Tea', 420, 20, 4, '100 g', 'A light first-flush Darjeeling leaf tea.', 1],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Assam CTC Tea', 260, 30, 6, '500 g', 'Strong Assam CTC for a perfect cup of chai.', 0],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Kashmiri Kahwa', 320, 20, 4, '100 g', 'Green tea with saffron, cardamom and almonds.', 1],
  ['Chilli Lane Pantry', 'Tea and coffee', 'Coorg Coffee Beans', 450, 15, 3, '250 g', 'Medium-roast arabica beans from Coorg.', 0],
  ['Thekua Ghar', 'Tea and coffee', 'Lemongrass Herbal Tea', 220, 25, 5, '100 g', 'Caffeine-free lemongrass and ginger tea.', 0],
  ['Terracotta Corner', 'Home and kitchen', 'Clay Kulhad Set', 299, 20, 4, 'Set of 6', 'Small clay cups that give chai an earthy taste.', 1],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Teddy Bear', 599, 12, 3, '25 cm', 'A soft cotton crochet teddy.', 1],
  ['Mithila Rang', 'Kids and pets', 'Wooden Spinning Top Lattu', 149, 30, 6, 'Set of 2', 'Classic wooden lattus with a cord.', 1],
  ['Mithila Rang', 'Kids and pets', 'Wooden Pallanguzhi Board', 899, 8, 2, '1 board', 'A folding board for the traditional counting game.', 1],
  ['Woolly Hook Studio', 'Kids and pets', 'Crochet Finger Puppets', 349, 15, 3, 'Set of 5', 'Animal finger puppets for story time.', 1],
  ['Mithila Rang', 'Kids and pets', 'Wooden Rattle Toy', 249, 20, 4, '1 piece', 'A smooth wooden rattle with natural colours.', 1],
  ['Mithila Rang', 'Kids and pets', 'Snakes and Ladders Cloth Board', 499, 12, 3, '60 x 60 cm', 'A hand-painted cloth board with wooden counters.', 1],
  // Products added with the owner's own photo board (2026-11-28).
  ['Chilli Lane Pantry', 'Pantry and spices', 'Hot Red Chilli Sauce', 180, 30, 6, '250 ml', 'A thin, fiery sauce of fresh red chillies and vinegar.', 0],
  ['Chilli Lane Pantry', 'Pantry and spices', 'Crispy Chilli Oil', 240, 25, 5, '200 g', 'Crunchy chilli flakes and fried garlic in oil.', 1],
  ['Terracotta Corner', 'Home and kitchen', 'Masala Dabba Spice Box', 899, 10, 2, '7 bowls', 'A round spice box with seven bowls and a small spoon.', 1],
  ['Terracotta Corner', 'Home and kitchen', 'Terracotta Water Bottle', 450, 15, 3, '1 litre', 'A clay bottle that keeps water cool, with a cork lid.', 1],
  ['Terracotta Corner', 'Home and kitchen', 'Clay Cooking Handi Set', 1199, 8, 2, 'Set of 3', 'Three unglazed clay pots for slow cooking, with a wooden spoon.', 0],
  ['Terracotta Corner', 'Home decor', 'Terracotta Hanging Lamp', 1299, 8, 2, '30 cm tall', 'A cut-work clay lantern that throws patterns on the wall.', 1],
  ['Handloom Nook', 'Clothing and accessories', 'Printed Cotton Stole', 549, 20, 4, '2 m', 'A light cotton stole with block-printed borders.', 1],
  ['Thekua Ghar', 'Snacks and sweets', 'Kaju Katli and Laddoo Box', 799, 15, 3, '500 g', 'A festive tray of kaju katli, besan laddoo and barfi.', 1],
  ['Mithila Rang', 'Home and kitchen', 'Hand-painted Wooden Spoons', 499, 15, 3, 'Set of 5', 'Wooden spoons painted with small flowers by hand.', 1],
  ['Green Thumb Nursery', 'Plants and garden', 'Wooden Plant Stand', 1499, 6, 2, '3 tiers', 'A wooden stand with three tiers for pots indoors.', 0],
];
async function addMakerShops() {
  const { hashPassword } = require('./auth');
  for (const shop of MAKER_SHOPS) {
    let seller = await db.get('SELECT id FROM sellers WHERE slug = ?', shop.slug);
    if (!seller) {
      const id = (await db.run(`
        INSERT INTO sellers (shop_name, slug, description, phone, status, shipping_fee, free_shipping_over, created_at, approved_at,
                             city, dispatch_days, return_days)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
      shop.shop_name, shop.slug, shop.description, shop.phone, shop.shipping_fee, shop.free_shipping_over, nowIso(), nowIso(),
      shop.city, shop.dispatch_days, shop.return_days)).lastInsertRowid;
      seller = { id };
      if (!(await db.get('SELECT 1 FROM users WHERE email = ?', shop.email))) {
        await db.run("INSERT INTO users (email, password_hash, role, seller_id, created_at) VALUES (?, ?, 'seller', ?, ?)",
          shop.email, hashPassword(shop.password), id, nowIso());
      }
    }
  }
  // Some first sample products now belong to these shops (catalogue team): add any still missing (never twice).
  await addMoreSampleProducts([...SAMPLE_CATEGORIES.map((category) => category.name), ...MORE_CATEGORIES.map(([name]) => name)]);
  // The Christmas products live in their own Christmas category (moved there once, in databases that had them elsewhere).
  const christmas = await db.get("SELECT id FROM categories WHERE name = 'Christmas'");
  if (christmas) {
    for (const [, category, name] of MAKER_PRODUCTS) {
      if (category === 'Christmas') await db.run('UPDATE products SET category_id = ? WHERE name = ? AND category_id <> ?', christmas.id, name, christmas.id);
    }
  }
  // The products, for these shops and the first sample shops alike (each added once, never twice).
  for (const [shopName, category, name, price, stock, low, size, description, giftable] of MAKER_PRODUCTS) {
    const seller = await db.get('SELECT id FROM sellers WHERE shop_name = ?', shopName);
    const categoryRow = await db.get('SELECT id FROM categories WHERE name = ?', category);
    if (!seller || !categoryRow || await db.get('SELECT 1 FROM products WHERE name = ?', name)) continue;
    await db.run(`
      INSERT INTO products (seller_id, category_id, name, description, emoji, price, stock, low_stock_level, active, deleted,
                            created_at, giftable, size_label)
      VALUES (?, ?, ?, ?, '', ?, ?, ?, 1, 0, ?, ?, ?)`,
    seller.id, categoryRow.id, name, description, rupees(price), stock, low, nowIso(), giftable, size);
  }
}

// ---------- The tidier catalogue (catalogue team, 2026-11-30) ----------
// 22 overlapping categories became 11 (plus Christmas). Survivors keep their id (some got a new name); the others are
// MERGED: their products move to the survivor and the old row stays, marked merged_into, hidden from every list.
// Old addresses (/category/food-and-spices) move to the new one (OLD_CATEGORY_SLUGS, used by routes/storefront.js).
const CATEGORY_RENAMES = [
  ['Clothing', 'Clothing and accessories'], ['Beauty and personal care', 'Beauty and wellness'],
  ['Baby care', 'Kids and pets'], ['Festive and puja', 'Gifts and festive'],
];
const CATEGORY_MERGES = [
  ['Food and spices', 'Pantry and spices'], ['Fresh and organic', 'Pantry and spices'], ['Breakfast and spreads', 'Pantry and spices'],
  ['Cleaning essentials', 'Home and kitchen'], ['Bags and accessories', 'Clothing and accessories'],
  ['Health and wellness', 'Beauty and wellness'], ['Toys and games', 'Kids and pets'], ['Pet care', 'Kids and pets'],
  ['Gifts and crafts', 'Gifts and festive'], ['Stationery and prints', 'Gifts and festive'],
  ...CATEGORY_RENAMES, // in case a renamed category's new name was already taken: then it is merged instead
];
const categorySlug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// { 'food-and-spices': 'pantry-and-spices', 'clothing': 'clothing-and-accessories', ... }
const OLD_CATEGORY_SLUGS = Object.fromEntries(CATEGORY_MERGES.map(([oldName, newName]) => [categorySlug(oldName), categorySlug(newName)]));

// The shops' old descriptions, changed so each shop's words match what it really sells (only when the seller has not
// written their own since).
const OLD_SHOP_DESCRIPTIONS = {
  'Chilli Lane Pantry': 'Small-batch chilli pickles, hot sauces and spice mixes, made in our own kitchen.',
  'Terracotta Corner': 'Hand-made clay pots, cups and lamps from a family pottery.',
  'Handloom Nook': 'Soft cotton stoles, towels and bags woven on hand looms.',
  'Thekua Ghar': 'Festive Bihari sweets and snacks, fried in pure desi ghee in a home kitchen.',
  'Mithila Rang': 'Hand-painted Madhubani art on wood, paper and cloth, by women artists from Mithila.',
  'Chooda Lane': 'Bridal chooda, latkans and festive puja sets, finished by hand.',
  'Bagru Block Prints': 'Hand-block printed mulmul sarees and dupattas in natural dyes.',
  'Neem Leaf Naturals': 'Cold-process soaps, hair oils, ubtan and attars made in small batches.',
};

// Every sample product as { shop, category, name } (where it lives now).
function sampleProductHomes() {
  const homes = [];
  for (const [shop, products] of Object.entries(SAMPLE_PRODUCTS)) for (const p of products) homes.push({ shop, category: p.category, name: p.name });
  for (const [shop, category, name] of [...MORE_PRODUCTS, ...MAKER_PRODUCTS]) homes.push({ shop, category, name });
  return homes;
}

// Runs once (the settings row remembers it). A brand-new database has no categories yet: it is simply marked done,
// because the sample data above is already written in the merged form.
async function tidyCatalogue() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'catalogue_v1'")) return;
  if ((await db.get('SELECT COUNT(*) AS n FROM categories')).n > 0) {
    await mergeCategories();
    await placeSampleProducts();
    await replaceDishonestSampleProducts();
    for (const [shop, oldText] of Object.entries(OLD_SHOP_DESCRIPTIONS)) {
      const fresh = [...SAMPLE_SHOPS, ...MAKER_SHOPS].find((row) => row.shop_name === shop);
      await db.run('UPDATE sellers SET description = ? WHERE shop_name = ? AND description = ?', fresh.description, shop, oldText);
    }
    for (const [oldSlug, newSlug] of Object.entries(OLD_CATEGORY_SLUGS)) {
      await db.run('UPDATE promo_cards SET link = ? WHERE link = ?', '/category/' + newSlug, '/category/' + oldSlug);
    }
    // Kids and pets (once Baby care) takes the new tile photo: its old one showed baby clothes only.
    const kids = await db.get("SELECT id, photo FROM categories WHERE name = 'Kids and pets'");
    if (kids && kids.photo) {
      await db.run('UPDATE categories SET photo = NULL WHERE id = ?', kids.id);
      await deletePhoto(kids.photo);
    }
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('catalogue_v1', 'done')");
}

// Renames the survivors, then moves every product of a merged category to its survivor and marks the old row.
async function mergeCategories() {
  for (const [oldName, newName] of CATEGORY_RENAMES) {
    if (!(await db.get('SELECT 1 FROM categories WHERE name = ?', newName))) await db.run('UPDATE categories SET name = ? WHERE name = ?', newName, oldName);
  }
  for (const [oldName, newName] of CATEGORY_MERGES) {
    const from = await db.get('SELECT id FROM categories WHERE name = ? AND merged_into IS NULL', oldName);
    const into = await db.get('SELECT id FROM categories WHERE name = ? AND merged_into IS NULL', newName);
    if (!from || !into || from.id === into.id) continue;
    await db.run('UPDATE products SET category_id = ? WHERE category_id = ?', into.id, from.id);
    await db.run('UPDATE categories SET merged_into = ? WHERE id = ?', into.id, from.id);
  }
}

// Puts each sample product in its category and its fitting shop. A product that is already in an order keeps its shop.
async function placeSampleProducts() {
  const shopNames = [...SAMPLE_SHOPS, ...MAKER_SHOPS].map((shop) => shop.shop_name);
  const sampleShopIds = (await db.all('SELECT id FROM sellers WHERE shop_name = ANY(?)', shopNames)).map((row) => row.id);
  for (const { shop, category, name } of sampleProductHomes()) {
    const categoryRow = await db.get('SELECT id FROM categories WHERE name = ? AND merged_into IS NULL', category);
    const seller = await db.get('SELECT id FROM sellers WHERE shop_name = ?', shop);
    if (categoryRow) await db.run('UPDATE products SET category_id = ? WHERE name = ? AND seller_id = ANY(?)', categoryRow.id, name, sampleShopIds);
    if (seller) {
      await db.run(`UPDATE products SET seller_id = ? WHERE name = ? AND seller_id <> ? AND seller_id = ANY(?)
        AND NOT EXISTS (SELECT 1 FROM order_items WHERE order_items.product_id = products.id)`, seller.id, name, seller.id, sampleShopIds);
    }
  }
}

// Two sample products whose photos were not honest: the floor cleaner (a factory jug with another company's label)
// becomes a soap gift box with its own photo; the seed paper notebook (a plain lined notebook) is switched off.
// Nothing is deleted. A product already in an order is only switched off, so its orders and reviews stay true.
async function replaceDishonestSampleProducts() {
  const cleaner = await db.get("SELECT id, photo FROM products WHERE name = 'Neem Floor Cleaner'");
  if (cleaner) {
    const ordered = await db.get('SELECT 1 FROM order_items WHERE product_id = ?', cleaner.id);
    const beauty = await db.get("SELECT id FROM categories WHERE name = 'Beauty and wellness' AND merged_into IS NULL");
    if (ordered || !beauty) {
      await db.run('UPDATE products SET active = 0 WHERE id = ?', cleaner.id);
    } else {
      await db.run(`UPDATE products SET name = 'Orange and Clove Soap Gift Box', category_id = ?, price = ?, size_label = 'Box of 4', giftable = 1,
        description = 'Four cold-process soaps with orange peel and clove, tied with twine and dried orange.', photo = NULL WHERE id = ?`,
      beauty.id, rupees(449), cleaner.id);
      await deletePhoto(cleaner.photo); // the sample photo of the new name fills it at start-up
    }
  }
  await db.run("UPDATE products SET active = 0 WHERE name = 'Seed Paper Notebook'");
  await db.run(`UPDATE products SET description = 'A notebook with a hand-block printed kraft cover and plain pages.'
    WHERE name = 'Block-printed Notebook' AND description = 'A cotton-covered notebook with plain pages.'`);
}

// Fills the details list (sample-details.js) of every sample product that has none yet. Done once.
async function addSampleDetails() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'sample_details_v1'")) return;
  const { sampleDetails } = require('./sample-details');
  const names = sampleProductHomes().map((home) => home.name);
  const rows = await db.all(`
    SELECT products.id, products.name, products.size_label, sellers.shop_name, sellers.city, categories.name AS category_name
    FROM products JOIN sellers ON sellers.id = products.seller_id JOIN categories ON categories.id = products.category_id
    WHERE products.details = '' AND products.name = ANY(?)`, names);
  for (const row of rows) await db.run('UPDATE products SET details = ? WHERE id = ?', JSON.stringify(sampleDetails(row)), row.id);
  await db.run("INSERT INTO settings (key, value) VALUES ('sample_details_v1', 'done')");
}

// Extra sample photos (sample-photos/gallery-<product>-2.jpg, -3.jpg ...) for products that have no extra photos yet.
async function addSampleGalleryPhotos() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'sample_gallery_v1'")) return;
  const files = fs.existsSync(SAMPLE_PHOTOS_DIR) ? fs.readdirSync(SAMPLE_PHOTOS_DIR).filter((file) => /^gallery-.+-\d\.jpg$/.test(file)).sort() : [];
  for (const file of files) {
    const [, slug, number] = /^gallery-(.+)-(\d)\.jpg$/.exec(file);
    const product = (await db.all('SELECT id, name FROM products')).find((row) => categorySlug(row.name) === slug);
    if (!product) continue;
    const newName = crypto.randomBytes(16).toString('hex') + '.jpg';
    await savePhotoBytes(newName, 'image/jpeg', fs.readFileSync(path.join(SAMPLE_PHOTOS_DIR, file)));
    await db.run('INSERT INTO product_photos (product_id, photo, position, created_at) VALUES (?, ?, ?, ?)', product.id, newName, Number(number), nowIso());
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('sample_gallery_v1', 'done')");
}


// The Christmas tile's photo changed to a gift box with a red bow: done once (the settings row remembers it), so the
// sample photo fills it again. A photo the admin uploads later is never touched.
// The owner's photo board (2026-11-28): these products take its pictures instead of their old photos. Done once
// (the settings row remembers it): their photo is cleared, so the sample photo of the same name fills it again.
const BOARD_PHOTO_PRODUCTS = fs.existsSync(path.join(__dirname, 'sample-photos', 'board-products.txt'))
  ? fs.readFileSync(path.join(__dirname, 'sample-photos', 'board-products.txt'), 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  : [];
async function useBoardPhotos() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'board_photos_v1'")) return;
  for (const name of BOARD_PHOTO_PRODUCTS) {
    const rows = await db.all("SELECT id, photo FROM products WHERE name = ? AND photo IS NOT NULL AND photo <> ''", name);
    for (const row of rows) {
      await db.run('UPDATE products SET photo = NULL WHERE id = ?', row.id);
      await deletePhoto(row.photo);
    }
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('board_photos_v1', 'done')");
}

async function useNewChristmasTilePhoto() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'christmas_tile_photo_v2'")) return;
  await db.run("UPDATE categories SET photo = NULL WHERE name = 'Christmas'");
  await db.run("INSERT INTO settings (key, value) VALUES ('christmas_tile_photo_v2', 'done')");
}

// Gift box team: three curated gift boxes, each made of real sample products from several shops (found by name).
const SAMPLE_GIFT_BOXES = [
  ['Festive treats', 'festive-treats', 'Sweets, chai and diyas from three kitchens and studios, for a festive evening at home.',
    ['Desi Ghee Thekua', 'Khaja Layered Sweet', 'Masala Chai Blend', 'Jaggery Peanut Chikki', 'Clay Diya Set (12)']],
  ['Home with clay and colour', 'home-with-clay-and-colour', 'A clay vase, painted coasters, a block-printed runner and a crochet flower pot for a brighter room.',
    ['Clay Bud Vase', 'Madhubani Fish Coaster Set', 'Block-printed Cotton Table Runner', 'Crochet Sunflower Pot']],
  ['Little ones', 'little-ones', 'Soft, hand-made things for a baby or a small child: crochet, muslin and clay toys.',
    ['Crochet Baby Booties and Cap', 'Muslin Baby Bibs', 'Clay Spinning Tops', 'Crochet Finger Puppets']],
];

// The sample gift boxes, added once (settings gift_boxes_v1), so a box the admin changes or switches off stays that way.
// A product name that is not found is simply left out.
async function addSampleGiftBoxes() {
  if (await db.get("SELECT 1 FROM settings WHERE key = 'gift_boxes_v1'")) return;
  let position = 0;
  for (const [name, slug, description, productNames] of SAMPLE_GIFT_BOXES) {
    position += 1;
    await db.run(`INSERT INTO gift_boxes (name, slug, description, enabled, position, created_at) VALUES (?, ?, ?, 1, ?, ?)
      ON CONFLICT (slug) DO NOTHING`, name, slug, description, position, nowIso());
    const box = await db.get('SELECT id FROM gift_boxes WHERE slug = ?', slug);
    let itemPosition = 0;
    for (const productName of productNames) {
      const product = await db.get('SELECT id FROM products WHERE name = ? AND deleted = 0 ORDER BY id LIMIT 1', productName);
      if (!product) continue;
      itemPosition += 1;
      await db.run('INSERT INTO gift_box_items (box_id, product_id, position) VALUES (?, ?, ?) ON CONFLICT (box_id, product_id) DO NOTHING',
        box.id, product.id, itemPosition);
    }
  }
  await db.run("INSERT INTO settings (key, value) VALUES ('gift_boxes_v1', 'done')");
}

// The promo cards, added once (when there are none).
async function addSamplePromoCards() {
  if ((await db.get('SELECT COUNT(*) AS n FROM promo_cards')).n > 0) return;
  let position = 0;
  for (const [title, line, link, tone] of SAMPLE_PROMO_CARDS) {
    position += 1;
    await db.run('INSERT INTO promo_cards (position, title, line, link, tone, enabled) VALUES (?, ?, ?, ?, ?, 1)', position, title, line, link, tone);
  }
}

// The seasons, added once when missing: Christmas, 1 to 26 December (until 23:59) of this year.
async function addDefaultSeasons() {
  const year = new Date().getFullYear();
  await db.run("INSERT OR IGNORE INTO seasons (key, name, starts_at, ends_at, enabled) VALUES ('christmas', 'Christmas', ?, ?, 1)",
    `${year}-12-01 00:00`, `${year}-12-26 23:59`);
  // Winter: a frosty, festive look from mid-November to the end of February (Christmas wins inside its own dates).
  await db.run("INSERT OR IGNORE INTO seasons (key, name, starts_at, ends_at, enabled) VALUES ('winter', 'Winter', ?, ?, 1)",
    `${year}-11-15 00:00`, `${year + 1}-02-28 23:59`);
}

// Settings the app needs. Added only when missing, so a change the admin makes is never overwritten.
async function addDefaultSettings() {
  const defaults = [['default_commission_bps', '1000'], ['cod_enabled', '1'], ['early_bird_slots', '0'], ['early_bird_bps', '500'], ['early_bird_days', '90']];
  for (const [key, value] of defaults) await db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, value);
}

// The sample shops' city, dispatch days and return window (only while a sample shop has no city yet).
async function addSampleShopDetails() {
  for (const [shopName, details] of Object.entries(SAMPLE_SHOP_DETAILS)) {
    await db.run("UPDATE sellers SET city = ?, dispatch_days = ?, return_days = ? WHERE shop_name = ? AND city = ''",
      details.city, details.dispatch_days, details.return_days, shopName);
  }
}

// ---------- Photos (kept in the database) ----------

// Saves a photo's bytes under a name. Never overwrites (the name is new and random).
async function savePhotoBytes(name, type, bytes) {
  await db.run('INSERT INTO photos (name, type, bytes, created_at) VALUES (?, ?, ?, ?)', name, type, bytes, nowIso());
}
// A saved photo ({ type, bytes }), or undefined.
async function loadPhoto(name) {
  return db.get('SELECT type, bytes FROM photos WHERE name = ?', name);
}
// Deletes a saved photo (only names this app made itself).
async function deletePhoto(name) {
  if (name && /^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)) await db.run('DELETE FROM photos WHERE name = ?', name);
}

// The sample photos (free Unsplash photos, see CREDITS.md) live in the sample-photos folder, named after what they
// show: category-<name>.jpg, promo-<title>.jpg, product-<name>.jpg. A category, promo card or product that has NO photo
// yet and has a matching file gets a copy of it under a new random name. A photo someone uploaded is never replaced.
const SAMPLE_PHOTOS_DIR = path.join(__dirname, 'sample-photos');
const photoSlug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Returns true when nothing is left to fill (false when it stopped at its limit for this start).
async function addSamplePhotos() {
  if (!fs.existsSync(SAMPLE_PHOTOS_DIR)) return true;
  const files = new Set(fs.readdirSync(SAMPLE_PHOTOS_DIR));
  const targets = [['category', 'categories', 'name'], ['promo', 'promo_cards', 'title'], ['product', 'products', 'name']];
  let left = Number(process.env.SAMPLE_PHOTOS_PER_START) || 25; // a few at a time, so a live start-up stays quick
  for (const [kind, table, nameColumn] of targets) {
    const retired = table === 'categories' ? ' AND merged_into IS NULL' : ''; // a merged category is never shown
    const rows = await db.all(`SELECT id, ${nameColumn} AS name FROM ${table} WHERE (photo IS NULL OR photo = '')${retired}`);
    for (const row of rows) {
      const file = `${kind}-${photoSlug(row.name)}.jpg`;
      if (!files.has(file)) continue;
      if (left <= 0) return false;
      left -= 1;
      const newName = crypto.randomBytes(16).toString('hex') + '.jpg';
      await savePhotoBytes(newName, 'image/jpeg', fs.readFileSync(path.join(SAMPLE_PHOTOS_DIR, file)));
      await db.run(`UPDATE ${table} SET photo = ? WHERE id = ?`, newName, row.id);
    }
  }
  return true;
}

// The sample photos were made smaller on 2026-11-30 (640 pixels wide instead of 720 to 960, about half the bytes).
// sample-photos/old-photo-md5.json lists the fingerprint (md5) of every old file. A saved photo whose bytes are still
// exactly an old file gets the new, smaller file's bytes under the SAME name (it is the same picture). A photo
// someone uploaded never matches, so it is never touched. A few at a time; returns true when none is left.
const OLD_PHOTO_FINGERPRINTS_FILE = path.join(SAMPLE_PHOTOS_DIR, 'old-photo-md5.json');
async function shrinkOldSamplePhotos() {
  if (!fs.existsSync(OLD_PHOTO_FINGERPRINTS_FILE)) return true;
  const oldFiles = JSON.parse(fs.readFileSync(OLD_PHOTO_FINGERPRINTS_FILE, 'utf8')); // { md5: 'product-x.jpg' }
  const saved = await db.all('SELECT name, md5(bytes) AS md5 FROM photos'); // the database works out the fingerprints
  const toShrink = saved.filter((photo) => oldFiles[photo.md5] && fs.existsSync(path.join(SAMPLE_PHOTOS_DIR, oldFiles[photo.md5])));
  let left = Number(process.env.SAMPLE_PHOTOS_PER_START) || 25;
  for (const photo of toShrink) {
    if (left <= 0) return false;
    left -= 1;
    const smaller = fs.readFileSync(path.join(SAMPLE_PHOTOS_DIR, oldFiles[photo.md5]));
    await db.run('UPDATE photos SET bytes = ? WHERE name = ?', smaller, photo.name);
  }
  return true;
}

// Fills the database with the sample data, but only when it has no users yet (a brand-new database).
// Returns true when it added the data.
async function fillSampleDataIfEmpty() {
  if ((await db.get('SELECT COUNT(*) AS n FROM users')).n > 0) return false;
  const { hashPassword } = require('./auth'); // loaded here, not at the top, because auth.js also loads db.js
  await db.tx(async () => {
    const categoryIds = await addSampleCategories();
    const shopIds = await addSampleShops();
    await addDemoLogins(shopIds, hashPassword);
    await addSampleProducts(shopIds, categoryIds);
  });
  await addSampleShopDetails();
  await tagSampleGifts();
  await addSampleGiftWrap();
  await addSampleSizes();
  await addMoreSampleProducts([...SAMPLE_CATEGORIES.map((category) => category.name), ...MORE_CATEGORIES.map(([name]) => name)]);
  await db.run("UPDATE sellers SET approved_at = created_at WHERE approved_at IS NULL AND status = 'active'");
  await addSamplePhotos();
  return true;
}

// Adds the 4 categories. Returns { 'Food and spices': id, ... }.
async function addSampleCategories() {
  const ids = {};
  for (const category of SAMPLE_CATEGORIES) {
    await db.run('INSERT OR IGNORE INTO categories (name, commission_bps) VALUES (?, ?)', category.name, category.commission_bps);
    ids[category.name] = (await db.get('SELECT id FROM categories WHERE name = ?', category.name)).id;
  }
  return ids;
}

// Adds the 4 shops. Returns { 'Chilli Lane Pantry': id, ... }.
async function addSampleShops() {
  const ids = {};
  for (const shop of SAMPLE_SHOPS) {
    ids[shop.shop_name] = (await db.run(`
      INSERT INTO sellers (shop_name, slug, description, phone, status, commission_bps, shipping_fee, free_shipping_over, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    shop.shop_name, shop.slug, shop.description, shop.phone, shop.status, shop.commission_bps, shop.shipping_fee,
    shop.free_shipping_over, nowIso())).lastInsertRowid;
  }
  return ids;
}

// Adds the admin and one login per sample shop. Only the password hash is saved, never the password.
async function addDemoLogins(shopIds, hashPassword) {
  for (const account of DEMO_ACCOUNTS) {
    if (account.role === 'admin' && account.password.length < ADMIN_PASSWORD_MIN) {
      throw new Error(`An admin password must be at least ${ADMIN_PASSWORD_MIN} characters.`);
    }
    const sellerId = account.shop ? shopIds[account.shop] : null;
    await db.run('INSERT INTO users (email, password_hash, role, seller_id, created_at) VALUES (?, ?, ?, ?, ?)',
      account.email, hashPassword(account.password), account.role, sellerId, nowIso());
  }
}

// Adds the 18 sample products.
async function addSampleProducts(shopIds, categoryIds) {
  for (const [shopName, products] of Object.entries(SAMPLE_PRODUCTS)) {
    for (const p of products) {
      await db.run(`
        INSERT INTO products (seller_id, category_id, name, description, emoji, price, stock, low_stock_level, active, deleted, created_at)
        VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, 0, ?)`,
      shopIds[shopName], categoryIds[p.category] || (await db.get('SELECT id FROM categories WHERE name = ?', p.category)).id, p.name, p.description, rupees(p.price), p.stock, p.low, p.switchedOff ? 0 : 1, nowIso());
    }
  }
}

// ---------- Getting the database ready ----------

// The set-up's version: a fingerprint of this file and of the sample photos. When any of the set-up code, the sample
// data or the photos change, it changes by itself, so nobody has to remember to bump a number.
function makeSetupVersion() {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(__filename));
  hash.update(fs.readFileSync(path.join(__dirname, 'fulfilment-tables.js'))); // its tables are part of the set-up too
  if (fs.existsSync(SAMPLE_PHOTOS_DIR)) {
    for (const file of fs.readdirSync(SAMPLE_PHOTOS_DIR).sort()) {
      hash.update(file + ':' + fs.statSync(path.join(SAMPLE_PHOTOS_DIR, file)).size + ';');
    }
  }
  return hash.digest('hex').slice(0, 16);
}
const SETUP_VERSION = makeSetupVersion();

// Which set-up version the database has finished: { setup, photos } (each null when not done, or on a new database).
async function readSetupMarks() {
  const table = await db.get("SELECT to_regclass('settings') IS NOT NULL AS found");
  if (!table.found) return { setup: null, photos: null }; // no settings table yet: a brand-new database
  const rows = await db.all("SELECT key, value FROM settings WHERE key IN ('setup_version', 'photos_version')");
  const marks = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return { setup: marks.setup_version || null, photos: marks.photos_version || null };
}

// Remembers that one part of the set-up is done for this version.
async function saveSetupMark(key) {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, SETUP_VERSION);
}

// The full set-up: tables, settings, seasons and sample data. One at a time, even when several live functions start
// together; the one that waited checks again, so the work is done only once. Returns true for a brand-new database.
async function runFullSetup() {
  return db.tx(async () => {
    await db.lock('bazaar-setup');
    if ((await readSetupMarks()).setup === SETUP_VERSION) return false; // another start finished it meanwhile
    await createTables();
    await addDefaultSettings();
    await addDefaultSeasons();
    await tidyCatalogue(); // before the sample categories, so an older database is merged first
    await addMoreSampleProducts(await addMoreCategories());
    await addSamplePromoCards();
    await addSampleShopDetails();
    const isNew = await fillSampleDataIfEmpty();
    await addMakerShops();
    await useNewChristmasTilePhoto();
    await useBoardPhotos();
    await addSampleDetails();
    await addSampleGalleryPhotos();
    await addSampleGiftBoxes(); // gift box team: the curated boxes, once
    await require('./sample-stories').fillSampleStories(db); // discovery team: sample shops' state and maker story
    await require('./sample-stories').markSampleHandmade(db);
    await saveSetupMark('setup_version');
    return isNew;
  });
}

// The sample photos, a few per start. Only one start works on them at a time; the others do not wait for it.
async function fillPhotosIfFree() {
  await db.tx(async () => {
    const free = await db.get('SELECT pg_try_advisory_xact_lock(hashtext(?), 0) AS got', 'bazaar-photos');
    if (!free.got) return;
    const shrunk = await shrinkOldSamplePhotos();
    const filled = await addSamplePhotos();
    if (shrunk && filled) await saveSetupMark('photos_version');
  });
}

// Starts (on a laptop) and gets the database ready once per process. A database that already has this version's
// set-up costs one quick query (so a live function's cold start stays fast); otherwise the full set-up runs.
// Every entry point (server.js, the Netlify function, the tests) waits for this before answering anything.
// Returns true when the sample data was added just now (a brand-new database).
let readyPromise = null;
function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (IS_LOCAL) await startLocalPostgres();
      const marks = await readSetupMarks();
      const isNew = marks.setup === SETUP_VERSION ? false : await runFullSetup();
      if (marks.photos !== SETUP_VERSION) await fillPhotosIfFree();
      return isNew;
    })();
    readyPromise.catch(() => { readyPromise = null; }); // a failed start can be tried again
  }
  return readyPromise;
}

// The web address of a photo, or null when it has none (the page then shows the kit's placeholder art).
function photoUrl(photo) {
  return photo ? '/uploads/' + photo : null;
}

module.exports = {
  SCHEMA_SQL, ADDED_COLUMNS, ADMIN_PASSWORD_MIN, db, ready, close, nowIso, searchForm, fillSampleDataIfEmpty, DEMO_ACCOUNTS, DB_LABEL, IS_LOCAL,
  photoUrl, savePhotoBytes, loadPhoto, deletePhoto, OLD_CATEGORY_SLUGS,
};
