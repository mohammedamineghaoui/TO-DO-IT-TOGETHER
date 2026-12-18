import { api, setCsrf, upload } from './api.js';
import { $, avatar, brand, dialog, empty, esc, icon, showError, timeLabel, toast } from './ui.js';

const passwordInput = (name, label, purpose) => '<label>' + label + '<span class="password-wrap"><input type="password" name="' +
  name + '" autocomplete="' + purpose + '" required><button class="icon-button" type="button" data-action="password-visibility" aria-label="Show password">' +
  icon('eye') + '</button></span></label>';

export function authPage(app, register, complete) {
  app.innerHTML = '<div class="auth-layout"><main id="main" class="auth-main"><div class="auth-inner">' + brand +
    '<div class="auth-copy"><h1>' + (register ? 'Make plans together.' : 'Welcome back.') + '</h1><p>' +
    (register ? 'Create your account to start planning with a partner.' : 'Sign in to pick up where you left off.') +
    '</p></div><form class="form" id="auth-form"><label>Username<input name="username" maxlength="32" autocomplete="username" required placeholder="Your username" autocapitalize="none" spellcheck="false"></label>' +
    (register ? '<label>Display name <span class="optional">Optional</span><input name="name" maxlength="60" autocomplete="nickname" dir="auto" placeholder="What should we call you?"></label>' : '') +
    passwordInput('password', 'Password', register ? 'new-password' : 'current-password') +
    (register ? passwordInput('confirm', 'Confirm password', 'new-password') +
      '<label class="file-picker">' + icon('image-plus') + ' Profile photo <span class="optional">Optional</span><input name="avatar" type="file" accept="image/jpeg,image/png,image/webp,image/gif"></label><small id="auth-file"></small>' : '') +
    '<p class="form-error" role="alert"></p><button type="submit" class="button primary auth-submit">' + (register ? 'Create account' : 'Sign in') +
    icon('arrow-right') + '</button></form><p class="auth-switch">' + (register ? 'Already have an account? <a href="/login" data-action="login">Sign in</a>' :
      'New to Together? <a href="/register" data-action="register">Create an account</a>') +
    '</p></div></main><aside class="auth-poster" aria-label="Together shared planning"><div class="poster-content"><div class="poster-art" aria-hidden="true"><span class="orb orb-one"></span><span class="orb orb-two"></span><span class="orb orb-three"></span><span class="poster-spark one">✦</span><span class="poster-spark two">✧</span><div class="paper paper-back"></div><div class="paper paper-front"><span class="paper-heading"></span><div><i>' +
    icon('check') + '</i><b></b></div><div><i>' + icon('check') + '</i><b></b></div><div><i></i><b></b></div></div><span class="poster-heart">' +
    icon('heart') + '</span></div><div class="poster-copy"><h2>Life, in good company.</h2><p>A private space for shared plans, little wins and everything you’d like to do together.</p></div></div></aside></div>';
  const form = $('#auth-form');
  if (register) form.elements.avatar.onchange = event => {
    $('#auth-file').textContent = event.target.files[0]?.name ?? '';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = $('button[type=submit]', form);
    submit.disabled = true;
    const fields = new FormData(form);
    const photo = fields.get('avatar');
    fields.delete('avatar');
    try {
      const session = await api(register ? '/api/register' : '/api/login', { method: 'POST', body: Object.fromEntries(fields) });
      setCsrf(session.csrf);
      if (photo?.size) {
        const uploadBody = new FormData();
        uploadBody.set('name', fields.get('name'));
        uploadBody.set('files', photo);
        try { await upload('/api/profile', 'PATCH', uploadBody, () => {}); }
        catch (error) { toast('Account created. Profile photo: ' + error.message); }
      }
      await complete(session.user);
    } catch (error) { showError(form, error); }
    finally { submit.disabled = false; }
  };
}

