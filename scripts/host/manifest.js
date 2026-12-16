"use strict";

const net = require("node:net");

const { isAppId } = require("./app-paths");
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const IDENTIFIER_RE = /^[a-z][a-z0-9_]{1,40}$/;
const COMMAND_ID_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VALID_SCOPES = new Set(["global", "workspace", "conversation"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertNonEmptyString(value, field, maxLen) {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} must not be empty`);
  if (maxLen && trimmed.length > maxLen) throw new Error(`${field} must be at most ${maxLen} characters`);
  return trimmed;
}

function assertSafeRelativePath(value, field, allowedExtensions) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty relative path`);
  if (value.includes("\0")) throw new Error(`${field} contains an invalid null byte`);
  if (value.startsWith("/") || value.includes("\\")) throw new Error(`${field} must be a forward-slash relative path`);
  if (/^[a-zA-Z]:/.test(value)) throw new Error(`${field} must not contain a drive prefix`);

  const segments = value.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new Error(`${field} contains an unsafe path segment`);
    }
  }

  if (allowedExtensions) {
    const lower = value.toLowerCase();
    const ok = allowedExtensions.some((ext) => lower.endsWith(ext));
    if (!ok) throw new Error(`${field} must end with ${allowedExtensions.join(" or ")}`);
  }
  return value;
}

function assertValidDomain(value, field) {
  if (typeof value !== "string") throw new Error(`${field} entries must be strings`);
  const host = value.trim().toLowerCase();
  if (!host || host.length > 253) throw new Error(`${field} contains an invalid hostname`);
  if (/[:/?#@*\s\[\]]/.test(host)) throw new Error(`${field} hostname must not include protocol, port, path, or wildcard: ${value}`);
  if (host === "localhost" || host.endsWith(".localhost")) throw new Error(`${field} must not target localhost`);
  if (net.isIP(host) !== 0) throw new Error(`${field} must not use an IP literal: ${value}`);

  const labels = host.split(".");
  if (labels.length < 2) throw new Error(`${field} must be a qualified hostname: ${value}`);
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) throw new Error(`${field} contains an invalid hostname label: ${value}`);
  }
  if (/^\d+$/.test(labels[labels.length - 1])) throw new Error(`${field} contains an invalid numeric TLD: ${value}`);
  return host;
}

function normalizeDomainList(list, field) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`${field} must be an array`);
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const host = assertValidDomain(entry, field);
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}

function assertOptionalBoolean(obj, key, field) {
  if (obj[key] === undefined) return false;
  if (typeof obj[key] !== "boolean") throw new Error(`${field}.${key} must be a boolean`);
  return obj[key];
}

// Extensions a workspace app may store in the project folder: plain data formats only, never anything the host or a browser would execute.
const FILE_EXTENSIONS = new Set([".excalidraw", ".json", ".txt", ".md", ".csv"]);
const FILE_LIMITS = {
  maxFileBytes: { default: 5 * 1024 * 1024, max: 25 * 1024 * 1024 },
  maxTotalBytes: { default: 50 * 1024 * 1024, max: 500 * 1024 * 1024 },
  maxFiles: { default: 200, max: 2000 },
};

function validateFilesPermission(raw) {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) throw new Error("permissions.storage.files must be an object");
  if (!Array.isArray(raw.extensions) || raw.extensions.length === 0 || raw.extensions.length > FILE_EXTENSIONS.size) {
    throw new Error("permissions.storage.files.extensions must be a non-empty list");
  }
  const extensions = [];
  for (const entry of raw.extensions) {
    if (typeof entry !== "string" || !FILE_EXTENSIONS.has(entry)) {
      throw new Error(`permissions.storage.files.extensions has an extension that is not allowed: ${String(entry).slice(0, 20)}`);
    }
    if (!extensions.includes(entry)) extensions.push(entry);
  }
  const files = { extensions };
  for (const [key, limit] of Object.entries(FILE_LIMITS)) {
    const value = raw[key] === undefined ? limit.default : raw[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > limit.max) {
      throw new Error(`permissions.storage.files.${key} must be an integer between 1 and ${limit.max}`);
    }
    files[key] = value;
  }
  if (files.maxFileBytes > files.maxTotalBytes) throw new Error("permissions.storage.files.maxFileBytes must not exceed maxTotalBytes");
  return files;
}

