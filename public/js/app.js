import { api, setCsrf, upload } from './api.js';
import { authPage, notificationsDialog, partnersDialog, profilePage } from './account-ui.js';
import { activityPage, categoryEditor, dashboard, refreshCategoryChoices, taskEditor, taskList, tasksPage } from './tasks.js';
import { $, avatar, brand, confirmAction, dialog, empty, esc, icon, showError, toast } from './ui.js';

const app = $('#app');
const modal = $('#dialog');
const busyTasks = new Set();
const state = {
  user: null, room: null, partnerships: [], notifications: [], invitations: [],
  tasks: [], activities: [], categories: [], category: 'all', page: 'overview', query: '', filter: 'all', sort: 'newest',
  connected: false, loading: false, busyTasks
};
const navigation = { overview: ['layout-dashboard', 'Overview'], tasks: ['list-todo', 'Tasks'],
  activity: ['activity', 'Activity'], settings: ['settings', 'Settings'] };
let socket;
let accountRequest = 0;
let workspaceRequest = 0;
let modalRefresh;
let syncTimer;
let connectedOnce = false;
let currentView = '';

const addButton = (cls = '') => '<button class="button primary ' + cls + '" data-action="add" aria-label="Add task">' +
  icon('plus') + '<span>Add task</span></button>';

function nav(mobile = false) {
  return '<nav class="' + (mobile ? 'mobile-nav' : 'side-nav') + '" aria-label="' + (mobile ? 'Mobile' : 'Main') + ' navigation">' +
    Object.entries(navigation).map(([key, [symbol, label]]) => '<button data-nav="' + key + '" class="nav-item' +
      (state.page === key ? ' active' : '') + '"' + (state.page === key ? ' aria-current="page"' : '') + '>' + icon(symbol) +
      '<span>' + label + '</span></button>').join('') + '</nav>';
}
function switcher() {
  const room = state.room;
  return '<button class="workspace-switch" data-action="partners" aria-label="Manage and switch workspaces">' +
    (room ? avatar(room.partner) : '<span class="workspace-icon">' + icon('users') + '</span>') + '<span class="switch-text"><small dir="auto">' +
    (room?.name ? 'With ' + esc(room.partner.name) : 'Workspace') + '</small><strong dir="auto">' +
    esc(room ? room.name || room.partner.name : 'Find a partner') + '</strong></span>' + icon('chevrons-up-down') + '</button>';
}

function shell() {
  app.innerHTML = '<div class="layout"><aside class="sidebar"><button class="brand-button" data-nav="overview" aria-label="Together overview">' +
    brand + '</button><div id="desktop-workspace"></div><div id="side-navigation"></div><div class="sidebar-bottom"><div id="connection" class="connection" role="status"></div><button id="profile-button" class="profile-button" data-nav="settings"></button></div></aside><div class="main-layout"><header class="topbar"><div id="top-workspace"></div><div class="top-actions"><button class="icon-button notifications-button" data-action="notifications" aria-label="Notifications">' +
    icon('bell') + '<i id="unread" hidden></i></button><div id="header-add"></div></div></header><main class="main" id="main" tabindex="-1"></main></div><div id="mobile-navigation"></div><div id="mobile-add"></div></div>';
  currentView = '';
}
function chrome() {
  const room = state.room;
  $('#desktop-workspace').innerHTML = switcher();
  $('#top-workspace').innerHTML = '<div class="desktop-crumb">' + icon('users') + '<span dir="auto">' +
    esc(room ? room.name || 'You & ' + room.partner.name : 'Your planning space') + '</span>' + (room ?
      '<span class="crumb-partner" dir="auto">with ' + esc(room.partner.name) + '</span>' : '') +
      '</div><div class="mobile-switch">' + switcher() + '<span id="mobile-connection" role="status"></span></div>';
  $('#side-navigation').innerHTML = nav();
  $('#mobile-navigation').innerHTML = nav(true);
  $('#header-add').innerHTML = room ? addButton('desktop-add') : '';
  $('#mobile-add').innerHTML = room ? addButton('floating-add') : '';
  $('#profile-button').innerHTML = avatar(state.user) + '<span><strong dir="auto">' + esc(state.user.name) + '</strong><small>@' +
    esc(state.user.username) + '</small></span>' + icon('chevron-right');
  const unread = state.notifications.filter(item => !item.read).length;
  $('#unread').hidden = !unread;
  $('.notifications-button').setAttribute('aria-label', unread ? 'Notifications, ' + unread + ' unread' : 'Notifications');
  paintConnection();
}
function paintConnection() {
  const connection = $('#connection');
  if (!connection) return;
  connection.classList.toggle('online', state.connected);
  connection.textContent = state.connected ? 'Live sync' : 'Reconnecting…';
  const mobile = $('#mobile-connection');
  if (mobile) {
    mobile.classList.toggle('online', state.connected);
    mobile.textContent = state.connected ? 'Live' : 'Reconnecting';
  }
  $('.topbar')?.classList.toggle('offline', !state.connected);
}

