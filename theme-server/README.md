# The server that takes themes in

`sameko.dev/api/themes` receives the themes people share from the app, and `sameko.dev/theme-review`
(`docs/theme-review.html`) is where you decide about each. Both are deployed with the website, by
Cloudflare Pages. `api.mjs` says how it works.

## Setting it up, once

In the Cloudflare dashboard:

1. **Storage & databases → D1 → Create database**, name `sameko-themes`. Open its **Console**, paste `schema.sql` and run it.
2. **Storage & databases → KV → Create instance**, name `sameko-theme-files`.
3. **Workers & Pages → the sameko.dev project → Settings → Bindings → Add**:
   - *D1 database*, variable name `DB`, database `sameko-themes`
   - *KV namespace*, variable name `FILES`, namespace `sameko-theme-files`
4. In the same project, **Settings → Variables and secrets → Add**, for *Production*:

   | Name | Type | Value |
   |---|---|---|
   | `REVIEW_KEY` | Secret | a random key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
   | `PUBLISH_KEY` | Secret | another random key |
   | `GITHUB_TOKEN` | Secret | see below |
   | `THEMES_REPO` | Text | `QuangquyNguyenvo/sameko-themes` |

5. Deploy the website again: bindings and secrets only reach a new deployment.

On GitHub:

- **Settings → Developer settings → Fine-grained tokens → Generate new token**: only the repository
  `sameko-themes`, only the permission *Actions: Read and write*. That is `GITHUB_TOKEN`. When it expires,
  the review page says that GitHub did not take the theme; make a new one.
- In `sameko-themes`, **Settings → Secrets and variables → Actions → New repository secret**: `PUBLISH_KEY`.

Then open `sameko.dev/theme-review` and type in `REVIEW_KEY`. "Nothing is waiting." means it works.

## What it keeps

The sender's key only as a hash, no address (a count for each network and day, gone the next day), and
the pictures only until you decide. The free plans carry about 150 themes a day; `LIMITS` in `api.mjs`
stops before them.

## Trying it here

`npm test -- "theme server"` runs it with SQLite in place of D1. After a change that Cloudflare could see
differently, copy the folders `functions`, `docs`, `theme-server`, `app/shared`, `src/renderer/ui` and
`theme-store/tools` elsewhere and run `npx wrangler pages dev docs --d1 DB=themes --kv FILES` there.