function validatePermissions(rawPermissions) {
  if (rawPermissions !== undefined && !isPlainObject(rawPermissions)) {
    throw new Error("permissions must be an object");
  }
  const perms = rawPermissions || {};

  const storageRaw = perms.storage === undefined ? {} : perms.storage;
  if (!isPlainObject(storageRaw)) throw new Error("permissions.storage must be an object");

  const networkRaw = perms.network === undefined ? {} : perms.network;
  if (!isPlainObject(networkRaw)) throw new Error("permissions.network must be an object");
  const networkDomains = normalizeDomainList(networkRaw.domains, "permissions.network.domains");
  const networkSet = new Set(networkDomains);

  const embedsRaw = perms.embeds === undefined ? {} : perms.embeds;
  if (!isPlainObject(embedsRaw)) throw new Error("permissions.embeds must be an object");
  const embedDomains = normalizeDomainList(embedsRaw.domains, "permissions.embeds.domains");

  const secretsRaw = perms.secrets === undefined ? [] : perms.secrets;
  if (!Array.isArray(secretsRaw)) throw new Error("permissions.secrets must be an array");
  const secretNames = new Set();
  const secrets = secretsRaw.map((item, idx) => {
    if (!isPlainObject(item)) throw new Error(`permissions.secrets[${idx}] must be an object`);
    const name = assertNonEmptyString(item.name, `permissions.secrets[${idx}].name`, 41);
    if (!IDENTIFIER_RE.test(name)) throw new Error(`permissions.secrets[${idx}].name is invalid: ${name}`);
    if (secretNames.has(name)) throw new Error(`Duplicate secret name: ${name}`);
    secretNames.add(name);

    const label = assertNonEmptyString(item.label, `permissions.secrets[${idx}].label`, 80);
    const domains = normalizeDomainList(item.domains, `permissions.secrets[${idx}].domains`);
    if (domains.length === 0) throw new Error(`Secret "${name}" must declare at least one domain`);
    for (const domain of domains) {
      if (!networkSet.has(domain)) {
        throw new Error(`Secret "${name}" domain "${domain}" must also be listed in permissions.network.domains`);
      }
    }
    return { name, label, domains };
  });

  const chatRaw = perms.chat === undefined ? {} : perms.chat;
  if (!isPlainObject(chatRaw)) throw new Error("permissions.chat must be an object");

  const terminalRaw = perms.terminal === undefined ? {} : perms.terminal;
  if (!isPlainObject(terminalRaw)) throw new Error("permissions.terminal must be an object");

  const agentRaw = perms.agent === undefined ? {} : perms.agent;
  if (!isPlainObject(agentRaw)) throw new Error("permissions.agent must be an object");

  const files = validateFilesPermission(storageRaw.files);
  return {
    storage: {
      kv: assertOptionalBoolean(storageRaw, "kv", "permissions.storage"),
      sqlite: assertOptionalBoolean(storageRaw, "sqlite", "permissions.storage"),
      ...(files ? { files } : {}),
    },
    network: { domains: networkDomains },
    embeds: { domains: embedDomains },
    secrets,
    chat: { send: assertOptionalBoolean(chatRaw, "send", "permissions.chat") },
    terminal: { send: assertOptionalBoolean(terminalRaw, "send", "permissions.terminal") },
    agent: {
      promptCommands: assertOptionalBoolean(agentRaw, "promptCommands", "permissions.agent"),
      tools: assertOptionalBoolean(agentRaw, "tools", "permissions.agent"),
    },
  };
}

