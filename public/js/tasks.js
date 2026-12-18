import { $, avatar, dialog, empty, esc, icon, localDate, scheduleLabel, showError, statusIcons, statusLabels, timeLabel } from './ui.js';
import { api, upload } from './api.js';
import { bindImports, importSection } from './video-import.js';

const filters = { all: 'All tasks', ...statusLabels, liked: 'Liked tasks', mine: 'Created by me', partner: 'Created by my partner', attachments: 'With attachments' };
const sorts = { newest: 'Recently created', oldest: 'Oldest first', modified: 'Recently modified', scheduled: 'Scheduled date', liked: 'Most liked' };
const options = (values, selected) => Object.entries(values).map(([key, label]) =>
  '<option value="' + esc(key) + '"' + (key === selected ? ' selected' : '') + '>' + esc(label) + '</option>').join('');
const url = (task, file) => '/media/task/' + task.workspaceId + '/' + task.id + '/' + file.id;

function categoryOptions(categories, selected, browsing = false) {
  const names = browsing ? { all: 'All categories', none: 'Uncategorized' } : { '': 'No category' };
  for (const { id, name } of categories) names[id] = name;
  return options(names, selected);
}

export function refreshCategoryChoices(state) {
  const filter = $('#category-filter');
  const editor = $('#task-category');
  if (filter) filter.innerHTML = categoryOptions(state.categories, state.category, true);
  if (editor && editor.dataset.workspace === state.room?.id) {
    editor.innerHTML = categoryOptions(state.categories, editor.value);
  }
}

const categoryName = '<label>Category name<input name="categoryName" maxlength="50" dir="auto" placeholder="e.g. Travel"></label>';

function createCategory(workspaceId, name) {
  return api('/api/workspaces/' + workspaceId + '/categories', { method: 'POST', body: { name } });
}

export function categoryEditor(workspaceId, onCreated) {
  const element = dialog('New category', '<form class="form">' + categoryName +
    '<p class="form-error" role="alert"></p><div class="form-actions"><button type="button" class="button secondary" data-close>Cancel</button>' +
    '<button class="button primary" type="submit">Create category</button></div></form>');
  const form = $('form', element);
  form.elements.categoryName.required = true;
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = $('button[type=submit]', form);
    submit.disabled = true;
    try {
      const category = await createCategory(workspaceId, form.elements.categoryName.value);
      onCreated(category);
      if (element.contains(form)) element.close();
    } catch (error) {
      showError(form, error);
    } finally {
      submit.disabled = false;
    }
  };
}

function person(id, state) {
  return id === state.user.id ? state.user : state.room?.partner;
}

function attachment(task, file) {
  const src = url(task, file);
  if (file.mime.startsWith('image/')) return '<button class="media-image" data-view-src="' + src + '" data-view-name="' +
    esc(file.name) + '" aria-label="View ' + esc(file.name) + '"><img src="' + src + '" loading="lazy" alt="' + esc(file.name) + '"></button>';
  const poster = file.thumbnail ? ' poster="' + esc(url(task,{id:file.thumbnail})) + '"' : '';
  return '<div class="video-tile"><video controls playsinline preload="none"' + poster + ' aria-label="' + esc(file.name) + '"><source src="' +
    src + '" type="' + esc(file.mime) + '"></video><a class="video-link" href="' + src + '" download="' + esc(file.name) + '">' + icon('download') + ' Download video</a></div>';
}

function coverAttachment(task, file) {
  const src = esc(url(task, file));
  const name = esc(file.name);
  const isVideo = file.mime.startsWith('video/');
  const media = file.thumbnail ? '<img src="' + esc(url(task,{id:file.thumbnail})) + '" alt="" loading="lazy">' : isVideo
    ? '<video src="' + src + '#t=0.001" muted playsinline preload="metadata"></video>'
    : '<img src="' + src + '" alt="" loading="lazy" decoding="async">';
  const action = '<button class="button secondary" data-view-src="' + src + '" data-view-name="' + name +
    '" data-view-type="' + (isVideo ? 'video' : 'image') + '" aria-label="' + (isVideo ? 'Play ' : 'View ') + name + '">' +
    icon(isVideo ? 'play' : 'image') + (isVideo ? 'Play video' : 'View photo') + '</button>';
  return { media: '<div class="task-cover" aria-hidden="true">' + media + '</div>', action };
}

