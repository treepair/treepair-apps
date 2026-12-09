// @ts-check
"use strict";

const { lstatSync, mkdirSync, realpathSync } = require("node:fs");
const { join, relative, isAbsolute, sep } = require("node:path");

const APP_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const DEVICE_NAME = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i;

/** @param {unknown} id */
function isAppId(id) {
  return typeof id === "string" && APP_ID.test(id) && !DEVICE_NAME.test(id);
}

/** @param {string} name */
function isPortableSegment(name) {
  return Boolean(name && !/[<>:"/\\|?*\u0000-\u001f]/u.test(name) && !/[ .]$/.test(name) && !DEVICE_NAME.test(name));
}

/** @param {string} root @param {string} target */
function isInside(root, target) {
  const rel = relative(root, target);
  return Boolean(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/** @param {string} root @param {string[]} [segments] */
function ensureOwnedPath(root, segments = []) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error("Invalid app storage directory");
  const base = realpathSync(root);
  let current = base;
  for (const segment of segments) {
    if (!isPortableSegment(segment)) throw new Error("Invalid app directory name");
    current = join(current, segment);
    mkdirSync(current, { recursive: true, mode: 0o700 });
    if (!lstatSync(current).isDirectory() || !isInside(base, realpathSync(current))) {
      throw new Error("App directory escapes its storage root");
    }
  }
  return current;
}

/** @param {string} file */
function assertRegularFileOrMissing(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("Invalid app storage file");
}

module.exports = { isAppId, isPortableSegment, isInside, ensureOwnedPath, assertRegularFileOrMissing };
