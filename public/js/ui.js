export const $ = (selector, scope = document) => scope.querySelector(selector);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
export const icon = (name, cls = '') => '<img class="icon ' + cls + '" src="/icons/' + name + '.svg" alt="" aria-hidden="true">';
export const statusLabels = { todo: 'To do', progress: 'In progress', completed: 'Completed', postponed: 'Postponed' };
export const statusIcons = { todo: 'circle', progress: 'clock-3', completed: 'circle-check', postponed: 'pause' };
export const brand = '<span class="brand"><img src="/favicon.svg" alt=""><span>Together<span class="brand-dot">.</span></span></span>';

export function avatar(user, cls = '') {
  const name = user?.name || 'Partner';
  const letters = name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('');
  const tint = user ? Array.from(user.id).reduce((sum, char) => sum + char.codePointAt(0), 0) % 4 : 0;
  return '<span title="' + esc(name) + '" class="avatar tone-' + tint + ' ' + cls + '" aria-label="' + esc(name) + '">' +
    (user?.avatar ? '<img src="' + esc(user.avatar) + '" alt="' + esc(name) + '">' : '<span aria-hidden="true">' + esc(letters.toUpperCase()) + '</span>') + '</span>';
}

export const timeLabel = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

export function localDate() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function scheduleLabel(schedule) {
  if (schedule.type === 'milestone') return schedule.milestone;
  if (schedule.type !== 'date') return '';
  const options = { dateStyle: 'medium', ...(schedule.time ? { timeStyle: 'short' } : {}) };
  return new Intl.DateTimeFormat(undefined, options).format(new Date(schedule.date + 'T' + (schedule.time || '12:00')));
}

export function empty(title, copy, symbol = 'list-checks', button = '') {
  return '<div class="empty"><div class="empty-symbol">' + icon(symbol) + '</div><h3>' + esc(title) + '</h3><p>' + esc(copy) + '</p>' + button + '</div>';
}

let timeout;
export function toast(message, success = false) {
  const element = $('#toast');
  clearTimeout(timeout);
  element.textContent = message;
  element.className = 'toast-visible' + (success ? ' success' : '');
  timeout = setTimeout(() => { element.className = ''; }, 3200);
}

export function dialog(title, content, cls = '') {
  const element = $('#dialog');
  element.className = cls;
  element.innerHTML = '<header class="dialog-head"><h2 id="dialog-title">' + esc(title) +
    '</h2><button type="button" class="icon-button" data-close aria-label="Close">' + icon('x') + '</button></header>' + content;
  if (!element.open) element.showModal();
  return element;
}

export function showError(form, error) {
  const target = $('.form-error', form);
  if (target) target.textContent = error.message;
  else toast(error.message);
}

export function confirmAction(title, message, label) {
  const element = dialog(title, '<p class="muted">' + esc(message) + '</p><div class="form-actions"><button class="button secondary" data-close>Cancel</button><button class="button danger" id="confirm-action">' + esc(label) + '</button></div>');
  return new Promise(resolve => {
    const finish = event => resolve(event.type === 'click');
    element.addEventListener('close', finish, { once: true });
    $('#confirm-action', element).addEventListener('click', event => {
      element.removeEventListener('close', finish);
      finish(event);
      element.close();
    }, { once: true });
  });
}
