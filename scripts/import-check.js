import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { processVideo } from '../src/video-worker.js';

// Only the external platform and network transfer are substituted. The server probes, converts,
// generates a JPEG, persists the draft, and streams the published MP4 through its normal routes.
export function importFixture(buffer) {
  return (job, paths, config, signal, update) => processVideo(job, paths, config, signal, update,
    async (url, destination, limit, signal, progress) => {
      if (url.includes('fail.mp4')) throw new Error('The source declined the download.');
      if (url.includes('cancel.mp4')) await delay(30000, undefined, {signal});
      if (url.includes('background.mp4')) await delay(3500, undefined, {signal});
      assert.ok(buffer.length < limit);
      await writeFile(destination,buffer);
      progress({bytes:buffer.length,total:buffer.length,speed:buffer.length});
    },
    async url => ({url:url.href, title:'Shared video', description:'A <b>caption</b> #garden',
      uploader:'Test creator', extractor_key:'Fixture', id:'garden-1', upload_date:'20261217'}));
}

export async function checkImport(one,two,origin) {
  await two.evaluate(() => {
    window.importEvents = 0;
    window.addEventListener('import-progress',() => window.importEvents++);
  });
  await one.getByRole('button',{name:'Add task',exact:true}).click();
  const form = one.locator('#task-form');
  await form.getByLabel('Title',{exact:true}).fill('My own title');
  await form.locator('summary').click();
  const input = form.getByLabel('Video URL');
  const modal = one.locator('.import-modal');
  await input.fill('https://example.com/cancel.mp4');
  assert.equal(await modal.isVisible(),false);
  await form.getByRole('button',{name:'Download Video'}).click();
  await modal.getByRole('button',{name:'Cancel'}).click();
  await input.fill('https://example.com/fail.mp4');
  await form.getByRole('button',{name:'Download Video'}).click();
  await modal.getByRole('button',{name:'Retry'}).waitFor();
  await modal.getByRole('button',{name:'Back to task'}).click();
  await input.fill('https://example.com/garden.mp4');
  await form.getByRole('button',{name:'Download Video'}).click();
  await form.locator('.import-preview video').waitFor();
  await modal.waitFor({state:'hidden'});
  assert.equal(await form.getByLabel('Title',{exact:true}).inputValue(),'My own title');
  assert.equal(await form.locator('textarea[name=description]').inputValue(),'A <b>caption</b> #garden');
  const src = await form.locator('.import-preview video').getAttribute('src');
  assert.equal((await two.request.get(origin+src)).status(),404);
  await form.getByRole('button',{name:'Use imported title'}).click();
  assert.equal(await form.getByLabel('Title',{exact:true}).inputValue(),'Shared video');
  await form.getByRole('button',{name:'Create task'}).click();
  await form.waitFor({state:'hidden'});
  await two.getByLabel('Browse by category').selectOption('all');
  await two.getByRole('searchbox',{name:'Search tasks'}).fill('');
  const card = two.locator('.task-card').filter({has:two.getByRole('heading',{name:'Shared video'})});
  await card.waitFor();
  const published = await card.locator('video source').getAttribute('src');
  assert.equal((await two.request.get(origin+published,{headers:{Range:'bytes=0-31'}})).status(),206);
  await card.locator('video').evaluate(async video => { video.muted = true; await video.play(); });
  assert.equal(await two.evaluate(() => window.importEvents),0);
  await one.getByRole('button',{name:'Add task',exact:true}).click();
  await form.getByLabel('Title',{exact:true}).fill('Finish in background');
  await form.locator('summary').click();
  await input.fill('https://example.com/background.mp4');
  await form.getByRole('button',{name:'Download Video'}).click();
  await modal.getByRole('button',{name:'Continue editing'}).click();
  await form.getByRole('button',{name:'Create task'}).click();
  const shared = two.locator('.task-card').filter({hasText:'Finish in background'});
  await shared.locator('[data-import-stage]').waitFor();
  await shared.locator('video[controls]').waitFor();
  assert.equal((await one.request.get(origin+src)).status(),404);
  console.log('Verified private import, cancel, failure, metadata editing, conversion, publication, live sync and Range playback.');
}
