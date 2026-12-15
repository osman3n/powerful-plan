# Plugin-market staging

Staged catalog entry for the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) list. Nothing here is submitted or published yet.

## Current submission gates

As checked on 2026-12-15:

- The GitHub repository is currently **private**. It must be made public before submission; that visibility change requires the owner's explicit approval.
- The repository was created `2026-12-15T08:01:19Z`. The catalog requires a repository to be at least 1 day old, so it is not eligible for submission before `2026-12-16T08:01:19Z`.
- The repository already has the `dsh-plugin` topic and a `dsh.bundle` manifest in `package.json`.
- The entry is staged as [`osman3n__powerful-plan.yml`](osman3n__powerful-plan.yml). Category `workflow` reflects that this is plan-mode workflow enforcement, not a UI or generic tool bundle.

## Release checklist (only after explicit approval)

1. Commit and push this repository to `main`; confirm `https://github.com/osman3n/powerful-plan` is public.
2. Fork `awesome-dsh-plugin/awesome-dsh-plugin` (or use a maintainer-permitted branch) and create a submission branch.
3. Copy `marketplace/osman3n__powerful-plan.yml` to `data/plugins/osman3n__powerful-plan.yml` in the catalog clone. Do not edit the generated README files by hand.
4. Run `npm ci` and `node scripts/generate-readme.mjs` in the catalog clone. It validates the entry with the catalog's own checks. Keep the entry file as the submission; generated README changes can be discarded so the PR adds only the one entry file.
5. Open a PR titled `Add osman3n/powerful-plan` with a short description and the benchmark/limitations linked from the repository README.

This repository has no `icon` or `tarball` field; the catalog falls back to the owner's avatar and installs the plugin from its source manifest.
