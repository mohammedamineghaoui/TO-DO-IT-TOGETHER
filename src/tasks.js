import { activity, field, id, now, notify, profile, requireThat, taskInput, workspace } from './domain.js';
import { promoteImports } from './imports.js';

export function mountTasks(app, store, security, media, live, importStage) {
  const { authorize, csrf, assertSession } = security;
  const base = '/api/workspaces/:id/tasks';
  function findTask(db, req) {
    const task = db.tasks.find(item => item.id === req.params.taskId && item.workspaceId === req.params.id);
    requireThat(task, 404, 'Task not found.');
    return task;
  }
  function change(req, operation) {
    return store.mutate(db => {
      assertSession(db, req);
      const room = workspace(db, req.params.id, req.userId);
      const result = operation(db, room);
      return { room, ...result };
    });
  }
  function announce(db, room, task, actorId, type, verb) {
    const actor = db.users.find(user => user.id === actorId);
    notify(db, room.members.find(member => member !== actorId), actorId, type,
      profile(actor).name + ' ' + verb + ' “' + task.title + '”.', room.id, task.id);
  }
  function publish(result) {
    live.workspace(result.room.id);
    if (result.notice) live.users(result.room.members);
  }
  function checkVersion(task, version) {
    requireThat(task.version === version, 409, 'This task changed. Review the latest version and try again.');
  }
  function uploadAccess(req, res, next) {
    workspace(store.read(), req.params.id, req.userId);
    next();
  }

  app.get('/api/workspaces/:id', authorize, (req, res) => {
    const db = store.read();
    const room = workspace(db, req.params.id, req.userId);
    res.json({
      tasks: db.tasks.filter(task => task.workspaceId === room.id).map(task => ({...task,
        videoImports: db.imports.filter(j => j.publishedTask === task.id).map(j => ({id:j.id,stage:importStage(j),url:j.url,error:j.error}))})),
      categories: db.categories.filter(category => category.workspaceId === room.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
      activities: db.activities.filter(item => item.workspaceId === room.id).slice(-100).reverse()
    });
  });

  app.post('/api/workspaces/:id/categories', authorize, csrf, async (req, res) => {
    const name = field(req.body?.name, 'Category name', 50, true);
    const key = name.normalize('NFC').toLowerCase();
    const result = await change(req, (db, room) => {
      const existing = db.categories.find(item => item.workspaceId === room.id &&
        item.name.normalize('NFC').toLowerCase() === key);
      if (existing) return { category: existing, created: false };
      const category = { id: id(), workspaceId: room.id, name };
      db.categories.push(category);
      return { category, created: true };
    });
    if (result.created) publish(result);
    res.status(result.created ? 201 : 200).json(result.category);
  });

  async function save(req, res) {
    const create = !req.params.taskId;
    let result;
    try {
      let input = req.body ?? {};
      if (typeof input.payload === 'string') {
        try { input = JSON.parse(input.payload); }
        catch { requireThat(false, 400, 'Invalid task data.'); }
      }
      requireThat(input && typeof input === 'object' && !Array.isArray(input), 400, 'Invalid task data.');
      const fields = taskInput(input);
      if (input.videoLink !== undefined) {
        const link = field(input.videoLink, 'Video link', 4096);
        let url;
        try { if (link) url = new URL(link); } catch {}
        requireThat(!link || (url?.protocol === 'https:' && !url.username && !url.password),400,'Enter an HTTPS video link.');
        fields.videoLink = url?.href || '';
      }
      const files = await media.validate(req.files ?? []);
      const remove = input.remove ?? [];
      requireThat(Array.isArray(remove) && remove.length <= 8 && remove.every(item => typeof item === 'string'),
        400, 'Invalid attachment selection.');
      if (input.requestId !== undefined) requireThat(typeof input.requestId === 'string' &&
        /^[a-f0-9-]{36}$/.test(input.requestId), 400, 'Invalid request identifier.');
      result = await change(req, (db, room) => {
        const existing = create ? null : findTask(db, req);
        if (existing) checkVersion(existing, input.version);
        const categoryId = input.categoryId === undefined ? existing?.categoryId ?? null : input.categoryId;
        requireThat(categoryId === null || db.categories.some(item => item.id === categoryId && item.workspaceId === room.id),
          400, 'Choose a category from this workspace.');
        if (create) {
          const duplicate = input.requestId && db.tasks.find(item => item.workspaceId === room.id &&
            item.createdBy === req.userId && item.requestId === input.requestId);
          if (duplicate) return { task: duplicate, removed: files, duplicate: true };
          const taskId = id();
          const attachments = [...files, ...promoteImports(db, input, req, room, taskId)];
          requireThat(files.length + (input.importIds?.length || 0) <= 8, 400, 'A task can have up to eight attachments.');
          const task = { id: taskId, requestId: input.requestId, workspaceId: room.id, ...fields,
            categoryId, attachments, likedBy: [], createdBy: req.userId, createdAt: now(), updatedBy: null,
            updatedAt: null, completedAt: fields.status === 'completed' ? now() : null, version: 1 };
          db.tasks.push(task);
          activity(db, task, req.userId, 'created');
          announce(db, room, task, req.userId, 'new-task', 'created');
          return { task, removed: [], notice: true };
        }
        const task = existing;
        const removed = task.attachments.filter(item => remove.includes(item.id));
        const kept = task.attachments.filter(item => !remove.includes(item.id));
        const imported = promoteImports(db, input, req, room, task.id);
        const pending = db.imports.filter(j => j.publishedTask === task.id && j.stage === 'Queued').length;
        requireThat(kept.length + files.length + imported.length + pending <= 8, 400, 'A task can have up to eight attachments.');
        const completed = fields.status === 'completed' && task.status !== 'completed';
        Object.assign(task, fields, { categoryId, attachments: [...kept, ...files, ...imported], updatedBy: req.userId,
          updatedAt: now(), version: task.version + 1,
          completedAt: fields.status === 'completed' ? task.completedAt || now() : null });
        activity(db, task, req.userId, completed ? 'completed' : 'edited');
        if (files.length || removed.length) activity(db, task, req.userId, 'updated attachments for');
        if (completed) announce(db, room, task, req.userId, 'completed', 'completed');
        return { task, removed, notice: completed };
      });
    } catch (error) {
      await media.discard(req.files ?? []);
      throw error;
    }
    if (!result.duplicate) publish(result);
    await media.discard(result.removed);
    res.status(create && !result.duplicate ? 201 : 200).json(result.task);
  }
  app.post(base, authorize, csrf, uploadAccess, media.attachments, save);
  app.put(base + '/:taskId', authorize, csrf, uploadAccess, media.attachments, save);

  app.patch(base + '/:taskId/status', authorize, csrf, async (req, res) => {
    const status = taskInput({ title: 'Status', status: req.body?.status }).status;
    requireThat(typeof req.body?.status === 'string', 400, 'Choose a valid status.');
    const result = await change(req, (db, room) => {
      const task = findTask(db, req);
      checkVersion(task, req.body.version);
      if (status === task.status) return { task };
      const completed = status === 'completed';
      Object.assign(task, { status, updatedAt: now(), updatedBy: req.userId,
        version: task.version + 1, completedAt: completed ? now() : null });
      activity(db, task, req.userId, completed ? 'completed' : 'changed the status of');
      if (completed) announce(db, room, task, req.userId, 'completed', 'completed');
      return { task, notice: completed };
    });
    publish(result);
    res.json(result.task);
  });

  app.put(base + '/:taskId/watch', authorize, csrf, async (req, res) => {
    const result = await change(req, db => {
      const task = findTask(db, req);
      const link = field(req.body?.link, 'Video link', 4096, true);
      const sources = [task.videoLink, ...(task.description || '').split(/\r?\n/),
        ...task.attachments.map(file => file.metadata?.originalUrl),
        ...db.imports.filter(job => job.publishedTask === task.id).map(job => job.url)];
      requireThat(/^https:\/\/\S+$/i.test(link) && sources.includes(link),400,'This link is no longer on the task.');
      task.watchers ??= {};
      const people = task.watchers[link] ??= [];
      if (people.includes(req.userId)) return { changed:false };
      people.push(req.userId);
      return { changed:true };
    });
    if (result.changed) live.workspace(result.room.id);
    res.json({ok:true});
  });

  app.put(base + '/:taskId/like', authorize, csrf, async (req, res) => {
    requireThat(typeof req.body?.liked === 'boolean', 400, 'Invalid like value.');
    const result = await change(req, (db, room) => {
      const task = findTask(db, req);
      const liked = task.likedBy.includes(req.userId);
      if (liked === req.body.liked) return { task };
      if (req.body.liked) {
        task.likedBy.push(req.userId);
        announce(db, room, task, req.userId, 'liked', 'liked');
      } else {
        task.likedBy = task.likedBy.filter(item => item !== req.userId);
      }
      return { task, notice: req.body.liked };
    });
    publish(result);
    res.json(result.task);
  });

  app.delete(base + '/:taskId', authorize, csrf, async (req, res) => {
    const result = await change(req, db => {
      const task = findTask(db, req);
      checkVersion(task, req.body?.version);
      activity(db, task, req.userId, 'deleted');
      db.tasks = db.tasks.filter(item => item.id !== task.id);
      return { task };
    });
    publish(result);
    await media.discard(result.task.attachments);
    res.json({ ok: true });
  });

  app.get('/media/task/:id/:taskId/:attachmentId', authorize, (req, res) => {
    const db = store.read();
    workspace(db, req.params.id, req.userId);
    const files = findTask(db, req).attachments;
    if (files.some(item => item.thumbnail === req.params.attachmentId)) {
      return media.send(res, { id: req.params.attachmentId, mime: 'image/jpeg' });
    }
    const attachment = files.find(item => item.id === req.params.attachmentId);
    requireThat(attachment, 404, 'Attachment not found.');
    media.send(res, attachment);
  });
}
