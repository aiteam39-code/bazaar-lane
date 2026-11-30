// sell.js - "Sell with us": a real photo for the top, when sellers are paid with a worked example using the real
// default rate (worked out by the server), the default commission and the early-bird offer (with places left).

// Asks the server for the selling facts and fills the page. Without an answer the page still explains everything.
async function loadSellInfo() {
  try {
    const info = await api('GET', '/api/sell-info');
    showHeroPhoto(info.hero_photo_url);
    if (info.payout_schedule) document.getElementById('schedule-line').textContent = info.payout_schedule;
    if (info.example) showExample(info.example);
    document.getElementById('commission-line').textContent =
      `${percentText(info.default_commission_bps)} of the items total of each delivered order (shipping is yours). Some categories have their own rate.`;
    showEarlyBird(info.early_bird);
  } catch (error) {
    // The page still explains everything else.
  }
}

// The photo at the top: one of our shops' own product photos.
function showHeroPhoto(url) {
  if (!url) return;
  const photo = document.getElementById('sell-photo');
  photo.src = url;
  photo.alt = 'A hand-made product from one of the shops on Bazaar Lane';
  photo.classList.remove('hidden');
}

// "₹1,000 order -> ₹100 commission -> ₹900 to you", with the amounts the server worked out.
function showExample(example) {
  document.getElementById('example-order').textContent = formatMoney(example.order);
  document.getElementById('example-commission').textContent = formatMoney(example.commission);
  document.getElementById('example-rate').textContent = `commission (${percentText(example.rate_bps)})`;
  document.getElementById('example-to-you').textContent = formatMoney(example.to_you);
  const list = document.getElementById('example');
  list.setAttribute('aria-label', `A worked example: a ${formatMoney(example.order)} order, ${formatMoney(example.commission)} commission, ${formatMoney(example.to_you)} to you`);
  list.classList.remove('hidden');
}

// The early-bird offer, only while places are left.
function showEarlyBird(offer) {
  if (!offer || offer.places_left <= 0) return;
  const line = document.getElementById('early-bird-line');
  line.textContent = `Early-bird offer: the next ${offer.places_left} shop${offer.places_left === 1 ? '' : 's'} approved pay only ${percentText(offer.rate_bps)} for their first ${offer.days} days.`;
  line.classList.remove('hidden');
}

// 1000 basis points -> "10%", 850 -> "8.5%".
function percentText(bps) {
  return `${bps / 100}%`;
}

loadSellInfo();
