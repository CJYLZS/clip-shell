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
  capture,
  clipboardGet,
  clipboardSet,
  execCommand,
  history,
  keys,
  listWindows,
  probe,
} from '../src/runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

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
        const boolFlags = new Set([
          'json',
          'default',
          'no-enter',
          'allow-dangerous',
          'no-restore-clipboard',
          'no-capture-on-timeout',
          'no-focus',
          'clear-pre-exec',
          'no-pre-exec',
          'clear-clipboard-read-cmd',
          'no-clipboard-read-cmd',
          'help',
        ]);
        if (boolFlags.has(key) || next === undefined || next.startsWith('--')) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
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

function printHelp() {
  console.log(`remote-ops — nested RDP/RustDesk terminal bridge (bidirectional clipboard + DPI capture)

Usage:
  remote-ops windows [--filter <pattern>] [--json]
  remote-ops profile set <name> --window <pattern> [--hwnd <n>] [--paste shift-insert|ctrl-v|ctrl-shift-v|right-click]
                        [--shell linux-osc52|linux-copy|powershell] [--paste-delay-ms 450]
                        [--focus-click 0.5,0.5] [--copy-keys ctrl+shift+a,ctrl+shift+c]
                        [--pre-exec <cmd>] [--pre-exec-timeout-ms 8000] [--clear-pre-exec]
                        [--clipboard-read-cmd <cmd>] [--clear-clipboard-read-cmd] [--default]
  remote-ops profile list | show [name] | use <name> | delete <name>
  remote-ops probe [--profile <name> | --window <pattern> | --hwnd <n>] [--shell ...] [--paste ...]
                   [--pre-exec <cmd>] [--pre-exec-timeout-ms 8000] [--no-pre-exec]
                   [--clipboard-read-cmd <cmd>] [--no-clipboard-read-cmd] [--timeout 10] [--json]
  remote-ops exec  [--profile <name> | --window <pattern> | --hwnd <n>] [--cmd <str> | --command-file <path> | stdin]
                   [--shell ...] [--paste ...] [--pre-exec <cmd>] [--pre-exec-timeout-ms 8000] [--no-pre-exec]
                   [--clipboard-read-cmd <cmd>] [--no-clipboard-read-cmd]
                   [--timeout 20] [--max-bytes 48000]
                   [--no-enter] [--allow-dangerous] [--no-restore-clipboard] [--no-capture-on-timeout] [--json]
  remote-ops capture [--profile <name> | --window <pattern> | --hwnd <n>] [--out <path>] [--no-focus] [--json]
  remote-ops keys [--profile <name> | --window <pattern> | --hwnd <n>] <key-spec> [--focus-click x,y] [--json]
  remote-ops clipboard get | set [--file <path> | <text> | stdin]
  remote-ops history [--limit 20] [--json]
  remote-ops install-shim [--bin-dir <dir>]
  remote-ops uninstall-shim [--bin-dir <dir>]`);
}

