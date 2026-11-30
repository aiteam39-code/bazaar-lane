// find-by-photo.js - /find-by-photo: the customer picks a picture; this page works out its summary (photo-summary.js)
// and sends ONLY that summary to the server, which answers with the closest products that can be bought. The picture
// itself never leaves the browser. When some product photos have no summary yet, this page works out a few of them
// too (the same steps), sends them, and asks again, so the matches get better as people use it.

const MOST_FILE_BYTES = 15 * 1024 * 1024; // a bigger picture is refused here (it would be slow to read)
let chosenSummary = null;

// Reads the chosen file: shows it, and works out its summary.
async function onFileChosen() {
  const file = document.getElementById('photo-file').files[0];
  const message = document.getElementById('message');
  const button = document.getElementById('photo-find');
  clearMessage(message);
  chosenSummary = null;
  button.disabled = true;
  if (!file) return;
  if (file.size > MOST_FILE_BYTES) return showMessage(message, 'This picture is too big. Choose one of 15 MB or less.', 'error');
  try {
    chosenSummary = await summariseBlob(file);
    showPreview(file);
    button.disabled = false;
    findMatches();
  } catch (error) {
    showMessage(message, 'This picture could not be read. Try a JPEG, PNG or WebP picture.', 'error');
  }
}

// Shows the chosen picture (read as a data: address, so it stays in this browser).
function showPreview(file) {
  const reader = new FileReader();
  reader.addEventListener('load', () => {
    const preview = document.getElementById('photo-preview');
    preview.src = reader.result;
    preview.classList.remove('hidden');
  });
  reader.readAsDataURL(file);
}

// Asks for the closest products; then fills a few missing product summaries and asks once more if any were added.
async function findMatches() {
  if (!chosenSummary) return;
  const count = document.getElementById('result-count');
  count.textContent = 'Looking for similar products…';
  showSkeletons(document.getElementById('products'), 8);
  try {
    let answer = await api('POST', '/api/find-by-photo', chosenSummary);
    showMatches(answer);
    if (answer.missing > 0 && await fillMissingSummaries()) {
      answer = await api('POST', '/api/find-by-photo', chosenSummary);
      showMatches(answer);
    }
  } catch (error) {
    document.getElementById('products').replaceChildren();
    count.textContent = '';
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// Works out the summaries of up to 8 product photos that have none yet, and sends them. True when any were kept.
async function fillMissingSummaries() {
  try {
    const { photos } = await api('GET', '/api/photo-features/missing');
    if (photos.length === 0) return false;
    const items = await summarisePhotos(photos);
    if (items.length === 0) return false;
    const answer = await api('POST', '/api/photo-features', { items });
    return answer.saved > 0;
  } catch (e) {
    return false; // the matches already shown stay
  }
}

// The matching products as cards, closest first.
function showMatches(answer) {
  const grid = document.getElementById('products');
  grid.replaceChildren(...answer.products.map(productCard));
  document.getElementById('results-title').classList.toggle('hidden', answer.products.length === 0);
  document.getElementById('result-count').textContent = answer.products.length === 0
    ? 'No product photos can be compared yet. Try searching by words below.'
    : `${answer.products.length} product${answer.products.length === 1 ? '' : 's'} with similar colours and shapes, out of ${answer.indexed} product photos compared.`;
}

document.getElementById('photo-file').addEventListener('change', onFileChosen);
document.getElementById('photo-form').addEventListener('submit', (event) => {
  event.preventDefault();
  findMatches();
});