export function taskCard(task, state) {
  const creator = person(task.createdBy, state);
  const editor = task.updatedBy ? person(task.updatedBy, state) : null;
  const liked = task.likedBy.includes(state.user.id);
  const savingStatus = state.busyTasks.has(task.id + '/status');
  const savingLike = state.busyTasks.has(task.id + '/like');
  const schedule = scheduleLabel(task.schedule);
  const category = state.categories.find(item => item.id === task.categoryId);
  const likers = task.likedBy.map(id => person(id, state)).filter(Boolean);
  const [firstAttachment, ...otherAttachments] = task.attachments;
  const cover = firstAttachment ? coverAttachment(task, firstAttachment) : null;
  const inlineCover = firstAttachment?.sourceType === 'external_url';
  const gallery = inlineCover ? task.attachments : otherAttachments;
  function watchLink(link, label) {
    const count = task.watchers?.[link]?.length || 0;
    return '<span class="watch-link"><a href="' + esc(link) + '" data-watch-link="' + esc(link) +
      '" target="_blank" rel="noopener noreferrer">' + esc(label) + '</a> · ' + count +
      (count === 1 ? ' watcher' : ' watchers') + '</span>';
  }
  const description = (task.description || '').split(/(\r?\n)/).map(line => {
    if (/^https:\/\/[^\s]+$/i.test(line)) {
      return watchLink(line,line);
    }
    return esc(line);
  }).join('');
  return '<article class="task-card' + (cover ? ' with-cover' : '') + '" data-task-card="' + task.id + '">' +
    (cover?.media ?? '') + '<div class="task-top"><div class="task-content"><h3 dir="auto">' +
    esc(task.title) + '</h3>' + (description ? '<p dir="auto" class="task-description">' + description + '</p>' : '') +
    '</div><button class="icon-button compact" data-action="edit" data-id="' + task.id + '" aria-label="Edit ' + esc(task.title) + '">' + icon('pencil') + '</button></div>' +
    '<div class="task-controls"><label class="status ' + task.status + '">' + icon(statusIcons[task.status]) +
    '<select aria-label="Status for ' + esc(task.title) + '" data-task-status="' + task.id + '"' +
    (savingStatus ? ' disabled' : '') + '>' + options(statusLabels, task.status) + '</select>' + icon('chevron-down') + '</label>' +
    (schedule ? '<span class="schedule" dir="auto">' + icon(task.schedule.type === 'date' ? 'calendar-days' : 'flag') + esc(schedule) + '</span>' : '') +
    (category ? '<button class="task-category" data-action="category" data-category="' + esc(category.id) + '">' +
      icon('tag') + '<span dir="auto">' + esc(category.name) + '</span></button>' : '') +
    '</div>' + (task.videoLink ? '<p>'+watchLink(task.videoLink,'Watch video')+'</p>' : '') +
    (task.videoImports || []).map(j => '<p>'+watchLink(j.url,'Watch video')+' · <span data-import-stage="'+esc(j.id)+'">'+esc(j.error || j.stage)+'</span></p>').join('') +
    (cover && !inlineCover ? '<div class="task-cover-actions">' + cover.action + '</div>' : '') +
    (gallery.length ? '<div class="attachments">' + gallery.map(file => attachment(task, file)).join('') + '</div>' : '') +
    task.attachments.filter(file => file.sourceType === 'external_url').map(file =>
      '<p>'+watchLink(file.metadata.originalUrl,file.metadata.platform + (file.metadata.creator ? ' · '+file.metadata.creator : '') +
      ' · '+Math.round(file.duration)+'s')+'</p>').join('') +
    '<footer class="task-footer"><div class="metadata"><div>' + avatar(creator, 'tiny') + '<span>Created by <b dir="auto">' + esc(creator?.name) + '</b> · <time datetime="' + task.createdAt + '">' + timeLabel(task.createdAt) + '</time></span></div>' +
    (editor ? '<span>Edited by <b dir="auto">' + esc(editor.name) + '</b> · <time datetime="' + task.updatedAt + '">' + timeLabel(task.updatedAt) + '</time></span>' : '') +
    '</div><div class="likes">' + (likers.length ? '<span class="likers" aria-label="Liked by ' + esc(likers.map(user => user.name).join(', ')) + '">' +
    likers.map(user => avatar(user, 'tiny')).join('') + '</span>' : '') + '<button class="like' + (liked ? ' liked' : '') + '" aria-pressed="' + liked +
    '" aria-label="' + (liked ? 'Unlike' : 'Like') + ' task, ' + task.likedBy.length + ' likes" data-action="like" data-id="' + task.id + '"' +
    (savingLike ? ' disabled' : '') + '>' +
    icon('heart') + ' ' + task.likedBy.length + '</button></div></footer></article>';
}

