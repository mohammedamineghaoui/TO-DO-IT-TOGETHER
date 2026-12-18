import { api } from './api.js';
import { $, esc, icon } from './ui.js';

const platforms = [
  ['youtube.com','YouTube','youtube'],['youtu.be','YouTube','youtube'],['instagram.com','Instagram','instagram'],
  ['tiktok.com','TikTok','music-2'],['vimeo.com','Vimeo','video'],['facebook.com','Facebook','video'],
  ['fb.watch','Facebook','video'],['x.com','X','video'],['twitter.com','X','video'],['reddit.com','Reddit','video']
];
function platform(raw) {
  try {
    const host = new URL(raw).hostname;
    return platforms.find(([domain]) => host === domain || host.endsWith('.'+domain))?.slice(1) || [host,'link'];
  } catch { return ['Video link','link']; }
}

export const importSection = '<details class="import-section"><summary>Import Video from Link</summary>' +
  '<label>Video URL<input type="text" inputmode="url" autocomplete="off" placeholder="https://…" data-video-url></label>' +
  '<small data-platform></small><p class="muted">Import a video you have permission to download and share.</p>' +
  '<p data-tool-warning class="form-error" hidden></p><button type="button" class="button secondary" data-keep hidden>Keep source link</button>' +
  '<div class="form-actions"><button type="button" class="button secondary" data-paste hidden>Paste</button>' +
  '<button type="button" class="button primary" data-download>Download Video</button></div></details><div data-import-previews></div>';

