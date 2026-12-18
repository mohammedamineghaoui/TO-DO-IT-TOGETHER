# Together development

- Install dependencies with `npm install` and use `npm run dev` for local development.
- Run `npm test` for changes to storage or API behavior. Run `npm run test:browser` for browser workflow or layout changes when Chrome, Chromium, or Edge is available.
- Keep changes to shared data inside the database mutation queue. Check sessions and workspace membership on the server.
- Keep application data and media outside `public/`. Use temporary directories for tests.
