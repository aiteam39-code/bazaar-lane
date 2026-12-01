# Bazaar Lane

A marketplace where many small, independent shops sell handmade goods in one place. Customers fill one bag from several shops and pay once. Each shop packs and sends its own part. The platform takes a commission and pays the rest to the shops. Payments run in test mode only: no real money moves.

## Run it on your computer

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:3000. On a laptop the app starts its own small Postgres database in the `pgdata` folder (the first start takes a little longer: it sets it up and adds sample shops, 21 categories, 52 products and photos). `npm run dev` restarts the app by itself when you save a file.

### Test logins

The sample admin and shop logins are in `DEMO_ACCOUNTS` near the top of the sample data in `db.js`. They are test passwords for the sample data only. Log in at http://localhost:3000/login.html.

- Admin: http://localhost:3000/admin/
- A shop: http://localhost:3000/seller/
- Customers do not log in: they browse, add to the bag and check out as guests. Payments use FakePay, a pretend payment page built into the app.

## Check that nothing broke

```bash
npm run check
```

This starts a separate test copy of the app (port 3101, its own database in your temp folder) and prints PASS or FAIL for every checklist item. All of them must pass before you share a change. The layout check opens Google Chrome without a window; set `CHROME_PATH` if Chrome is somewhere else.

## How the project is built

- `CLAUDE.md` is the project notebook: the rules, the full checklist and what has been built. Read it first.
- Node.js and Express, Postgres (`db.js` is the only file that talks to it), plain HTML, CSS and JavaScript in `public/`. No build step.
- Live, the site runs on Netlify (`netlify.toml`, `netlify/functions/`) with its data in Supabase. The connection is the `DATABASE_URL` secret, set only in Netlify's settings.
- The look comes from the Interaction Kit in `kit/` (do not edit it): its colour tokens, the Instrument Sans font and its 14 components (`window.IK`).
- `app.js` is the app; `server.js` starts it on a laptop. `routes/` has one file per area. `orderStatus.js` is the only place an order's status changes. Money is stored as whole paise.

## Working together

1. Get the latest code: `git pull`.
2. Make a branch for your change: `git checkout -b my-change`.
3. Make the change, run `npm run check`, then commit and push the branch: `git push -u origin my-change`.
4. Open a pull request on GitHub so someone else can look at it before it goes into `main`.

Never commit the `pgdata/` and `backups/` folders or a `.env` file. `.gitignore` already keeps them out. Never put the database password or real payment keys in the code: the app only takes Razorpay TEST keys, from environment variables.

## Photos

The sample photos in `sample-photos/` are free Unsplash photos. `CREDITS.md` lists each photographer and link.

## Environment variables

Set these in the shell (or in Netlify's settings), never in code or in a file that is shared:

- `DATABASE_URL`: the Postgres connection (live). Without it a laptop starts its own database.
- `ANTHROPIC_API_KEY`: switches on the Claude features (the concierge at `/concierge` and "Write it for me" on the seller Products page). Read only on the server. Without it the concierge falls back to normal search and the seller helper says it is not switched on.
- `ANTHROPIC_MODEL` (optional): the model name; the default is a fast one.
- `CONCIERGE_MODEL` (optional): the model for the gift concierge (default `claude-haiku-5-5`; `ANTHROPIC_MODEL` also works). The concierge is `POST /api/concierge { query }` (10 requests a minute per visitor, 12 second timeout). Without a key, or if the AI fails, the five demo questions are answered from `demo-fallback.json` (product names, turned into ids at serve time) and anything else gets plain search matches with an honest note. See `.env.example`.