export function bindImports(form, workspaceId, userId, taskId, countOther) {
  const base = '/api/workspaces/' + workspaceId + '/imports';
  const key = ['video-drafts',userId,workspaceId,taskId || 'new'].join('/');
  const drafts = new Map();
  const remembered = new Set();
  try { for (const id of JSON.parse(sessionStorage.getItem(key) || '[]')) remembered.add(id); } catch {}
  const input = $('[data-video-url]', form);
  const download = $('[data-download]', form);
  const preview = $('[data-import-previews]', form);
  const modal = document.createElement('dialog');
  modal.className = 'import-modal';
  modal.setAttribute('aria-label','Video import');
  modal.innerHTML = '<h2>Import video</h2><div class="import-ring" aria-hidden="true"></div><p data-stage role="status"></p>' +
    '<progress max="100" aria-label="Download progress"></progress><small data-stats></small><p class="form-error" role="alert"></p>' +
    '<div class="form-actions"><button class="button secondary" data-link hidden>Keep source link</button><button class="button primary" data-retry hidden>Retry</button>' +
    '<button class="button secondary" data-background hidden>Continue editing</button><button class="button secondary" data-dismiss>Cancel</button></div>';
  document.body.append(modal);
  let active = null, disposed = false, pending = false, generation = 0, polling = false;
  const persist = () => { try { sessionStorage.setItem(key,JSON.stringify([...remembered])); } catch {} };
  const textKey = key + '/fields';
  const editable = ['title','description','status','schedule','date','time','milestone','categoryId'];
  function rememberFields() {
    if (!remembered.size) return;
    try { sessionStorage.setItem(textKey, JSON.stringify(Object.fromEntries(editable.map(k => [k,form.elements[k].value])))); } catch {}
  }
  if (remembered.size) {
    try {
      const fields = JSON.parse(sessionStorage.getItem(textKey));
      for (const k of editable) if (typeof fields?.[k] === 'string') form.elements[k].value = fields[k];
    } catch {}
  }
  form.addEventListener('input',rememberFields);
  const forget = id => { remembered.delete(id); drafts.delete(id); persist(); };
  const discard = id => api(base+'/'+id,{method:'DELETE'}).catch(() => {});
  function detect() {
    const [label,symbol] = platform(input.value.trim());
    $('[data-platform]',form).innerHTML = icon(symbol) + ' ' + esc(label);
  }
  input.oninput = detect;
  input.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  detect();
  const paste = $('[data-paste]',form);
  if (navigator.clipboard?.readText) {
    paste.hidden = false;
    paste.onclick = async () => {
      try { input.value = await navigator.clipboard.readText(); detect(); }
      catch { input.focus(); }
    };
  }
  function render() {
    preview.innerHTML = [...drafts.values()].map(job => {
      const file = job.attachment, meta = file.metadata, src = base+'/'+job.id+'/media/';
      return '<div class="import-preview"><video controls playsinline preload="metadata" poster="'+src+'poster" src="'+src+'video"></video>' +
        '<small>Imported from <a target="_blank" rel="noopener noreferrer" href="'+esc(meta.originalUrl)+'">'+esc(meta.platform)+'</a>' +
        (meta.creator ? ' · '+esc(meta.creator) : '') + '</small><div class="form-actions">' +
        ['title','description'].filter(k => meta[k] && form.elements[k].value !== meta[k].slice(0,form.elements[k].maxLength))
          .map(k => '<button type="button" class="button secondary" data-replace="'+k+'" data-job="'+job.id+'">Use imported '+k+'</button>').join('') +
        '<button type="button" class="button secondary" data-drop="'+job.id+'">Remove video</button></div></div>';
    }).join('');
  }
  preview.onclick = async event => {
    const { drop, replace, job } = event.target.closest('button')?.dataset || {};
    if (drop) { forget(drop); render(); await discard(drop); }
    if (replace && drafts.has(job)) {
      const field = form.elements[replace];
      field.value = drafts.get(job).attachment.metadata[replace].slice(0,field.maxLength);
      render();
    }
  };
  function stage(label, error = '') {
    $('[data-background]',modal).hidden = !active || Boolean(error);
    modal.classList.remove('finishing');
    $('[data-stage]',modal).textContent = label;
    $('.form-error',modal).textContent = error;
    $('progress',modal).removeAttribute('value');
    $('[data-stats]',modal).textContent = '';
    $('[data-retry]',modal).hidden = !error;
    $('[data-link]',modal).hidden = !error;
    $('[data-dismiss]',modal).textContent = error ? 'Back to task' : 'Cancel';
    modal.classList.toggle('finished', Boolean(error));
  }
  function show(job) {
    if (disposed || job.id !== active) return;
    if (job.stage === 'Completed') {
      drafts.set(job.id,job);
      for (const k of ['title','description']) {
        const field = form.elements[k];
        if (!field.value.trim()) field.value = job.attachment.metadata[k].slice(0,field.maxLength);
      }
      render();
      rememberFields();
      active = null;
      stage('Import completed');
      modal.classList.add('finished');
      modal.classList.add('finishing');
      const mark = generation;
      setTimeout(() => { if (!disposed && !active && mark === generation && modal.open) modal.close(); },180);
    } else if (['Failed','Cancelled'].includes(job.stage)) {
      forget(job.id);
      active = null;
      stage(job.stage,job.error || 'Import cancelled.');
    } else {
      stage(job.stage);
      if (job.total) $('progress',modal).value = 100 * job.bytes / job.total;
      if (job.bytes) $('[data-stats]',modal).textContent = [
        job.total ? Math.floor(100*job.bytes/job.total)+'%' : '',
        (job.bytes/1048576).toFixed(1)+' MB', job.speed ? Math.round(job.speed/1024)+' KB/s' : '',
        job.total && job.speed ? Math.ceil((job.total-job.bytes)/job.speed)+'s remaining' : ''
      ].filter(Boolean).join(' · ');
    }
  }
  function startModal() {
    stage('Connecting to the platform');
    if (!modal.open) modal.showModal();
  }
  async function start() {
    if (pending || active || disposed) return;
    const mark = ++generation;
    startModal();
    pending = true;
    try {
      if (drafts.size + countOther() >= 8) throw new Error('A task can have up to eight attachments.');
      const job = await api(base,{method:'POST',body:{url:input.value.trim(),taskId}});
      if (disposed || mark !== generation) { await discard(job.id); return; }
      active = job.id;
      remembered.add(job.id);
      persist();
      rememberFields();
      show(job);
    } catch (error) { if (!disposed && mark === generation) stage('Import unavailable',error.message); }
    finally { pending = false; }
  }
  download.onclick = start;
  $('[data-background]',modal).onclick = () => modal.close();
  $('[data-retry]',modal).onclick = start;
  function dismiss() {
    ++generation;
    const id = active;
    active = null;
    if (id) { forget(id); discard(id); }
    modal.close();
  }
  $('[data-dismiss]',modal).onclick = dismiss;
  modal.oncancel = event => { event.preventDefault(); dismiss(); };
  $('[data-link]',modal).onclick = () => {
    let source;
    try { source = new URL(input.value.trim()); } catch {}
    if (source?.protocol !== 'https:' || source.username || source.password) return stage('Invalid link','Enter an HTTPS video URL.');
    const field = form.elements.description;
    const value = [field.value,source.href].filter(Boolean).join('\n');
    if (value.length > field.maxLength) return stage('Description is full','Shorten the description before adding this link.');
    field.value = value;
    dismiss();
  };
  $('[data-keep]',form).onclick = () => {
    startModal();
    $('[data-link]',modal).click();
  };
  api(base+'/tools').then(({missing}) => {
    if (!missing.length || disposed) return;
    download.disabled = true;
    const warning = $('[data-tool-warning]',form);
    warning.hidden = false;
    warning.textContent = 'Install ' + missing.join(', ') + ' on the server and restart Together to download videos.';
    $('[data-keep]',form).hidden = false;
  }).catch(() => {});
  const listener = event => show(event.detail);
  window.addEventListener('import-progress',listener);
  const poll = setInterval(async () => {
    if (!active || polling) return;
    polling = true;
    try { show(await api(base+'/'+active)); }
    catch (error) { if (active && error.status === 404) show({id:active,stage:'Failed',error:'Draft expired.'}); }
    finally { polling = false; }
  },2500);
  async function restore() {
    for (const id of [...remembered]) {
      try {
        const job = await api(base+'/'+id);
        if (disposed) return;
        input.value = job.url;
        detect();
        active = id;
        startModal();
        show(job);
      } catch (error) { if (error.status === 404) forget(id); }
    }
  }
  restore();
  $('#dialog').addEventListener('close', () => {
    disposed = true;
    clearInterval(poll);
    window.removeEventListener('import-progress',listener);
    modal.remove();
    for (const id of remembered) discard(id);
    remembered.clear();
    persist();
    try { sessionStorage.removeItem(textKey); } catch {}
  },{once:true});
  return { ids:() => [...new Set([...drafts.keys(), ...(active ? [active] : [])])], published() { active = null; remembered.clear(); persist(); } };
}
