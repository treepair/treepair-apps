# Official apps repository

Keep runtime apps under `apps/<id>/` and versioned ZIPs under `packages/`. Every app has `locales/en.json`; its optional store images go in `screenshots/`.
Only official manifests and assets belong in this repository. Use `node scripts/validate-apps.mjs`.
The host enforces app permissions, origin and sandboxing. The validator never runs packaged app scripts.
