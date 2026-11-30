// pay.js - FakePay, the pretend payment page used when no Razorpay test keys are set (/pay/fake/<payment id>).
// A button asks "FakePay" for a signed result, then sends that result to the server, which checks the signature.
// Paid: the bag is emptied, the 'paid' sound plays (only when sound is on) and the order page opens. Failed: the order is cancelled and the stock goes back.

const paymentId = pagePathPart(3); // /pay/fake/<32 random hex letters> -> that public id
const payMessage = document.getElementById('message');

// Shows the amount to pay and the order code (or says the payment is already finished).
async function loadPayment() {
  try {
    const info = await api('GET', '/api/pay/fake/' + encodeURIComponent(paymentId));
    if (info.status !== 'created') return showFinished(info);
    document.getElementById('pay-code').textContent = 'Order ' + info.code;
    document.getElementById('pay-amount').textContent = formatMoney(info.amount);
    document.getElementById('pay-details').classList.remove('hidden');
  } catch (error) {
    showMessage(payMessage, error.message, 'error');
  }
}

// A payment that is paid or failed already. The server never sends the tracking link here: "See your order" shows
// only when this browser placed the order (it remembered the link at checkout).
function showFinished(info) {
  const paid = info.status === 'paid';
  showMessage(payMessage, paid ? 'This order is already paid.' : 'This payment did not go through, so the order was cancelled.', paid ? 'ok' : 'error');
  const remembered = rememberedOrders().find((order) => order.code === info.code);
  showAfterLinks(remembered ? '/track/' + remembered.token : null, !paid);
}

// "See your order" (when the link is known), and after a failure "Back to your bag" to try again.
function showAfterLinks(trackingUrl, failed) {
  const links = document.getElementById('after-links');
  links.replaceChildren();
  if (trackingUrl) {
    const order = make('a', '', 'See your order');
    order.href = trackingUrl;
    links.append(order);
  }
  if (failed) {
    const bag = make('a', 'button accent', 'Back to your bag');
    bag.href = '/cart.html';
    links.append(' ', bag);
  }
  links.classList.remove('hidden');
}

// One of the three buttons: get FakePay's signed result, then let the server check it.
document.querySelectorAll('[data-outcome]').forEach((button) => {
  button.addEventListener('click', async () => {
    document.querySelectorAll('[data-outcome]').forEach((b) => { b.disabled = true; });
    try {
      const result = await api('POST', '/api/pay/fake/' + encodeURIComponent(paymentId), { outcome: button.dataset.outcome });
      const answer = await api('POST', '/api/payments/verify', result);
      if (answer.status === 'paid') {
        saveCart([]);
        forgetCheckoutDraft();
        playSound('paid'); // heard only when the shopper turned sound on
        return setTimeout(() => location.assign(answer.tracking_url), 400);
      }
      playSound('error');
      document.getElementById('pay-details').classList.add('hidden');
      showMessage(payMessage, answer.message, 'error');
      showAfterLinks(answer.tracking_url, true);
    } catch (error) {
      playSound('error');
      showMessage(payMessage, error.message, 'error');
      document.querySelectorAll('[data-outcome]').forEach((b) => { b.disabled = false; });
    }
  });
});

// After a payment went through, the checkout form's saved details are forgotten (a failed payment keeps them).
function forgetCheckoutDraft() {
  try {
    localStorage.removeItem('bazaarCheckoutDraft');
  } catch (e) {
    // nothing saved
  }
}

loadPayment();
