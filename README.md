# TreePair apps

Official apps for [TreePair](https://treepair.app) Desktop, and the catalog the in-app store reads.

The apps are listed in `manifest.json`. They are not installed by default: open **Apps → Store** in TreePair Desktop to see them and install the ones you want. Each
app shows its permissions before you approve the installation.

## How the store uses this repository

- `manifest.json` is the catalog: one entry per app, with its screenshots, its permissions and one or more releases. Each
  release has the SHA-256 digest of its package and the range of Desktop versions it supports (lower bound inclusive, optional
  upper bound exclusive). Versions are stable three-part versions.
- `packages/<id>-<version>.zip` is the installable package, with the app manifest at the archive root.
- `apps/<id>/` is the source of each package, its translations (`locales/`) and its store images (`screenshots/`).
- TreePair Desktop reads the catalog over HTTPS from this repository and checks every package against its SHA-256 before
  installing it.

## Build and validate

You need Node.js 24.

```sh
node scripts/package-app.mjs <id>   # builds packages/<id>-<version>.zip and updates manifest.json
node scripts/validate-apps.mjs      # checks every package and that it matches apps/<id>/
```

`package-app.mjs` packages every file of `apps/<id>/` except `AGENTS.md`, `README.md`, `locales/` and `screenshots/`,
generates `messages.js` from `locales/*.json` (`locales/en.json` is required) and records the digest and the permissions in
`manifest.json`. `scripts/host/` holds a copy of the validators of the TreePair host.

HTML entry points use external local scripts, with no inline handlers or document-level redirects. Assets are referenced by
relative path, and approved network access goes through the app bridge. The Desktop applies its own Content Security Policy.

A published version never changes: any change to a package needs a new version number.

## Making your own app

You do not need this repository to make an app. Read [docs/creating-apps.md](docs/creating-apps.md) and
[CONTRIBUTING.md](CONTRIBUTING.md): they explain how to build an app, test it in TreePair, and where to publish it.

## Licenses

Each app lists the third-party software it bundles in its own `THIRD_PARTY_LICENSES.txt` when it has any, for example
[apps/excalidraw/THIRD_PARTY_LICENSES.txt](apps/excalidraw/THIRD_PARTY_LICENSES.txt). The license of the TreePair code in this
repository has not been chosen yet.

To report a security problem, read [SECURITY.md](SECURITY.md).
