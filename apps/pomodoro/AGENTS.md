# Pomodoro app

Global (right sidebar) timer with a focus history and statistics. Sessions and custom timers live in the app's own
SQLite database; settings and the running timer state live in the key-value store.

- Interface text comes from `locales/*.json` through `window.treepairMessages` (generated at packaging time). English
  is the source; add a key to every locale file in the same change.
- The default task name is stored as an empty string so history stays correct when the language changes; show it
  with the `defaultTask` message.
- Month and weekday names come from `Intl` with the language the host reports in the context.