export function taskList(state) {
  const term = state.query.trim().toLocaleLowerCase();
  const inCategory = state.category === 'all' ? state.tasks :
    state.tasks.filter(task => (task.categoryId ?? 'none') === state.category);
  const filtered = inCategory.filter(task => {
    if (term && ![task.title, task.description, task.schedule.milestone].some(value => value?.toLocaleLowerCase().includes(term))) return false;
    switch (state.filter) {
      case 'all': return true;
      case 'liked': return task.likedBy.length > 0;
      case 'mine': return task.createdBy === state.user.id;
      case 'partner': return task.createdBy !== state.user.id;
      case 'attachments': return task.attachments.length > 0;
      default: return task.status === state.filter;
    }
  });
  const latest = (a, b) => b.createdAt.localeCompare(a.createdAt);
  const date = task => task.schedule.date ? task.schedule.date + 'T' + (task.schedule.time || '00:00') : '\uffff';
  const compare = {
    newest: latest, oldest: (a, b) => latest(b, a),
    modified: (a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt),
    scheduled: (a, b) => date(a).localeCompare(date(b)),
    liked: (a, b) => b.likedBy.length - a.likedBy.length
  };
  filtered.sort((a, b) => compare[state.sort](a, b) || latest(a, b));
  return filtered.length ? '<div class="task-grid">' + filtered.map(task => taskCard(task, state)).join('') + '</div>' :
    empty(inCategory.length ? 'No matching tasks' : 'Your list is clear',
      inCategory.length ? 'Try a different search or filter.' : 'Add the first thing you want to do together.',
      'list-checks', inCategory.length ? '' : '<button class="button primary" data-action="add">Add a task</button>');
}

export function tasksPage(state) {
  return '<div class="page-intro"><div><h1>Tasks</h1><p>Everything you’re planning together.</p></div></div>' +
    '<section aria-label="Task list"><div class="category-toolbar"><label class="select-control">' + icon('tag') +
    '<select id="category-filter" aria-label="Browse by category">' + categoryOptions(state.categories, state.category, true) +
    '</select></label><button class="button secondary" data-action="new-category">' + icon('plus') + ' New category</button></div>' +
    '<div class="toolbar"><label class="search">' + icon('search') +
    '<input id="task-search" type="search" placeholder="Search tasks…" aria-label="Search tasks" value="' + esc(state.query) + '"></label>' +
    '<label class="select-control">' + icon('list-filter') + '<select id="task-filter" aria-label="Filter tasks">' + options(filters, state.filter) + '</select></label>' +
    '<label class="select-control">' + icon('arrow-down-up') + '<select id="task-sort" aria-label="Sort tasks">' + options(sorts, state.sort) + '</select></label></div>' +
    '<div id="task-results">' + taskList(state) + '</div></section>';
}

function highlights(title, tasks, state, symbol, description) {
  return '<section class="panel"><div class="section-head"><h2>' + icon(symbol) + esc(title) + '</h2></div>' +
    (tasks.length ? '<ul class="highlight-list">' + tasks.slice(0, 4).map(task =>
      '<li><button data-action="edit" data-id="' + task.id + '"><span class="mini-status ' + task.status + '">' +
      icon(statusIcons[task.status]) + '</span><span dir="auto">' + esc(task.title) + '</span><small>' +
      esc(scheduleLabel(task.schedule) || statusLabels[task.status]) + '</small></button></li>').join('') + '</ul>' :
      empty(description, '', symbol)) + '</section>';
}

