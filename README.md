# Together

Together is a private, real-time to-do list for two people. Each accepted partnership has its own tasks, attachments, activity, and completion progress. An account can belong to several separate workspaces.

In **Add task** or **Edit task**, choose a shared category or create one with **New category**. In **Tasks**, use **Browse by category** to open an existing category or see uncategorized tasks.

## Run locally

Use Node.js 22.9 or newer and npm.

```sh
npm install
npm run dev
```

Open http://127.0.0.1:3100. Register two accounts in separate browser profiles to create your first workspace. On Windows, use `npm.cmd` if PowerShell blocks the npm script shim.

`npm run dev` restarts the app on server-side code changes. `npm start` runs it without watch mode. Both commands load `.env` automatically when present. The app initializes the database and upload directory at startup.

## Upload to GitHub

Create an empty repository on GitHub without adding a README, license, or gitignore. From this project folder, run the following commands, replacing `YOUR-USERNAME` and `YOUR-REPOSITORY`:

```sh
git add .
git status --short
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

Before committing, check that the listed files contain only source code and project documentation. The ignore rules exclude `.env`, databases, uploads, dependencies, and local video tools. Keep real secrets in your local `.env` or your hosting provider's environment settings. Commit `.env.example` and `package-lock.json`.

GitHub Actions runs `npm test` for pushes and pull requests. This application needs a Node.js server and persistent storage; GitHub Pages cannot run its backend. No open-source license has been selected; add one if you want to grant reuse permissions.

## Configuration

Copy `.env.example` to `.env` to override the defaults.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3100` | HTTP port |
| `NODE_ENV` | Development behavior | Use `production` for HTTPS deployment |
| `SESSION_SECRET` | Generated and stored in the data directory | Production requires a random secret of at least 32 characters |
| `APP_ORIGIN` | Request origin | Production requires the exact public HTTPS origin, including any nonstandard port |
| `TRUST_PROXY` | `0` | Set to `1` when the app receives traffic through one trusted reverse proxy |
| `DATA_DIR` | `./data` | LowDB file and development signing secret |
| `UPLOAD_DIR` | `./uploads` | Private media storage |
| `MAX_UPLOAD_MB` | `40` | Maximum size of each task attachment in MiB |
| `MAX_AVATAR_MB` | `5` | Maximum size of each avatar in MiB |

Guests register with a username and password. Each task supports up to eight attachments. Video playback depends on the browser’s container and codec support. The attachment card includes a download link when inline playback is unavailable.

Specific-date tasks store the selected calendar date and optional wall-clock time, so both partners see the date and time they entered. Creation, edit, completion, and activity timestamps are stored in UTC and displayed in the viewer’s local timezone.

## Test

```sh
npm test
npm run test:browser
```

The integration suite starts an isolated server and database. The browser checks use Playwright Core and a locally installed Chrome, Chromium, or Edge. Set `BROWSER_PATH` to the browser executable if the script cannot locate it. The browser checks exercise successful signup, invitations, task creation, status, and likes across separate browser profiles. They check the workspace and task editor at 320, 375, 390, 768, and 1440 pixels and create a task in landscape orientation.

To verify real-time behavior across devices:

1. Open the same server URL in separate browser profiles or on two devices. For local development on a trusted network, use the host computer’s LAN address on both devices. For internet access, use the deployed HTTPS URL.
2. Register two usernames. In **Partners**, search for the second username and send an invitation. Accept it while signed in as the second user.
3. Add a task, edit it, change its status, and toggle a like. The other client should reflect each change without a reload.
4. Disconnect one device, make a change from the other, then reconnect. The disconnected client should resync. Open the same task in both editors and save conflicting changes to see the version-conflict message.

## Production deployment

Run a single Node.js application instance. LowDB serializes writes within that process and uses atomic JSON replacement. Use a database designed for multiple writers before scaling the app horizontally.