function validatePromptCommands(rawCommands, allowed) {
  if (rawCommands === undefined) return [];
  if (!Array.isArray(rawCommands)) throw new Error("promptCommands must be an array");
  if (rawCommands.length > 0 && !allowed) {
    throw new Error("promptCommands requires permissions.agent.promptCommands to be true");
  }
  const seenIds = new Set();
  return rawCommands.map((cmd, idx) => {
    if (!isPlainObject(cmd)) throw new Error(`promptCommands[${idx}] must be an object`);
    const id = assertNonEmptyString(cmd.id, `promptCommands[${idx}].id`, 41);
    if (!COMMAND_ID_RE.test(id)) throw new Error(`promptCommands[${idx}].id is invalid: ${id}`);
    if (seenIds.has(id)) throw new Error(`Duplicate promptCommand id: ${id}`);
    seenIds.add(id);

    const label = assertNonEmptyString(cmd.label, `promptCommands[${idx}].label`, 60);
    const prefix = assertNonEmptyString(cmd.prefix, `promptCommands[${idx}].prefix`, 120);
    return { id, label, prefix };
  });
}

function validateAgentConfig(rawAgent, allowed) {
  if (rawAgent === undefined) return { instructions: "", tools: [] };
  if (!isPlainObject(rawAgent)) throw new Error("agent must be an object");

  const hasInstructions = rawAgent.instructions !== undefined && rawAgent.instructions !== "";
  const rawTools = rawAgent.tools === undefined ? [] : rawAgent.tools;
  if (!Array.isArray(rawTools)) throw new Error("agent.tools must be an array");
  if ((hasInstructions || rawTools.length > 0) && !allowed) {
    throw new Error("agent configuration requires permissions.agent.tools to be true");
  }

  let instructions = "";
  if (rawAgent.instructions !== undefined) {
    if (typeof rawAgent.instructions !== "string") throw new Error("agent.instructions must be a string");
    instructions = rawAgent.instructions.trim();
    if (instructions.length > 300) throw new Error("agent.instructions must be at most 300 characters");
  }

  const seenTools = new Set();
  const tools = rawTools.map((tool, idx) => {
    if (!isPlainObject(tool)) throw new Error(`agent.tools[${idx}] must be an object`);
    const name = assertNonEmptyString(tool.name, `agent.tools[${idx}].name`, 41);
    if (!IDENTIFIER_RE.test(name)) throw new Error(`agent.tools[${idx}].name is invalid: ${name}`);
    if (seenTools.has(name)) throw new Error(`Duplicate agent tool name: ${name}`);
    seenTools.add(name);

    const description = assertNonEmptyString(tool.description, `agent.tools[${idx}].description`, 240);
    const readOnly = assertOptionalBoolean(tool, "readOnly", `agent.tools[${idx}]`);

    if (tool.inputSchema !== undefined && !isPlainObject(tool.inputSchema)) {
      throw new Error(`agent.tools[${idx}].inputSchema must be an object`);
    }
    const inputSchema = tool.inputSchema ? structuredClone(tool.inputSchema) : { type: "object", properties: {} };

    const normalized = { name, description, readOnly, inputSchema };
    if (tool.sql !== undefined) {
      normalized.sql = assertNonEmptyString(tool.sql, `agent.tools[${idx}].sql`, 4000);
    }
    if (tool.kvOp !== undefined) {
      if (!isPlainObject(tool.kvOp)) throw new Error(`agent.tools[${idx}].kvOp must be an object`);
      normalized.kvOp = structuredClone(tool.kvOp);
    }
    return normalized;
  });

  return { instructions, tools };
}

