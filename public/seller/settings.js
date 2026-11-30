// seller/settings.js - the seller's own shop settings (name, city, description, shipping fee, free-shipping limit,
// dispatch days and return window) and payout details (account holder, UPI or bank account + IFSC, PAN, GSTIN,
// pickup address and PIN). The server checks everything again and only changes this seller's own shop.

const settingsForm = document.getElementById('settings-form');
const formMessage = document.getElementById('form-message');
const payoutForm = document.getElementById('payout-form');
const payoutMessage = document.getElementById('payout-message');

// Loads the shop's settings and payout details into the forms. An open or pending shop may change its settings;
// a suspended shop can look at them. Every shop may keep its payout details up to date.
async function loadSettings() {
  try {
    const data = await api('GET', '/api/seller/shop');
    fillForm(data.shop, data.return_choices, data.states || []);
    fillPayoutForm(data.payout);
    const canChange = data.shop.status === 'active' || data.shop.status === 'pending';
    settingsForm.querySelectorAll('input, textarea, select, button').forEach((field) => { field.disabled = !canChange; });
    showShopNote(data.shop.status);
    settingsForm.classList.remove('hidden');
    payoutForm.classList.remove('hidden');
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// A calm note (not an error): a pending shop can get ready now; a suspended shop cannot change its settings.
function showShopNote(status) {
  const box = document.getElementById('message');
  if (status === 'pending') {
    box.className = 'message info';
    box.textContent = 'Your shop is waiting for approval. Get your settings and payout details ready now: customers see your shop once the admin approves it.';
  } else if (status === 'suspended') {
    box.className = 'message note';
    box.textContent = 'Your shop is suspended, so these settings cannot be changed now. You can change them once the admin reactivates your shop. Payout details can still be updated.';
  }
}

// Puts the saved payout details in the payout form.
function fillPayoutForm(payout) {
  const fields = {
    'payout-name': payout.payout_name, 'payout-upi': payout.payout_upi, 'payout-account': payout.payout_account,
    'payout-ifsc': payout.payout_ifsc, pan: payout.pan, gstin: payout.gstin,
    'pickup-address': payout.pickup_address, 'pickup-pin': payout.pickup_pin,
  };
  for (const [id, value] of Object.entries(fields)) document.getElementById(id).value = value || '';
}

// Saves the payout details. The server checks every format and lists every problem at once.
payoutForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = (id) => document.getElementById(id).value;
  try {
    const answer = await api('PUT', '/api/seller/payout-details', {
      payout_name: value('payout-name'), payout_upi: value('payout-upi'), payout_account: value('payout-account'),
      payout_ifsc: value('payout-ifsc'), pan: value('pan'), gstin: value('gstin'),
      pickup_address: value('pickup-address'), pickup_pin: value('pickup-pin'),
    });
    fillPayoutForm(answer.payout);
    showMessage(payoutMessage, answer.message, 'ok');
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showMessage(payoutMessage, error.message, 'error');
  }
});

// Puts the saved values in the form (money as rupees).
function fillForm(shop, returnChoices, states) {
  document.getElementById('shop-name').value = shop.shop_name;
  document.getElementById('shop-address').textContent = '/store/' + shop.slug;
  document.getElementById('city').value = shop.city;
  document.getElementById('description').value = shop.description;
  document.getElementById('shipping-fee').value = paiseToRupeesText(shop.shipping_fee);
  document.getElementById('free-over').value = shop.free_shipping_over === null ? '' : paiseToRupeesText(shop.free_shipping_over);
  document.getElementById('gift-wrap').value = paiseToRupeesText(shop.gift_wrap_price);
  fillChoices('dispatch-days', [1, 2, 3, 4, 5, 6, 7].map((d) => [d, `${d} day${d === 1 ? '' : 's'}`]), shop.dispatch_days);
  fillChoices('return-days', returnChoices.map((d) => [d, d === 0 ? 'No returns' : `Within ${d} days of delivery`]), shop.return_days);
  // The maker's profile ("Meet the maker" on the shop page).
  fillChoices('state', [['', 'Choose your state'], ...states.map((name) => [name, name])], shop.state || '');
  document.getElementById('maker-since').value = shop.maker_since ? String(shop.maker_since) : '';
  document.getElementById('story').value = shop.story || '';
  document.getElementById('how-made').value = shop.how_made || '';
}

function fillChoices(id, choices, chosen) {
  document.getElementById(id).replaceChildren(...choices.map(([value, text]) => {
    const option = make('option', '', text);
    option.value = String(value);
    option.selected = value === chosen;
    return option;
  }));
}

// Saves the form. The server answers with a plain message for the first problem.
settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const answer = await api('PUT', '/api/seller/shop', {
      shop_name: document.getElementById('shop-name').value,
      city: document.getElementById('city').value,
      description: document.getElementById('description').value,
      shipping_fee: document.getElementById('shipping-fee').value,
      free_shipping_over: document.getElementById('free-over').value,
      gift_wrap_price: document.getElementById('gift-wrap').value,
      dispatch_days: document.getElementById('dispatch-days').value,
      return_days: document.getElementById('return-days').value,
      state: document.getElementById('state').value,
      maker_since: document.getElementById('maker-since').value,
      story: document.getElementById('story').value,
      how_made: document.getElementById('how-made').value,
    });
    showMessage(formMessage, answer.message, 'ok');
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showMessage(formMessage, error.message, 'error');
  }
});

loadSettings();
