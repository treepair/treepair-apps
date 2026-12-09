import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const providedHost = join(here, "host");
const host = existsSync(providedHost) ? providedHost : resolve(here, "../../../../packages/app-host/src/features/apps");
const { validateOfficialCatalog, officialPackageName, verifyOfficialPackage } = require(join(host, "official-catalog.js"));
const { validateManifest } = require(join(host, "manifest.js"));
const { extractZipSafe } = require(join(host, "zip.js"));

function readFile(path, maxBytes) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error("Invalid file or size: " + path);
  return readFileSync(path);
}

function validateHtml(directory, name, files) {
  const html = readFile(join(directory, name), 1024 * 1024).toString("utf8");
  if (/<[^>]+\s(?:on[\w:-]+|srcdoc)\s*=/i.test(html) ||
      /<\s*base\b|<\s*meta\b[^>]*\bhttp-equiv\b/i.test(html)) {
    throw new Error("HTML contains inline handlers or document navigation directives: " + name);
  }
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  const blocks = [...html.matchAll(scripts)];
  if (blocks.length !== (html.match(/<script\b/gi) ?? []).length) throw new Error("Invalid script element: " + name);
  for (const [, attrs, content] of blocks) {
    const src = attrs.match(/(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)')(?=\s|$)/i);
    const ref = src?.[1] ?? src?.[2];
    if (content.trim() || !ref || !/^(?:\.\/)?[a-z0-9_-][a-z0-9_./-]*\.m?js$/i.test(ref) ||
        !files.has(resolve(directory, dirname(name), ref))) {
      throw new Error("Scripts must reference an existing local JavaScript file: " + name);
    }
  }
}


const SCREENSHOT_LIMITS = { minimum: 0, maximum: 6, bytes: 1536 * 1024 };
const NOT_PACKAGED = new Set(["AGENTS.md", "README.md", "locales", "screenshots"]);
const TEXT_FILE = /\.(?:html|js|mjs|css|json|svg|txt|md)$/i;

function sourceFiles(directory, prefix = "") {
  return readdirSync(directory).sort().flatMap(name => {
    if (!prefix && NOT_PACKAGED.has(name)) return [];
    const stat = lstatSync(join(directory, name));
    if (stat.isDirectory()) return sourceFiles(join(directory, name), prefix + name + "/");
    if (!stat.isFile()) throw new Error("Invalid app source file: " + prefix + name);
    return [prefix + name];
  });
}

function placeholders(text) {
  return [...String(text).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(",");
}

function flatten(value, prefix = "") {
  if (typeof value === "string") return [[prefix, value]];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Locale values must be strings or objects: " + prefix);
  return Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? prefix + "." + key : key));
}

function checkLocales(source) {
  const directory = join(source, "locales");
  if (!existsSync(directory)) throw new Error("App is missing a locales directory");
  const files = readdirSync(directory);
  if (!files.includes("en.json")) throw new Error("App is missing locales/en.json");
  const locales = new Map();
  for (const name of files) {
    if (!/^[a-z]{2,3}(?:-[A-Z][A-Za-z]{1,7})?\.json$/.test(name)) throw new Error("Invalid locale file name: " + name);
    locales.set(name.slice(0, -5), new Map(flatten(JSON.parse(readFile(join(directory, name), 1024 * 1024).toString("utf8")))));
  }
  const english = locales.get("en");
  for (const [language, entries] of locales) {
    for (const [key, text] of english) {
      if (!entries.has(key)) throw new Error("Locale " + language + " is missing key " + key);
      if (placeholders(entries.get(key)) !== placeholders(text)) throw new Error("Locale " + language + " changes placeholders of " + key);
    }
    for (const key of entries.keys()) if (!english.has(key)) throw new Error("Locale " + language + " has unknown key " + key);
  }
}