function installShim(binDir) {
  const dir = binDir ? path.resolve(binDir) : path.join(os.homedir(), '.local', 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const cliScript = path.join(REPO_ROOT, 'bin', 'remote-ops.mjs');
  const mcpScript = path.join(REPO_ROOT, 'bin', 'remote-ops-mcp.mjs');
  const cliCmd = path.join(dir, 'remote-ops.cmd');
  const mcpCmd = path.join(dir, 'remote-ops-mcp.cmd');
  fs.writeFileSync(cliCmd, `@echo off\r\nnode "${cliScript}" %*\r\n`, 'ascii');
  fs.writeFileSync(mcpCmd, `@echo off\r\nnode "${mcpScript}" %*\r\n`, 'ascii');
  return { binDir: dir, cliCmd, mcpCmd };
}

function uninstallShim(binDir) {
  const dir = binDir ? path.resolve(binDir) : path.join(os.homedir(), '.local', 'bin');
  const removed = [];
  for (const name of ['remote-ops.cmd', 'remote-ops-mcp.cmd']) {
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
    profile: flags.profile || undefined,
    window: flags.window || undefined,
    hwnd: flags.hwnd !== undefined ? Number(flags.hwnd) : undefined,
    shell: flags.shell || undefined,
    paste: flags.paste || undefined,
    pasteDelayMs: flags['paste-delay-ms'] !== undefined ? Number(flags['paste-delay-ms']) : undefined,
    focusClick: flags['focus-click'] || undefined,
    copyKeys: flags['copy-keys'] || undefined,
    preExec: flags['pre-exec'] || undefined,
    preExecTimeoutMs: flags['pre-exec-timeout-ms'] !== undefined ? Number(flags['pre-exec-timeout-ms']) : undefined,
    noPreExec: Boolean(flags['no-pre-exec']),
    clipboardReadCmd: flags['clipboard-read-cmd'] || undefined,
    noClipboardReadCmd: Boolean(flags['no-clipboard-read-cmd']),
  };
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    process.exit(0);
  }

  switch (cmd) {
    case 'windows': {
      const wins = await listWindows({ filter: flags.filter });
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
        if (flags['focus-click']) profile.focusClick = String(flags['focus-click']);
        if (flags['copy-keys']) profile.copyKeys = String(flags['copy-keys']);
        if (flags['pre-exec']) profile.preExec = String(flags['pre-exec']);
        if (flags['pre-exec-timeout-ms'] !== undefined) profile.preExecTimeoutMs = Number(flags['pre-exec-timeout-ms']);
        if (flags['clipboard-read-cmd']) profile.clipboardReadCmd = String(flags['clipboard-read-cmd']);
        const clearFields = [];
        if (flags['clear-pre-exec']) clearFields.push('preExec', 'preExecTimeoutMs');
        if (flags['clear-clipboard-read-cmd']) clearFields.push('clipboardReadCmd');
        const existing = loadConfig().profiles[name];
        if (!existing && !profile.window && profile.hwnd === undefined) {
          throw new Error('profile set requires --window <pattern> or --hwnd <n>');
        }
        const saved = setProfile(name, profile, { setDefault: Boolean(flags.default), clearFields });
        out({ ok: true, ...saved }, flags, () => `ok profile=${saved.name} default=${saved.isDefault} ${JSON.stringify(saved.profile)}`);
      } else if (sub === 'list') {
        const cfg = loadConfig();
        const names = Object.keys(cfg.profiles);
        out({ ok: true, ...cfg }, flags, () => {
          const lines = [`ok profiles=${names.length} default=${cfg.defaultProfile ?? 'none'}`, 'name | default | window | shell | paste'];
          for (const n of names) {
            const p = cfg.profiles[n];
            lines.push(`${n} | ${n === cfg.defaultProfile ? '*' : ''} | ${p.window ?? p.hwnd ?? ''} | ${p.shell ?? 'linux-osc52'} | ${p.paste ?? 'shift-insert'}`);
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
      let command = '';
      if (flags.cmd !== undefined) {
        command = String(flags.cmd);
      } else if (flags['command-file']) {
        command = fs.readFileSync(String(flags['command-file']), 'utf8');
      } else {
        command = await readStdin();
      }
      if (!command.trim()) {
        throw new Error('Provide command via --cmd, --command-file, or stdin');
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
      });
      out(res, flags, () => {
        if (res.blocked) {
          return `blocked ${res.code} reasons=${res.reasons.join('; ')}\n---\n${res.hint}`;
        }
        if (res.pastedOnly) {
          return `ok pasted_only ${res.elapsedMs}ms hwnd=${res.window.hwnd}${res.dangerous ? ` warning=${res.reasons.join('; ')}` : ''}`;
        }
        if (res.timedOut) {
          return `timeout ${res.elapsedMs}ms run=${res.runId} screenshot=${res.screenshotPath ?? 'none'}\n---\n${res.error}\n${res.hint ?? ''}`;
        }
        if (res.exitCode !== undefined) {
          return `${res.ok ? 'ok' : 'error'} exit=${res.exitCode} ${res.elapsedMs}ms run=${res.runId} shell=${res.shell}\n---\n${res.output}`;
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
        const res = await clipboardGet();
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
        const res = await clipboardSet(text);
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

    default:
      throw new Error(`Unknown command: ${cmd}. Run "remote-ops --help" for usage.`);
  }
}

main().catch((err) => {
  console.error(`error ${err.code || 'CLI_ERROR'}\n---\n${err.message}`);
  process.exit(2);
});
