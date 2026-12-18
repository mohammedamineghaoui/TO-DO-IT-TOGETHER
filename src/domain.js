import { randomUUID } from 'node:crypto';

export const id = randomUUID;
export const now = () => new Date().toISOString();
export const statuses = ['todo', 'progress', 'completed', 'postponed'];

export function requireThat(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function field(value, label, max, required = false) {
  requireThat(value === undefined || typeof value === 'string', 400, label + ' must be text.');
  const result = (value ?? '').trim();
  requireThat(result.length <= max && (!required || result.length), 400,
    label + (required && !result ? ' is required.' : ' must be at most ' + max + ' characters.'));
  return result;
}

export function workspace(db, key, userId) {
  const result = db.partnerships.find(item => item.id === key && item.members.includes(userId));
  requireThat(result, 404, 'Workspace not found.');
  return result;
}

export function profile(user) {
  return { id: user.id, username: user.username, name: user.name || user.username,
    avatar: user.avatar ? '/media/avatar/' + user.id + '?v=' + user.avatar.id : null };
}

export function notify(db, userId, actorId, type, label, workspaceId = null, subjectId = null) {
  const exists = db.notifications.some(item => item.userId === userId && item.actorId === actorId &&
    item.type === type && item.subjectId === subjectId && item.createdAt > new Date(Date.now() - 3600000).toISOString());
  if (exists) return;
  db.notifications.push({ id: id(), userId, actorId, type, label, workspaceId, subjectId, read: false, createdAt: now() });
}

export function activity(db, task, actorId, action) {
  db.activities.push({ id: id(), workspaceId: task.workspaceId, taskId: task.id, title: task.title,
    actorId, action, createdAt: now() });
}

export function taskInput(body) {
  const title = field(body.title, 'Title', 120, true);
  const description = field(body.description, 'Description', 4000);
  const status = body.status ?? 'todo';
  requireThat(statuses.includes(status), 400, 'Choose a valid status.');
  const input = body.schedule ?? {};
  const type = input.type ?? 'none';
  requireThat(['none', 'date', 'milestone'].includes(type), 400, 'Choose a valid schedule.');
  const schedule = { type, date: null, time: null, milestone: null };
  if (type === 'date') {
    const date = field(input.date, 'Date', 10, true);
    const time = field(input.time, 'Time', 5);
    const parsed = new Date(date);
    requireThat(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(+parsed) &&
      parsed.toISOString().slice(0, 10) === date, 400, 'Choose a valid date.');
    requireThat(!time || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), 400, 'Choose a valid time.');
    Object.assign(schedule, { date, time: time || null });
  }
  if (type === 'milestone') schedule.milestone = field(input.milestone, 'Milestone', 200, true);
  return { title, description, status, schedule };
}
