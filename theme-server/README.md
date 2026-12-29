# The server of the community themes

`sameko.dev/api/themes` receives the themes people share from the app and lists them for every app at once.
`sameko.dev/theme-review` (`docs/theme-review.html`) is where you take down what does not belong there.
Everything is on Cloudflare: the themes in D1, their pictures in KV. `api.mjs` says how it works.
The app sends pictures to `sameko-dev-cpp.pages.dev/api/themes`, the same project at a faster address
(`THEME_STORE.UPLOADS`), so do not rename the project or put that address behind a login.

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

After a change of `schema.sql`, run its line in step 5 again **before** the new code goes online.

Then open `sameko.dev/theme-review` and type in `REVIEW_KEY`. The six themes it starts with mean it works.

## Taking a theme down

A shared theme is in every app right away. The check has settled that it is safe, but no program judges
the picture and the name: look at **Published** now and then. The themes that came or changed last are
at the top, with their real pictures. **Take down** needs a reason, which the sender reads in the app.
Whoever installed the theme keeps their copy. The sender can remove their own theme in the app as well.

A sender can also change a theme, its name too. It stays the same theme with the same id, so the id may no longer
look like the name. The name it started with stays taken as long as the theme is listed.

Pressed the wrong one? **Restore** is on the same card right away, and under **Taken down** for 30 days. The
theme comes back as it was, and its sender is free again unless another theme of theirs was taken down.
Until then only you can see its pictures; after 30 days they are deleted. If somebody else published a theme
under that name meanwhile, take that one down first.

The next time they open Community, two kinds of people see that it was taken down, until they press **Got it**:
its sender, with the reason, and whoever has the theme, without it. Nobody else is told. A refused theme
is told to its sender only.

From then on the themes of that sender appear under **Waiting** and are published only when you approve
them. One nobody decides about is dropped after 60 days. The sender is a key on their computer, so
somebody who deletes it is a new sender.

## What it keeps

The sender's key only as a hash, no address (a count for each network and day, gone the next day), and
the pictures of a refused theme not at all, those of one taken down for 30 days. The free plans carry
about 150 new themes a day and 900 MB of pictures; `LIMITS` in `api.mjs` stops before them. They also carry 100,000 requests a day for the
whole website, and D1 reads 5 million rows a day. Each time somebody opens the marketplace, the app asks
for the list, which reads every theme: with 500 themes that is enough for about 10,000 openings a day.
After that the app shows the list it had last, until 00:00 UTC. Pictures cost no rows, and each app asks
for one only once.

Checking a video of 8 MB took 79 ms of processor time on Cloudflare (29 December 2026). It went through, but
the free plan promises only 10 ms a request. If people cannot share videos, look for "Exceeded CPU limit" in the
project's logs; if it is there, lower `VIDEO.maxBytes` in `app/shared/theme-package.js`.

## Trying it here

`npm test -- "theme server"` runs it with SQLite in place of D1, and `npm run dev:preview -- marketplace`
opens the app with it. After a change that Cloudflare could see differently, copy the folders `functions`,
`docs`, `theme-server`, `app/shared` and `src/renderer/ui` elsewhere and run
`npx wrangler pages dev docs --d1 DB=themes --kv FILES` there.