export function dashboard(state) {
  const { tasks, user, room } = state;
  const completed = tasks.filter(task => task.status === 'completed');
  const progress = tasks.length ? Math.round(completed.length * 100 / tasks.length) : 0;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const firstName = user.name.split(/\s+/u)[0];
  const stats = [
    ['layers', 'Total tasks', tasks.length, 'blue', 'all'],
    ['circle-check', 'Completed', completed.length, 'green', 'completed'],
    ['clock-3', 'In progress', tasks.filter(task => task.status === 'progress').length, 'peach', 'progress'],
    ['pause', 'Postponed', tasks.filter(task => task.status === 'postponed').length, 'violet', 'postponed']
  ];
  const upcoming = tasks.filter(task => {
    if (task.status === 'completed' || task.schedule.type !== 'date') return false;
    return task.schedule.time ? +new Date(task.schedule.date + 'T' + task.schedule.time) >= Date.now() :
      task.schedule.date >= localDate();
  }).sort((a, b) => (a.schedule.date + (a.schedule.time || '')).localeCompare(b.schedule.date + (b.schedule.time || '')));
  return '<section class="hero"><div class="hero-content"><div class="hero-date">' + icon('calendar-days') +
    new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()) +
    '</div><h1 dir="auto">' + greeting + ', ' + esc(firstName) + '.</h1><p>' + (room ? 'A little progress looks better together.' :
      'Make room for the things you want to do together.') + '</p><div class="hero-people">' + avatar(user) +
    (room ? avatar(room.partner) + '<span dir="auto">' + esc(room.name || 'You & ' + room.partner.name) + '</span>' :
      '<button class="button hero-button" data-action="partners">' + icon('user-plus') + ' Invite a partner</button>') +
    '</div></div><div class="hero-art" aria-hidden="true"><span></span><span></span><span></span><img src="/icons/heart-handshake.svg" alt=""></div></section>' +
    (room ? '<section class="overview"><div class="section-head"><h2>At a glance</h2><button class="text-button" data-action="tasks">View tasks ' + icon('arrow-right') +
      '</button></div><div class="stats">' + stats.map(([symbol, label, count, tint, filter]) =>
      '<button class="stat" data-action="tasks" data-filter="' + filter + '"><span class="stat-icon ' + tint + '">' + icon(symbol) +
      '</span><span><strong>' + count + '</strong><small>' + label + '</small></span></button>').join('') + '</div></section>' +
      '<section class="panel progress-panel"><div class="section-head"><div><h2>Completion progress</h2><p>' + completed.length + ' of ' +
      tasks.length + ' tasks complete</p></div><strong>' + progress + '%</strong></div><progress value="' + progress + '" max="100" aria-label="Completion progress"></progress></section>' +
      '<div class="dashboard-grid">' + highlights('Coming up', upcoming, state, 'calendar-days', 'Nothing scheduled yet') +
      highlights('Recent tasks', [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), state, 'list-checks', 'No tasks yet') +
      highlights('Recently completed', completed.sort((a, b) => b.completedAt.localeCompare(a.completedAt)), state, 'circle-check', 'No completed tasks yet') + '</div>' :
      '<section class="panel start-panel">' + empty('Start a shared workspace', 'Invite someone by username. Once they accept, you can plan, share and check things off together.', 'users',
        '<button class="button primary" data-action="partners">' + icon('user-plus') + ' Find your partner</button>') + '</section>');
}

export function activityPage(state) {
  return '<div class="page-intro"><div><h1>Activity</h1><p>Changes in your shared workspace.</p></div></div><section class="panel">' +
    (state.activities.length ? '<ul class="activity-list">' + state.activities.map(item => '<li>' +
      avatar(person(item.actorId, state)) + '<div><div dir="auto"><b>' + esc(person(item.actorId, state)?.name) + '</b> ' +
      esc(item.action) + ' <b>“' + esc(item.title) + '”</b></div><time datetime="' + item.createdAt + '">' + timeLabel(item.createdAt) +
      '</time></div></li>').join('') + '</ul>' : empty('All quiet for now', 'Task changes will appear here.', 'activity')) + '</section>';
}

