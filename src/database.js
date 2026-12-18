import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';

export async function openDatabase(directory) {
  await mkdir(directory, { recursive: true });
  const db = new Low(new JSONFile(resolve(directory, 'db.json')), {
    users: [], partnerships: [], invitations: [], tasks: [],
    notifications: [], activities: [], sessions: [], categories: []
  });
  await db.read();
  db.data.categories ??= [];
  db.data.imports ??= [];
  await db.write();

  let committed = db.data;
  let queue = Promise.resolve();
  return {
    read: () => committed,
    mutate(operation) {
      const next = queue.then(async () => {
        const draft = structuredClone(committed);
        const result = operation(draft);
        db.data = draft;
        try {
          await db.write();
          committed = draft;
        } finally {
          db.data = committed;
        }
        return result;
      });
      queue = next.catch(() => {});
      return next;
    }
  };
}