function checkScreenshots(source, listed) {
  const directory = join(source, "screenshots");
  const files = existsSync(directory) ? readdirSync(directory).sort() : [];
  if (JSON.stringify(files) !== JSON.stringify([...listed].sort())) throw new Error("Catalog screenshots differ from the screenshots folder: " + source);
  if (files.length > SCREENSHOT_LIMITS.maximum) throw new Error("An app may have at most " + SCREENSHOT_LIMITS.maximum + " screenshots");
  for (const name of files) {
    if (!/^[a-z0-9][a-z0-9-]*\.(?:png|webp)$/.test(name)) throw new Error("Screenshots must be lowercase PNG or WebP files: " + name);
    readFile(join(directory, name), SCREENSHOT_LIMITS.bytes);
  }
}

function checkSource(root, id, staging, files, screenshots) {
  const source = join(root, "apps", id);
  if (!existsSync(source)) throw new Error("Official app is missing its source directory: " + id);
  checkLocales(source);
  checkScreenshots(source, screenshots);
  const expected = [...sourceFiles(source), "messages.js"].sort();
  if (JSON.stringify([...files].sort()) !== JSON.stringify(expected)) throw new Error("Package files differ from the app source: " + id);
  for (const name of expected.filter(file => file !== "messages.js")) {
    const original = readFile(join(source, name), 8 * 1024 * 1024);
    const wanted = TEXT_FILE.test(name) ? Buffer.from(original.toString("utf8").replace(/\r\n/g, "\n")) : original;
    if (!readFile(join(staging, name), 8 * 1024 * 1024).equals(wanted)) throw new Error("Package file differs from the app source: " + id + "/" + name);
  }
  const messages = {};
  for (const name of readdirSync(join(source, "locales")).sort()) {
    messages[name.slice(0, -5)] = JSON.parse(readFile(join(source, "locales", name), 1024 * 1024).toString("utf8"));
  }
  const packaged = readFile(join(staging, "messages.js"), 8 * 1024 * 1024).toString("utf8");
  if (!packaged.endsWith("window.treepairMessages = " + JSON.stringify(messages) + ";\n")) {
    throw new Error("Packaged messages.js differs from the locales: " + id);
  }
}

function checkPackage(root, packages, app, release, latest) {
  const id = app.id;
  const archive = join(packages, officialPackageName(id, release.version));
  const bytes = verifyOfficialPackage(readFile(archive, 64 * 1024 * 1024), release);
  const staging = mkdtempSync(join(tmpdir(), "treepair-official-"));
  try {
    const { files } = extractZipSafe(bytes, staging);
    const packageFiles = new Set(files);
    if (!packageFiles.has("manifest.json")) throw new Error("Package is missing a root manifest.json");
    const manifest = validateManifest(JSON.parse(readFile(join(staging, "manifest.json"), 1024 * 1024)));
    if (manifest.id !== id || manifest.version !== release.version) throw new Error("Catalog and package identity differ");
    if (latest && (manifest.name !== app.name || manifest.description !== app.description || manifest.scope !== app.scope ||
        JSON.stringify(manifest.permissions) !== JSON.stringify(app.permissions))) {
      throw new Error("Catalog name, description, scope or permissions differ from the latest package manifest: " + id);
    }
    if (!packageFiles.has(manifest.entry) || (manifest.icon && !packageFiles.has(manifest.icon))) {
      throw new Error("Manifest entry or icon is missing");
    }
    const absoluteFiles = new Set(files.map(file => resolve(staging, file)));
    for (const name of files.filter(file => /\.html$/i.test(file))) validateHtml(staging, name, absoluteFiles);
    checkSource(root, id, staging, files, app.screenshots);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const root = resolve(process.argv[2] ?? join(here, ".."));
const catalog = validateOfficialCatalog(JSON.parse(readFile(join(root, "manifest.json"), 1024 * 1024)));
const packages = join(root, "packages");
if (existsSync(packages) && !lstatSync(packages).isDirectory()) throw new Error("Invalid packages directory");
const expected = new Set(catalog.apps.flatMap(app => app.releases.map(release => officialPackageName(app.id, release.version))));
for (const name of existsSync(packages) ? readdirSync(packages) : []) {
  if (!expected.has(name)) throw new Error("Unlisted official app package: " + name);
}
for (const app of catalog.apps) {
  app.releases.forEach((release, index) => checkPackage(root, packages, app, release, index === 0));
}
console.log("Validated " + expected.size + " official app packages.");