function validateManifest(raw) {
  if (!isPlainObject(raw)) throw new Error("Manifest must be a JSON object");
  if (raw.schemaVersion !== 1) throw new Error("Manifest schemaVersion must be 1");

  const id = assertNonEmptyString(raw.id, "id", 41);
  if (!isAppId(id)) throw new Error(`Manifest id is invalid: ${id}`);

  const name = assertNonEmptyString(raw.name, "name", 60);
  const version = assertNonEmptyString(raw.version, "version", 64);
  if (!VERSION_RE.test(version)) throw new Error(`Manifest version must follow semver: ${version}`);

  if (typeof raw.scope !== "string" || !VALID_SCOPES.has(raw.scope)) {
    throw new Error("Manifest scope must be global, workspace, or conversation");
  }

  const entry = assertSafeRelativePath(raw.entry, "entry", [".html"]);

  let shortName = name;
  if (raw.shortName !== undefined && raw.shortName !== null) {
    shortName = assertNonEmptyString(raw.shortName, "shortName", 20);
  }

  let description = "";
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") throw new Error("description must be a string");
    description = raw.description.trim();
    if (description.length > 240) throw new Error("description must be at most 240 characters");
  }

  let icon = null;
  if (raw.icon !== undefined && raw.icon !== null) {
    icon = assertSafeRelativePath(raw.icon, "icon", [".svg", ".png"]);
  }

  const permissions = validatePermissions(raw.permissions);
  if (permissions.storage.files && raw.scope !== "workspace") throw new Error("permissions.storage.files requires the workspace scope");
  const promptCommands = validatePromptCommands(raw.promptCommands, permissions.agent.promptCommands);
  const agent = validateAgentConfig(raw.agent, permissions.agent.tools);

  const normalized = {
    schemaVersion: 1,
    id,
    name,
    shortName,
    version,
    description,
    scope: raw.scope,
    entry,
    icon,
    permissions,
  };
  if (promptCommands.length > 0) normalized.promptCommands = promptCommands;
  if (agent.instructions || agent.tools.length > 0) normalized.agent = agent;
  return normalized;
}

function emptyPermissions() {
  return {
    storage: { kv: false, sqlite: false },
    network: { domains: [] },
    embeds: { domains: [] },
    secrets: [],
    chat: { send: false },
    terminal: { send: false },
    agent: { promptCommands: false, tools: false },
  };
}

function diffPermissions(oldPerms, newPerms) {
  const prev = oldPerms ? validatePermissions(oldPerms) : emptyPermissions();
  const next = newPerms ? validatePermissions(newPerms) : emptyPermissions();
  const added = [];

  if (!prev.storage.kv && next.storage.kv) added.push("storage.kv");
  if (!prev.storage.sqlite && next.storage.sqlite) added.push("storage.sqlite");

  const prevFiles = prev.storage.files;
  const nextFiles = next.storage.files;
  if (nextFiles) {
    if (!prevFiles) added.push("storage.files");
    for (const extension of nextFiles.extensions) {
      if (prevFiles && !prevFiles.extensions.includes(extension)) added.push(`storage.files:${extension}`);
    }
    if (prevFiles && Object.keys(FILE_LIMITS).some(key => nextFiles[key] > prevFiles[key])) added.push("storage.files:quota");
  }

  const prevNet = new Set(prev.network.domains);
  for (const domain of next.network.domains) {
    if (!prevNet.has(domain)) added.push(`network:${domain}`);
  }

  const prevEmbeds = new Set(prev.embeds.domains);
  for (const domain of next.embeds.domains) {
    if (!prevEmbeds.has(domain)) added.push(`embeds:${domain}`);
  }

  const prevSecrets = new Map(prev.secrets.map((s) => [s.name, new Set(s.domains)]));
  for (const secret of next.secrets) {
    const existingDomains = prevSecrets.get(secret.name);
    if (!existingDomains) {
      added.push(`secrets:${secret.name}`);
      continue;
    }
    for (const domain of secret.domains) {
      if (!existingDomains.has(domain)) added.push(`secrets:${secret.name}:${domain}`);
    }
  }

  if (!prev.chat.send && next.chat.send) added.push("chat.send");
  if (!prev.terminal.send && next.terminal.send) added.push("terminal.send");
  if (!prev.agent.promptCommands && next.agent.promptCommands) added.push("agent.promptCommands");
  if (!prev.agent.tools && next.agent.tools) added.push("agent.tools");

  return added;
}

module.exports = {
  validateManifest,
  validatePermissions,
  diffPermissions,
};
