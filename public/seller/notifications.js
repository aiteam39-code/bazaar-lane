// seller/notifications.js - the seller's notifications, newest first: new order, return request, help request, payout.
// Unread ones say "New" in words (never colour alone). Open marks one read and goes to its page; Mark all read marks all.
// Refreshes every 5 seconds.

const notesMessage = document.getElementById('message');
const KIND_WORDS = { new_order: 'New order', return_request: 'Return request', help_request: 'Help request', payout: 'Payout' };

// Loads the notifications and draws them (only when they changed).
async function loadNotifications() {
  try {
    const data = await api('GET', '/api/seller/notifications');
    clearLoadProblem(notesMessage);
    setNavBadge('/seller/notifications.html', data.unread, 'unread notifications');
    document.getElementById('read-all').disabled = data.unread === 0;
    if (!dataChanged('notifications', data)) return;
    document.getElementById('note-list').replaceChildren(...data.notifications.map(noteRow));
    document.getElementById('no-notes').classList.toggle('hidden', data.notifications.length > 0);
  } catch (error) {
    if (!goToLoginIfNeeded(error)) showLoadProblem(notesMessage, error);
  }
}

// One notification: kind, New (when unread), the words, the time, and Open.
function noteRow(note) {
  const row = make('li', note.read_at ? 'card notification' : 'card notification unread');
  const top = make('div', 'card-top');
  top.append(make('strong', '', KIND_WORDS[note.kind] || note.kind));
  if (!note.read_at) top.append(make('span', 'badge', 'New'));
  row.append(top, make('p', '', note.message), make('p', 'small muted', formatDateTime(note.created_at)));
  const open = make('button', 'secondary', note.read_at ? 'Open' : 'Open and mark read');
  open.type = 'button';
  open.addEventListener('click', async () => {
    try {
      if (!note.read_at) await api('POST', `/api/seller/notifications/${note.id}/read`);
      if (note.link && note.link.startsWith('/seller/')) location.href = note.link;
      else { forgetDrawnData('notifications'); loadNotifications(); }
    } catch (error) {
      showMessage(notesMessage, error.message, 'error');
    }
  });
  row.append(open);
  return row;
}

// Mark all read.
document.getElementById('read-all').addEventListener('click', async () => {
  try {
    const answer = await api('POST', '/api/seller/notifications/read-all');
    showMessage(notesMessage, answer.message, 'ok');
    forgetDrawnData('notifications');
    loadNotifications();
  } catch (error) {
    showMessage(notesMessage, error.message, 'error');
  }
});

refreshEvery5Seconds(loadNotifications);
