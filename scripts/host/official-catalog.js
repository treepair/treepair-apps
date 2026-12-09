"use strict";

const { createHash } = require("node:crypto");
const { isAppId } = require("./app-paths");
const { validatePermissions } = require("./manifest");

const OFFICIAL_APPS_REPOSITORY = "https://github.com/treepair/treepair-apps";
const STABLE_VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 1536 * 1024;
const MAX_SCREENSHOTS = 6;
const SCREENSHOT_NAME = /^[a-z0-9][a-z0-9-]*\.(?:png|webp)$/;
const SCOPES = new Set(["global", "workspace", "conversation"]);
const MAX_NAME = 80;
const MAX_DESCRIPTION = 500;

function checkShape(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid official catalog record");
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw new Error("Missing official catalog field: " + key);
  }
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) throw new Error("Unexpected official catalog field: " + key);
  }
}

function assertVersion(version) {
  if (typeof version !== "string" || !STABLE_VERSION.test(version)) throw new Error("Invalid official catalog version");
  return version;
}

function compareVersions(first, second) {
  const left = first.split(".").map(Number);
  const right = second.split(".").map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function isText(value, max) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function validateRelease(release, id, seen) {
  checkShape(release, ["version", "minHostVersion", "sha256"], ["maxHostVersionExclusive"]);
  const version = assertVersion(release.version);
  const minHostVersion = assertVersion(release.minHostVersion);
  const maxHostVersionExclusive = Object.hasOwn(release, "maxHostVersionExclusive")
    ? assertVersion(release.maxHostVersionExclusive) : null;
  if (maxHostVersionExclusive && compareVersions(minHostVersion, maxHostVersionExclusive) >= 0) {
    throw new Error("Invalid official app host version range: " + id);
  }
  if (typeof release.sha256 !== "string" || !SHA256.test(release.sha256)) {
    throw new Error("Invalid official app SHA-256: " + id);
  }
  if (seen.has(version)) throw new Error("Duplicate official app version: " + id);
  seen.add(version);
  return { version, minHostVersion, maxHostVersionExclusive, sha256: release.sha256 };
}

function validateOfficialCatalog(raw) {
  checkShape(raw, ["schemaVersion", "repository", "apps"]);
  if (raw.schemaVersion !== 1 || raw.repository !== OFFICIAL_APPS_REPOSITORY || !Array.isArray(raw.apps)) {
    throw new Error("Invalid official apps catalog");
  }
  const seen = new Set();
  const apps = raw.apps.map(app => {
    checkShape(app, ["id", "name", "description", "scope", "preinstall", "permissions", "releases"], ["screenshots"]);
    const screenshots = app.screenshots ?? [];
    if (!Array.isArray(screenshots) || screenshots.length > MAX_SCREENSHOTS || new Set(screenshots).size !== screenshots.length ||
        !screenshots.every(name => typeof name === "string" && SCREENSHOT_NAME.test(name))) {
      throw new Error("Invalid official app screenshots: " + app.id);
    }
    if (!isAppId(app.id) || seen.has(app.id) || typeof app.preinstall !== "boolean" ||
        !isText(app.name, MAX_NAME) || !isText(app.description, MAX_DESCRIPTION) || !SCOPES.has(app.scope) ||
        !Array.isArray(app.releases) || !app.releases.length) {
      throw new Error("Invalid or duplicate official app entry");
    }
    seen.add(app.id);
    const versions = new Set();
    const releases = app.releases.map(release => validateRelease(release, app.id, versions));
    releases.sort((left, right) => compareVersions(right.version, left.version));
    return { id: app.id, name: app.name, description: app.description, scope: app.scope, preinstall: app.preinstall, permissions: validatePermissions(app.permissions), screenshots, releases };
  });
  return { schemaVersion: 1, repository: OFFICIAL_APPS_REPOSITORY, apps };
}

// PNG and WebP only, checked by content: the file name alone says nothing about the bytes.
function screenshotMediaType(bytes) {
  if (bytes.length > 12 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function selectOfficialRelease(app, hostVersion) {
  assertVersion(hostVersion);
  return app.releases.find(release => compareVersions(hostVersion, release.minHostVersion) >= 0 &&
    (!release.maxHostVersionExclusive || compareVersions(hostVersion, release.maxHostVersionExclusive) < 0)) ?? null;
}

function officialPackageName(id, version) {
  if (!isAppId(id)) throw new Error("Invalid official app ID");
  return id + "-" + assertVersion(version) + ".zip";
}

function verifyOfficialPackage(bytes, release) {
  if (!Buffer.isBuffer(bytes) || createHash("sha256").update(bytes).digest("hex") !== release.sha256) {
    throw new Error("Official app package digest mismatch");
  }
  return bytes;
}

module.exports = { MAX_CATALOG_BYTES, MAX_PACKAGE_BYTES, MAX_SCREENSHOT_BYTES, screenshotMediaType, compareVersions, validateOfficialCatalog, selectOfficialRelease, officialPackageName, verifyOfficialPackage };
