# Bazaar Lane: Product Requirements Document

*Handmade India, direct from the maker. Demo day, 1 December 2026.*

## 1. Problem
**The issue.** Someone who wants an authentic Indian handloom or handmade piece (a saree, a Madhubani painting, clay pottery, a thekua box) cannot easily buy it from the person who made it. Search results are filled with machine-made copies sold as "handmade". The few real makers sell through scattered Instagram pages and word of mouth: no single catalogue, no safe way to pay, no order tracking, no proof a seller is real.

**Who faces it.**
- **Buyers** who want authentic Indian wear and home pieces and are tired of fakes.
- **Independent makers and weavers** who have the skill but no website, no payments, no stock or order system, and no way to be found.

## 2. Users
| User | Who they are | What they need |
|---|---|---|
| Buyer | Urban and diaspora shoppers, 22 to 45, who value authentic craft and gifting | Find real handmade items fast, see who made them and where, pay once for items from several makers, track every parcel |
| Maker (seller) | A weaver, potter, painter or home food maker running a small shop | A shop page in minutes, easy product and stock tools, orders, shipping, and clear earnings |
| Admin | The marketplace team | Approve real makers, protect buyers, watch sales, set commission, pay makers out |

## 3. Solution (core)
Bazaar Lane is a marketplace where independent makers each open their own shop in one place. A buyer fills **one bag from many makers and pays once**; the platform splits the order so each maker ships their own part, takes a commission, and pays the rest to the maker. Every product shows its maker, city and story, and handmade is labelled as stated by the maker.

## 4. User flows
1. **Buyer:** open the app, type what they want ("pickle", "blue saree"), pick a product and its shop, add to the bag, add something from a second shop, check out (address, test payment), land on a tracking page that shows each maker's parcel.
2. **Maker:** sign up with a shop name, wait for approval, add products with photos and stock, accept the order, pack and ship it with a courier and tracking number, see earnings and payouts.
3. **Admin:** approve makers, watch the dashboard (orders, sales, commission), handle problems, record payouts.

## 5. Features
**Building (built and working):**
- Search with ranking, filters (price, city, state, handmade, rating), suggestions
- Maker shops with story, city and rating; "Discover makers" by state and city
- One bag for many shops, one payment, orders split per maker
- Order tracking: confirmed, processing, dispatched, out for delivery, delivered
- Reviews from verified buyers; returns and refunds
- Customer accounts and a saved wishlist
- Seller dashboard: products, stock history, orders, earnings, bulk CSV upload
- Admin: shop approval, commission, payouts, vendor performance, audit log
- Gift boxes, "Picked for you", find-by-photo (colour and shape matching)

**Not building (this round):** real money (payments run in test mode), real email and SMS, courier integration, mobile apps, multiple languages.

## 6. Data requirements
Postgres on Supabase. Core entities: **users** (buyer, seller, admin, hashed passwords), **sellers** (shop, city, state, story, payout details), **categories**, **products** (price in paise, stock, photos), **customer_orders** and **seller_orders** (one order, many maker parts), **order_items**, **payments**, **refunds**, **return_requests**, **ledger** (earnings, commission, payouts), **reviews**, **wishlist**, **audit_log**. Money is whole paise. Row-level security is on every table.

## 7. Success check
- A buyer can search, add items from two makers, check out and see two separate parcels, all working end to end.
- A maker can list a product and fulfil an order; the admin sees the commission.
- Stock never goes below zero; a failed payment never creates a paid order.
- 87 of 87 automatic checks pass; the site loads 120 simultaneous requests without failures.
- Passwords are hashed; keys are never in the code.

## 8. Demo plan (about 4 minutes)
1. Home → search "pickle" → open the product (maker, city, story).
2. Add it to the bag, add a second maker's product → show the two-maker bag.
3. Check out → FakePay → tracking page with one parcel per maker.
4. Switch to the maker's view: accept, pack and ship the order.
5. Switch to the admin view: dashboard, commission, vendor performance.
6. Close on "Discover makers" and the maker's story: why this is not another shop.
