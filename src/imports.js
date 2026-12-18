import { mkdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { id, requireThat, workspace } from './domain.js';
import { limited } from './security.js';
import { detectTools, processVideo } from './video-worker.js';
import { videoUrl } from './import-network.js';

const lifetime = 24 * 3600000;
function positive(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + ' must be a positive integer.');
  return value;
}

export function promoteImports(db, input, req, room, targetId) {
  const ids = input.importIds ?? [];
  requireThat(Array.isArray(ids) && ids.length <= 8 && new Set(ids).size === ids.length, 400, 'Invalid draft selection.');
  const files = ids.flatMap(key => {
    const job = db.imports.find(item => item.id === key && item.owner === req.userId && item.workspaceId === room.id &&
      item.taskId === (req.params.taskId || null) && !item.publishedTask && ['Queued','Completed'].includes(item.stage) && item.expires > Date.now());
    requireThat(job, 409, 'Video draft expired or is unavailable. Import it again.');
    if (job.stage === 'Queued') {
      requireThat(targetId,409,'Save this task before sharing its import.');
      job.publishedTask = targetId;
      return [];
    }
    return [job.attachment];
  });
  db.imports = db.imports.filter(item => item.publishedTask || !ids.includes(item.id));
  return files;
}

export async function mountImports(app, store, security, media, live, uploads, overrides = {}) {
  const config = { ...await detectTools(), maxBytes: positive('IMPORT_MAX_MB',100) * 1024 ** 2,
    seconds: positive('IMPORT_MAX_SECONDS',600), resolution: positive('IMPORT_RESOLUTION',720) };
  const concurrency = positive('IMPORT_CONCURRENCY',2);
  const base = '/api/workspaces/:id/imports';
  const { authorize, csrf, assertSession } = security;
  const active = new Map();
  const directory = resolve(uploads);
  const temp = join(directory,'.import-temp');
  const processing = overrides.processVideo || processVideo;
  const status = job => ({ id: job.id, url: job.url, stage: job.stage, error: job.error, attachment: job.attachment,
    ...active.get(job.id)?.progress });
  const event = job => {
    live.io.to('user:' + job.owner).emit('video:import:progress', status(job));
    const target = job.publishedTask || store.read().imports.find(j => j.id === job.id)?.publishedTask;
    if (target) {
      live.io.to('workspace:' + job.workspaceId).emit('video:shared-progress', {id:job.id,stage:status(job).stage});
      if (['Completed','Failed','Cancelled'].includes(job.stage)) live.workspace(job.workspaceId);
    }
  };
  const paths = job => ({ dir: join(temp,job.id), video: join(directory,job.videoId), poster: join(directory,job.posterId) });
  async function clean(job) {
    await media.discard([{ id: job.videoId }, { id: job.posterId }]);
    await rm(paths(job).dir, { recursive: true, force: true });
  }
  function owned(db, req) {
    workspace(db,req.params.id,req.userId);
    const job = db.imports.find(j => j.id === req.params.job && j.owner === req.userId && j.workspaceId === req.params.id);
    requireThat(job,404,'Draft not found.');
    return job;
  }
  async function collect() {
    const stale = j => j.expires <= Date.now() || !store.read().partnerships.some(w => w.id === j.workspaceId);
    if (!store.read().imports.some(j => stale(j))) return;
    const removed = await store.mutate(db => {
      const items = db.imports.filter(stale);
      db.imports = db.imports.filter(j => !items.includes(j));
      return items;
    });
    for (const job of removed) {
      const running = active.get(job.id);
      if (running) { running.controller.abort(); await running.done; }
      await clean(job);
    }
  }
  for (const job of store.read().imports.filter(j => !['Completed','Failed','Cancelled'].includes(j.stage))) {
    await clean(job);
    await store.mutate(db => Object.assign(db.imports.find(j => j.id === job.id),
      { stage:'Failed', error:'Import interrupted by a server restart. Please retry.' }));
  }
  await collect();
  const timer = setInterval(() => collect().catch(console.error),60000);
  timer.unref();
  live.io.httpServer.once('close', () => { clearInterval(timer); for (const item of active.values()) item.controller.abort(); });

  async function execute(job, running) {
    const path = paths(job);
    const deadline = setTimeout(() => running.controller.abort(new Error('Import timed out.')), 15 * 60000);
    const signal = running.controller.signal;
    try {
      await mkdir(path.dir, {recursive:true});
      const data = await processing(job,path,config,signal,(stage, stats = {}) => {
        running.progress = { stage, ...stats };
        event(job);
      });
      await rm(path.dir,{recursive:true,force:true});
      signal.throwIfAborted();
      const saved = await store.mutate(db => {
        const item = db.imports.find(j => j.id === job.id);
        signal.throwIfAborted();
        requireThat(item && item.stage !== 'Cancelled',409,'Import cancelled.');
        workspace(db,item.workspaceId,item.owner);
        item.stage = 'Completed';
        item.attachment = { id: job.videoId, thumbnail: job.posterId, mime:'video/mp4', sourceType:'external_url',
          name:(data.metadata.title || 'Imported video').slice(0,110) + '.mp4', importedBy:job.owner, createdAt:new Date().toISOString(), ...data };
        if (item.publishedTask) {
          const task = db.tasks.find(t => t.id === item.publishedTask && t.workspaceId === item.workspaceId);
          requireThat(task,404,'Task was deleted.');
          task.attachments.push(item.attachment);
          task.version++;
          task.updatedBy = item.owner;
          task.updatedAt = new Date().toISOString();
          db.imports = db.imports.filter(j => j !== item);
        }
        return item;
      });
      running.progress = {};
      event(saved);
    } catch (error) {
      await clean(job);
      const failed = await store.mutate(db => {
        const item = db.imports.find(j => j.id === job.id);
        if (!item) return;
        if (item.stage !== 'Cancelled') Object.assign(item, {stage:'Failed', error:signal.aborted ?
          'Import stopped or timed out.' : error.code === 'ENOSPC' ? 'The server disk is full.' :
          error.code === 'VIDEO_TOOL_FAILED' ? (running.progress.stage === 'Extracting video information' ?
            'The platform did not provide a downloadable video. Keep the link or upload an authorized copy.' :
            'The server could not process this video. Try a compatible local MP4.') :
          error.code ? 'Could not read the source or process the video.' : error.message.slice(0,250)});
        return item;
      });
      if (failed) { running.progress = {}; event(failed); }
    } finally {
      clearTimeout(deadline);
      await rm(path.dir,{recursive:true,force:true});
      active.delete(job.id);
      pump();
    }
  }
  function pump() {
    for (const job of store.read().imports) {
      if (active.size >= concurrency) break;
      if (job.stage !== 'Queued' || active.has(job.id)) continue;
      const running = {controller:new AbortController(),progress:{stage:'Connecting to the platform'}};
      active.set(job.id,running);
      event(job);
      running.done = execute(job,running).catch(console.error);
    }
  }
  app.get(base + '/tools',authorize,(req,res) => {
    workspace(store.read(),req.params.id,req.userId);
    res.json({missing:config.missing});
  });
  app.post(base,authorize,csrf,limited(30),async (req,res) => {
    const url = videoUrl(req.body?.url).href;
    const job = await store.mutate(db => {
      assertSession(db,req);
      workspace(db,req.params.id,req.userId);
      requireThat(!config.missing.length || overrides.processVideo,503,'Install ' + config.missing.join(', ') + ' on the server and restart Together.');
      const taskId = req.body.taskId ?? null;
      requireThat(!taskId || db.tasks.some(t => t.id === taskId && t.workspaceId === req.params.id),404,'Task not found.');
      const drafts = db.imports.filter(j => j.owner === req.userId && !['Cancelled','Failed'].includes(j.stage));
      const duplicate = drafts.find(j => !j.publishedTask && j.workspaceId === req.params.id && j.taskId === taskId && j.url === url);
      if (duplicate) return duplicate;
      requireThat(drafts.length < 16 && db.imports.filter(j => j.stage === 'Queued').length < 64,429,'Too many active drafts.');
      const item = {id:id(),owner:req.userId,workspaceId:req.params.id,taskId,url,stage:'Queued',expires:Date.now()+lifetime,
        videoId:id(),posterId:id()};
      db.imports.push(item);
      return item;
    });
    res.status(202).json(status(job));
    pump();
  });
  app.get(base + '/:job',authorize,(req,res) => res.json(status(owned(store.read(),req))));
  app.get(base + '/:job/media/:kind',authorize,(req,res) => {
    const job = owned(store.read(),req);
    requireThat(job.stage === 'Completed' && ['video','poster'].includes(req.params.kind),404,'Media not found.');
    media.send(res,req.params.kind === 'video' ? job.attachment : {id:job.posterId,mime:'image/jpeg'});
  });
  app.delete(base + '/:job',authorize,csrf,async (req,res) => {
    const job = await store.mutate(db => {
      assertSession(db,req);
      const job = owned(db,req);
      job.stage = 'Cancelled';
      delete job.attachment;
      return job;
    });
    const running = active.get(job.id);
    if (running) { running.progress = {}; running.controller.abort(); await running.done; }
    await clean(job);
    event(job);
    res.json({ok:true});
  });
  return job => status(job).stage;
}
