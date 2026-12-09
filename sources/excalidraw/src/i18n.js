// Texts come from locales/*.json through window.treepairMessages (generated when the app is packaged).
let language = "en";

export function setLanguage(value) {
  language = value || "en";
  document.documentElement.lang = language;
}

export const getLanguage = () => language;

export function t(key, params = {}) {
  const all = window.treepairMessages || {};
  const text = all[language]?.[key] ?? all.en?.[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ""));
}
