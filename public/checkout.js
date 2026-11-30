// checkout.js - the checkout page: the order summary (priced by the server), the customer's details and how they pay,
// then Place order. The browser sends only product ids and quantities: the server works out every total itself.
// Pay online: the order waits for payment and the customer goes to FakePay (or Razorpay's test checkout); only the
// server's check of the payment moves it on. Cash on delivery: the phone is checked first with a 6-digit code (the
// kit's OtpInput). After the order is placed, the bag is emptied and the tracking link is remembered.

const checkoutMessage = document.getElementById('message');
const checkoutForm = document.getElementById('checkout-form');
const formMessage = document.getElementById('form-message');
const placeButton = document.getElementById('place-order');
let cartIsReady = false; // true when the cart has products and none of them has a problem
let codIsOn = true;
let paymentProvider = 'fake';
let phoneToken = null;     // given by the server once the phone code is right
let checkedPhone = null;   // the phone that code was for
let otpState = { value: '', status: 'idle', message: '' };
let gifts = {};              // per shop slug: { wrap: true or false, message } (only while a season offers them)
let giftControlsDrawn = false;
const DRAFT_KEY = 'bazaarCheckoutDraft'; // the details typed so far (never anything about paying), kept on this device

// The customer's details: the name the server uses -> the id of its box on the page.
const DETAIL_FIELDS = {
  customer_name: 'customer-name', phone: 'phone', email: 'email',
  house: 'house', street: 'street', city: 'city', state: 'state', pin: 'pin',
};

// Loads what the checkout may offer and the priced cart.
async function loadCheckout() {
  if (readCart().length === 0) return showEmptyCart();
  try {
    const [options, priced] = await Promise.all([
      api('GET', '/api/checkout/options'),
      api('POST', '/api/cart', { items: readCart(), gifts }),
    ]);
    showPaymentChoices(options);
    fillStateList(options.states || []);
    showSummary(priced);
    if (priced.gift_options && !giftControlsDrawn) showGiftOptions(priced.groups);
  } catch (error) {
    showMessage(checkoutMessage, error.message, 'error');
  }
}

// "Your bag is empty".
function showEmptyCart() {
  document.getElementById('summary').classList.add('hidden');
  checkoutForm.classList.add('hidden');
  document.getElementById('cart-empty').classList.remove('hidden');
}

// Pay online is always offered; cash on delivery only while the admin has it switched on.
function showPaymentChoices(options) {
  codIsOn = options.cod_enabled;
  paymentProvider = options.provider;
  const cod = document.getElementById('pay-cod');
  cod.disabled = !codIsOn;
  if (!codIsOn && !cod.closest('label').querySelector('.muted')) {
    cod.checked = false;
    document.getElementById('pay-online').checked = true;
    cod.closest('label').append(make('span', 'muted', ' (switched off right now)'));
  }
  showPhoneCheck();
  updatePlaceButton();
}

// The State list (India's states and union territories, from the server), filled once; then the saved details come back.
function fillStateList(states) {
  const select = document.getElementById('state');
  if (select.options.length > 1) return;
  for (const state of states) {
    const option = make('option', '', state);
    option.value = state;
    select.append(option);
  }
  restoreDraft();
  fillFromAccount();
}

// ---------- The details typed so far: kept on this device, so a failed payment or a reload never empties the form ----------

// Puts the saved details back into their boxes (only into empty boxes).
function restoreDraft() {
  let draft = {};
  try {
    draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {};
  } catch (e) {
    draft = {};
  }
  for (const [name, id] of Object.entries(DETAIL_FIELDS)) {
    const box = document.getElementById(id);
    if (typeof draft[name] === 'string' && box.value === '') box.value = draft[name];
  }
}

// Saves what is in the boxes now (called as the customer types).
function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(readDetails()));
  } catch (e) {
    // private browsing or storage switched off: the form still works, it is just not remembered
  }
}

// Forgets the saved details (after an order went through).
function forgetDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch (e) {
    // nothing saved
  }
}

