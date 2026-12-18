import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { openDatabase } from './src/database.js';
import { createSecurity } from './src/security.js';
import { createMedia } from './src/media.js';
import { mountAccounts } from './src/accounts.js';
import { mountTasks } from './src/tasks.js';
import { realtime } from './src/realtime.js';
import { mountImports } from './src/imports.js';

const root = fileURLToPath(new URL('.', import.meta.url));

async function localSecret(data) {
  await mkdir(data, { recursive: true });
  const filename = resolve(data, '.session-secret');
  try {
    await writeFile(filename, randomBytes(48).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFile(filename, 'utf8');
}

export async function createApp(options = {}) {
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const origin = options.origin ?? process.env.APP_ORIGIN;
  const secret = options.secret ?? process.env.SESSION_SECRET;
  if (production && (!secret || secret.length < 32 || !origin?.startsWith('https://'))) {
    throw new Error('Production requires SESSION_SECRET (32+ characters) and an HTTPS APP_ORIGIN.');
  }
  const data = options.data ?? (process.env.DATA_DIR || resolve(root, 'data'));
  const config = { production, origin, secret: secret || await localSecret(data),
    uploads: options.uploads ?? (process.env.UPLOAD_DIR || resolve(root, 'uploads')),
    uploadBytes: Number(process.env.MAX_UPLOAD_MB || 40) * 1024 ** 2,
    avatarBytes: Number(process.env.MAX_AVATAR_MB || 5) * 1024 ** 2
  };
  if (![config.uploadBytes, config.avatarBytes].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Upload limits must represent a positive number of bytes.');
  }

  const store = await openDatabase(data);
  const security = await createSecurity(store, config);
  const media = await createMedia(config);
  const app = express();
  const server = createServer(app);
  const live = realtime(server, store, security);
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 'loopback');
  app.use(helmet({
    strictTransportSecurity: production ? undefined : false,
    contentSecurityPolicy: { directives: {
      'upgrade-insecure-requests': production ? [] : null,
      'media-src': ["'self'", 'blob:'],
      'img-src': ["'self'", 'blob:', 'data:'],
      'style-src': ["'self'"]
    }}
  }));
  app.use(security.cookies, express.json({ limit: '32kb' }));
  app.use(['/api', '/media'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  security.mount(app, live.disconnect);
  mountAccounts(app, store, security, media, live);
  const importStage = await mountImports(app, store, security, media, live, config.uploads, options.imports);
  mountTasks(app, store, security, media, live, importStage);

  const pages = resolve(root, 'public');
  app.use('/icons', express.static(resolve(root, 'node_modules/lucide/icons')));
  app.use(express.static(pages));
  app.get(['/login', '/register'], (req, res) => res.sendFile(resolve(pages, 'index.html')));
  app.use((req, res) => res.status(404).json({ error: 'Page not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.name === 'MulterError') {
      return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ?
        'A file exceeds the upload size limit.' : 'Too many files or invalid upload fields.' });
    }
    const status = error.status ?? 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. Try again.' : error.message });
  });
  return { app, server, io: live.io };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { server } = await createApp();
  const port = Number(process.env.PORT || 3100);
  server.listen(port, () => console.log('Together is running on http://127.0.0.1:' + port));
}
