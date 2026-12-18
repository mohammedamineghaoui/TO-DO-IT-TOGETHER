import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/database.js';
import { promoteImports } from '../src/imports.js';
import { videoUrl, download } from '../src/import-network.js';
import { normalize } from '../src/video-worker.js';
import { createApp } from '../server.js';

test('Import destinations and source metadata', async () => {
  for (const source of ['invalid','file:///folder/video','http://example.com/a','https://127.0.0.1/a',
    'https://[::1]/a','https://user:pass@example.com/a','https://example.com:9000/a']) {
    assert.throws(() => videoUrl(source));
  }
  assert.equal(videoUrl('https://example.com/movie.mp4#play').href,'https://example.com/movie.mp4');
  const meta = normalize({title:'Untitled',caption:'Garden afternoon\n#garden',uploader:'Alex'},'https://example.com/v');
  assert.equal(meta.title,'Garden afternoon');
  assert.equal(meta.description,'Garden afternoon\n#garden');
  assert.equal(meta.published,'');
  await assert.rejects(download('https://localhost.localdomain/a', '', 100, AbortSignal.timeout(5000), () => {}));
});

test('Only the owner can publish the matching unexpired task draft', () => {
  const draft = {id:'job',taskId:'task',workspaceId:'workspace',owner:'user',expires:Date.now()+10000,
    stage:'Completed',attachment:{id:'video'}};
  const db = {imports:[draft]};
  const input = {importIds:['job']};
  const room = {id:'workspace'};
  assert.throws(() => promoteImports(db,input,{userId:'partner',params:{taskId:'task'}},room));
  assert.throws(() => promoteImports(db,input,{userId:'user',params:{}},room));
  assert.deepEqual(promoteImports(db,input,{userId:'user',params:{taskId:'task'}},room),[{id:'video'}]);
  assert.deepEqual(db.imports,[]);
});

test('Restart recovers interrupted work and cleans expired outputs', async () => {
  const root = await mkdtemp(join(tmpdir(),'together-recovery-'));
  const data = join(root,'data'), uploads = join(root,'uploads');
  let server;
  try {
    const store = await openDatabase(data);
    const job = {id:randomUUID(),owner:'user',workspaceId:'workspace',videoId:randomUUID(),posterId:randomUUID(),
      expires:Date.now()+60000,stage:'Queued'};
    const expired = {...job,id:randomUUID(),videoId:randomUUID(),posterId:randomUUID(),stage:'Completed',expires:0};
    await store.mutate(db => { db.partnerships.push({id:'workspace',members:['user','partner']}); db.imports.push(job,expired); });
    const work = join(uploads,'.import-temp',job.id);
    await mkdir(work,{recursive:true});
    await writeFile(join(work,'source'),'partial');
    for (const item of [job,expired]) for (const file of [item.videoId,item.posterId]) await writeFile(join(uploads,file),'partial');
    server = await createApp({data,uploads,production:false});
    const db = JSON.parse(await readFile(join(data,'db.json'),'utf8'));
    assert.equal(db.imports.length,1);
    assert.equal(db.imports[0].stage,'Failed');
    assert.deepEqual(await readdir(join(uploads,'.import-temp')),[]);
    assert.deepEqual(await readdir(uploads),['.import-temp']);
  } finally {
    await server?.io.close();
    await rm(root,{recursive:true,force:true});
  }
});
