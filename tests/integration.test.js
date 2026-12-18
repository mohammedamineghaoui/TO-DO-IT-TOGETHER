import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { io as connect } from 'socket.io-client';
import { createApp } from '../server.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/fT8AAAAASUVORK5CYII=', 'base64');
const payload = { title: 'Travel together', description: 'Pack light', status: 'todo', videoLink:'https://example.com/video',
  schedule: { type: 'milestone', milestone: 'بعد التخرج' }, requestId: '4ddf06fe-6fd9-492c-b53f-1de765a18aa8' };

function event(socket, name) {
  return once(socket, name, { signal: AbortSignal.timeout(4000) });
}

function joinRoom(socket, key) {
  return socket.timeout(3000).emitWithAck('workspace:join', key);
}

test('Shared planning over HTTP and Socket.IO', { timeout: 40000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'together-test-'));
  const options = { data: join(temp, 'data'), uploads: join(temp, 'uploads') };
  const sockets = [];
  let running;
  let root;
  async function start() {
    running = await createApp({ ...options, production: false, secret: '', origin:'https://example-together.ngrok.app' });
    running.server.listen(0, '127.0.0.1');
    await once(running.server, 'listening');
    root = 'http://127.0.0.1:' + running.server.address().port;
  }
  async function stop() {
    for (const socket of sockets) socket.disconnect();
    if (running) await running.io.close();
    running = null;
  }
  t.after(async () => { await stop(); await rm(temp, { recursive: true, force: true }); });
  await start();

  function client() {
    const cookies = new Map();
    let csrf;
    const cookie = () => [...cookies].map(([name, value]) => name + '=' + value).join('; ');
    const request = async (path, method = 'GET', body, status = 200, extra = {}) => {
      const headers = { Cookie: cookie(), ...extra };
      if (method !== 'GET' && csrf && !('X-CSRF-Token' in headers)) headers['X-CSRF-Token'] = csrf;
      if (body && !(body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
      }
      const response = await fetch(root + path, { method, headers, body });
      for (const value of response.headers.getSetCookie()) {
        const [pair] = value.split(';');
        const index = pair.indexOf('=');
        cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }
      const type = response.headers.get('content-type') ?? '';
      const data = type.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, status, path + ' returned ' + JSON.stringify(data));
      if (data?.csrf) csrf = data.csrf;
      return data;
    };
    return {
      request,
      async register(username, status = 201) {
        await request('/api/session');
        return request('/api/register', 'POST', { username, password: 'a long password', confirm: 'a long password' }, status);
      },
      async socket(headers = {}) {
        const socket = connect(root, { extraHeaders: { Cookie: cookie(), ...headers }, transports: ['websocket'], forceNew: true });
        sockets.push(socket);
        await event(socket, 'connect');
        return socket;
      }
    };
  }

  const a = client();
  const b = client();
  const c = client();
  const anonymous = client();
  await t.test('Configured HTTPS tunnel accepts signed CSRF, login and authenticated WebSocket', async () => {
    const browser = client();
    const headers = {Origin:'https://example-together.ngrok.app','X-Forwarded-Proto':'https'};
    await browser.register('TunnelTest');
    await browser.request('/api/logout','POST',{},200,headers);
    await browser.request('/api/session','GET',undefined,200,headers);
    const creds = {username:'TunnelTest',password:'a long password'};
    await browser.request('/api/login','POST',creds,403,{...headers,Origin:'https://other.ngrok.app'});
    await browser.request('/api/login','POST',creds,200,headers);
    await browser.socket(headers);
  });
  let w1, w2, category, task, aSocket, bSocket, cSocket, mediaPath;

  await t.test('Registration, case-insensitive login, bad credentials and CSRF', async () => {
    await a.register('Amine');
    await b.register('Sarah');
    await c.register('Maya');
    await anonymous.register('amine', 409);
    await anonymous.request('/api/login', 'POST', { username: 'AMINE', password: 'incorrect' }, 401);
    await a.request('/api/logout', 'POST', {}, 403, { 'X-CSRF-Token': '' });
    await a.request('/api/logout', 'POST', {});
    await a.request('/api/session');
    const session = await a.request('/api/login', 'POST', { username: 'AMINE', password: 'a long password' });
    assert.equal(session.user.username, 'Amine');
    assert.equal('passwordHash' in session.user, false);
  });

  await t.test('Authenticated invitations, duplicate prevention and independent partnerships', async () => {
    aSocket = await a.socket();
    bSocket = await b.socket();
    cSocket = await c.socket();
    await a.request('/api/invitations', 'POST', { username: 'Amine' }, 400);
    const activity = event(bSocket, 'account:changed');
    const invited = await a.request('/api/invitations', 'POST', { username: 'Sarah' }, 201);
    await activity;
    await b.request('/api/invitations', 'POST', { username: 'Amine' }, 409);
    await c.request('/api/invitations/' + invited.id + '/accept', 'POST', undefined, 404);
    w1 = (await b.request('/api/invitations/' + invited.id + '/accept', 'POST')).workspaceId;
    const second = await a.request('/api/invitations', 'POST', { username: 'Maya' }, 201);
    w2 = (await c.request('/api/invitations/' + second.id + '/accept', 'POST')).workspaceId;
    assert.notEqual(w1, w2);
    assert.equal((await a.request('/api/account')).partnerships.length, 2);
    assert.deepEqual(await joinRoom(aSocket, w1), { ok: true });
    assert.deepEqual(await joinRoom(bSocket, w1), { ok: true });
    assert.deepEqual(await joinRoom(cSocket, w1), { ok: false });
    assert.deepEqual(await joinRoom(cSocket, w2), { ok: true });
    await c.request('/api/workspaces/' + w1, 'GET', undefined, 404);
    const guest = connect(root, { transports: ['websocket'], reconnection: false });
    sockets.push(guest);
    const [error] = await event(guest, 'connect_error');
    assert.match(error.message, /Authentication/);
  });

  await t.test('Categories are shared in their workspace and unavailable to other partners', async () => {
    const update = event(bSocket, 'workspace:changed');
    const path = '/api/workspaces/' + w1 + '/categories';
    category = await a.request(path, 'POST', { name: 'Travel' }, 201);
    assert.deepEqual(await update, [w1]);
    assert.equal((await b.request(path, 'POST', { name: ' travel ' })).id, category.id);
    assert.deepEqual((await b.request('/api/workspaces/' + w1)).categories, [category]);
    await c.request(path, 'POST', { name: 'Work' }, 404);
    assert.deepEqual((await c.request('/api/workspaces/' + w2)).categories, []);
    await a.request('/api/workspaces/' + w2 + '/tasks', 'POST', { ...payload, categoryId: category.id }, 400);
  });

  await t.test('Task changes, idempotent creation, room isolation and conflicting edits', async () => {
    const updates = [];
    cSocket.on('workspace:changed', key => updates.push(key));
    const created = event(bSocket, 'workspace:changed');
    task = await a.request('/api/workspaces/' + w1 + '/tasks', 'POST', { ...payload, categoryId: category.id }, 201);
    assert.deepEqual(await created, [w1]);
    const duplicate = await a.request('/api/workspaces/' + w1 + '/tasks', 'POST', payload);
    assert.equal(duplicate.id, task.id);
    assert.equal((await b.request('/api/workspaces/' + w1)).tasks.length, 1);
    assert.equal((await c.request('/api/workspaces/' + w2)).tasks.length, 0);
    const path = '/api/workspaces/' + w1 + '/tasks/' + task.id;
    await c.request(path, 'PUT', { ...payload, version: 1 }, 404);
    const edited = event(aSocket, 'workspace:changed');
    const results = await Promise.allSettled([
      a.request(path, 'PUT', { ...payload, title: 'Summer plans', version: 1 }),
      b.request(path, 'PUT', { ...payload, title: 'Weekend plans', version: 1 })
    ]);
    await edited;
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(results.find(result => result.status === 'rejected').reason.message, /returned/);
    task = (await a.request('/api/workspaces/' + w1)).tasks[0];
    assert.equal(task.version, 2);
    assert.equal(task.categoryId, category.id);
    assert.equal(task.schedule.milestone, payload.schedule.milestone);
    assert.deepEqual(updates, []);
  });

  await t.test('Watchers count distinct workspace members opening a saved link', async () => {
    const path = '/api/workspaces/' + w1 + '/tasks/' + task.id + '/watch';
    const body = {link:payload.videoLink};
    await c.request(path,'PUT',body,404);
    await a.request(path,'PUT',{link:'https://example.com/other'},400);
    const update = event(bSocket,'workspace:changed');
    await a.request(path,'PUT',body);
    await update;
    await a.request(path,'PUT',body);
    await b.request(path,'PUT',body);
    const record = (await b.request('/api/workspaces/'+w1)).tasks[0];
    assert.equal(record.watchers[body.link].length,2);
    assert.equal(record.version,task.version);
  });

  await t.test('Likes, unlikes and completion update both clients without changing creator', async () => {
    const path = '/api/workspaces/' + w1 + '/tasks/' + task.id;
    let update = event(bSocket, 'workspace:changed');
    const liked = await a.request(path + '/like', 'PUT', { liked: true });
    await update;
    assert.deepEqual(liked.likedBy, [task.createdBy]);
    assert.equal(liked.updatedBy, task.updatedBy);
    assert.equal(liked.version, task.version);
    update = event(bSocket, 'workspace:changed');
    assert.deepEqual((await a.request(path + '/like', 'PUT', { liked: false })).likedBy, []);
    await update;
    update = event(aSocket, 'workspace:changed');
    task = await b.request(path + '/status', 'PATCH', { status: 'completed', version: task.version });
    await update;
    assert.ok(task.completedAt);
    assert.ok((await a.request('/api/account')).notifications.some(item => item.type === 'completed' && !item.read));
    await a.request('/api/notifications/read', 'POST', {});
    assert.ok((await a.request('/api/account')).notifications.every(item => item.read));
  });

  await t.test('Valid media is private and mismatched file types are discarded', async () => {
    const path = '/api/workspaces/' + w1 + '/tasks/' + task.id;
    const body = file => {
      const data = new FormData();
      data.set('payload', JSON.stringify({ ...payload, status: 'completed', version: task.version }));
      data.set('files', file, 'photo.png');
      return data;
    };
    await a.request(path, 'PUT', body(new Blob(['not a PNG'], { type: 'image/png' })), 400);
    assert.deepEqual(await readdir(options.uploads), []);
    task = await a.request(path, 'PUT', body(new Blob([png], { type: 'image/png' })));
    mediaPath = '/media/task/' + w1 + '/' + task.id + '/' + task.attachments[0].id;
    assert.deepEqual(await b.request(mediaPath), png);
    await c.request(mediaPath, 'GET', undefined, 404);
    await anonymous.request(mediaPath, 'GET', undefined, 401);
  });

  await t.test('Socket reconnect, persisted sessions, persisted tasks and cleanup after deletion', async () => {
    const lost = event(bSocket, 'disconnect');
    bSocket.io.engine.close();
    await lost;
    const reconnected = event(bSocket, 'connect');
    await reconnected;
    assert.deepEqual(await joinRoom(bSocket, w1), { ok: true });
    assert.equal((await b.request('/api/workspaces/' + w1)).tasks[0].id, task.id);
    await stop();
    await start();
    const persisted = await b.request('/api/session');
    assert.equal(persisted.user.username, 'Sarah');
    const room = await a.request('/api/workspaces/' + w1);
    assert.deepEqual(room.categories, [category]);
    assert.equal(room.tasks[0].version, task.version);
    assert.ok(room.activities.length >= 3);
    assert.deepEqual(await b.request(mediaPath), png);
    await b.request('/api/workspaces/' + w1 + '/tasks/' + task.id, 'DELETE', { version: task.version });
    assert.deepEqual((await a.request('/api/workspaces/' + w1)).tasks, []);
    assert.deepEqual(await readdir(options.uploads), []);
    await b.request(mediaPath, 'GET', undefined, 404);
    await a.request('/api/workspaces/' + w1, 'DELETE');
    await b.request('/api/workspaces/' + w1, 'GET', undefined, 404);
    assert.equal((await a.request('/api/account')).partnerships[0].id, w2);
  });
});