function updateMarkup(target, markup) {
  if (!target) return;
  const template = document.createElement('template');
  template.innerHTML = markup;
  const old = new Map([...target.querySelectorAll('[data-task-card]')].map(card => [card.dataset.taskCard, card]));
  const focused = document.activeElement;
  const focusedCard = focused?.closest('[data-task-card]');
  for (const card of template.content.querySelectorAll('[data-task-card]')) {
    const previous = old.get(card.dataset.taskCard);
    if (previous?.isEqualNode(card)) {
      card.replaceWith(previous);
    } else if (previous) {
      for (const selector of ['.task-cover', '.attachments']) {
        const media = $(selector, previous);
        const nextMedia = $(selector, card);
        if (media && nextMedia?.isEqualNode(media)) nextMedia.replaceWith(media);
      }
    }
  }
  target.replaceChildren(template.content);
  if (focusedCard && !focused.isConnected) {
    const next = target.querySelector('[data-task-card="' + focusedCard.dataset.taskCard + '"]');
    const match = focused.dataset.taskStatus ? $('[data-task-status]', next ?? target) :
      focused.dataset.action && next ? next.querySelector('[data-action="' + focused.dataset.action + '"]') : null;
    match?.focus({ preventScroll: true });
  }
}

function view(force = false) {
  const main = $('.layout .main');
  if (!main) return;
  const key = state.page + ':' + (state.room?.id || '') + ':' + state.loading;
  if (!force && key === currentView && !state.loading) {
    if (state.page === 'tasks' && state.room) updateMarkup($('#task-results'), taskList(state));
    if (state.page === 'overview') updateMarkup(main, dashboard(state));
    if (state.page === 'activity' && state.room) updateMarkup(main, activityPage(state));
    return;
  }
  currentView = key;
  if (state.loading && state.page !== 'settings') {
    main.innerHTML = '<div class="view-loading" aria-label="Loading workspace" aria-busy="true"><div class="skeleton"></div><div class="skeleton"></div></div>';
    return;
  }
  if (state.page === 'overview') main.innerHTML = dashboard(state);
  else if (state.page === 'settings') {
    main.innerHTML = profilePage(state);
    bindSettings();
  } else if (!state.room) {
    main.innerHTML = '<div class="page-intro"><h1>' + navigation[state.page][1] + '</h1></div><section class="panel">' +
      empty('Choose a partner', 'Create or open a shared workspace to see your ' + navigation[state.page][1].toLowerCase() + '.',
        'users', '<button class="button primary" data-action="partners">Manage partners</button>') + '</section>';
  } else if (state.page === 'tasks') main.innerHTML = tasksPage(state);
  else main.innerHTML = activityPage(state);
}

function navigate(page, filter = 'all') {
  if (!navigation[page]) return;
  state.page = page;
  if (page === 'tasks') { state.filter = filter; state.query = ''; }
  chrome();
  view(true);
  window.scrollTo(0, 0);
}

