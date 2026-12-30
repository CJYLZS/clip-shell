#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteProfile,
  getProfile,
  loadConfig,
  setProfile,
  useProfile,
} from '../src/config.mjs';
import {
  remoteEdit,
  remoteLs,
  remotePull,
  remotePush,
  remoteRead,
  remoteSearch,
  remoteWrite,
} from '../src/ops.mjs';
import { formatOutput } from '../src/protocol.mjs';
import {
  ALLOWED_PASTE_MODES,
  capture,
  clipboardGet,
  clipboardSet,
  execCommand,
  history,
  keys,
  listWindows,
  probe,
  resolveSshConfig,
} from '../src/runner.mjs';
import { cancelRemoteBridge, getDaemonStatus, restartDaemon, setupRemoteDaemon, startDaemon, stopDaemon } from '../src/win32.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const BOOL_FLAGS = new Set([
  'json',
  'default',
  'no-enter',
  'allow-dangerous',
  'no-restore-clipboard',
  'no-capture-on-timeout',
  'no-focus',
  'help',
  'all',
  'fixed',
  'ignore-case',
  'raw-eol',
  'allow-non-linux',
  'force-window',
  'create-only',
  'no-mkdirp',
  'clear-cwd',
  'clear-allow-non-linux',
  'clear-ssh-identity',
  'clear-ssh-remote-dir',
  'clear-ssh-task-name',
  'clear-ssh-connect-timeout',
  'remote',
]);

