import { field, id, now, notify, profile, requireThat, workspace } from './domain.js';
import { limited } from './security.js';

export function mountAccounts(app, store, security, media, live) {
  const { authorize, csrf, assertSession } = security;
  const change = (req, action) => store.mutate(db => {
    assertSession(db, req);
    return action(db);
  });
  const membersOf = (db, userId) => db.partnerships.filter(item => item.members.includes(userId));
  const userAt = (db, id) => db.users.find(user => user.id === id);

  app.get('/api/account', authorize, (req, res) => {
    const db = store.read();
    const { userId } = req;
    const partnerships = membersOf(db, userId).map(item => ({
      id: item.id, name: item.name, partner: profile(userAt(db, item.members.find(member => member !== userId)))
    }));
    const invitations = db.invitations.filter(item => item.status === 'pending' &&
      [item.from, item.to].includes(userId)).map(item => ({
      id: item.id, incoming: item.to === userId, person: profile(userAt(db, item.from === userId ? item.to : item.from)),
      createdAt: item.createdAt
    }));
    const notifications = db.notifications.filter(item => item.userId === userId).slice(-75).reverse();
    res.json({ user: profile(userAt(db, userId)), partnerships, invitations, notifications });
  });

  app.get('/api/users/search', authorize, limited(90), (req, res) => {
    const term = field(req.query.q, 'Username', 32, true).toLowerCase();
    requireThat(term.length >= 2, 400, 'Enter at least two characters.');
    const db = store.read();
    const partners = membersOf(db, req.userId);
    const pending = db.invitations.filter(item => item.status === 'pending');
    res.json(db.users.filter(user => user.id !== req.userId && user.usernameKey.startsWith(term))
      .sort((a, b) => Number(b.usernameKey === term) - Number(a.usernameKey === term))
      .slice(0, 12).map(user => ({
        ...profile(user), avatar: partners.some(item => item.members.includes(user.id)) ? profile(user).avatar : null,
        relationship: partners.some(item => item.members.includes(user.id)) ? 'partner' :
          pending.some(item => (item.from === req.userId && item.to === user.id) ||
            (item.to === req.userId && item.from === user.id)) ? 'pending' : null
      })));
  });

  app.post('/api/invitations', authorize, csrf, limited(35), async (req, res) => {
    const person = field(req.body?.username, 'Username', 32, true).toLowerCase();
    const invitation = await change(req, db => {
      const to = db.users.find(user => user.usernameKey === person);
      requireThat(to, 404, 'User not found.');
      requireThat(to.id !== req.userId, 400, 'Choose another user.');
      requireThat(!membersOf(db, req.userId).some(item => item.members.includes(to.id)), 409, 'You already share a workspace.');
      requireThat(!db.invitations.some(item => item.status === 'pending' &&
        ((item.from === to.id && item.to === req.userId) || (item.to === to.id && item.from === req.userId))),
      409, 'An invitation is already pending.');
      const item = { id: id(), from: req.userId, to: to.id, status: 'pending', createdAt: now() };
      db.invitations.push(item);
      notify(db, to.id, req.userId, 'invitation', profile(userAt(db, req.userId)).name + ' invited you to plan together.', null, item.id);
      return item;
    });
    live.users([invitation.from, invitation.to]);
    res.status(201).json({ id: invitation.id });
  });

  app.post('/api/invitations/:id/:action', authorize, csrf, limited(45), async (req, res) => {
    const { id: key, action } = req.params;
    const { item, partnership } = await change(req, db => {
      const item = db.invitations.find(invite => invite.id === key && invite.status === 'pending');
      requireThat(item && (action === 'cancel' ? item.from === req.userId :
        ['accept', 'decline'].includes(action) && item.to === req.userId), 404, 'Invitation not found.');
      item.status = { accept: 'accepted', decline: 'declined', cancel: 'cancelled' }[action];
      db.notifications.filter(notification => notification.subjectId === item.id).forEach(notification => { notification.read = true; });
      let partnership = null;
      if (action === 'accept') {
        partnership = { id: id(), members: [item.from, item.to], name: '', createdAt: now() };
        db.partnerships.push(partnership);
        notify(db, item.from, item.to, 'accepted', profile(userAt(db, item.to)).name + ' accepted your invitation.', partnership.id, item.id);
      }
      return { item, partnership };
    });
    live.users([item.from, item.to]);
    res.json({ workspaceId: partnership?.id ?? null });
  });

  app.patch('/api/workspaces/:id', authorize, csrf, async (req, res) => {
    const name = field(req.body?.name, 'Workspace name', 60);
    const item = await change(req, db => {
      const item = workspace(db, req.params.id, req.userId);
      item.name = name;
      return item;
    });
    live.users(item.members);
    res.json({ ok: true });
  });

  app.delete('/api/workspaces/:id', authorize, csrf, async (req, res) => {
    const { item, files } = await change(req, db => {
      const item = workspace(db, req.params.id, req.userId);
      const files = db.tasks.filter(task => task.workspaceId === item.id).flatMap(task => task.attachments);
      db.partnerships = db.partnerships.filter(entry => entry.id !== item.id);
      db.tasks = db.tasks.filter(entry => entry.workspaceId !== item.id);
      db.categories = db.categories.filter(entry => entry.workspaceId !== item.id);
      db.activities = db.activities.filter(entry => entry.workspaceId !== item.id);
      db.notifications = db.notifications.filter(entry => entry.workspaceId !== item.id);
      return { item, files };
    });
    live.remove(item.id, item.members);
    await media.discard(files);
    res.json({ ok: true });
  });

  app.post('/api/notifications/read', authorize, csrf, async (req, res) => {
    const key = req.body?.id;
    await change(req, db => {
      db.notifications.filter(item => item.userId === req.userId && (!key || item.id === key))
        .forEach(item => { item.read = true; });
    });
    live.users([req.userId]);
    res.json({ ok: true });
  });

  app.patch('/api/profile', authorize, csrf, media.avatar, async (req, res) => {
    let result;
    try {
      const name = field(req.body?.name, 'Display name', 60);
      const [avatar] = await media.validate(req.files ?? [], true);
      result = await change(req, db => {
        const user = userAt(db, req.userId);
        const old = user.avatar;
        user.name = name;
        if (avatar) user.avatar = avatar;
        const pending = db.invitations.filter(item => item.status === 'pending' && [item.from, item.to].includes(user.id));
        return { user: profile(user), old: avatar ? old : null,
          people: [...membersOf(db, user.id).flatMap(item => item.members), ...pending.flatMap(item => [item.from, item.to])] };
      });
    } catch (error) {
      await media.discard(req.files ?? []);
      throw error;
    }
    if (result.old) await media.discard([result.old]);
    live.users([req.userId, ...result.people]);
    res.json(result.user);
  });

  app.get('/media/avatar/:id', authorize, (req, res) => {
    const db = store.read();
    const target = userAt(db, req.params.id);
    requireThat(target?.avatar && (target.id === req.userId ||
      membersOf(db, req.userId).some(item => item.members.includes(target.id)) ||
      db.invitations.some(item => item.status === 'pending' && [item.from, item.to].includes(req.userId) &&
        [item.from, item.to].includes(target.id))), 404, 'Image not found.');
    media.send(res, target.avatar);
  });
}
