import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileTypeFromFile } from 'file-type';
import { download, extractorProxy, videoUrl } from './import-network.js';

function executable(name, env) {
  const local = fileURLToPath(new URL('../.video-tools/' + name + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
  const link = join(process.env.LOCALAPPDATA || '.', 'Microsoft', 'WinGet', 'Links', name + '.exe');
  return process.env[env] || (existsSync(local) ? local : process.platform === 'win32' && existsSync(link) ? link : name);
}
export function run(command, args, cwd, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const proc = spawn(command, args, { cwd, shell: false, windowsHide: true,
      stdio: ['ignore','pipe','pipe'], env: { ...process.env, NO_PROXY: 'unused.invalid', no_proxy: 'unused.invalid' } });
    function stop() {
      if (process.platform === 'win32' && proc.pid) {
        const kill = spawn(join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(proc.pid),'/T','/F'],
          { shell:false, windowsHide:true, stdio:'ignore' });
        kill.on('error', () => proc.kill());
      } else proc.kill('SIGKILL');
    }
    signal.addEventListener('abort',stop,{once:true});
    const chunks = [];
    let size = 0;
    let failure;
    let diagnostic = '';
    proc.stdout.on('data', data => {
      size += data.length;
      if (size <= 8 * 1024 ** 2) chunks.push(data);
      else if (!failure) { failure = new Error('Source metadata exceeded the size limit.'); stop(); }
    });
    proc.stderr.on('data', data => {
      diagnostic = (diagnostic + data.toString()).slice(-4096);
      if (/no space left|disk is full/i.test(data.toString())) {
        failure = Object.assign(new Error('The server disk is full.'), {code:'ENOSPC'});
      }
    });
    proc.on('error', error => { failure = error; });
    proc.on('close', code => {
      signal.removeEventListener('abort',stop);
      if (code && !failure && args.includes('--dump-single-json')) {
        const messages = [
          [/no suitable extractor|unsupported url/i,'This link is not recognized. Paste the individual video’s share URL.'],
          [/requested format is not available/i,'The source offers no compatible HTTPS video stream.'],
          [/timed out|connection aborted|unable to connect|name resolution/i,'The server could not reach the video platform. Please retry.'],
          [/403|429|login required|sign in|private video/i,'The platform restricted this request. Keep the source link or upload an authorized copy.']
        ];
        const match = messages.find(([pattern]) => pattern.test(diagnostic));
        if (match) failure = new Error(match[1]);
      }
      if (failure || code !== 0) reject(failure || Object.assign(new Error('Video tool failed.'),{code:'VIDEO_TOOL_FAILED'}));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}
export async function detectTools() {
  const tools = { extractor: executable('yt-dlp','YTDLP_PATH'), probe: executable('ffprobe','FFPROBE_PATH'),
    encoder: executable('ffmpeg','FFMPEG_PATH') };
  const missing = [];
  await Promise.all(Object.entries(tools).map(async ([key, cmd]) => {
    try { await run(cmd, [key === 'extractor' ? '--version' : '-version'], undefined, AbortSignal.timeout(15000)); }
    catch { missing.push({ extractor:'yt-dlp', probe:'FFprobe', encoder:'FFmpeg' }[key]); }
  }));
  return { tools, missing };
}

export function normalize(info, originalUrl) {
  const text = (value, max) => typeof value === 'string' ? value.trim().slice(0,max) : '';
  const description = text(info.description || info.caption, 64000);
  const title = text(info.title, 500);
  const meaningful = title && title !== info.id && !/^(untitled|video|unknown)$/i.test(title);
  return { title: meaningful ? title : (description.split(/\r?\n/).find(line => line.trim()) || '').slice(0,120),
    description, creator: text(info.uploader || info.creator || info.channel, 300),
    thumbnailUrl: text(info.thumbnail, 4096), sourceId: text(info.id, 200), published: text(info.upload_date, 32),
    platform: text(info.extractor_key, 80) || new URL(originalUrl).hostname, originalUrl,
    originalDuration: Number.isFinite(info.duration) ? info.duration : null };
}

async function extract(url, tools, paths, signal) {
  const direct = /\.(mp4|mov|webm|m4v)$/i.test(url.pathname);
  const proxy = await extractorProxy(signal);
  try {
    const json = await run(tools.extractor, ['--ignore-config','--no-plugin-dirs','--no-js-runtimes','--no-remote-components',
      '--proxy',proxy.url,'--cookies',join(paths.dir,'public-session.txt'),'--no-cache-dir','--socket-timeout','20','--retries','1','--no-playlist',
      '--playlist-end','1','--use-extractors',direct ? 'Generic' : 'Youtube,TikTok,vm[.]tiktok,Instagram,Facebook,facebook:reel,FacebookRedirectURL,Twitter,Vimeo,Reddit,twitch:clips,Dailymotion',
      '--dump-single-json','--skip-download','-f','best[protocol=https]/bestvideo[protocol=https]+bestaudio[protocol=https]', '--',url.href], paths.dir, signal);
    return JSON.parse(json);
  } finally { proxy.close(); }
}

export async function processVideo(job, paths, config, signal, update, fetchVideo = download, extractInfo = extract) {
  const { tools, maxBytes, seconds, resolution } = config;
  const url = videoUrl(job.url);
  const input = join(paths.dir, 'source');
  const audioPath = join(paths.dir, 'audio');
  update('Extracting video information');
  const info = await extractInfo(url,tools,paths,signal);
  const streams = info.requested_formats || [info];
  if (info.entries || info.is_live || info.has_drm || ['private','needs_auth','premium_only','subscriber_only'].includes(info.availability) ||
    !streams.length || streams.length > 2 || streams.some(s => !s.url || s.has_drm) ||
    info.duration > seconds || info.filesize > maxBytes) throw new Error('This video is restricted, unavailable, or exceeds the import limits.');
  let remaining = maxBytes;
  for (const [index, stream] of streams.entries()) {
    const stage = index ? 'Downloading audio' : 'Downloading';
    update(stage);
    const headers = {};
    for (const key of ['User-Agent','Referer']) {
      const value = (stream.http_headers || info.http_headers)?.[key];
      if (typeof value === 'string') headers[key] = value;
    }
    const destination = index ? audioPath : input;
    const streamUrl = videoUrl(stream.url);
    // Carry only anonymous extraction cookies that belong to this exact media host or its source site's domain.
    const jar = await readFile(join(paths.dir,'public-session.txt'),'utf8').catch(() => '');
    const cookies = [];
    for (const line of jar.split(/\r?\n/)) {
      const [domain,subdomains,path,,expires,name,value] = line.replace(/^#HttpOnly_/, '').split('\t');
      if (!name || !value || (Number(expires) && Number(expires)*1000 <= Date.now())) continue;
      const host = domain.replace(/^\./,'').toLowerCase();
      const shared = subdomains === 'TRUE' && url.hostname.endsWith('.'+host) && streamUrl.hostname.endsWith('.'+host) &&
        ['tiktok.com','youtube.com','instagram.com','facebook.com','vimeo.com','reddit.com','twitter.com','x.com'].includes(host);
      if ((streamUrl.hostname === host || shared) && (streamUrl.pathname === path || streamUrl.pathname.startsWith(path.endsWith('/') ? path : path+'/')))
        cookies.push(name+'='+value);
    }
    if (cookies.length) headers.Cookie = cookies.join('; ');
    await fetchVideo(streamUrl.href, destination, remaining, signal, stats => update(stage, stats), headers);
    remaining -= (await stat(destination)).size;
    if (remaining < 0) throw new Error('Video exceeds the file size limit.');
  }
  const format = await fileTypeFromFile(input);
  if (!['video/mp4','video/quicktime','video/webm'].includes(format?.mime)) throw new Error('The source did not return a supported video file.');
  const restrictions = ['-protocol_whitelist','file','-format_whitelist','mov,matroska,webm'];
  const probe = async filename => JSON.parse(await run(tools.probe,
    ['-v','error',...restrictions,'-show_format','-show_streams','-of','json',filename], paths.dir, signal));
  const data = await probe(input);
  const video = data.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const separate = streams.length === 2;
  const audio = (separate ? await probe(audioPath) : data).streams.find(s => s.codec_type === 'audio');
  if (separate && !audio) throw new Error('The audio stream could not be verified.');
  const duration = Number(data.format.duration);
  if (!video || !(duration > 0 && duration <= seconds) || video.width * video.height > 33554432) throw new Error('Video dimensions or duration exceed the supported limits.');
  const [num, den] = video.r_frame_rate.split('/').map(Number);
  const fps = num / den;
  const copy = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && fps > 0 && fps <= 60 &&
    Math.min(video.width,video.height) <= resolution && Math.max(video.width,video.height) <= resolution * 16 / 9;
  update('Converting to MP4');
  const scale = 'scale=w=min(iw\\,if(gte(iw\\,ih)\\,' + Math.floor(resolution*16/9) + '\\,' + resolution +
    ')):h=min(ih\\,if(gte(iw\\,ih)\\,' + resolution + '\\,' + Math.floor(resolution*16/9) + ')):force_original_aspect_ratio=decrease:force_divisible_by=2';
  const encode = ['-nostdin','-v','error','-y',...restrictions,'-i',input,...(separate ? [...restrictions,'-i',audioPath] : []),
    '-map','0:' + video.index,'-map',separate ? '1:a:0' : '0:a:0?',
    '-map_metadata','-1','-map_chapters','-1',...(copy ? ['-c:v','copy'] :
      ['-vf',scale + (fps > 60 ? ',fps=60' : ''),'-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-crf','23']),
    '-c:a',audio?.codec_name === 'aac' ? 'copy' : 'aac','-t',String(seconds),'-fs',String(maxBytes),'-movflags','+faststart','-f','mp4',paths.video];
  await run(tools.encoder, encode, paths.dir, signal);
  const result = await probe(paths.video);
  const out = result.streams.find(s => s.codec_type === 'video');
  const size = (await stat(paths.video)).size;
  if (out?.codec_name !== 'h264' || !Number.isFinite(Number(result.format.duration)) ||
    Number(result.format.duration) < duration - 0.5 || size >= maxBytes) throw new Error('The converted file exceeds the limit or is incomplete.');
  update('Generating thumbnail');
  await run(tools.encoder,['-nostdin','-v','error','-y',...restrictions,'-i',paths.video,'-frames:v','1','-vf','scale=320:-2',
    '-c:v','mjpeg','-f','image2',paths.poster], paths.dir, signal);
  update('Preparing task information');
  if (!info.title) info.title = data.format.tags?.title;
  if (!info.description) info.description = data.format.tags?.description || data.format.tags?.comment;
  return { metadata: normalize(info,url.href), duration: Number(result.format.duration), width: out.width, height: out.height, size };
}
