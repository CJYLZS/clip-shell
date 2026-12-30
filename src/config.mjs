import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

export function getDataDir() {
  if (process.env.CLIP_SHELL_HOME && process.env.CLIP_SHELL_HOME.trim()) {
    return path.resolve(process.env.CLIP_SHELL_HOME.trim());
  }
  if (process.env.REMOTE_OPS_HOME && process.env.REMOTE_OPS_HOME.trim()) {
    return path.resolve(process.env.REMOTE_OPS_HOME.trim());
  }
  return path.join(REPO_ROOT, '.clip-shell');
}

function getConfigPath() {
  return path.join(getDataDir(), 'config.json');
}

export function getHistoryPath() {
  return path.join(getDataDir(), 'history.jsonl');
}

export function getCapturesDir() {
  return path.join(getDataDir(), 'captures');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function loadConfig() {
  const cfgPath = getConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return { defaultProfile: null, profiles: {} };
  }
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      defaultProfile: parsed?.defaultProfile ?? null,
      profiles: parsed?.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
    };
  } catch (err) {
    throw new Error(`Failed to read config at ${cfgPath}: ${err.message}`);
  }
}

export function saveConfig(cfg) {
  const dir = getDataDir();
  ensureDir(dir);
  const cfgPath = getConfigPath();
  const tmpPath = `${cfgPath}.tmp.${process.pid}.${Date.now()}`;
  const data = JSON.stringify(
    {
      defaultProfile: cfg?.defaultProfile ?? null,
      profiles: cfg?.profiles ?? {},
    },
    null,
    2,
  );
  fs.writeFileSync(tmpPath, `${data}\n`, 'utf8');
  fs.renameSync(tmpPath, cfgPath);
  return cfgPath;
}

export function setProfile(name, profile, { setDefault = false, clearFields = [] } = {}) {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw new Error('Profile name is required');
  const cfg = loadConfig();
  cfg.profiles[trimmed] = {
    ...(cfg.profiles[trimmed] || {}),
    ...profile,
    updatedAt: new Date().toISOString(),
  };
  for (const key of clearFields) {
    delete cfg.profiles[trimmed][key];
  }
  if (setDefault || !cfg.defaultProfile) {
    cfg.defaultProfile = trimmed;
  }
  saveConfig(cfg);
  return { name: trimmed, profile: cfg.profiles[trimmed], isDefault: cfg.defaultProfile === trimmed };
}

export function deleteProfile(name) {
  const trimmed = String(name || '').trim();
  const cfg = loadConfig();
  if (!Object.prototype.hasOwnProperty.call(cfg.profiles, trimmed)) {
    return false;
  }
  delete cfg.profiles[trimmed];
  if (cfg.defaultProfile === trimmed) {
    const remaining = Object.keys(cfg.profiles);
    cfg.defaultProfile = remaining.length > 0 ? remaining[0] : null;
  }
  saveConfig(cfg);
  return true;
}

export function useProfile(name) {
  const trimmed = String(name || '').trim();
  const cfg = loadConfig();
  if (!Object.prototype.hasOwnProperty.call(cfg.profiles, trimmed)) {
    throw new Error(`Profile not found: ${trimmed}`);
  }
  cfg.defaultProfile = trimmed;
  saveConfig(cfg);
  return cfg.profiles[trimmed];
}

export function getProfile(name) {
  const cfg = loadConfig();
  const target = name || cfg.defaultProfile;
  if (!target) return null;
  const p = cfg.profiles[target];
  if (!p) {
    if (name) throw new Error(`Profile not found: ${name}`);
    return null;
  }
  return { name: target, ...p };
}

export function appendHistory(entry) {
  const dir = getDataDir();
  ensureDir(dir);
  const record = {
    ts: new Date().toISOString(),
    ...entry,
  };
  fs.appendFileSync(getHistoryPath(), `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

export function readHistory(limit = 20) {
  const histPath = getHistoryPath();
  if (!fs.existsSync(histPath)) return [];
  const raw = fs.readFileSync(histPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 20;
  return lines.slice(-n).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { raw: line };
    }
  });
}

export function makeCapturePath(prefix = 'capture') {
  const dir = getCapturesDir();
  ensureDir(dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safe = String(prefix || 'capture').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(dir, `${safe}-${stamp}.png`);
}