function key() { return 'together-workspace-' + state.user.id; }
function storedRoom() {
  try { return localStorage.getItem(key()); }
  catch { return null; }
}
function remember(workspaceId) {
  try { localStorage.setItem(key(), workspaceId); }
  catch { /* Storage may be disabled. */ }
}
function joinRoom() {
  return new Promise(resolve => {
    if (!socket?.connected) return resolve();
    socket.timeout(3000).emit('workspace:join', state.room?.id ?? null, () => resolve());
  });
}
async function snapshot() {
  const workspaceId = state.room?.id;
  if (!workspaceId) return;
  const mark = ++workspaceRequest;
  try {
    const data = await api('/api/workspaces/' + workspaceId);
    if (mark !== workspaceRequest || workspaceId !== state.room?.id) return;
    state.tasks = data.tasks;
    state.activities = data.activities;
    if (JSON.stringify(state.categories) !== JSON.stringify(data.categories)) {
      state.categories = data.categories;
      refreshCategoryChoices(state);
    }
    state.loading = false;
    view();
  } catch (error) {
    if (mark !== workspaceRequest || workspaceId !== state.room?.id) return;
    state.loading = false;
    view();
    if (error.status === 404) await account();
    else if (error.status === 401) await checkSession();
    else toast(error.message);
  }
}
async function choose(workspaceId) {
  const next = state.partnerships.find(room => room.id === workspaceId) ?? null;
  if (next?.id === state.room?.id) { chrome(); view(); return; }
  state.room = next;
  ++workspaceRequest;
  state.tasks = [];
  state.activities = [];
  state.categories = [];
  state.category = 'all';
  state.loading = Boolean(next);
  state.filter = 'all';
  state.query = '';
  if (next) remember(next.id);
  chrome();
  view(true);
  await joinRoom();
  await snapshot();
}
async function account() {
  const mark = ++accountRequest;
  try {
    const data = await api('/api/account');
    if (!state.user || mark !== accountRequest) return;
    Object.assign(state, data);
    const next = state.partnerships.find(room => room.id === state.room?.id) ??
      state.partnerships.find(room => room.id === storedRoom()) ?? state.partnerships[0] ?? null;
    if (next?.id !== state.room?.id) await choose(next?.id);
    else {
      state.room = next;
      chrome();
      view();
    }
    modalRefresh?.();
  } catch (error) {
    if (mark !== accountRequest) return;
    if (error.status === 401) await checkSession();
    else toast(error.message);
  }
}
async function checkSession() {
  try {
    const session = await api('/api/session');
    setCsrf(session.csrf);
    if (!session.user) showAuth(false);
  } catch (error) { toast(error.message); }
}
function showAuth(register, push = false) {
  socket?.disconnect();
  socket = null;
  clearTimeout(syncTimer);
  ++accountRequest;
  ++workspaceRequest;
  Object.assign(state, { user: null, room: null, tasks: [], activities: [], categories: [], category: 'all', connected: false, loading: false,
    partnerships: [], notifications: [], invitations: [], page: 'overview' });
  if (modal.open) modal.close();
  if (push) history.pushState({}, '', register ? '/register' : '/login');
  authPage(app, register, enter);
}
function connect() {
  socket?.disconnect();
  connectedOnce = false;
  const active = socket = window.io();
  active.on('connect', async () => {
    state.connected = true;
    paintConnection();
    if (connectedOnce) await account();
    connectedOnce = true;
    await joinRoom();
    await snapshot();
  });
  active.on('disconnect', reason => {
    state.connected = false;
    paintConnection();
    if (reason === 'io server disconnect') setTimeout(async () => {
      if (socket !== active) return;
      await checkSession();
      if (state.user && socket === active && !active.connected) active.connect();
    }, 350);
  });
  socket.on('connect_error', () => { state.connected = false; paintConnection(); checkSession(); });
  socket.on('workspace:changed', workspaceId => {
    if (workspaceId !== state.room?.id) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(snapshot, 45);
  });
  socket.on('account:changed', account);
  socket.on('video:shared-progress', job => {
    const field = document.querySelector('[data-import-stage="'+CSS.escape(job.id)+'"]');
    if (field) field.textContent = job.stage;
  });
  socket.on('video:import:progress', job => window.dispatchEvent(new CustomEvent('import-progress', { detail: job })));
}
async function enter(user) {
  state.user = user;
  if (location.pathname !== '/') history.replaceState({}, '', '/');
  shell();
  chrome();
  view(true);
  await account();
  if (state.user) connect();
}