export function taskEditor(task, workspaceId, state, onSaved, onCategory) {
  const schedule = task?.schedule ?? { type: 'none' };
  const existing = task?.attachments ?? [];
  const removed = new Set();
  let files = [];
  let previews = [];
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const requestId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  const element = dialog(task ? 'Edit task' : 'New task', '<form id="task-form" class="form"><label>Title<input name="title" required maxlength="120" dir="auto" value="' +
    esc(task?.title) + '" placeholder="What are you planning?"></label><label>Description <span class="optional">Optional</span><textarea name="description" maxlength="4000" dir="auto" rows="3" placeholder="Add a few details…">' +
    esc(task?.description) + '</textarea></label><div class="category-field"><label>Category<select name="categoryId" id="task-category" aria-label="Category" data-workspace="' + esc(workspaceId) + '">' +
    categoryOptions(state.categories, task ? task.categoryId ?? '' : state.category) +
    '</select></label><button type="button" id="toggle-category-entry" class="button secondary" aria-controls="category-entry" aria-expanded="false">' +
    icon('plus') + ' New category</button></div><div id="category-entry" class="category-entry" hidden><div class="category-field">' +
    categoryName + '<button type="button" id="save-category" class="button primary">Add category</button></div><p class="form-error" role="alert"></p></div>' +
    '<div class="form-row"><label>Status<select name="status" aria-label="Status">' + options(statusLabels, task?.status || 'todo') +
    '</select></label><label>Schedule<select name="schedule" aria-label="Schedule">' + options({ none: 'No schedule', date: 'Specific date', milestone: 'Custom milestone' }, schedule.type) +
    '</select></label></div><div id="date-fields" class="form-row"><label>Date<input type="date" name="date" value="' + esc(schedule.date) +
    '"></label><label>Time <span class="optional">Optional</span><input type="time" name="time" value="' + esc(schedule.time) +
    '"></label></div><label id="milestone-field">Milestone<input name="milestone" maxlength="200" dir="auto" value="' + esc(schedule.milestone) +
    '" placeholder="When we travel together"></label><label class="file-picker">' + icon('paperclip') +
    ' Add photos or videos<input id="task-files" type="file" multiple accept=".jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov"></label><div id="file-previews"></div>' +
    '<label>Video link<input name="videoLink" type="url" inputmode="url" maxlength="4096" placeholder="Paste a link to watch" value="'+esc(task?.videoLink)+'"></label>' + importSection +
    '<progress id="upload-progress" max="1" value="0" aria-label="Upload progress" hidden></progress><p id="task-error" class="form-error" role="alert"></p>' +
    '<div class="form-actions">' + (task ? '<button type="button" class="text-button delete-task" data-action="delete" data-id="' + task.id +
    '">' + icon('trash-2') + ' Delete</button>' : '') +
    '<button type="button" class="button secondary" data-close>Cancel</button><button class="button primary" type="submit">' +
    (task ? 'Save changes' : 'Create task') + '</button></div></form>');
  const form = $('#task-form', element);
  const fields = form.elements;
  const imports = bindImports(form, workspaceId, state.user.id, task?.id ?? null, () => existing.length - removed.size + files.length);
  const categoryEntry = $('#category-entry', form);
  const categoryToggle = $('#toggle-category-entry', form);
  const categorySubmit = $('#save-category', form);
  function setCategoryEntry(open) {
    categoryEntry.hidden = !open;
    categoryToggle.setAttribute('aria-expanded', String(open));
    if (open) fields.categoryName.focus();
  }
  categoryToggle.onclick = () => setCategoryEntry(categoryEntry.hidden);
  categorySubmit.onclick = async () => {
    if (categorySubmit.disabled) return;
    categorySubmit.disabled = true;
    try {
      const category = await createCategory(workspaceId, fields.categoryName.value);
      onCategory(category);
      fields.categoryId.innerHTML = categoryOptions(state.categories, category.id);
      fields.categoryName.value = '';
      $('.form-error', categoryEntry).textContent = '';
      setCategoryEntry(false);
      if (element.open) fields.categoryId.focus();
    } catch (error) {
      showError(categoryEntry, error);
    } finally {
      categorySubmit.disabled = false;
    }
  };
  fields.categoryName.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      categorySubmit.click();
    }
  };
  const setSchedule = () => {
    $('#date-fields', element).hidden = fields.schedule.value !== 'date';
    $('#milestone-field', element).hidden = fields.schedule.value !== 'milestone';
    fields.date.required = fields.schedule.value === 'date';
    fields.milestone.required = fields.schedule.value === 'milestone';
  };
  function preview() {
    previews.forEach(item => URL.revokeObjectURL(item));
    previews = files.map(file => URL.createObjectURL(file));
    const kept = existing.filter(item => !removed.has(item.id));
    $('#file-previews', element).innerHTML = [...kept.map(file => ({ ...file, src: url(task, file), key: file.id })),
      ...files.map((file, index) => ({ name: file.name, mime: file.type, src: previews[index], key: String(index) }))]
      .map(file => '<div class="preview-item">' + (file.mime?.startsWith('image/') ?
        '<img src="' + esc(file.src) + '" alt="">' : '<video controls playsinline preload="metadata" src="' + esc(file.src) + '"></video>') +
        '<span dir="auto">' + esc(file.name) + '</span><button type="button" class="icon-button compact" data-remove="' +
        esc(file.key) + '" aria-label="Remove ' + esc(file.name) + '">' + icon('x') + '</button></div>').join('');
  }
  element.addEventListener('close', () => previews.forEach(item => URL.revokeObjectURL(item)), { once: true });
  fields.schedule.addEventListener('change', setSchedule);
  $('#task-files', element).addEventListener('change', event => {
    const chosen = [...event.target.files];
    if (existing.length - removed.size + files.length + chosen.length + imports.ids().length > 8) {
      $('#task-error', form).textContent = 'A task can have up to eight attachments.';
    } else {
      files.push(...chosen);
      $('#task-error', form).textContent = '';
      preview();
    }
    event.target.value = '';
  });
  $('#file-previews', element).addEventListener('click', event => {
    const key = event.target.closest('[data-remove]')?.dataset.remove;
    if (key === undefined) return;
    if (/^\d+$/.test(key)) files.splice(Number(key), 1);
    else removed.add(key);
    preview();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = $('button[type=submit]', form);
    if (submit.disabled || categorySubmit.disabled) return;
    const progress = $('#upload-progress', element);
    const method = task ? 'PUT' : 'POST';
    const path = '/api/workspaces/' + workspaceId + '/tasks' + (task ? '/' + task.id : '');
    const input = { title: fields.title.value, description: fields.description.value, status: fields.status.value,
      schedule: { type: fields.schedule.value, date: fields.date.value, time: fields.time.value, milestone: fields.milestone.value },
      categoryId: fields.categoryId.value || null, videoLink: fields.videoLink.value, version: task?.version, remove: [...removed], requestId, importIds: imports.ids() };
    $('#task-error', form).textContent = '';
    submit.disabled = true;
    try {
      if (files.length) {
        const body = new FormData();
        body.set('payload', JSON.stringify(input));
        files.forEach(file => body.append('files', file));
        progress.hidden = false;
        progress.value = 0;
        await upload(path, method, body, value => { progress.value = value; });
      } else {
        await api(path, { method, body: input });
      }
      imports.published();
      await onSaved(task ? 'Task updated.' : 'Task created.');
      element.close();
    } catch (error) {
      $('#task-error', form).textContent = error.message;
      if (error.status === 409 && task && !$('.conflict-reload', form)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'text-button conflict-reload';
        button.textContent = 'Open latest task';
        button.onclick = async () => {
          try {
            const snapshot = await api('/api/workspaces/' + workspaceId);
            const latest = snapshot.tasks.find(item => item.id === task.id);
            if (!latest) throw new Error('This task was deleted.');
            element.close();
            await new Promise(resolve => element.addEventListener('close', resolve, { once: true }));
            taskEditor(latest, workspaceId, state, onSaved, onCategory);
          } catch (failure) { $('#task-error', form).textContent = failure.message; }
        };
        $('#task-error', form).after(button);
      }
    } finally {
      progress.hidden = true;
      submit.disabled = false;
    }
  };
  setSchedule();
  preview();
}