const SHORT_VALUE_FLAGS = { t: 'target', p: 'profile' };
const SHORT_BOOL_FLAGS = { h: 'help', F: 'fixed', i: 'ignore-case' };

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (BOOL_FLAGS.has(key) || next === undefined || next.startsWith('--') || next.startsWith('-')) {
          // Note: a following single-dash token (e.g. -t) also means this flag
          // has no value; value flags below only consume non-dash next tokens,
          // except negative numbers handled by the LONG flag branch callers
          // passing --flag=-5 form.
          if (!BOOL_FLAGS.has(key) && next !== undefined && !next.startsWith('-')) {
            flags[key] = next;
            i++;
          } else {
            flags[key] = true;
          }
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else if (a.startsWith('-') && a.length > 1) {
      const body = a.slice(1);
      let consumed = false;
      for (let j = 0; j < body.length; j++) {
        const ch = body[j];
        if (SHORT_BOOL_FLAGS[ch]) {
          flags[SHORT_BOOL_FLAGS[ch]] = true;
          continue;
        }
        if (SHORT_VALUE_FLAGS[ch]) {
          const key = SHORT_VALUE_FLAGS[ch];
          let rest = body.slice(j + 1);
          if (rest.startsWith('=')) rest = rest.slice(1);
          if (rest) {
            flags[key] = rest;
          } else if (i + 1 < argv.length) {
            flags[key] = argv[++i];
          } else {
            flags[key] = true;
          }
          consumed = true;
          break;
        }
        positional.push(a);
        consumed = true;
        break;
      }
      void consumed;
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE_ERROR';
  return err;
}

function numFlag(flags, key, fallback) {
  return flags[key] !== undefined ? Number(flags[key]) : fallback;
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function out(data, flags, renderText) {
  if (flags.json) {
    console.log(JSON.stringify(data));
  } else {
    console.log(renderText());
  }
}

const TARGET_HELP = `[--target <spec> | -t <spec>] [--profile <name> | -p <name>] [--window <pattern>] [--hwnd <n>]
                   [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>]
                   [--ssh-task-name <name>] [--ssh-connect-timeout <sec>]
                   [--shell linux-osc52|linux-copy|powershell] [--paste shift-insert|ctrl-v|ctrl-shift-v]
                   [--paste-delay-ms <ms>] [--enter-delay-ms <ms>] [--cwd <dir>] [--allow-non-linux] [--force-window]
                   [--copy-keys <specs>] [--json]
  Target spec: <n> via --hwnd, a profile name, a RustDesk id / title substring / /regex/, or hwnd:<n>.`;

const GENERAL_HELP = `clip-shell — pure-SSH nested terminal bridge (Session-1 daemon on Machine A over SSH tunnels; zero local desktop automation)

Usage:
  clip-shell windows [--filter <pattern>] ${'[--ssh <user@host>] [--profile <name>]'} [--json]
  clip-shell profile set <name> --window <pattern> [--hwnd <n>] [--paste ...] [--shell ...]
                        [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>]
                        [--ssh-task-name <name>] [--ssh-connect-timeout <sec>]
                        [--clear-ssh-identity] [--clear-ssh-remote-dir] [--clear-ssh-task-name] [--clear-ssh-connect-timeout]
                        [--paste-delay-ms <ms>] [--enter-delay-ms <ms>] [--cwd <dir>] [--clear-cwd]
                        [--allow-non-linux] [--clear-allow-non-linux]
                        [--copy-keys ctrl+shift+a,ctrl+shift+c]
  clip-shell profile list | show [name] | use <name> | delete <name>
  clip-shell probe ${TARGET_HELP}
  clip-shell exec ${TARGET_HELP}
                   [--cmd <str> | --command-file <path> | --base64 <b64> | stdin]
                   [--timeout 20] [--max-bytes 48000] [--max-chars 16000] [--truncate middle|tail|head]
                   [--raw-eol] [--out-file <local>]
                   [--no-enter] [--allow-dangerous] [--no-restore-clipboard] [--no-capture-on-timeout]
  clip-shell capture ${TARGET_HELP}
                   [--out <path>] [--no-focus]
  clip-shell keys ${TARGET_HELP} <key-spec> [--delay-ms <ms>]
  clip-shell ls [path] ${TARGET_HELP} [--all] [--limit <n>]
  clip-shell read <path> ${TARGET_HELP} [--start <line>] [--end <line>] [--max-chars <n>]
  clip-shell write <path> ${TARGET_HELP} [--file <local> | stdin] [--create-only] [--expected-version <v>] [--raw-eol] [--no-mkdirp]
  clip-shell edit <path> ${TARGET_HELP} [--file <local-json> | stdin] [--expected-version <v>]
  clip-shell search <pattern> [path] ${TARGET_HELP} [--glob <pat>] [-F|--fixed] [-i|--ignore-case] [--max-results <n>] [--timeout <sec>]
  clip-shell grep <pattern> [path] (alias of search)
  clip-shell pull <remote-path> [local-path] ${TARGET_HELP} [--max-bytes <n> | --max-transfer-bytes <n>]
  clip-shell push <local-path> <remote-path> ${TARGET_HELP} [--create-only] [--expected-version <v>] [--no-mkdirp] [--max-bytes <n>]
  clip-shell remote setup [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--ssh-task-name <name>] [--ssh-connect-timeout <sec>] [--json]
  clip-shell daemon status|start|stop|restart ${'[--ssh <user@host>] [--profile <name>] [--remote]'} [--json]
  clip-shell clipboard get | set [--file <path> | <text> | stdin] [--ssh <user@host>] [--profile <name>]
  clip-shell history [--limit 20] [--json]
  clip-shell install-shim [--bin-dir <dir>]
  clip-shell uninstall-shim [--bin-dir <dir>]
  clip-shell help [command]

Short flags: -t/--target <spec>, -p/--profile <name>, -F/--fixed, -i/--ignore-case, -h/--help.
Exit codes: 0 success (incl. search with 0 matches), 1 remote failure/blocked/refusal, 2 usage/bridge error.`;

const COMMAND_HELP = {
  windows: `clip-shell windows [--filter <pattern>] [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--profile <name>] [--json]\n\nList visible windows on Machine A (via the SSH-tunneled Session-1 daemon).`,
  profile: `clip-shell profile set <name> --ssh <user@host> (--window <pattern> | --hwnd <n>) [--paste ...] [--shell ...]\n                        [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--ssh-task-name <name>]\n                        [--ssh-connect-timeout <sec>] [--clear-ssh-identity] [--clear-ssh-remote-dir]\n                        [--clear-ssh-task-name] [--clear-ssh-connect-timeout]\n                        [--paste-delay-ms <ms>] [--enter-delay-ms <ms>] [--cwd <dir>] [--clear-cwd]\n                        [--allow-non-linux] [--clear-allow-non-linux] [--copy-keys <specs>] [--default]\nclip-shell profile list | show [name] | use <name> | delete <name>`,
  probe: `clip-shell probe ${TARGET_HELP}\n                   [--timeout 10]`,
  exec: `clip-shell exec ${TARGET_HELP}\n                   [--cmd <str> | --command-file <path> | --base64 <b64> | stdin]\n                   (exactly one command source; stdin is used when none is given)\n                   [--timeout 20] [--max-bytes 48000] [--max-chars 16000] [--truncate middle|tail|head]\n                   [--raw-eol] [--out-file <local>] [--no-enter] [--allow-dangerous]\n                   [--no-restore-clipboard] [--no-capture-on-timeout]`,
  capture: `clip-shell capture ${TARGET_HELP}\n                   [--out <path>] [--no-focus]`,
  keys: `clip-shell keys ${TARGET_HELP} <key-spec> [--delay-ms <ms>]`,
  clipboard: `clip-shell clipboard get | set [--file <path> | <text> | stdin] [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--profile <name>]`,
  history: `clip-shell history [--limit 20] [--json]`,
  ls: `clip-shell ls [path] ${TARGET_HELP}\n                   [--all] [--limit <n>]`,
  read: `clip-shell read <path> ${TARGET_HELP}\n                   [--start <line>] [--end <line>] [--max-chars <n>]`,
  write: `clip-shell write <path> ${TARGET_HELP}\n                   [--file <local> | stdin] [--create-only] [--expected-version <v>] [--raw-eol] [--no-mkdirp]`,
  edit: `clip-shell edit <path> ${TARGET_HELP}\n                   [--file <local-json> | stdin] [--expected-version <v>]\n                   Edits JSON: {"edits":[{"target":"...","replacement":"...","replaceAll":false}]} or a single {"target":"...","replacement":"..."}`,
  search: `clip-shell search <pattern> [path] ${TARGET_HELP}\n                   [--glob <pat>] [-F|--fixed] [-i|--ignore-case] [--max-results <n>] [--timeout <sec>]\nclip-shell grep <pattern> [path] (alias of search)`,
  grep: `clip-shell grep <pattern> [path] ${TARGET_HELP}\n                   [--glob <pat>] [-F|--fixed] [-i|--ignore-case] [--max-results <n>] [--timeout <sec>]\nclip-shell search <pattern> [path] (alias of grep)`,
  pull: `clip-shell pull <remote-path> [local-path] ${TARGET_HELP}\n                   [--max-bytes <n> | --max-transfer-bytes <n>] [--chunk-bytes <n>]`,
  push: `clip-shell push <local-path> <remote-path> ${TARGET_HELP}\n                   [--create-only] [--expected-version <v>] [--no-mkdirp] [--max-bytes <n> | --max-transfer-bytes <n>] [--chunk-bytes <n>]`,
  remote: `clip-shell remote setup [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--ssh-task-name <name>] [--ssh-connect-timeout <sec>] [--profile <name>] [--json]\n\nCompile the Session-1 daemon locally, upload it to Machine A over SSH, install the interactive scheduled task, and establish the local SSH tunnel.`,
  daemon: `clip-shell daemon status|start|stop|restart [--ssh <user@host>] [--ssh-port <n>] [--ssh-identity <path>] [--ssh-remote-dir <dir>] [--profile <name>] [--remote] [--json]\n\nStatus/start manage the local SSH tunnel; stop|restart accept --remote to also shut down the remote daemon. Missing SSH exits 2 with SSH_REQUIRED.`,
  'install-shim': `clip-shell install-shim [--bin-dir <dir>]`,
  'uninstall-shim': `clip-shell uninstall-shim [--bin-dir <dir>]`,
};

function printHelp(topic) {
  if (topic && COMMAND_HELP[topic]) {
    console.log(COMMAND_HELP[topic]);
    return;
  }
  console.log(GENERAL_HELP);
}

function installShim(binDir) {
  const dir = binDir ? path.resolve(binDir) : path.join(os.homedir(), '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const cliScript = path.join(REPO_ROOT, 'bin', 'clip-shell.mjs');
  const mcpScript = path.join(REPO_ROOT, 'bin', 'clip-shell-mcp.mjs');
  const cliCmd = path.join(dir, 'clip-shell.cmd');
  const mcpCmd = path.join(dir, 'clip-shell-mcp.cmd');
  fs.writeFileSync(cliCmd, `@echo off\r\nnode "${cliScript}" %*\r\n`, 'ascii');
  fs.writeFileSync(mcpCmd, `@echo off\r\nnode "${mcpScript}" %*\r\n`, 'ascii');
  return { binDir: dir, cliCmd, mcpCmd };
}

function uninstallShim(binDir) {
  const dir = binDir ? path.resolve(binDir) : path.join(os.homedir(), '.local', 'bin');
  const removed = [];
  for (const name of ['clip-shell.cmd', 'clip-shell-mcp.cmd']) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      removed.push(p);
    }
  }
  return { binDir: dir, removed };
}

function targetOpts(flags) {
  return {
    target: flags.target || undefined,
    profile: flags.profile || undefined,
    window: flags.window || undefined,
    hwnd: flags.hwnd !== undefined ? Number(flags.hwnd) : undefined,
    shell: flags.shell || undefined,
    paste: flags.paste || undefined,
    pasteDelayMs: flags['paste-delay-ms'] !== undefined ? Number(flags['paste-delay-ms']) : undefined,
    enterDelayMs: flags['enter-delay-ms'] !== undefined ? Number(flags['enter-delay-ms']) : undefined,
    copyKeys: flags['copy-keys'] || undefined,
    cwd: flags.cwd || undefined,
    allowNonLinux: Boolean(flags['allow-non-linux']),
    forceWindow: Boolean(flags['force-window']),
    ...sshOptsFromFlags(flags),
  };
}

function sshOptsFromFlags(flags) {
  return {
    ssh: flags.ssh || undefined,
    sshPort: flags['ssh-port'] !== undefined ? Number(flags['ssh-port']) : undefined,
    sshIdentity: flags['ssh-identity'] || undefined,
    sshRemoteDir: flags['ssh-remote-dir'] || undefined,
    sshTaskName: flags['ssh-task-name'] || undefined,
    sshConnectTimeoutSec: flags['ssh-connect-timeout'] !== undefined ? Number(flags['ssh-connect-timeout']) : undefined,
    sshStrictHostKeyChecking: flags['ssh-strict-host-key-checking'] || undefined,
  };
}

function resolveSshConfigForCmd(flags) {
  const profile = flags.profile ? getProfile(flags.profile) : getProfile(null);
  return resolveSshConfig(sshOptsFromFlags(flags), profile);
}

function validatePasteFlag(flags) {
  if (flags.paste !== undefined && flags.paste !== null && String(flags.paste).trim() !== '') {
    const mode = String(flags.paste).toLowerCase();
    if (!ALLOWED_PASTE_MODES.has(mode)) {
      throw usageError(`Invalid --paste "${flags.paste}" (expected shift-insert|ctrl-v|ctrl-shift-v)`);
    }
  }
}

function transferBytesFlag(flags) {
  if (flags['max-bytes'] !== undefined) return Number(flags['max-bytes']);
  if (flags['max-transfer-bytes'] !== undefined) return Number(flags['max-transfer-bytes']);
  return undefined;
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  // SIGINT/SIGTERM: best-effort /cancel to the remote daemon over the
  // existing tunnel (short timeout, never cold-probes a new one) so a
  // local cancel/kill does not leave the daemon's serialized UI thread
  // blocked in a clipboard wait until the exec timeout, stalling later
  // keys/capture/windows calls. A second signal exits immediately.
  let cancelFired = false;
  const onSignal = (signal) => {
    const exitCode = signal === 'SIGTERM' ? 143 : 130;
    if (cancelFired) process.exit(exitCode);
    cancelFired = true;
    (async () => {
      try {
        const cfg = resolveSshConfigForCmd(flags);
        let graceTimer = null;
        const grace = new Promise((resolveGrace) => {
          graceTimer = setTimeout(resolveGrace, 1800);
          if (typeof graceTimer.unref === 'function') graceTimer.unref();
        });
        await Promise.race([
          cancelRemoteBridge({ sshConfig: cfg }, { timeoutMs: 1500 }).catch(() => null),
          grace,
        ]);
        if (graceTimer) clearTimeout(graceTimer);
      } catch { /* no ssh config / tunnel: nothing to cancel */ }
      process.exit(exitCode);
    })();
  };
  const onSigInt = () => onSignal('SIGINT');
  const onSigTerm = () => onSignal('SIGTERM');
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);
  const cmd = positional[0];
  if (flags.help) {
    printHelp(cmd && cmd !== 'help' ? cmd : positional[1]);
    process.exit(0);
  }
  if (!cmd) {
    printHelp();
    process.exit(0);
  }
  if (cmd === 'help') {
    const topic = positional[1];
    if (topic && !COMMAND_HELP[topic]) {
      console.error(`error USAGE_ERROR\n---\nUnknown help topic: ${topic}. Run "clip-shell --help" for usage.`);
      process.exit(2);
    }
    printHelp(topic);
    process.exit(0);
  }

  switch (cmd) {
    case 'windows': {
      const wins = await listWindows({ ...targetOpts(flags), filter: flags.filter });
      out({ ok: true, windows: wins }, flags, () => {
        const lines = [`ok windows=${wins.length}`, 'hwnd | pid | process | bounds | title'];
        for (const w of wins) {
          lines.push(`${w.hwnd} | ${w.pid} | ${w.processName} | ${w.width}x${w.height}@${w.left},${w.top}${w.minimized ? ' (min)' : ''} | ${w.title}`);
        }
        return lines.join('\n');
      });
      break;
    }

    case 'profile': {
      const sub = positional[1];
      if (sub === 'set') {
        const name = positional[2];
        if (!name) throw new Error('profile set requires <name>');
        const profile = {};
        if (flags.window) profile.window = String(flags.window);
        if (flags.hwnd !== undefined) profile.hwnd = Number(flags.hwnd);
        if (flags.paste) profile.paste = String(flags.paste);
        if (flags.shell) profile.shell = String(flags.shell);
        if (flags['paste-delay-ms'] !== undefined) profile.pasteDelayMs = Number(flags['paste-delay-ms']);
        if (flags['enter-delay-ms'] !== undefined) profile.enterDelayMs = Number(flags['enter-delay-ms']);
        if (flags.cwd) profile.cwd = String(flags.cwd);
        if (flags['allow-non-linux']) profile.allowNonLinux = true;
        if (flags['copy-keys']) profile.copyKeys = String(flags['copy-keys']);
        if (flags.ssh) profile.ssh = String(flags.ssh);
        if (flags['ssh-port'] !== undefined) profile.sshPort = Number(flags['ssh-port']);
        if (flags['ssh-identity']) profile.sshIdentity = String(flags['ssh-identity']);
        if (flags['ssh-remote-dir']) profile.sshRemoteDir = String(flags['ssh-remote-dir']);
        if (flags['ssh-task-name']) profile.sshTaskName = String(flags['ssh-task-name']);
        if (flags['ssh-connect-timeout'] !== undefined) profile.sshConnectTimeoutSec = Number(flags['ssh-connect-timeout']);
        if (flags['ssh-strict-host-key-checking']) profile.sshStrictHostKeyChecking = String(flags['ssh-strict-host-key-checking']);
        const clearFields = [];
        if (flags['clear-ssh-identity']) clearFields.push('sshIdentity');
        if (flags['clear-ssh-remote-dir']) clearFields.push('sshRemoteDir');
        if (flags['clear-ssh-task-name']) clearFields.push('sshTaskName');
        if (flags['clear-ssh-connect-timeout']) clearFields.push('sshConnectTimeoutSec');
        if (flags['clear-cwd']) clearFields.push('cwd');
        if (flags['clear-allow-non-linux']) clearFields.push('allowNonLinux');
        const existing = loadConfig().profiles[name];
        if (!existing && (!profile.ssh || (!profile.window && profile.hwnd === undefined))) {
          throw new Error('profile set (new profile) requires --ssh <user@host> and --window <pattern> or --hwnd <n>');
        }
        const saved = setProfile(name, profile, { setDefault: Boolean(flags.default), clearFields });
        out({ ok: true, ...saved }, flags, () => `ok profile=${saved.name} default=${saved.isDefault} ${JSON.stringify(saved.profile)}`);
      } else if (sub === 'list') {
        const cfg = loadConfig();
        const names = Object.keys(cfg.profiles);
        out({ ok: true, ...cfg }, flags, () => {
          const lines = [`ok profiles=${names.length} default=${cfg.defaultProfile ?? 'none'}`, 'name | default | window | shell | paste | ssh'];
          for (const n of names) {
            const p = cfg.profiles[n];
            lines.push(`${n} | ${n === cfg.defaultProfile ? '*' : ''} | ${p.window ?? p.hwnd ?? ''} | ${p.shell ?? 'linux-osc52'} | ${p.paste ?? 'shift-insert'} | ${p.ssh ?? ''}`);
          }
          return lines.join('\n');
        });
      } else if (sub === 'show') {
        const p = getProfile(positional[2] || null);
        if (!p) throw new Error('No profile configured');
        out({ ok: true, profile: p }, flags, () => `ok profile=${p.name}\n${JSON.stringify(p, null, 2)}`);
      } else if (sub === 'use') {
        const name = positional[2];
        if (!name) throw new Error('profile use requires <name>');
        const p = useProfile(name);
        out({ ok: true, defaultProfile: name, profile: p }, flags, () => `ok default=${name}`);
      } else if (sub === 'delete') {
        const name = positional[2];
        if (!name) throw new Error('profile delete requires <name>');
        const ok = deleteProfile(name);
        out({ ok, deleted: ok ? name : null }, flags, () => (ok ? `ok deleted=${name}` : `error not_found=${name}`));
        if (!ok) process.exit(1);
      } else {
        throw new Error(`Unknown profile subcommand: ${sub}`);
      }
      break;
    }

    case 'probe': {
      validatePasteFlag(flags);
      const res = await probe({
        ...targetOpts(flags),
        timeoutSec: flags.timeout !== undefined ? Number(flags.timeout) : 10,
      });
      out(res, flags, () => {
        if (res.ok) {
          return `ok probe ${res.elapsedMs}ms shell=${res.shell} hwnd=${res.window.hwnd}\n---\n${res.output}`;
        }
        if (res.timedOut) {
          return `timeout ${res.elapsedMs}ms screenshot=${res.screenshotPath ?? 'none'}\n---\n${res.error}\n${res.hint ?? ''}`;
        }
        return `error ${res.code ?? 'PROBE_FAILED'}\n---\n${res.error ?? ''}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'exec': {
      const sources = [];
      if (flags.cmd !== undefined) sources.push('--cmd');
      if (flags['command-file']) sources.push('--command-file');
      if (flags.base64 !== undefined) sources.push('--base64');
      if (sources.length > 1) {
        throw usageError(`exec accepts exactly one command source (--cmd, --command-file, --base64, or stdin); got: ${sources.join(', ')}`);
      }
      const truncate = flags.truncate !== undefined ? String(flags.truncate).toLowerCase() : 'middle';
      if (!['middle', 'tail', 'head'].includes(truncate)) {
        throw usageError(`Invalid --truncate "${flags.truncate}" (expected middle|tail|head)`);
      }
      validatePasteFlag(flags);
      const maxChars = flags['max-chars'] !== undefined ? Number(flags['max-chars']) : 16000;

      let command = '';
      if (flags.cmd !== undefined) {
        command = String(flags.cmd);
      } else if (flags['command-file']) {
        command = fs.readFileSync(String(flags['command-file']), 'utf8');
      } else if (flags.base64 !== undefined) {
        const cleaned = String(flags.base64).replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
          throw usageError('Invalid --base64 value: not valid base64');
        }
        command = Buffer.from(cleaned, 'base64').toString('utf8');
      } else {
        command = await readStdin();
      }
      if (!command.trim()) {
        throw usageError('Provide command via --cmd, --command-file, --base64, or stdin');
      }
      const res = await execCommand({
        ...targetOpts(flags),
        command,
        timeoutSec: flags.timeout !== undefined ? Number(flags.timeout) : 20,
        maxBytes: flags['max-bytes'] !== undefined ? Number(flags['max-bytes']) : 48000,
        pressEnter: !flags['no-enter'],
        allowDangerous: Boolean(flags['allow-dangerous']),
        restoreClipboard: !flags['no-restore-clipboard'],
        captureOnTimeout: !flags['no-capture-on-timeout'],
        rawEol: Boolean(flags['raw-eol']),
        truncate,
        outFile: flags['out-file'] ? String(flags['out-file']) : undefined,
      });
      out(res, flags, () => {
        if (res.blocked) {
          const reasons = Array.isArray(res.reasons) && res.reasons.length ? ` reasons=${res.reasons.join('; ')}` : '';
          return `blocked ${res.code ?? 'BLOCKED'}${reasons}\n---\n${res.hint ?? res.error ?? ''}`;
        }
        if (res.pastedOnly) {
          return `ok pasted_only ${res.elapsedMs}ms hwnd=${res.window.hwnd}${res.dangerous ? ` warning=${(res.reasons || []).join('; ')}` : ''}`;
        }
        if (res.timedOut) {
          return `timeout ${res.elapsedMs}ms run=${res.runId} screenshot=${res.screenshotPath ?? 'none'}\n---\n${res.error}\n${res.hint ?? ''}`;
        }
        if (res.exitCode !== undefined) {
          const head = `${res.ok ? 'ok' : 'error'} exit=${res.exitCode} ${res.elapsedMs}ms run=${res.runId} shell=${res.shell}`;
          if (flags['out-file']) {
            return `${head} out=${res.outFile ?? ''} bytes=${res.outBytes ?? ''}\n---\n${res.tailLines ?? ''}`;
          }
          const formatted = formatOutput(res.output ?? '', { maxChars, truncate });
          return `${head}\n---\n${formatted.text}`;
        }
        return `error ${res.code ?? 'EXEC_FAILED'}\n---\n${res.error ?? ''}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'capture': {
      const res = await capture({
        ...targetOpts(flags),
        outPath: flags.out ? String(flags.out) : undefined,
        noFocus: Boolean(flags['no-focus']),
      });
      out(res, flags, () => `ok capture path=${res.outPath} hwnd=${res.window.hwnd} noFocus=${res.noFocus}`);
      break;
    }

    case 'keys': {
      const spec = positional[1];
      if (!spec) throw new Error('keys requires <key-spec> (e.g. ctrl+c, enter, "ctrl+c,enter")');
      const res = await keys({
        ...targetOpts(flags),
        keys: spec,
        delayMs: flags['delay-ms'] !== undefined ? Number(flags['delay-ms']) : 80,
      });
      out(res, flags, () => `ok keys sent=${res.sent} hwnd=${res.window.hwnd} keys=${res.keys.join(',')}`);
      break;
    }

    case 'clipboard': {
      const sub = positional[1];
      if (sub === 'get') {
        const res = await clipboardGet(targetOpts(flags));
        out(res, flags, () => `ok clipboard len=${res.text.length}\n---\n${res.text}`);
      } else if (sub === 'set') {
        let text = '';
        if (flags.file) {
          text = fs.readFileSync(String(flags.file), 'utf8');
        } else if (positional[2] !== undefined) {
          text = positional.slice(2).join(' ');
        } else {
          text = await readStdin();
        }
        const res = await clipboardSet(text, targetOpts(flags));
        out(res, flags, () => `ok clipboard set len=${res.length}`);
      } else {
        throw new Error(`Unknown clipboard subcommand: ${sub}`);
      }
      break;
    }

    case 'history': {
      const res = history(flags.limit !== undefined ? Number(flags.limit) : 20);
      out(res, flags, () => {
        const lines = [`ok history=${res.entries.length}`, 'ts | action | status | exit | ms | command/keys'];
        for (const e of res.entries) {
          const detail = e.command ? String(e.command).replace(/\s+/g, ' ').slice(0, 80) : (Array.isArray(e.keys) ? e.keys.join(',') : '');
          lines.push(`${e.ts ?? ''} | ${e.action ?? ''} | ${e.status ?? ''} | ${e.exitCode ?? ''} | ${e.elapsedMs ?? ''} | ${detail}`);
        }
        return lines.join('\n');
      });
      break;
    }

    case 'install-shim': {
      const res = installShim(flags['bin-dir']);
      out({ ok: true, ...res }, flags, () => `ok shim dir=${res.binDir}\n${res.cliCmd}\n${res.mcpCmd}`);
      break;
    }

    case 'uninstall-shim': {
      const res = uninstallShim(flags['bin-dir']);
      out({ ok: true, ...res }, flags, () => `ok removed=${res.removed.length} dir=${res.binDir}`);
      break;
    }

    case 'ls': {
      const res = await remoteLs({
        path: positional[1] || '.',
        all: Boolean(flags.all),
        limit: flags.limit !== undefined ? Number(flags.limit) : 500,
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        const lines = [`ok ls path=${res.resolvedPath} shown=${res.shown}/${res.total}${res.truncated ? ' truncated=true' : ''}`, 'type | size | name'];
        for (const e of res.entries) {
          lines.push(`${e.type} | ${e.size} | ${e.name}`);
        }
        return lines.join('\n');
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'read': {
      const p = positional[1];
      if (!p) throw usageError('read requires <path>');
      const res = await remoteRead({
        path: p,
        start: flags.start !== undefined ? Number(flags.start) : 1,
        end: flags.end !== undefined ? Number(flags.end) : undefined,
        maxChars: flags['max-chars'] !== undefined ? Number(flags['max-chars']) : 16000,
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        return `ok read ${res.path} v=${res.version} lines=${res.shownLines}/${res.totalLines}\n---\n${res.content}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'write': {
      const p = positional[1];
      if (!p) throw usageError('write requires <path>');
      const content = flags.file ? fs.readFileSync(String(flags.file), 'utf8') : await readStdin();
      const res = await remoteWrite({
        path: p,
        content,
        createOnly: Boolean(flags['create-only']),
        expectedVersion: flags['expected-version'] || null,
        rawEol: Boolean(flags['raw-eol']),
        mkdirp: !flags['no-mkdirp'],
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        return `ok write ${res.path} operation=${res.operation} bytes=${res.bytes} v=${res.version}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'edit': {
      const p = positional[1];
      if (!p) throw usageError('edit requires <path>');
      const rawEdits = flags.file ? fs.readFileSync(String(flags.file), 'utf8') : await readStdin();
      let edits;
      try {
        edits = JSON.parse(rawEdits);
      } catch (e) {
        throw usageError(`edit expects JSON edits via --file or stdin: ${e.message}`);
      }
      const res = await remoteEdit({
        path: p,
        edits,
        expectedVersion: flags['expected-version'] || null,
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        return `ok edit ${res.path} edits=${res.editsApplied} v=${res.version} prev=${res.previousVersion}\n---\n${res.diff}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'search':
    case 'grep': {
      const pattern = positional[1];
      if (pattern === undefined) throw usageError(`${cmd} requires <pattern>`);
      const res = await remoteSearch({
        pattern,
        path: positional[2] || '.',
        glob: flags.glob || null,
        fixed: Boolean(flags.fixed),
        ignoreCase: Boolean(flags['ignore-case']),
        maxResults: flags['max-results'] !== undefined ? Number(flags['max-results']) : 100,
        timeoutSec: flags.timeout !== undefined ? Number(flags.timeout) : 30,
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        const lines = [`ok search engine=${res.engine} path=${res.path} matches=${res.total} shown=${res.shown}${res.truncated ? ' truncated=true' : ''}`, 'path | line | column | text'];
        for (const m of res.matches) {
          lines.push(`${m.path} | ${m.line} | ${m.column ?? ''} | ${m.text}`);
        }
        return lines.join('\n');
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'pull': {
      const remotePath = positional[1];
      if (!remotePath) throw usageError('pull requires <remote-path>');
      let localPath = positional[2];
      if (!localPath) {
        const base = path.basename(String(remotePath).replace(/[\\/]+$/, '')) || String(remotePath);
        localPath = path.join(process.cwd(), base);
      }
      const maxBytes = transferBytesFlag(flags);
      const res = await remotePull({
        remotePath,
        localPath,
        ...(maxBytes !== undefined ? { maxTransferBytes: maxBytes } : {}),
        ...(flags['chunk-bytes'] !== undefined ? { chunkBytes: Number(flags['chunk-bytes']) } : {}),
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        return `ok pull ${res.resolvedPath} -> ${res.localPath} bytes=${res.bytes} sha256=${res.sha256} chunks=${res.chunks}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'push': {
      const localPath = positional[1];
      const remotePath = positional[2];
      if (!localPath || !remotePath) throw usageError('push requires <local-path> <remote-path>');
      const maxBytes = transferBytesFlag(flags);
      const res = await remotePush({
        localPath,
        remotePath,
        createOnly: Boolean(flags['create-only']),
        expectedVersion: flags['expected-version'] || null,
        mkdirp: !flags['no-mkdirp'],
        ...(maxBytes !== undefined ? { maxTransferBytes: maxBytes } : {}),
        ...(flags['chunk-bytes'] !== undefined ? { chunkBytes: Number(flags['chunk-bytes']) } : {}),
        ...targetOpts(flags),
      });
      out(res, flags, () => {
        if (!res.ok) return `error ${res.code}\n---\n${res.error}`;
        return `ok push ${res.localPath} -> ${res.resolvedPath} operation=${res.operation} bytes=${res.bytes} sha256=${res.sha256} chunks=${res.chunks}`;
      });
      if (!res.ok) process.exit(1);
      break;
    }

    case 'remote': {
      const sub = positional[1];
      if (sub !== 'setup') {
        throw usageError(`remote requires setup, got: ${sub ?? ''}`);
      }
      const sshConfig = resolveSshConfigForCmd(flags);
      const res = await setupRemoteDaemon(sshConfig);
      out(res, flags, () => `ok remote setup ssh=${res.ssh} port=${res.sshPort} pid=${res.pid} daemonPort=${res.port} hash=${res.hash} task=${res.taskName} exe=${res.remoteExe}`);
      break;
    }

    case 'daemon': {
      const sub = positional[1];
      const sshConfig = resolveSshConfigForCmd(flags);
      if (sub === 'status') {
        const res = await getDaemonStatus(sshConfig);
        out(res, flags, () => (res.running
          ? `ok daemon running ssh=${res.ssh} tunnelPid=${res.tunnelPid} localPort=${res.localPort} remotePort=${res.remotePort} remotePid=${res.remotePid} hash=${res.hash} uptimeMs=${res.uptimeMs ?? ''}`
          : `ok daemon not-running ssh=${res.ssh} tunnelRunning=${res.tunnelRunning}`));
      } else if (sub === 'start') {
        const res = await startDaemon(sshConfig);
        out(res, flags, () => (res.running
          ? `ok daemon started ssh=${res.ssh} localPort=${res.localPort} remotePort=${res.remotePort} remotePid=${res.remotePid} hash=${res.hash}`
          : 'error DAEMON_NOT_RUNNING\n---\nDaemon did not start'));
        if (!res.running) {
          const e = new Error('Failed to start daemon');
          e.code = 'BRIDGE_ERROR';
          throw e;
        }
      } else if (sub === 'stop') {
        const res = await stopDaemon(sshConfig, { stopRemote: Boolean(flags.remote) });
        out(res, flags, () => (res.running
          ? 'error DAEMON_STILL_RUNNING\n---\nDaemon did not stop'
          : 'ok daemon stopped'));
        if (res.running) {
          const e = new Error('Daemon did not stop');
          e.code = 'BRIDGE_ERROR';
          throw e;
        }
      } else if (sub === 'restart') {
        const res = await restartDaemon(sshConfig, { restartRemote: Boolean(flags.remote) });
        out(res, flags, () => (res.running
          ? `ok daemon restarted ssh=${res.ssh} localPort=${res.localPort} remotePort=${res.remotePort} remotePid=${res.remotePid} hash=${res.hash}`
          : 'error DAEMON_NOT_RUNNING\n---\nDaemon did not start'));
        if (!res.running) {
          const e = new Error('Failed to restart daemon');
          e.code = 'BRIDGE_ERROR';
          throw e;
        }
      } else {
        throw usageError(`daemon requires status|start|stop|restart, got: ${sub ?? ''}`);
      }
      break;
    }

    default:
      throw new Error(`Unknown command: ${cmd}. Run "clip-shell --help" for usage.`);
  }
  // Normal completion: drop the signal handlers so nothing keeps the
  // event loop alive after the command has printed its result (the
  // daemon-stop hang class). Error paths exit explicitly in catch below.
  process.removeListener('SIGINT', onSigInt);
  process.removeListener('SIGTERM', onSigTerm);
}

main().catch((err) => {
  console.error(`error ${err.code || 'CLI_ERROR'}\n---\n${err.message}`);
  process.exit(2);
});