async function mutateTask(task, action, body, optimistic) {
  const key = task.id + action;
  if (busyTasks.has(key)) return;
  busyTasks.add(key);
  const before = structuredClone(task);
  if (optimistic) { optimistic(task); view(); }
  try {
    await api('/api/workspaces/' + task.workspaceId + '/tasks/' + task.id + action,
      { method: action === '/status' ? 'PATCH' : 'PUT', body });
    if (action === '/status' && body.status === 'completed') toast('Task completed! ✦', true);
  } catch (error) {
    const index = state.tasks.indexOf(task);
    if (index >= 0) state.tasks[index] = before;
    view();
    toast(error.message);
  } finally {
    busyTasks.delete(key);
    view();
    if (state.room?.id === task.workspaceId) await snapshot();
  }
}
function bindSettings() {
  const profile = $('#profile-form');
  profile.elements.avatar.onchange = event => { $('#profile-file').textContent = event.target.files[0]?.name ?? ''; };
  profile.onsubmit = event => submitSettings(event, async form => {
    const data = new FormData();
    data.set('name', form.elements.name.value);
    const file = form.elements.avatar.files[0];
    const bar = $('#profile-progress', form);
    if (file) { data.set('files', file); bar.hidden = false; }
    await upload('/api/profile', 'PATCH', data, value => { bar.value = value; });
    await account();
    view(true);
    toast('Profile saved.', true);
  });
  $('#password-form').onsubmit = event => submitSettings(event, async form => {
    const session = await api('/api/password', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
    setCsrf(session.csrf);
    form.reset();
    connect();
    toast('Password changed.', true);
  });
  const room = $('#workspace-form');
  if (room) room.onsubmit = event => submitSettings(event, async form => {
    await api('/api/workspaces/' + state.room.id, { method: 'PATCH', body: { name: form.elements.name.value } });
    await account();
    toast('Workspace name saved.', true);
  });
}
async function submitSettings(event, action) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('.form-actions button', form);
  submit.disabled = true;
  $('.form-error', form).textContent = '';
  try { await action(form); }
  catch (error) { showError(form, error); }
  finally {
    const progress = $('progress', form);
    if (progress) progress.hidden = true;
    submit.disabled = false;
  }
}
function awaitClose() {
  return new Promise(resolve => modal.addEventListener('close', resolve, { once: true }));
}

function addCategory(category) {
  if (category.workspaceId !== state.room?.id) return;
  if (!state.categories.some(item => item.id === category.id)) {
    state.categories = [...state.categories, category].sort((a, b) => a.name.localeCompare(b.name));
  }
  refreshCategoryChoices(state);
  view();
}

function openTaskEditor(task, workspaceId) {
  taskEditor(task, workspaceId, state, async message => {
    await snapshot();
    toast(message, true);
  }, addCategory);
}

function recordWatch(event) {
  const link = event.target.closest('a[data-watch-link]');
  if (!link || !state.room || (event.type === 'auxclick' && event.button !== 1)) return;
  const taskId = link.closest('[data-task-card]').dataset.taskCard;
  api('/api/workspaces/'+state.room.id+'/tasks/'+taskId+'/watch', {
    method:'PUT', body:{link:link.dataset.watchLink}
  }).then(snapshot).catch(() => toast('Could not update the watcher count.'));
}
document.addEventListener('click',recordWatch);
document.addEventListener('auxclick',recordWatch);