// What is typed in every box, by the names the server uses.
function readDetails() {
  const details = {};
  for (const [name, id] of Object.entries(DETAIL_FIELDS)) details[name] = document.getElementById(id).value;
  return details;
}

// ---------- Checking the details (the server checks them again, with the same rules) ----------

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

// One message per box that is wrong, by the server's names: { phone: '...', pin: '...' }. Empty when all is right.
function detailProblems(details) {
  const problems = {};
  const oneLine = (text) => text.trim().replace(/\s+/g, ' ');
  const name = oneLine(details.customer_name);
  if (name.length < 2 || name.length > 60) problems.customer_name = 'Enter your name (2 to 60 characters).';
  if (!INDIAN_MOBILE.test(details.phone.trim().replace(/[\s-]/g, '').replace(/^\+91/, ''))) {
    problems.phone = 'Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.';
  }
  const email = details.email.trim();
  if (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.email = 'Enter a valid email, like name@example.com.';
  if (!looksLikeAddressPart(oneLine(details.house), 2, 100)) problems.house = 'Enter your house or flat number and building (2 to 100 characters).';
  if (!looksLikeAddressPart(oneLine(details.street), 2, 100)) problems.street = 'Enter your street or area (2 to 100 characters).';
  const city = oneLine(details.city);
  if (!looksLikeAddressPart(city, 2, 60) || !/^[\p{L}][\p{L} .'-]*$/u.test(city)) problems.city = 'Enter your town or city (2 to 60 letters).';
  if (!details.state) problems.state = 'Choose your state or union territory.';
  if (!/^[1-9]\d{5}$/.test(details.pin.replace(/\s/g, ''))) problems.pin = 'Enter your 6-digit PIN code (it does not start with 0).';
  return problems;
}

// True for an address part of the right length with a letter or digit, and not one character over and over ("aaaaaa").
function looksLikeAddressPart(text, min, max) {
  if (text.length < min || text.length > max) return false;
  if (!/[\p{L}\p{N}]/u.test(text)) return false;
  const squeezed = text.replace(/\s/g, '');
  return squeezed.length < 4 || !/^(.)\1+$/u.test(squeezed);
}

// Shows every problem under its own box (red border, aria-invalid) and clears the boxes that are right.
// moveFocus: the keyboard focus goes to the first box that is wrong.
function showDetailProblems(problems, moveFocus) {
  let first = null;
  for (const [name, id] of Object.entries(DETAIL_FIELDS)) {
    const box = document.getElementById(id);
    const message = problems[name] || '';
    document.getElementById(id + '-error').textContent = message;
    if (message) {
      box.setAttribute('aria-invalid', 'true');
      if (!first) first = box;
    } else {
      box.removeAttribute('aria-invalid');
    }
  }
  if (first && moveFocus) first.focus();
  return first !== null;
}

// While typing: save the details, and once a box was marked wrong, take the mark away as soon as it is right.
Object.entries(DETAIL_FIELDS).forEach(([name, id]) => {
  const box = document.getElementById(id);
  const recheck = () => {
    saveDraft();
    if (box.getAttribute('aria-invalid') !== 'true') return;
    const message = detailProblems(readDetails())[name];
    if (!message) {
      box.removeAttribute('aria-invalid');
      document.getElementById(id + '-error').textContent = '';
    }
  };
  box.addEventListener('input', recheck);
  box.addEventListener('change', recheck);
});

// The chosen way to pay: 'online' or 'cod'.
function chosenPayment() {
  const chosen = checkoutForm.querySelector('input[name=payment]:checked');
  return chosen ? chosen.value : '';
}

// The phone check shows only for cash on delivery.
function showPhoneCheck() {
  document.getElementById('phone-check').classList.toggle('hidden', chosenPayment() !== 'cod');
  updatePlaceButton();
}
checkoutForm.querySelectorAll('input[name=payment]').forEach((radio) => radio.addEventListener('change', showPhoneCheck));

// "Send code": the server sends a code to the phone (into the outbox). Outside production the server also sends the
// code back, and the page shows it marked as a test SMS. Then the button counts down 30 seconds before a new code.
document.getElementById('send-code').addEventListener('click', async () => {
  const phone = document.getElementById('phone').value;
  const sentLine = document.getElementById('code-sent');
  const test = document.getElementById('test-sms');
  clearMessage(formMessage);
  try {
    const answer = await api('POST', '/api/checkout/phone-code', { phone });
    checkedPhone = phone.replace(/\D/g, '').slice(-10);
    phoneToken = null;
    sentLine.textContent = answer.message;
    sentLine.classList.remove('hidden');
    test.textContent = answer.test_sms ? `Test SMS (this app sends no real SMS): your code is ${answer.test_sms}` : '';
    test.classList.toggle('hidden', !answer.test_sms);
    otpState = { value: '', status: 'idle', message: '' };
    document.getElementById('otp').classList.remove('hidden');
    drawOtp(true);
    startResendCountdown(answer.resend_after_seconds || 30);
  } catch (error) {
    playSound('error');
    if (error.status === 400) {
      showDetailProblems({ ...currentProblemsShown(), phone: error.message }, true);
    } else {
      showMessage(formMessage, error.message, 'error');
    }
  }
});

// The problems shown under the boxes right now (so one more can be added without hiding the others).
function currentProblemsShown() {
  const shown = {};
  for (const [name, id] of Object.entries(DETAIL_FIELDS)) {
    const text = document.getElementById(id + '-error').textContent;
    if (text) shown[name] = text;
  }
  return shown;
}

// Switches "Send code" off and counts down ("Send a new code in 29 s"), then offers "Send a new code".
// The server still refuses a new code within 30 seconds, whatever the page does.
let resendTimer = null;
function startResendCountdown(seconds) {
  const button = document.getElementById('send-code');
  let left = seconds;
  clearInterval(resendTimer);
  button.disabled = true;
  button.textContent = `Send a new code in ${left} s`;
  resendTimer = setInterval(() => {
    left -= 1;
    if (left > 0) {
      button.textContent = `Send a new code in ${left} s`;
      return;
    }
    clearInterval(resendTimer);
    button.disabled = false;
    button.textContent = 'Send a new code';
  }, 1000);
}

// The kit's code boxes. When all 6 are filled, the server checks the code.
function drawOtp(autoFocus) {
  mountKit(document.getElementById('otp'), IK.OtpInput, {
    length: 6, value: otpState.value, status: otpState.status, message: otpState.message, label: 'Code', autoFocus,
    onChange: (code) => { otpState = { value: code, status: 'idle', message: '' }; drawOtp(false); },
    onComplete: checkCode,
  });
}

// Asks the server whether the 6 digits are the right code. Right: the "paid" sound (when sound is on) and the
// phone is checked. Wrong: the server's words ("That code didn't match. 4 tries left.") and the "error" sound.
async function checkCode(code) {
  otpState = { value: code, status: 'verifying', message: 'Checking...' };
  drawOtp(false);
  try {
    const answer = await api('POST', '/api/checkout/phone-verify', { phone: checkedPhone, code });
    phoneToken = answer.phone_token;
    otpState = { value: code, status: 'success', message: 'Phone checked.' };
    playSound('paid');
  } catch (error) {
    playSound('error');
    otpState = { value: code, status: 'error', message: error.message };
  }
  drawOtp(false);
  updatePlaceButton();
}

// The order summary: each shop with its products, shipping and total, then the grand total.
// A product with a problem shows the server's message and asks the customer to fix it in the bag.
function showSummary(priced) {
  const groups = priced.groups.map((group) => {
    const box = make('div', 'summary-group');
    box.append(make('h3', '', vendorLine({ shop_name: group.shop_name, city: group.city })));
    for (const line of group.lines) {
      box.append(summaryRow(`${line.quantity} × ${line.name}`, formatMoney(line.line_total)));
    }
    box.append(summaryRow('Shipping', group.shipping === 0 ? 'Free shipping' : formatMoney(group.shipping)));
    if (group.gift_wrap) box.append(summaryRow('Gift wrap', formatMoney(group.gift_wrap)));
    box.append(summaryRow(`Total from ${group.shop_name}`, formatMoney(group.total), 'shop-total'));
    return box;
  });
  document.getElementById('summary-groups').replaceChildren(...groups);
  document.getElementById('summary-total').textContent = formatMoney(priced.grand_total);
  document.getElementById('summary').classList.remove('hidden');
  checkoutForm.classList.remove('hidden');

  cartIsReady = priced.problems.length === 0 && priced.groups.length > 0;
  if (priced.problems.length > 0) {
    const first = priced.problems[0].message;
    showMessage(checkoutMessage, `${first} Fix it in your bag first.`, 'error');
  } else {
    clearMessage(checkoutMessage);
  }
  placeButton.dataset.total = formatMoney(priced.grand_total);
  updatePlaceButton();
}

// A row like "2 × Green Chilli Pickle ...... Rs 360".
function summaryRow(label, value, extraClass) {
  const row = make('div', 'total-row' + (extraClass ? ' ' + extraClass : ''));
  row.append(make('span', '', label), make('span', '', value));
  return row;
}

// "Pay ₹1,110" or "Place order - ₹1,110", switched off while the bag has a problem, or a COD phone is not checked.
function updatePlaceButton() {
  const online = chosenPayment() === 'online';
  const words = online ? 'Pay' : 'Place order -';
  placeButton.textContent = placeButton.dataset.total ? `${words} ${placeButton.dataset.total}` : 'Place order';
  const codReady = codIsOn && phoneToken !== null;
  placeButton.disabled = !cartIsReady || (!online && !codReady);
}

// Sends the order. First every box is checked here (all problems at once, the focus on the first); the server checks
// everything again, works out the total itself, and also answers with every problem at once.
checkoutForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage(formMessage);
  const details = readDetails();
  if (showDetailProblems(detailProblems(details), true)) {
    playSound('error');
    showMessage(formMessage, 'Please check the details marked above.', 'error');
    return;
  }
  placeButton.disabled = true;
  placeButton.textContent = 'Placing your order...';
  try {
    const result = await sendOrder({
      ...details,
      payment_method: chosenPayment(),
      phone_token: phoneToken,
      gifts: readGiftChoices(),
      items: readCart(),
      checkout_key: checkoutKey(),
      save_address: saveAddressChosen(),
    });
    forgetCheckoutKey(); // accounts team: the next order gets a new key
    rememberOrder({ code: result.code, token: result.tracking_url.split('/')[2], total: result.grand_total, at: new Date().toISOString() });
    forgetBoxGiftNotes(); // gift box team: the notes are in the order now
    if (!result.payment) {
      saveCart([]);
      forgetDraft();
      return location.assign(result.tracking_url + '?new=1');
    }
    // Online: the bag is emptied only once the payment is received, so a failed payment can be tried again.
    if (result.payment.pay_url) return location.assign(result.payment.pay_url);
    openRazorpay(result.payment, result.tracking_url);
  } catch (error) {
    playSound('error');
    showMessage(formMessage, error.message, 'error');
    if (error.fields) {
      showDetailProblems(error.fields, true);
      return updatePlaceButton();
    }
    await loadCheckout(); // a price or the stock may have changed: show the bag as it is now
    updatePlaceButton();
  }
});

// POST /api/checkout. Like api(), but a refusal also keeps the server's problems per box (error.fields).
async function sendOrder(body) {
  let response;
  try {
    response = await fetch('/api/checkout', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`Cannot reach ${siteName()} right now. Check your connection and try again.`);
  }
  let data = {};
  try {
    data = await response.json();
  } catch (e) {
    data = {};
  }
  if (response.ok) return data;
  const error = new Error(data.error || 'Something went wrong. Please try again.');
  error.status = response.status;
  if (data.fields && typeof data.fields === 'object') error.fields = data.fields;
  throw error;
}

// Gift options (only while a festival season offers them): per shop, "Gift wrap" at the shop's own price (when it
// offers one) and a gift message of up to 200 characters. Ticking the wrap prices the order again on the server.
function showGiftOptions(groups) {
  giftControlsDrawn = true;
  document.getElementById('gift-shops').replaceChildren(...groups.map((group) => {
    const box = make('div', 'gift-shop');
    box.append(make('p', 'gift-shop-name', group.shop_name));
    gifts[group.shop_slug] = { wrap: false, message: '' };
    if (group.gift_wrap_price > 0) {
      const label = make('label', 'choice');
      const tick = make('input');
      tick.type = 'checkbox';
      tick.dataset.giftWrap = group.shop_slug;
      tick.addEventListener('change', async () => {
        gifts[group.shop_slug].wrap = tick.checked;
        try {
          showSummary(await api('POST', '/api/cart', { items: readCart(), gifts: readGiftChoices() }));
        } catch (error) {
          showMessage(formMessage, error.message, 'error');
        }
      });
      label.append(tick, ` Gift wrap (${formatMoney(group.gift_wrap_price)})`);
      box.append(label);
    } else {
      box.append(make('p', 'small muted', 'This shop does not offer gift wrap.'));
    }
    const messageLabel = make('label', 'small', 'Gift message (up to 200 characters, printed for the shop)');
    const message = make('textarea');
    message.id = 'gift-message-' + group.shop_slug;
    message.maxLength = 200;
    message.rows = 2;
    message.dataset.giftMessage = group.shop_slug;
    message.value = boxGiftNoteFor(group.shop_slug); // gift box team: a note written on /gift-boxes
    messageLabel.htmlFor = message.id;
    box.append(messageLabel, message);
    return box;
  }));
  document.getElementById('gift-options').classList.remove('hidden');
}

// Gift box team: the gift note a box on /gift-boxes left for this shop ('' when none). Only a plain text, at most 200.
function boxGiftNoteFor(shopSlug) {
  try {
    const shops = (JSON.parse(localStorage.getItem('bazaarGiftNotes') || '{}') || {}).shops || {};
    const note = shops[shopSlug];
    return typeof note === 'string' ? note.slice(0, 200) : '';
  } catch (error) {
    return '';
  }
}

// Gift box team: once an order is placed, the box notes are in it, so they are forgotten in this browser.
function forgetBoxGiftNotes() {
  try {
    localStorage.removeItem('bazaarGiftNotes');
  } catch (error) {
    // nothing was saved
  }
}

// What the customer chose: { slug: { wrap, message } }. Never a price: the server prices the wrap.
function readGiftChoices() {
  const choices = {};
  for (const [slug, gift] of Object.entries(gifts)) {
    const message = document.querySelector(`[data-gift-message="${CSS.escape(slug)}"]`);
    choices[slug] = { wrap: gift.wrap, message: message ? message.value : '' };
  }
  return choices;
}

// Razorpay's test checkout (only when test keys are set): its script is loaded from Razorpay, then its result is sent
// to the server, which checks the signature before the order counts as paid.
function openRazorpay(payment, trackingUrl) {
  const script = document.createElement('script');
  script.src = 'https://checkout.razorpay.com/v1/checkout.js';
  script.onload = () => {
    const checkout = new window.Razorpay({
      key: payment.razorpay.key, order_id: payment.razorpay.order_id, amount: payment.razorpay.amount,
      currency: payment.razorpay.currency, name: siteName(), description: 'Order ' + payment.razorpay.name,
      handler: (response) => sendPaymentResult({ payment_id: payment.id, ...response }),
      modal: { ondismiss: () => location.assign(trackingUrl) },
    });
    checkout.on('payment.failed', () => sendPaymentResult({ payment_id: payment.id, status: 'failed' }));
    checkout.open();
  };
  document.head.append(script);
}

// Sends the provider's result to the server, then opens the order (or says what happened).
async function sendPaymentResult(result) {
  try {
    const answer = await api('POST', '/api/payments/verify', result);
    if (answer.status === 'paid') {
      saveCart([]);
      forgetDraft();
      playSound('paid');
    } else {
      playSound('error');
    }
    location.assign(answer.tracking_url);
  } catch (error) {
    playSound('error');
    showMessage(formMessage, error.message, 'error');
  }
}

// ---------- Accounts team: the one-time checkout key, and a signed-in customer's details ----------

const CHECKOUT_KEY = 'bazaarCheckoutKey'; // kept for this tab until an order goes through

// The key sent with "Place order": made at random once, and sent again if the same order is sent again (a double
// press or a retry), so the server gives back the first order instead of making a second one.
function checkoutKey() {
  if (window.bazaarCheckoutKeyInMemory) return window.bazaarCheckoutKeyInMemory;
  let key = null;
  try {
    key = sessionStorage.getItem(CHECKOUT_KEY);
  } catch (e) {
    key = null; // storage switched off: the key lives only while this page stays open
  }
  if (!key || !/^[a-f0-9]{32}$/.test(key)) key = randomHex(16);
  window.bazaarCheckoutKeyInMemory = key;
  try {
    sessionStorage.setItem(CHECKOUT_KEY, key);
  } catch (e) {
    // kept in memory only
  }
  return key;
}

// 32 random letters a-f and digits from the browser's own random numbers.
function randomHex(bytes) {
  const numbers = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(numbers, (n) => n.toString(16).padStart(2, '0')).join('');
}

// After an order went through, the next order needs a new key.
function forgetCheckoutKey() {
  window.bazaarCheckoutKeyInMemory = null;
  try {
    sessionStorage.removeItem(CHECKOUT_KEY);
  } catch (e) {
    // nothing kept
  }
}

// A signed-in customer: their name, email, phone and saved address go into the empty boxes, and a tick box offers
// to save this order's address. A guest gets a short note that signing in is possible (never needed).
async function fillFromAccount() {
  const status = await accountStatus();
  if (!status.signed_in) return showSignInNote();
  let me;
  try {
    me = await api('GET', '/api/account');
  } catch (error) {
    return showSignInNote();
  }
  const fill = { 'customer-name': me.name, email: me.email, phone: me.phone };
  if (me.address) Object.assign(fill, { house: me.address.house, street: me.address.street, city: me.address.city, state: me.address.state, pin: me.address.pin });
  for (const [id, value] of Object.entries(fill)) {
    const box = document.getElementById(id);
    if (box && box.value === '' && value) box.value = value;
  }
  showSaveAddressChoice();
}

// "Have an account? Log in ..." at the top of the details (once).
function showSignInNote() {
  if (document.querySelector('.checkout-account-note')) return;
  const note = make('p', 'small muted checkout-account-note', 'Have an account? ');
  const link = make('a', '', 'Log in');
  link.href = '/login.html?next=/checkout.html';
  note.append(link, ' to fill in your details and keep this order in your account. You can also check out as a guest.');
  checkoutForm.querySelector('h2').after(note);
}

// The "Save this address to my account" tick box, under the address (on by default; only for a signed-in customer).
function showSaveAddressChoice() {
  if (document.getElementById('save-address')) return;
  const label = make('label', 'choice');
  const tick = make('input');
  tick.type = 'checkbox';
  tick.id = 'save-address';
  tick.checked = true;
  label.append(tick, ' Save this address to my account');
  checkoutForm.querySelector('.address-fields').after(label);
}

// true or false when the tick box is there; undefined for a guest (the server saves nothing for guests anyway).
function saveAddressChosen() {
  const tick = document.getElementById('save-address');
  return tick ? tick.checked : undefined;
}

loadCheckout();
