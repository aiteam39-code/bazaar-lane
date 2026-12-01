// concierge.js - "Ask the maker's concierge": the shopper types what they want, the server asks Claude to choose from
// real products, and each pick shows with a short reason. Everything from the server is put on the page with
// textContent; the products are the usual kit ProductCards (prices from the database).

const EXAMPLES = [
  'A gift for my mother who loves Madhubani art, under 1500 rupees, from Bihar',
  'Something sweet and traditional for Diwali, under 800 rupees',
  'A handmade gift for a new baby',
  'Spicy pickles and pantry treats from Rajasthan',
];

const form = document.getElementById('concierge-form');
const box = document.getElementById('question');
const message = document.getElementById('concierge-message');
const button = document.getElementById('ask-button');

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
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const question = box.value.trim();
  if (question.length < 3) { showMessage(message, 'Tell us a little about what you are looking for.', 'error'); return; }
  showMessage(message, '', 'ok');
  setThinking(true);
  try {
    const answer = await api('POST', '/api/ai/concierge', { question });
    showAnswer(answer);
  } catch (error) {
    showMessage(message, error.message, 'error');
    showAnswer({ picks: [] });
  } finally {
    setThinking(false);
  }
});

// The loading state: the dots only move when the visitor allows motion (the CSS checks reduced motion).
function setThinking(on) {
  document.getElementById('thinking').classList.toggle('hidden', !on);
  document.getElementById('answer').setAttribute('aria-busy', on ? 'true' : 'false');
  button.disabled = on;
  if (on) document.getElementById('picks').replaceChildren();
}

// Draws the lead sentence, the note (when search answered instead of Claude) and the picks.
function showAnswer(answer) {
  const lead = document.getElementById('answer-intro');
  lead.textContent = answer.intro || '';
  lead.classList.toggle('hidden', !answer.intro);
  const aiNote = document.querySelector('.concierge-ai-note');
  if (aiNote) aiNote.classList.toggle('hidden', answer.mode !== 'ai'); // only claim Claude when Claude answered
  const note = document.getElementById('answer-note');
  note.textContent = answer.note || '';
  note.classList.toggle('hidden', !answer.note);
  const list = document.getElementById('picks');
  list.replaceChildren();
  for (const product of answer.picks || []) {
    const item = make('li', 'concierge-pick');
    item.append(productCard(product));
    if (product.reason) {
      const why = make('p', 'concierge-why');
      why.append(make('strong', '', answer.mode === 'ai' ? 'Why this: ' : 'About this: '), document.createTextNode(product.reason));
      item.append(why);
    }
    list.append(item);
  }
  if ((answer.picks || []).length) list.firstChild.scrollIntoView({ block: 'nearest' });
}