document.addEventListener('click', async event => {
  const control = event.target.closest('button, a[data-action]');
  if (!control || control.disabled) return;
  if (control.hasAttribute('data-close')) { modal.close(); return; }
  if (control.dataset.nav) { navigate(control.dataset.nav); return; }
  const action = control.dataset.action;
  if (action === 'login' || action === 'register') { event.preventDefault(); showAuth(action === 'register', true); return; }
  if (action === 'password-visibility') {
    const field = $('input', control.parentElement);
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    control.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    control.innerHTML = icon(show ? 'eye-off' : 'eye');
    return;
  }
  if (control.dataset.viewSrc) {
    const src = esc(control.dataset.viewSrc);
    const name = esc(control.dataset.viewName);
    if (control.dataset.viewType === 'video') {
      const viewer = dialog(control.dataset.viewName, '<video class="full-media" controls playsinline autoplay src="' + src +
        '" aria-label="' + name + '"></video><a class="video-link" href="' + src + '" download="' + name + '">' +
        icon('download') + ' Download video</a>', 'viewer');
      const video = $('video', viewer);
      viewer.addEventListener('close', () => video.pause(), { once: true });
    } else {
      dialog(control.dataset.viewName, '<img class="full-media" src="' + src + '" alt="' + name + '">', 'viewer');
    }
    return;
  }
  if (!state.user) return;
  const task = state.tasks.find(item => item.id === control.dataset.id);
  try {
    switch (action) {
      case 'partners': modalRefresh = partnersDialog(state, account, choose); break;
      case 'notifications': modalRefresh = notificationsDialog(state, account, choose); break;
      case 'tasks':
        state.category = 'all';
        navigate('tasks', control.dataset.filter);
        break;
      case 'category':
        state.category = control.dataset.category;
        refreshCategoryChoices(state);
        view();
        break;
      case 'new-category':
        if (state.room) categoryEditor(state.room.id, category => {
          if (category.workspaceId !== state.room?.id) return;
          state.category = category.id;
          addCategory(category);
        });
        break;
      case 'add':
      case 'edit': {
        if (!state.room || (action === 'edit' && !task)) return;
        openTaskEditor(task, state.room.id);
        break;
      }
      case 'like':
        if (task) {
          const liked = !task.likedBy.includes(state.user.id);
          await mutateTask(task, '/like', { liked }, record => {
            record.likedBy = liked ? [...record.likedBy, state.user.id] : record.likedBy.filter(id => id !== state.user.id);
          });
        }
        break;
      case 'delete':
        if (task) {
          const closing = awaitClose();
          modal.close();
          await closing;
          if (!await confirmAction('Delete task?', '“' + task.title + '” and its attachments will be permanently deleted.', 'Delete task')) {
            if (modal.open) return;
            openTaskEditor(task, task.workspaceId);
            return;
          }
          const card = document.querySelector('[data-task-card="' + task.id + '"]');
          if (card && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            await card.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.98)' }], { duration: 170 }).finished;
          }
          await api('/api/workspaces/' + task.workspaceId + '/tasks/' + task.id, { method: 'DELETE', body: { version: task.version } });
          await snapshot();
          toast('Task deleted.');
        }
        break;
      case 'remove-partner': {
        const room = state.room;
        if (room && await confirmAction('Remove partner?', 'This permanently deletes the shared workspace, tasks and attachments for both of you.', 'Remove partner')) {
          await api('/api/workspaces/' + room.id, { method: 'DELETE' });
          await account();
          toast('Partner removed.');
        }
        break;
      }
      case 'logout': {
        await api('/api/logout', { method: 'POST' });
        const session = await api('/api/session');
        setCsrf(session.csrf);
        showAuth(false, true);
        break;
      }
    }
  } catch (error) {
    toast(error.message);
    if (error.status === 409) await snapshot();
    if (error.status === 401) await checkSession();
  }
});
document.addEventListener('input', event => {
  if (event.target.id !== 'task-search') return;
  state.query = event.target.value;
  updateMarkup($('#task-results'), taskList(state));
});
document.addEventListener('change', async event => {
  const field = event.target;
  if (field.id === 'task-filter') { state.filter = field.value; view(); }
  if (field.id === 'task-sort') { state.sort = field.value; view(); }
  if (field.id === 'category-filter') { state.category = field.value; view(); }
  const task = state.tasks.find(item => item.id === field.dataset.taskStatus);
  if (task) await mutateTask(task, '/status', { status: field.value, version: task.version }, record => {
    record.status = field.value;
    record.completedAt = field.value === 'completed' ? new Date().toISOString() : null;
  });
});
modal.addEventListener('close', () => { modalRefresh = null; });
modal.addEventListener('click', event => { if (event.target === modal) {
  const rect = modal.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close();
} });
window.addEventListener('popstate', () => { if (!state.user) showAuth(location.pathname === '/register'); });
window.addEventListener('online', () => { if (state.user) { account(); snapshot(); } });

try {
  const session = await api('/api/session');
  setCsrf(session.csrf);
  if (session.user) await enter(session.user);
  else showAuth(location.pathname === '/register');
} catch (error) {
  app.innerHTML = '<main id="main" class="boot">' + empty('Couldn’t connect', 'Check your connection and reload the page.', 'wifi-off',
    '<a class="button primary" href="/">Try again</a>') + '</main>';
}
