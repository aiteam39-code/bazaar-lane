// seller/product-extras.js - one of the seller's own products: its extra photos (add up to 4, remove any) and its
// details list ("Material: Cotton"). The server checks again that the product is this seller's own.
// No refresh every 5 seconds here: the page only changes when the seller changes it.

const productIdText = new URLSearchParams(location.search).get('id') || '';
const MOST_DETAIL_LINES = 12;

// Asks the server for the product's details and photos.
async function loadExtras() {
  try {
    const data = await api('GET', `/api/seller/products/${encodeURIComponent(productIdText)}/extras`);
    document.getElementById('page-title').textContent = 'Details and photos: ' + data.product.name;
    document.getElementById('most-photos').textContent = String(data.most_photos);
    showPhotos(data.product.name, data.photos, data.most_photos);
    showDetailRows(data.details);
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(document.getElementById('message'), error.message, 'error');
  }
}

// The extra photos, each with a Remove button; "Add a photo" disappears once there are 4.
function showPhotos(name, photos, most) {
  document.getElementById('photo-list').replaceChildren(...photos.map((photo, index) => {
    const item = make('li', 'extra-photo');
    const picture = make('img', 'staff-photo');
    picture.src = photo.url;
    picture.alt = `${name}, photo ${index + 2}`;
    const remove = make('button', 'secondary', 'Remove photo');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove photo ${index + 2} of ${name}`);
    remove.addEventListener('click', () => removePhoto(photo.id));
    item.append(picture, remove);
    return item;
  }));
  document.getElementById('add-photo').classList.toggle('hidden', photos.length >= most);
}

// Sends the chosen file; the server checks its type by its first bytes and its size.
async function addPhoto(input) {
  const file = input.files[0];
  const box = document.getElementById('photo-message');
  input.value = '';
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return showMessage(box, 'The photo must be 2 MB or smaller.', 'error');
  try {
    const response = await fetch(`/api/seller/products/${encodeURIComponent(productIdText)}/photos`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || 'The photo could not be saved. Please try again.');
    await loadExtras();
    showMessage(box, answer.message, 'ok');
  } catch (error) {
    showMessage(box, error.message, 'error');
  }
}

// Removes one extra photo.
async function removePhoto(photoId) {
  const box = document.getElementById('photo-message');
  try {
    const answer = await api('DELETE', `/api/seller/products/${encodeURIComponent(productIdText)}/photos/${photoId}`);
    await loadExtras();
    showMessage(box, answer.message, 'ok');
  } catch (error) {
    showMessage(box, error.message, 'error');
  }
}

// One line per detail (and one empty line to start with when there are none).
function showDetailRows(details) {
  const entries = Object.entries(details);
  document.getElementById('detail-rows').replaceChildren(...(entries.length ? entries : [['', '']]).map(([label, value]) => detailRow(label, value)));
  updateAddRowButton();
}

// A detail line: its name, its value and a Remove button.
function detailRow(label, value) {
  const row = make('div', 'detail-row');
  const number = document.querySelectorAll('.detail-row').length + 1;
  const labelBox = textBox('detail-label', label, 30, `Detail ${number} name, like Material`);
  const valueBox = textBox('detail-value', value, 200, `Detail ${number}, like Cotton`);
  const remove = make('button', 'secondary', 'Remove');
  remove.type = 'button';
  remove.addEventListener('click', () => { row.remove(); updateAddRowButton(); });
  row.append(labelBox, valueBox, remove);
  return row;
}

// A text box with a label for screen readers.
function textBox(className, value, maxLength, label) {
  const box = make('input', className);
  box.type = 'text';
  box.value = value;
  box.maxLength = maxLength;
  box.setAttribute('aria-label', label);
  box.placeholder = label.replace(/^Detail \d+( name)?, like /, '');
  return box;
}

// "Add a line" stops at 12 lines.
function updateAddRowButton() {
  document.getElementById('add-row').classList.toggle('hidden', document.querySelectorAll('.detail-row').length >= MOST_DETAIL_LINES);
}

// Saves every line (empty lines are left out by the server).
async function saveDetails(event) {
  event.preventDefault();
  const box = document.getElementById('details-message');
  const details = [...document.querySelectorAll('.detail-row')].map((row) => ({
    label: row.querySelector('.detail-label').value, value: row.querySelector('.detail-value').value,
  }));
  try {
    const answer = await api('PUT', `/api/seller/products/${encodeURIComponent(productIdText)}/details`, { details });
    showDetailRows(answer.details);
    showMessage(box, answer.message, 'ok');
  } catch (error) {
    if (goToLoginIfNeeded(error)) return;
    showMessage(box, error.message, 'error');
  }
}

document.getElementById('photo-file').addEventListener('change', (event) => addPhoto(event.target));
document.getElementById('add-row').addEventListener('click', () => {
  document.getElementById('detail-rows').append(detailRow('', ''));
  updateAddRowButton();
});
document.getElementById('details-form').addEventListener('submit', saveDetails);
loadExtras();