export function partnersDialog(state, refresh, choose) {
  let element;
  let query = '';
  let results = null;
  const people = () => state.partnerships.map(room => '<li class="person-row">' + avatar(room.partner) +
    '<div class="person-text"><b dir="auto">' + esc(room.name || room.partner.name) + '</b><small>@' + esc(room.partner.username) +
    '</small></div><button class="button secondary compact" data-open-room="' + room.id + '">' +
    (state.room?.id === room.id ? 'Current' : 'Open') + '</button></li>').join('');
  const invitations = () => state.invitations.map(item => '<li class="person-row">' + avatar(item.person) +
    '<div class="person-text"><b dir="auto">' + esc(item.person.name) + '</b><small>' + (item.incoming ? 'Incoming invitation' : 'Invitation sent') +
    ' · @' + esc(item.person.username) + '</small></div><div class="row-actions">' +
    (item.incoming ? inviteButton(item.id, 'accept', 'Accept', 'primary') + inviteButton(item.id, 'decline', 'Decline', 'secondary') :
      inviteButton(item.id, 'cancel', 'Cancel', 'secondary')) + '</div></li>').join('');
  function inviteButton(id, action, label, cls) {
    return '<button class="button compact ' + cls + '" data-invitation="' + id + '" data-response="' + action + '">' + label + '</button>';
  }
  function resultRows() {
    return results?.length ? '<ul class="people-list">' + results.map(person => '<li class="person-row">' + avatar(person) +
      '<div class="person-text"><b dir="auto">' + esc(person.name) + '</b><small>@' + esc(person.username) + '</small></div>' +
      (person.relationship ? '<span class="muted">' + (person.relationship === 'partner' ? 'Partner' : 'Pending') + '</span>' :
        '<button class="button primary compact" data-invite-user="' + esc(person.username) + '">Invite</button>') + '</li>').join('') +
      '</ul>' : '<p class="muted">' + (results ? 'No matching usernames.' : '') + '</p>';
  }
  element = dialog('Partners', '<div class="partner-body"><form id="partner-search" class="form"><label>Find by username<div class="inline-fields"><input name="query" type="search" required minlength="2" maxlength="32" placeholder="Enter a username"><button class="button primary">Search</button></div></label><p class="form-error" role="alert"></p></form><div id="partner-results"></div><section><h3>Your workspaces</h3><ul id="partner-rooms" class="people-list"></ul></section><section><h3>Invitations</h3><ul id="partner-invites" class="people-list"></ul></section></div>');
  const form = $('#partner-search', element);
  const render = () => {
    if (!element.open || !element.contains(form)) return;
    $('#partner-results', element).innerHTML = resultRows();
    $('#partner-rooms', element).innerHTML = people() || '<li class="muted">No partners yet.</li>';
    $('#partner-invites', element).innerHTML = invitations() || '<li class="muted">No pending invitations.</li>';
  };
  async function search() {
    if (query) results = await api('/api/users/search?q=' + encodeURIComponent(query));
  }
  form.onsubmit = async event => {
    event.preventDefault();
    query = form.elements.query.value.trim();
    try { await search(); $('.form-error', form).textContent = ''; render(); }
    catch (error) { showError(form, error); }
  };
  $('.partner-body', element).onclick = async event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { openRoom, inviteUser, invitation, response } = button.dataset;
    try {
      if (openRoom) { element.close(); return choose(openRoom); }
      if (inviteUser) {
        button.disabled = true;
        await api('/api/invitations', { method: 'POST', body: { username: inviteUser } });
        toast('Invitation sent.', true);
      }
      if (invitation) {
        button.disabled = true;
        const result = await api('/api/invitations/' + invitation + '/' + response, { method: 'POST' });
        if (result.workspaceId) { element.close(); await refresh(); return choose(result.workspaceId); }
      }
      if (inviteUser || invitation) { await refresh(); await search(); render(); }
    } catch (error) { toast(error.message); button.disabled = false; }
  };
  render();
  return render;
}

