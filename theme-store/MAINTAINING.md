# For the maintainer

## Approving a theme

Themes people send wait at **[sameko.dev/theme-review](https://sameko.dev/theme-review)**. The check has settled that they are safe; what is left to judge is the picture, the name and the looks. **Approve and publish** starts the *Approved theme* workflow here, and the app shows the theme within about ten minutes. **Refuse** needs a reason, which the sender reads in the app.

If a theme is still there ten minutes after you approved it, the workflow failed. Look at it under **Actions**, then approve again. A theme nobody decides about is dropped after 60 days.

## Taking a theme down

Delete its folder in `themes/`. The app stops showing it the next time somebody opens the page. Whoever installed it keeps their copy.

## Working on it

```
node tools/check.js             # every theme again; --write draws the previews anew
node tools/build.js <folder>    # the site
node tools/add.js <file>        # add a theme of our own from a shared file
```

Everything outside `themes/` is written in the app's repository, in `theme-store/`, and brought here with its `node scripts/export-theme-store.js <this folder>`. Do that after a change to the check, to the theme colours or to the backgrounds that come with the app.

The README takes most of its drawings from the app's repository, by their address there. The ones only this README has are in `art/`.

## How this repository is set up

1. **Settings → General → Pull requests**: only collaborators may open one, and *Automatically delete head branches* is ticked. A stranger's pull request could change the check itself, and themes come through the app.
2. **Settings → Pages → Source**: GitHub Actions.
3. **Settings → Actions → General → Workflow permissions**: *Allow GitHub Actions to create and approve pull requests* is ticked. The rest stays on *Read repository contents*.
4. **Issues → Labels**: `report`.
5. **Settings → Rules**: `main` requires a pull request before merging, with the owner on the bypass list. The *Check* workflow is not required there: it does not run on the pull requests a workflow opens, and those were checked already.
6. **Settings → Secrets and variables → Actions**: `PUBLISH_KEY`, the same as on the server (`theme-server/README.md` in the app's repository).
7. The site's address must be the one the app reads, `THEME_STORE` in its `app/shared/constants.js`. **Actions → Publish → Run workflow** publishes it by hand.
