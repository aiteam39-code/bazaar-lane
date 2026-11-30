// admin/photo-index.js - "Index photos": goes through the product photos 20 at a time, works out each one's summary
// in this browser (photo-summary.js) and saves them. Shows the counts, and refreshes them every 5 seconds while idle.

let indexing = false;

// The counts from the server.
async function loadCounts() {
  if (indexing) return;
  try {
    showCounts(await api('GET', '/api/admin/photo-features'));
    clearLoadProblem(document.getElementById('message'));
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showLoadProblem(document.getElementById('message'), error);
  }
}

// Writes the four counts.
function showCounts(counts) {
  document.getElementById('count-with-photo').textContent = counts.with_photo;
  document.getElementById('count-indexed').textContent = counts.indexed;
  document.getElementById('count-missing').textContent = counts.missing;
  document.getElementById('count-visitors').textContent = counts.by_visitors;
}

// Indexes the photos: asks for the next 20 after the last one done, works them out, saves them, until none are left.
async function indexPhotos() {
  const button = document.getElementById('index-button');
  const progress = document.getElementById('progress');
  const redo = document.getElementById('redo-all').checked ? '1' : '0';
  indexing = true;
  button.disabled = true;
  let after = 0;
  let done = 0;
  let skipped = 0;
  try {
    for (;;) {
      const { photos } = await api('GET', `/api/admin/photo-features/todo?redo=${redo}&after=${after}`);
      if (photos.length === 0) break;
      after = photos[photos.length - 1].product_id;
      progress.textContent = `Working out photos… ${done} done so far.`;
      const items = await summarisePhotos(photos);
      skipped += photos.length - items.length;
      if (items.length > 0) {
        const answer = await api('POST', '/api/admin/photo-features', { items });
        done += answer.saved;
        showCounts(answer);
      }
    }
    progress.textContent = `Finished: ${done} photo${done === 1 ? '' : 's'} indexed`
      + (skipped ? `, ${skipped} could not be read (they stay without a summary).` : '.');
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showMessage(document.getElementById('message'), error.message, 'error');
    progress.textContent = `Stopped after ${done} photo${done === 1 ? '' : 's'}. Press Index photos to go on.`;
  } finally {
    indexing = false;
    button.disabled = false;
    loadCounts();
  }
}

document.getElementById('index-button').addEventListener('click', indexPhotos);
refreshEvery5Seconds(loadCounts);
