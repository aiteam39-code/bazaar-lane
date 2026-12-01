// concierge.js - the /concierge page: the shopper types what they want, the server chooses real products and prices them,
// and concierge-panel.js draws the answer (the same code as the home page panel). /concierge?q=... fills the box and asks at once.

const EXAMPLES = [
  'Gift for my mom in Pune, loves gardening, under ₹2,000',
  'something for Diwali',
  'blue saree',
  'gift for a friend who loves cooking',
  'housewarming gift under ₹1,500',
];

const form = document.getElementById('concierge-form');
const box = document.getElementById('question');
const message = document.getElementById('concierge-message');
const region = document.getElementById('answer');

box.addEventListener('input', () => { document.getElementById('question-count').textContent = String(box.value.length); });

for (const text of EXAMPLES) {
  const chip = make('button', 'chip', text);
  chip.type = 'button';
  chip.addEventListener('click', () => {
    box.value = text;
    box.dispatchEvent(new Event('input'));
    box.focus();
  });
  document.getElementById('example-chips').append(chip);
}

// Sends the question and shows the answer.
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const question = box.value.trim();
  if (question.length < 3) { showMessage(message, 'Tell us a little about what you are looking for.', 'error'); return; }
  showMessage(message, '', 'ok');
  askConcierge(question, region);
});

// A link like /concierge?q=blue+saree fills the box and asks straight away.
const fromAddress = (new URLSearchParams(location.search).get('q') || '').trim().slice(0, 300);
if (fromAddress) {
  box.value = fromAddress;
  box.dispatchEvent(new Event('input'));
  askConcierge(fromAddress, region);
}
