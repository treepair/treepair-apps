# Contributing

This repository holds the **official** TreePair apps, which the TreePair team maintains, and the catalog the store reads.
An app runs code on the user's computer, so what goes into the official catalog is decided by the team.

## What you can contribute here

- **Fixes to an official app:** a bug, a wrong translation, a text, a missing screenshot. Open an issue that describes the
  problem first, then a pull request that links it. A pull request from outside the team without a linked issue is ignored.
- **Security problems:** do not use issues or pull requests, follow [SECURITY.md](SECURITY.md).

## You want to make your own app

New apps are not added to this repository. Publish yours in a repository of your own, with the license you choose:

1. **Build it.** Read [docs/creating-apps.md](docs/creating-apps.md): the manifest, the permissions, the `window.treepair`
   bridge, theming and the security model. Test it in TreePair Desktop with **Apps → Install local**, which needs no
   publishing.
2. **Publish it** in your own repository, with a clear license and the third-party licenses of everything you bundle.
3. **List it in the community store.** A separate, automatically generated list of community apps is planned: you will add
   a topic to your repository and a check will list your app. Community apps are checked automatically, not reviewed by the
   TreePair team, and the store will say so. This list does not exist yet.

## How an official app is laid out

```text
apps/<id>/
├── manifest.json       # id, name, version, scope, entry, icon, minimal permissions
├── index.html          # entry; scripts are external local files, no inline handlers
├── icon.svg
├── locales/en.json     # REQUIRED, the source of every interface text
├── locales/<lang>.json # optional extra languages (pt-BR.json, es.json, ...)
└── screenshots/        # optional store images
```

- **Translations.** `locales/en.json` is required and every text the person reads comes from it, never from the code. Every
  other locale has exactly the same keys and `{placeholders}`. The package script generates `messages.js` from `locales/`
  as `window.treepairMessages`; read `window.treepair.getContext().language` and fall back to `en`. Do not store translated
  text in the app's database.
- **Screenshots.** At most 6 files, `screenshots/<name>.png` or `.webp`, lowercase names, 1.5 MB each at most. Use realistic
  sample data. They are shown in the store and are not part of the package.
- **Permissions.** Ask for the least you need. Each one is shown to the person before installing. No network domain without a
  feature that needs it, no secrets unless a service requires a key, no terminal or chat access unless the app is about that.
- **Code.** An app that is built from sources (a bundle) keeps those sources and the build steps in the repository, and lists
  the third-party licenses it bundles.

## Package and validate

You need Node.js 24.

```sh
node scripts/package-app.mjs <id>   # builds packages/<id>-<version>.zip and updates manifest.json
node scripts/validate-apps.mjs      # the same checks the pull request runs
```

The validator checks the manifest, the archive limits, the HTML rules, the locale files and the screenshots, and that the ZIP
is exactly the files in `apps/<id>/`. The catalog entry copies the `permissions` of the latest package manifest
(`package-app.mjs` does it), so the store can list them before anything is downloaded. Commit the source, the ZIP and the
catalog entry together.

Releases are immutable: after a version is merged, any change needs a new version number.

## What will not be accepted

Obfuscated code or code without its sources, code loaded from the network, tracking or analytics, apps that imitate
TreePair's own screens to mislead, anything that asks for more access than its features need, and assets you do not have the
right to distribute.