1. Install the pinned production dependencies with `npm ci --omit=dev`.
2. Set `NODE_ENV=production`, a persistent `SESSION_SECRET`, and the exact public `APP_ORIGIN`, for example `https://together.example.com`. Generate a random secret with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`.
3. Mount persistent storage at `DATA_DIR` and `UPLOAD_DIR`. Restrict filesystem access to the application user. Keep those directories outside the public web root.
4. Point an HTTPS reverse proxy at the app, forward WebSocket upgrades and the original host and protocol, and set its body-size limit high enough for the permitted multipart upload. For eight 40 MiB attachments plus multipart overhead, that means a limit above 320 MiB. Set `TRUST_PROXY=1` for the single trusted proxy and allow backend traffic only from that proxy.
5. Run `npm start` under a service manager. Confirm that the public URL uses HTTPS, account cookies are marked Secure, and both clients report live synchronization.

Sessions use HTTP-only, SameSite cookies. HTTP writes require a CSRF token. The app verifies membership again when serving a workspace, joining a Socket.IO room, changing a task, or serving private media. [OWASP CSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## Backup and restore

Stop the app before making a consistent backup. Copy the full data and upload directories together. Protect the backup as private user data. Preserve the deployment secret separately if you want existing sessions to survive restoration.

To restore, stop the process, move the current data and uploads to a separate backup location, put both backed-up directories at their configured paths, restore the original signing secret if applicable, then start the app. Check that existing users can sign in and access a workspace attachment.

## Project layout

- `public/` contains the HTML shell, styles, and browser modules.
- `src/database.js` owns the persistent data store and its serialized mutation interface.
- `src/security.js`, `src/accounts.js`, and `src/tasks.js` implement sessions, partnership management, and task APIs.
- `src/media.js` validates and serves uploaded files. `src/realtime.js` manages authenticated Socket.IO rooms.
- `tests/` and `scripts/browser-check.js` contain the integration and browser checks.

## Import a video from a link

Choose **Continue editing** during an import to return to the form. Saving the task at that point shares the pending import with your partner. The server attaches the finished MP4 automatically. Drafts remain private until you save.

For ngrok on the same PC, set `NGROK_ORIGINS` in `.env` to the exact public HTTPS origin and restart the server. For example, use `NGROK_ORIGINS=https://your-assigned-name.ngrok.app`. The local agent must forward HTTPS requests to Together through loopback. Development mode also accepts the PC’s local interface addresses over HTTP.

Open **Import Video from Link** inside **Add task** or **Edit task**. Paste a public HTTPS URL and click **Download Video**. Import only videos you have permission to download and share. The PC extracts source metadata, downloads the media, prepares an H.264 MP4 with AAC audio where present, and creates a local JPEG poster. A compatible stream is copied when possible.

The progress dialog receives private updates. Download percentage, speed, and remaining time appear when the source supplies enough information. The preview and source metadata belong to the signed-in user until they click **Create task** or **Save changes**. Empty fields are filled automatically. **Use imported title** and **Use imported description** let the user explicitly replace existing text. Cancelling or removing an import cleans up its files. Abandoned drafts expire after 24 hours. Reopen the same task editor in the same browser tab after refreshing to recover remembered video drafts. Interrupted jobs can be retried after restarting the server.

### Local Windows tools

Install the tools on the server PC and open a new terminal before starting Together.

```powershell
winget install --id yt-dlp.yt-dlp --exact
winget install --id yt-dlp.FFmpeg --exact
npm.cmd run dev
```

The app checks yt-dlp, FFmpeg, and FFprobe at startup. It supports executables on PATH, app-local copies in the private `.video-tools` directory, and explicit executable paths in `YTDLP_PATH`, `FFMPEG_PATH`, and `FFPROBE_PATH`. Update the executables used by the server and restart it when a platform changes its extractor. The editor identifies missing tools. Manual uploads continue to work.

Public individual video pages are supported through selected yt-dlp extractors, including YouTube and Shorts, TikTok, Instagram, Facebook, Twitter/X, Vimeo, Reddit, Twitch clips and Dailymotion. Availability depends on the specific video, platform and extractor. The importer accepts downloadable HTTPS streams and direct MP4, M4V, MOV or WebM links. Sources requiring sign-in, DRM, playlists, segmented streams or additional platform challenges may only offer the source-link fallback. No platform credentials are used. [yt-dlp documentation](https://github.com/yt-dlp/yt-dlp)

Network transfers use public IPv4 destinations on HTTPS port 443. The extractor uses a per-job loopback proxy. Each outbound connection resolves and checks the destination before connecting to its validated IP. FFmpeg and FFprobe process local files with restricted protocols and demuxers. Existing authenticated media routes serve published MP4s and thumbnails over Wi-Fi, including byte-range playback. [FFmpeg protocol documentation](https://ffmpeg.org/ffmpeg-protocols.html)

| Setting | Default | Purpose |
| --- | --- | --- |
| `IMPORT_MAX_MB` | 100 | Combined input and individual output size ceiling in MiB |
| `IMPORT_MAX_SECONDS` | 600 | Maximum video duration |
| `IMPORT_RESOLUTION` | 720 | Short edge of the portrait or landscape output bounding box |
| `IMPORT_CONCURRENCY` | 2 | Concurrent processing jobs per server |

The browser suite uses an authorized synthetic video and a controlled source to exercise actual local conversion, cancellation, failure, metadata editing, draft privacy, publication and ranged playback. Install the three video tools to enable those checks.
#   T O - D O - I T - T O G E T H E R  
 "# TO-DO-IT-TOGETHER" 