export function notificationsDialog(state, refresh, choose) {
  const element = dialog('Notifications', '<div id="notices"></div>');
  const target = $('#notices', element);
  function render() {
    if (!element.open || !element.contains(target)) return;
    const unread = state.notifications.some(item => !item.read);
    target.innerHTML = (unread ? '<button class="text-button read-all" data-notice="all">' + icon('check-check') + ' Mark all as read</button>' : '') +
      (state.notifications.length ? '<ul class="notice-list">' + state.notifications.map(item =>
        '<li><button data-notice="' + item.id + '" class="' + (item.read ? '' : 'unread') + '"><span class="notice-symbol">' +
        icon(item.type === 'liked' ? 'heart' : item.type === 'completed' ? 'circle-check' :
          ['accepted', 'invitation'].includes(item.type) ? 'users' : 'list-plus') +
        '</span><span><span dir="auto">' + esc(item.label) + '</span><time datetime="' + item.createdAt + '">' + timeLabel(item.createdAt) +
        '</time></span>' + (item.read ? '' : '<i aria-label="Unread"></i>') + '</button></li>').join('') + '</ul>' :
        empty('You’re all caught up', 'Updates from your partners will appear here.', 'bell'));
  }
  target.onclick = async event => {
    const key = event.target.closest('[data-notice]')?.dataset.notice;
    if (!key) return;
    try {
      const item = state.notifications.find(notification => notification.id === key);
      await api('/api/notifications/read', { method: 'POST', body: key === 'all' ? {} : { id: key } });
      await refresh();
      if (item?.workspaceId && state.partnerships.some(room => room.id === item.workspaceId)) {
        element.close();
        await choose(item.workspaceId);
      } else if (item?.type === 'invitation') {
        element.close();
        await new Promise(resolve => element.addEventListener('close', resolve, { once: true }));
        $('[data-action=partners]')?.click();
      }
    } catch (error) { toast(error.message); }
  };
  render();
  return render;
}

export function profilePage(state) {
  const room = state.room;
  return '<div class="page-intro"><div><h1>Settings</h1><p>Manage your profile and shared workspace.</p></div></div><div class="settings-grid"><section class="panel settings-panel"><h2>Your profile</h2><div class="profile-preview">' +
    avatar(state.user, 'large') + '<div><b dir="auto">' + esc(state.user.name) + '</b><p>@' + esc(state.user.username) +
    '</p></div></div><form id="profile-form" class="form"><label>Display name<input name="name" maxlength="60" dir="auto" value="' +
    esc(state.user.name === state.user.username ? '' : state.user.name) + '"></label><label class="file-picker">' +
    icon('image-plus') + ' Change profile photo<input name="avatar" type="file" accept="image/jpeg,image/png,image/webp,image/gif"></label><small id="profile-file"></small><progress id="profile-progress" value="0" max="1" aria-label="Upload progress" hidden></progress><p class="form-error" role="alert"></p><div class="form-actions"><button type="submit" class="button primary">Save profile</button></div></form></section>' +
    '<section class="panel settings-panel"><h2>Change password</h2><form id="password-form" class="form">' +
    passwordInput('current', 'Current password', 'current-password') + passwordInput('password', 'New password', 'new-password') +
    passwordInput('confirm', 'Confirm new password', 'new-password') + '<p class="form-error" role="alert"></p><div class="form-actions"><button class="button primary">Change password</button></div></form></section>' +
    (room ? '<section class="panel settings-panel"><h2>Workspace</h2><form id="workspace-form" class="form"><label>Workspace name<input name="name" maxlength="60" dir="auto" value="' +
      esc(room.name) + '" placeholder="' + esc('You & ' + room.partner.name) + '"></label><p class="form-error" role="alert"></p><div class="form-actions"><button class="button primary">Save name</button></div></form><button class="button danger-outline" data-action="remove-partner">' +
      icon('user-minus') + ' Remove partner</button></section>' : '') +
    '<section class="panel settings-panel"><h2>Session</h2><button class="button secondary" data-action="logout">' + icon('log-out') + ' Sign out</button></section></div>';
}
