import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { createApp } from '../server.js';
import { checkImport, importFixture } from './import-check.js';
import { detectTools } from '../src/video-worker.js';

const executablePath = process.env.BROWSER_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(existsSync);
if (!executablePath) throw new Error('Set BROWSER_PATH to a Chrome, Edge or Chromium executable.');
const temp = await mkdtemp(join(tmpdir(), 'together-browser-'));
let app, browser;
let fixture;
try {
  app = await createApp({ data: join(temp, 'data'), uploads: join(temp, 'uploads'), production: false,
    imports:{processVideo:(...args) => importFixture(fixture)(...args)} });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch({ executablePath, headless: true });
  const one = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const two = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true });
  const errors = [];
  for (const page of [one, two]) {
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400 && new URL(response.url()).pathname.startsWith('/icons/')) errors.push(response.url());
    });
  }
  async function register(page, username) {
    await page.goto(origin + '/register');
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.locator('input[name=password]').fill('test password');
    await page.locator('input[name=confirm]').fill('test password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('heading', { name: 'Start a shared workspace' }).waitFor();
  }
  await register(one, 'Alex');
  await register(two, 'Morgan');
  await one.getByRole('button', { name: 'Find your partner' }).click();
  await one.getByRole('searchbox').fill('Morgan');
  await one.getByRole('button', { name: 'Search', exact: true }).click();
  await one.getByRole('button', { name: 'Invite', exact: true }).click();
  await two.getByRole('button', { name: 'Notifications, 1 unread' }).waitFor();
  await one.getByRole('button', { name: 'Close', exact: true }).click();
  await two.getByRole('button', { name: 'Find your partner' }).click();
  await two.getByRole('button', { name: 'Accept', exact: true }).click();
  await one.getByRole('heading', { name: 'At a glance' }).waitFor();
  await two.getByRole('heading', { name: 'At a glance' }).waitFor();

  for (const width of [320, 375, 390, 768, 1440]) {
    await one.setViewportSize({ width, height: width < 760 ? 812 : 960 });
    assert.ok(await one.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Overview overflows at ' + width);
    await one.getByRole('button', { name: 'Add task', exact: true }).click();
    const bounds = await one.getByRole('dialog').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, 'Task editor overflows at ' + width);
    await one.keyboard.press('Escape');
    await one.getByRole('dialog').waitFor({ state: 'hidden' });
    console.log('Verified overview and task editor at ' + width + 'px');
  }
  await one.setViewportSize({ width: 640, height: 360 });
  await one.getByRole('button', { name: 'Add task', exact: true }).click();
  await one.getByLabel('Title', { exact: true }).fill('Museum day');
  await one.getByRole('button', { name: 'New category' }).click();
  await one.getByLabel('Category name', { exact: true }).fill('Outings');
  await one.getByRole('button', { name: 'Add category', exact: true }).click();
  await one.locator('#task-category option:checked').filter({ hasText: 'Outings' }).waitFor({ state: 'attached' });
  await one.getByLabel('Schedule', { exact: true }).selectOption('milestone');
  await one.getByLabel('Milestone', { exact: true }).fill('بعد التخرج');
  const photo = await one.evaluate(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#94c9ff';
    context.fillRect(0, 75, canvas.width, 75);
    return canvas.toDataURL().split(',')[1];
  });
  await one.locator('#task-files').setInputFiles([
    { name: 'museum.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') },
    { name: 'tickets.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') }
  ]);
  await one.getByRole('button', { name: 'Create task' }).click();
  await one.getByRole('dialog').waitFor({ state: 'hidden' });
  console.log('Created task in landscape.');
  await two.getByRole('button', { name: 'Tasks', exact: true }).click();
  await two.getByRole('heading', { name: 'Museum day' }).waitFor();
  const photoCard = two.locator('.task-card.with-cover').filter({ hasText: 'Museum day' });
  await photoCard.scrollIntoViewIfNeeded();
  await two.waitForFunction(() => document.querySelector('.task-cover img')?.naturalWidth > 0);
  const cardBounds = await photoCard.boundingBox();
  const coverBounds = await photoCard.locator('.task-cover img').boundingBox();
  assert.ok(coverBounds.width >= cardBounds.width - 2 && coverBounds.height >= cardBounds.height - 2);
  await photoCard.getByRole('button', { name: 'View museum.png' }).click();
  await two.getByRole('dialog').getByRole('img', { name: 'museum.png' }).waitFor();
  await two.getByRole('button', { name: 'Close', exact: true }).click();
  await photoCard.getByRole('button', { name: 'View tickets.png' }).waitFor();
  const browse = two.getByLabel('Browse by category');
  await browse.selectOption({ label: 'Uncategorized' });
  await two.getByRole('heading', { name: 'Museum day' }).waitFor({ state: 'hidden' });
  await browse.selectOption({ label: 'Outings' });
  await two.getByRole('heading', { name: 'Museum day' }).waitFor();
  console.log('Partner received the task.');
  await two.getByRole('searchbox', { name: 'Search tasks' }).fill('بعد');
  await two.getByRole('heading', { name: 'Museum day' }).waitFor();
  await two.getByRole('button', { name: 'Like task, 0 likes' }).click();
  await two.getByRole('button', { name: 'Unlike task, 1 likes' }).waitFor();
  await two.getByLabel('Status for Museum day').selectOption('completed');
  await one.getByRole('button', { name: 'Tasks', exact: true }).click();
  await one.waitForFunction(() => document.querySelector('[data-task-status]')?.value === 'completed', null, { timeout: 10000 });
  await one.getByRole('button', { name: 'Unlike task, 1 likes' }).waitFor({ state: 'hidden' });
  await one.getByRole('button', { name: 'Like task, 1 likes' }).waitFor();
  await one.getByRole('button', { name: 'New category' }).click();
  await one.getByLabel('Category name', { exact: true }).fill('Home');
  await one.getByRole('button', { name: 'Create category' }).click();
  await one.getByRole('dialog').waitFor({ state: 'hidden' });
  await one.getByLabel('Browse by category').selectOption({ label: 'All categories' });
  await one.getByRole('button', { name: 'Edit Museum day' }).click();
  await one.getByLabel('Category', { exact: true }).selectOption({ label: 'Home' });
  await one.getByRole('button', { name: 'Save changes' }).click();
  await two.getByRole('heading', { name: 'Museum day' }).waitFor({ state: 'hidden' });
  await browse.selectOption({ label: 'Home' });
  await two.getByRole('heading', { name: 'Museum day' }).waitFor();
  for (const width of [320, 375, 390, 768, 1440]) {
    await one.setViewportSize({ width, height: width < 760 ? 812 : 960 });
    assert.ok(await one.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Task list overflows at ' + width);
  }
  // A 0.6-second VP8 clip with three frames of a square moving across a solid background.
  const video = Buffer.from(
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZ0G9FUmpZrIq17GDD0JATYCNVG9nZXRoZXIgdGVzdFdBjVRvZ2V0aGVyIHRlc3RE' +
    'iYhAgsAAAAAAABZUrmujrqHXgQFzxYEBg4EBhoVWX1ZQOCPjg4QL68IA4IawgSC6gRgfQ7Z1QVjngQCj5oEAAIAQBACdASogABgAPrFInkmnJCKhMAgA' +
    '4BYJYgCxHyYBSCnHhblm6tfkAAD+wxa3YtN7/bUPe8z7jZ7BvxDszdvhrdi5USUGs23o85TpUBgFbQInWTKOGLFCLCCQp7gpSgAAAKPmgQDIgFAEAJ0B' +
    'KiAAGAA+sVCjTCckoyIoCqjgFglsALszNDA3oACWkHWuyo+Fn5AA/t5Z2kIFprTWg46/yBHmnUjvp/JiuhD/XFuZhDe8ZcTdglOcv1CZ76G5bXfrVoniB' +
    'I3gAAAAo0CCgQGQgPAEAJ0BKiAAGAA+rUCeSaYjoyE39VgAwBWJbACdLwJ6aAxmsv6JE1D1hrC/eqLAAAD+5wba7pJ99Q2BUfq3Jkp7w2aXmp0y9uu3' +
    'znAZeQSwKLkBrGUSK9cEO/HRx3j/Q9d7+doLii6+L5/FaeMccCQRa1JyLGuvXOUs5oAAAA==',
    'base64'
  );
  await one.getByRole('button', { name: 'Add task', exact: true }).click();
  await one.getByLabel('Title', { exact: true }).fill('Garden video');
  await one.locator('#task-files').setInputFiles({
    name: 'garden.webm', mimeType: 'video/webm', buffer: video
  });
  await one.getByRole('button', { name: 'Create task' }).click();
  await one.getByRole('dialog').waitFor({ state: 'hidden' });
  const videoCard = one.locator('.task-card.with-cover').filter({ hasText: 'Garden video' });
  await videoCard.waitFor();
  const coverVideo = videoCard.locator('.task-cover video');
  await one.waitForFunction(() => document.querySelector('.task-cover video')?.readyState >= 2).catch(async error => {
    const state = await coverVideo.evaluate(element => ({
      readyState: element.readyState, networkState: element.networkState, seeking: element.seeking,
      position: element.currentTime, duration: element.duration, error: element.error?.message
    }));
    throw new Error('Video cover did not load a frame: ' + JSON.stringify(state), { cause: error });
  });
  assert.equal(await coverVideo.evaluate(element => element.paused), true);
  await videoCard.getByRole('button', { name: 'Play garden.webm' }).click();
  const player = one.locator('#dialog video[controls]');
  await player.waitFor();
  await one.waitForFunction(() => document.querySelector('dialog video[controls]')?.readyState >= 2);
  await one.getByRole('button', { name: 'Close', exact: true }).click();
  await one.waitForFunction(() => document.querySelector('#dialog video[controls]')?.paused);
  fixture = video;
  if (!(await detectTools()).missing.length) await checkImport(one,two,origin);
  else console.log('Import conversion test skipped: install local video tools.');
  assert.deepEqual(errors, []);
  console.log('Verified photo and video covers, media viewers, and two-account category, task, like and status synchronization.');
} finally {
  await browser?.close();
  await app?.io.close();
  await rm(temp, { recursive: true, force: true });
}
