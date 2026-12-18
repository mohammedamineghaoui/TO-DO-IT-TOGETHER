import { mkdir, unlink } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileTypeFromFile } from 'file-type';
import multer from 'multer';
import { id, requireThat } from './domain.js';

const formats = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime'
};

export async function createMedia(config) {
  const directory = resolve(config.uploads);
  await mkdir(directory, { recursive: true });
  const storage = multer.diskStorage({
    destination: directory,
    filename: (req, file, cb) => cb(null, id())
  });
  function parser(bytes, count) {
    return multer({ storage, limits: { fileSize: bytes, files: count, fields: 1, fieldSize: 32000, parts: count + 2 } })
      .array('files', count);
  }
  const avatar = parser(config.avatarBytes, 1);
  const attachments = parser(config.uploadBytes, 8);
  async function discard(files) {
    const names = files.flatMap(file => [file.id ?? file.filename, file.thumbnail].filter(Boolean));
    await Promise.all(names.map(name => unlink(resolve(directory, name)).catch(error => {
      if (error.code !== 'ENOENT') console.error('Upload cleanup failed', error.code);
    })));
  }
  async function validate(files, imagesOnly = false) {
    return Promise.all(files.map(async file => {
      const name = file.originalname.replace(/[\\/\u0000-\u001f\u007f]/g, '').slice(0, 255);
      const expected = formats[extname(name).toLowerCase()];
      const detected = await fileTypeFromFile(file.path).catch(() => null);
      requireThat(expected && detected?.mime === expected && (!imagesOnly || expected.startsWith('image/')),
        400, 'Choose a supported file with a matching extension and file type.');
      return { id: file.filename, name, mime: detected.mime, size: file.size };
    }));
  }
  function send(res, item) {
    res.type(item.mime);
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(item.id, { root: directory }, error => {
      if (error && !res.headersSent) res.status(error.status === 416 ? 416 : 404).end();
    });
  }
  return { avatar, attachments, discard, validate, send };
}
