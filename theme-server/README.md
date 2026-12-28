# The server of the community themes

`sameko.dev/api/themes` receives the themes people share from the app and gives every app the approved
ones. `sameko.dev/theme-review` (`docs/theme-review.html`) is where you decide about each. Everything
is on Cloudflare: the themes in D1, their pictures in KV. `api.mjs` says how it works.

## Setting it up, once

In the Cloudflare dashboard:

1. **Storage & databases → D1 → Create database**, name `sameko-themes`.
2. **Storage & databases → KV → Create instance**, name `sameko-theme-files`.
3. **Workers & Pages → the sameko.dev project → Settings → Bindings → Add**:
   - *D1 database*, variable name `DB`, database `sameko-themes`
   - *KV namespace*, variable name `FILES`, namespace `sameko-theme-files`
4. In the same project, **Settings → Variables and secrets → Add**, for *Production*: the secret
   `REVIEW_KEY`, a random key from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
5. Make the tables and put in the themes it starts with, `themes/`:

   ```
   node theme-server/seed.js <folder>
   npx wrangler d1 execute sameko-themes --remote --file theme-server/schema.sql
   npx wrangler d1 execute sameko-themes --remote --file <folder>/themes.sql
   npx wrangler kv bulk put <folder>/pictures.json --remote --namespace-id <id of sameko-theme-files>
   ```
6. Deploy the website again: bindings and secrets only reach a new deployment.

Then open `sameko.dev/theme-review` and type in `REVIEW_KEY`. "Nothing is waiting." means it works.

## Approving, refusing, taking down

The check has settled that a theme is safe. What is left to judge is the picture, the name and the looks.
**Approve and publish** shows it in every app at once. **Refuse** needs a reason, which the sender reads
in the app. A theme nobody decides about is dropped after 60 days. On the page **Published**, **Take
down** removes one; whoever installed it keeps their copy.

## What it keeps

The sender's key only as a hash, no address (a count for each network and day, gone the next day), and
the pictures of a refused theme not at all. The free plans carry about 150 new themes a day and 900 MB
of pictures; `LIMITS` in `api.mjs` stops before them. They also carry 100,000 requests a day for the
whole website: the app asks for the list whenever the marketplace is opened, and for each picture once.

## Trying it here

`npm test -- "theme server"` runs it with SQLite in place of D1, and `npm run dev:preview -- marketplace`
opens the app with it. After a change that Cloudflare could see differently, copy the folders `functions`,
`docs`, `theme-server`, `app/shared` and `src/renderer/ui` elsewhere and run
`npx wrangler pages dev docs --d1 DB=themes --kv FILES` there.
