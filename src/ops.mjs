// High-level Linux-first remote operations (ls/read/write/edit/search/pull/push).
// Built on an injectable execFn (default: runner.execCommand) so tests can run
// against real WSL Linux without touching GUI/clipboard. Zero dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getProfile, loadConfig } from './config.mjs';
import { execCommand } from './runner.mjs';
import { normalizeShell, posixQuote } from './protocol.mjs';

const LINUX_SHELL_REQUIRED_ERROR = 'High-level file/search operations require a Linux shell (linux-osc52 or linux-copy).';

// Default per-op exec timeout. Was 120s: a single stuck paste/wait then
// held the remote daemon for two minutes. 45s is ample for these small
// scripted ops (search passes its own timeoutSec+60); callers can still
// override explicitly via --timeout / timeoutSec.
export const DEFAULT_OPS_TIMEOUT_SEC = 45;

function linuxShellRequired() {
  return { ok: false, code: 'LINUX_SHELL_REQUIRED', error: LINUX_SHELL_REQUIRED_ERROR };
}

function positiveInt(value, def) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : def;
}

function nonNegativeInt(value, def) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

function opsProfileForShell(opts) {
  try {
    if (opts.profile) return getProfile(opts.profile);
    if (opts.target !== undefined && opts.target !== null && String(opts.target).trim() !== '') {
      const profiles = loadConfig().profiles || {};
      const key = String(opts.target).trim();
      if (Object.prototype.hasOwnProperty.call(profiles, key)) return profiles[key];
      return null;
    }
    const hasHwnd = opts.hwnd !== undefined && opts.hwnd !== null && String(opts.hwnd).trim() !== '';
    if (opts.window || hasHwnd) return null;
    return getProfile(null);
  } catch {
    return null;
  }
}

// Resolve the effective shell for ops without resolving any window. Powershell
// (explicit or via profile) is refused; with no explicit/profile shell we
// default to linux-osc52 (also the path taken for custom-injected execFn in
// tests, which never calls resolveWindow).
function resolveOpsShell(opts = {}) {
  let explicit = null;
  if (opts.shell) {
    try {
      explicit = normalizeShell(opts.shell);
    } catch {
      explicit = String(opts.shell).toLowerCase();
    }
    if (explicit === 'powershell') return { error: linuxShellRequired() };
  }
  const profile = opsProfileForShell(opts);
  let profileShell = null;
  if (profile && profile.shell) {
    try {
      profileShell = normalizeShell(profile.shell);
    } catch {
      profileShell = String(profile.shell).toLowerCase();
    }
  }
  if (profileShell === 'powershell') return { error: linuxShellRequired() };
  return { shell: explicit || profileShell || 'linux-osc52', profile };
}

function parseJsonEnvelope(output) {
  const text = String(output ?? '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* fall through to line scan */ }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith('{')) {
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch { /* keep scanning */ }
    }
  }
  return null;
}

// Run one remote script through execFn and decode its JSON envelope.
// Remote scripts always exit 0 with an envelope for handled outcomes; a
// non-envelope failure (blocked/timeout/nonzero via execCommand) is surfaced
// as an execError carrying the underlying code.
async function runRemoteJson(execFn, script, targetOpts = {}, { timeoutSec } = {}) {
  const shellInfo = resolveOpsShell(targetOpts);
  if (shellInfo.error) return { shellError: shellInfo.error };

  const execOpts = { ...targetOpts, shell: shellInfo.shell, command: script };
  if (timeoutSec !== undefined) execOpts.timeoutSec = timeoutSec;
  else if (execOpts.timeoutSec === undefined) execOpts.timeoutSec = DEFAULT_OPS_TIMEOUT_SEC;

  let res;
  try {
    res = await execFn(execOpts);
  } catch (err) {
    return { execError: { ok: false, code: err.code || 'EXEC_FAILED', error: err.message || String(err) } };
  }
  if (!res || typeof res !== 'object') {
    return { execError: { ok: false, code: 'EXEC_FAILED', error: 'execFn returned no result' } };
  }

  const output = typeof res.output === 'string' ? res.output : '';
  const envelope = parseJsonEnvelope(output);
  if (envelope) return { envelope, res };

  if (res.ok === false || res.exitCode) {
    return {
      execError: {
        ok: false,
        code: res.code || 'REMOTE_EXEC_FAILED',
        error: res.error || `Remote command failed (exit=${res.exitCode})`,
        ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}),
        ...(res.hint ? { hint: res.hint } : {}),
      },
      res,
    };
  }
  return {
    execError: {
      ok: false,
      code: 'PARSE_FAILED',
      error: 'Failed to parse remote JSON envelope',
      outputPreview: output.slice(0, 300),
    },
    res,
  };
}

function envelopeError(envelope, fallbackPath) {
  const out = {
    ok: false,
    code: envelope.code || 'REMOTE_ERROR',
    error: envelope.error || 'Remote operation failed',
  };
  if (envelope.path !== undefined) out.path = envelope.path;
  else if (fallbackPath !== undefined) out.path = fallbackPath;
  if (envelope.resolvedPath !== undefined) out.resolvedPath = envelope.resolvedPath;
  if (envelope.previousVersion !== undefined) out.previousVersion = envelope.previousVersion;
  if (envelope.currentVersion !== undefined) out.currentVersion = envelope.currentVersion;
  return out;
}

// Shared python preamble. NOTE: python source is flush-left on purpose;
// these template literals are fed verbatim to python3 via heredoc.
// PY_COMMON_FULL is the complete helper library; the per-op payloads
// below ship only the slice each op actually uses (see pythonScript):
// ls/read/pull/search no longer drag the write helpers (and unused
// imports) through the nested-RDP paste, which measurably shortens the
// single-line wrapped command for every op.
const PY_COMMON_FULL = String.raw`import base64
import difflib
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile

def _args():
    return json.loads(base64.b64decode(sys.argv[1].encode('ascii')).decode('utf-8'))

def _emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')

def _resolve(p):
    return os.path.abspath(os.path.expanduser(str(p)))

def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()

def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()

def _write_precheck(resolved, create_only, expected_version):
    existed = os.path.lexists(resolved)
    if existed and os.path.isdir(resolved):
        return ('FS_IS_DIR', 'Path is a directory: ' + resolved, existed, None)
    if create_only and existed:
        return ('FS_EXISTS', 'File already exists: ' + resolved, existed, None)
    mode = None
    if existed:
        try:
            mode = stat.S_IMODE(os.stat(resolved).st_mode)
        except Exception:
            mode = None
    if expected_version:
        if not existed:
            return ('FS_NOT_FOUND', 'File not found: ' + resolved, existed, mode)
        current = _sha256_file(resolved)[:12]
        if current != expected_version:
            return ('FS_STALE_VERSION', 'Version mismatch: expected ' + expected_version + ' but file is ' + current, existed, mode)
    return (None, None, existed, mode)

def _ensure_parent(resolved, mkdirp):
    parent = os.path.dirname(resolved) or '.'
    if os.path.isdir(parent):
        return (None, None, parent)
    if not mkdirp:
        return ('FS_NOT_FOUND', 'Parent directory does not exist: ' + parent, parent)
    os.makedirs(parent, exist_ok=True)
    return (None, None, parent)

def _atomic_write_bytes(resolved, parent, data, mode):
    fd, tmp = tempfile.mkstemp(dir=parent, prefix='.cs-tmp-')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode if mode is not None else 0o644)
        os.replace(tmp, resolved)
    except BaseException:
        try:
            os.unlink(tmp)
        except Exception:
            pass
        raise
`;

const PY_CHECK = `command -v python3 >/dev/null 2>&1 || { printf '%s\\n' '{"ok":false,"code":"PYTHON3_REQUIRED","error":"python3 is required but was not found on the remote PATH"}'; exit 0; }\n`;

// --- Per-op python slicing -------------------------------------------------
// Remove whole top-level `def name(...)` blocks (name through the line
// before the next top-level def) from the full preamble text.
function pyStripFuncs(src, names) {
  let out = String(src);
  for (const name of names) {
    const start = out.indexOf(`def ${name}(`);
    if (start === -1) continue;
    const next = out.indexOf('\ndef ', start + 1);
    out = next === -1 ? out.slice(0, start) : out.slice(0, start) + out.slice(next + 1);
  }
  return out;
}

function pyStripImports(src, names) {
  let out = String(src);
  for (const name of names) out = out.replace(`import ${name}\n`, '');
  return out;
}

const PY_ERR_HELPER = "def _err(code,msg,path,resolved,**kw):\n"
  + "    o={'ok':False,'code':code,'error':msg,'path':path,'resolvedPath':resolved}\n"
  + "    o.update(kw); _emit(o)\n";

// Write-path helpers travel only with write/edit/push-init payloads.
const PY_WRITE_COMMON = `import tempfile\n${PY_COMMON_FULL.slice(PY_COMMON_FULL.indexOf('def _write_precheck('))}`;
// Minimal preamble for read-only ops (ls/read/pull/search/push-append/final).
const PY_COMMON = pyStripImports(
  pyStripFuncs(PY_COMMON_FULL, ['_write_precheck', '_ensure_parent', '_atomic_write_bytes']),
  ['difflib', 're', 'shutil', 'subprocess', 'tempfile'],
) + PY_ERR_HELPER;
const PY_EDIT_COMMON = `import difflib\n${PY_WRITE_COMMON}`;
const PY_SEARCH_COMMON = 'import re\nimport shutil\nimport subprocess\n';

function pythonScript(argsObj, body, extraCommon = '') {
  const b64 = Buffer.from(JSON.stringify(argsObj), 'utf8').toString('base64');
  // Blank lines carry no meaning in these scripts (no multiline string
  // literals in any body) and trailing spaces none either: drop both to
  // shrink the pasted payload. Logic and emitted JSON are unchanged.
  const py = [PY_COMMON, extraCommon, body].filter(Boolean).join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{2,}/g, '\n');
  return `${PY_CHECK}python3 - ${b64} <<'PYEOF'\n${py}\nPYEOF\n`;
}

const PY_LS_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '.')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    if not os.path.isdir(resolved):
        _err('FS_NOT_DIR', 'Path is not a directory: ' + resolved, raw_path, resolved)
        return
    show_all = bool(args.get('all'))
    limit = int(args.get('limit') or 500)
    entries = []
    for name in os.listdir(resolved):
        if not show_all and name.startswith('.'):
            continue
        full = os.path.join(resolved, name)
        try:
            st = os.lstat(full)
        except Exception:
            continue
        if os.path.islink(full):
            typ = 'link'
        elif stat.S_ISDIR(st.st_mode):
            typ = 'dir'
        elif stat.S_ISREG(st.st_mode):
            typ = 'file'
        else:
            typ = 'other'
        entries.append({'type': typ, 'size': st.st_size, 'name': name})
    entries.sort(key=lambda e: (0 if e['type'] == 'dir' else 1, e['name'].lower(), e['name']))
    total = len(entries)
    shown_entries = entries[:limit]
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'entries': shown_entries, 'shown': len(shown_entries), 'total': total, 'truncated': total > len(shown_entries)})

_main()
`;

export async function remoteLs({ path: remotePath = '.', all = false, limit = 500, execFn = execCommand, ...targetOpts } = {}) {
  const lim = positiveInt(limit, 500);
  const script = pythonScript({ path: String(remotePath), all: Boolean(all), limit: lim }, PY_LS_BODY);
  const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts);
  if (shellError) return shellError;
  if (execError) return execError;
  if (!envelope.ok) return envelopeError(envelope, remotePath);
  return {
    ok: true,
    path: envelope.path !== undefined ? envelope.path : remotePath,
    resolvedPath: envelope.resolvedPath,
    entries: Array.isArray(envelope.entries) ? envelope.entries : [],
    shown: envelope.shown !== undefined ? envelope.shown : (envelope.entries || []).length,
    total: envelope.total !== undefined ? envelope.total : (envelope.entries || []).length,
    truncated: Boolean(envelope.truncated),
  };
}

const PY_READ_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    if os.path.isdir(resolved):
        _err('FS_IS_DIR', 'Path is a directory: ' + resolved, raw_path, resolved)
        return
    start = int(args.get('start') or 1)
    if start < 1:
        start = 1
    end = args.get('end')
    end = int(end) if end is not None else start + 199
    max_chars = int(args.get('maxChars') if args.get('maxChars') is not None else 16000)
    with open(resolved, 'rb') as f:
        raw = f.read()
    version = _sha256_bytes(raw)[:12]
    text = raw.decode('utf-8', 'replace')
    lines = text.splitlines()
    total_lines = len(lines)
    range_lines = lines[start - 1:end] if start <= total_lines else []
    included = []
    cur_len = 0
    cut_by_chars = False
    for idx, line in enumerate(range_lines):
        candidate = str(start + idx) + ': ' + line
        add_len = len(candidate) + (1 if included else 0)
        if included and cur_len + add_len > max_chars:
            cut_by_chars = True
            break
        if not included and add_len > max_chars:
            included.append(candidate[:max_chars])
            cur_len = max_chars
            cut_by_chars = True
            break
        included.append(candidate)
        cur_len += add_len
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'version': version, 'start': start, 'end': end, 'totalLines': total_lines, 'shownLines': len(included), 'truncated': bool(cut_by_chars or len(included) < len(range_lines)), 'content': '\n'.join(included)})

_main()
`;

export async function remoteRead({ path: remotePath, start = 1, end, maxChars = 16000, execFn = execCommand, ...targetOpts } = {}) {
  const startLine = Math.max(1, positiveInt(start, 1));
  const endLine = end === undefined || end === null ? startLine + 199 : Math.max(startLine, positiveInt(end, startLine + 199));
  const max = nonNegativeInt(maxChars, 16000);
  const script = pythonScript(
    { path: String(remotePath ?? ''), start: startLine, end: endLine, maxChars: max },
    PY_READ_BODY,
  );
  const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts);
  if (shellError) return shellError;
  if (execError) return execError;
  if (!envelope.ok) return envelopeError(envelope, remotePath);
  return {
    ok: true,
    path: envelope.path !== undefined ? envelope.path : remotePath,
    resolvedPath: envelope.resolvedPath,
    version: envelope.version,
    start: envelope.start !== undefined ? envelope.start : startLine,
    end: envelope.end !== undefined ? envelope.end : endLine,
    totalLines: envelope.totalLines,
    shownLines: envelope.shownLines,
    truncated: Boolean(envelope.truncated),
    content: envelope.content ?? '',
  };
}

const PY_WRITE_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    code, error, existed, mode = _write_precheck(resolved, bool(args.get('createOnly')), args.get('expectedVersion'))
    if code:
        _emit({'ok': False, 'code': code, 'error': error, 'path': raw_path, 'resolvedPath': resolved})
        return
    data_b64 = args.get('dataB64') or ''
    data = base64.b64decode(data_b64.encode('ascii')) if data_b64 else b''
    sha = _sha256_bytes(data)
    if args.get('expectedSha256') and sha != args.get('expectedSha256'):
        _emit({'ok': False, 'code': 'CHECKSUM_MISMATCH', 'error': 'Content checksum mismatch before write', 'path': raw_path, 'resolvedPath': resolved})
        return
    code, error, parent = _ensure_parent(resolved, bool(args.get('mkdirp', True)))
    if code:
        _emit({'ok': False, 'code': code, 'error': error, 'path': raw_path, 'resolvedPath': resolved})
        return
    if mode is None:
        mode = args.get('mode')
    _atomic_write_bytes(resolved, parent, data, mode)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'operation': 'updated' if existed else 'created', 'bytes': len(data), 'version': sha[:12], 'sha256': sha})

_main()
`;

export async function remoteWrite({
  path: remotePath,
  content,
  createOnly = false,
  expectedVersion = null,
  rawEol = false,
  mkdirp = true,
  execFn = execCommand,
  ...targetOpts
} = {}) {
  let text = String(content ?? '');
  if (rawEol !== true) {
    text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  const data = Buffer.from(text, 'utf8');
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const script = pythonScript(
    {
      path: String(remotePath ?? ''),
      dataB64: data.toString('base64'),
      createOnly: Boolean(createOnly),
      expectedVersion: expectedVersion ?? null,
      mkdirp: Boolean(mkdirp),
      expectedSha256: sha256,
      mode: null,
    },
    PY_WRITE_BODY, PY_WRITE_COMMON,
  );
  const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts);
  if (shellError) return shellError;
  if (execError) return execError;
  if (!envelope.ok) return envelopeError(envelope, remotePath);
  return {
    ok: true,
    path: envelope.path !== undefined ? envelope.path : remotePath,
    resolvedPath: envelope.resolvedPath,
    operation: envelope.operation,
    bytes: envelope.bytes !== undefined ? envelope.bytes : data.length,
    version: envelope.version || sha256.slice(0, 12),
  };
}

const PY_EDIT_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    if os.path.isdir(resolved):
        _err('FS_IS_DIR', 'Path is a directory: ' + resolved, raw_path, resolved)
        return
    with open(resolved, 'rb') as f:
        raw = f.read()
    previous_version = _sha256_bytes(raw)[:12]
    expected = args.get('expectedVersion')
    if expected and expected != previous_version:
        _emit({'ok': False, 'code': 'FS_STALE_VERSION', 'error': 'Version mismatch: expected ' + str(expected) + ' but file is ' + previous_version, 'path': raw_path, 'resolvedPath': resolved, 'previousVersion': previous_version})
        return
    try:
        mode = stat.S_IMODE(os.stat(resolved).st_mode)
    except Exception:
        mode = None
    content = raw.decode('utf-8', 'surrogateescape')
    original = content
    edits = args.get('edits') or []
    for idx, edit in enumerate(edits):
        target = edit.get('target', '')
        replacement = edit.get('replacement', '')
        replace_all = bool(edit.get('replaceAll'))
        count = content.count(target)
        if count == 0:
            _emit({'ok': False, 'code': 'FS_EDIT_NOT_FOUND', 'error': 'Edit #' + str(idx) + ' target not found: ' + repr(target[:80]), 'path': raw_path, 'resolvedPath': resolved, 'previousVersion': previous_version})
            return
        if count > 1 and not replace_all:
            _emit({'ok': False, 'code': 'FS_AMBIGUOUS_EDIT', 'error': 'Edit #' + str(idx) + ' target occurs ' + str(count) + ' times (pass replaceAll to replace every occurrence)', 'path': raw_path, 'resolvedPath': resolved, 'previousVersion': previous_version})
            return
        if replace_all:
            content = content.replace(target, replacement)
        else:
            content = content.replace(target, replacement, 1)
    diff = ''.join(difflib.unified_diff(original.splitlines(True), content.splitlines(True), fromfile=resolved + '.orig', tofile=resolved))
    if len(diff) > 8000:
        diff = diff[:8000] + '\n... [diff truncated]\n'
    data = content.encode('utf-8', 'surrogateescape')
    parent = os.path.dirname(resolved) or '.'
    _atomic_write_bytes(resolved, parent, data, mode)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'version': _sha256_bytes(data)[:12], 'previousVersion': previous_version, 'editsApplied': len(edits), 'diff': diff})

_main()
`;

function normalizeEdits(edits) {
  let list = null;
  if (Array.isArray(edits)) list = edits;
  else if (edits && typeof edits === 'object' && Array.isArray(edits.edits)) list = edits.edits;
  else if (edits && typeof edits === 'object') list = [edits];
  else list = [];

  if (list.length === 0) {
    return { error: { ok: false, code: 'INVALID_EDIT', error: 'At least one edit {target, replacement} is required' } };
  }
  const normalized = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i] || {};
    if (typeof e.target !== 'string' || e.target.length === 0) {
      return { error: { ok: false, code: 'INVALID_EDIT', error: `Edit #${i} target must be a non-empty string` } };
    }
    normalized.push({
      target: e.target,
      replacement: e.replacement === undefined || e.replacement === null ? '' : String(e.replacement),
      replaceAll: Boolean(e.replaceAll),
    });
  }
  return { list: normalized };
}

export async function remoteEdit({ path: remotePath, edits, expectedVersion = null, execFn = execCommand, ...targetOpts } = {}) {
  const norm = normalizeEdits(edits);
  if (norm.error) return norm.error;
  const script = pythonScript(
    { path: String(remotePath ?? ''), edits: norm.list, expectedVersion: expectedVersion ?? null },
    PY_EDIT_BODY, PY_EDIT_COMMON,
  );
  const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts);
  if (shellError) return shellError;
  if (execError) return execError;
  if (!envelope.ok) return envelopeError(envelope, remotePath);
  return {
    ok: true,
    path: envelope.path !== undefined ? envelope.path : remotePath,
    resolvedPath: envelope.resolvedPath,
    version: envelope.version,
    previousVersion: envelope.previousVersion,
    editsApplied: envelope.editsApplied !== undefined ? envelope.editsApplied : norm.list.length,
    diff: envelope.diff ?? '',
  };
}

const PY_SEARCH_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '.')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    pattern = args.get('pattern', '')
    glob = args.get('glob')
    fixed = bool(args.get('fixed'))
    ignore_case = bool(args.get('ignoreCase'))
    max_results = int(args.get('maxResults') or 100)
    timeout = float(args.get('timeoutSec') or 30)
    engine = 'rg' if shutil.which('rg') else 'grep'
    matches = []
    try:
        if engine == 'rg':
            cmd = ['rg', '--json', '--line-number']
            if fixed:
                cmd.append('--fixed-strings')
            if ignore_case:
                cmd.append('--ignore-case')
            if glob:
                cmd += ['--glob', str(glob)]
            cmd += ['--', pattern, resolved]
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
            if proc.returncode not in (0, 1):
                _emit({'ok': False, 'code': 'SEARCH_FAILED', 'error': (proc.stderr.decode('utf-8', 'replace').strip()[:500] or ('rg exited with ' + str(proc.returncode))), 'engine': engine, 'path': resolved, 'resolvedPath': resolved})
                return
            for raw_line in proc.stdout.decode('utf-8', 'replace').splitlines():
                if not raw_line.strip():
                    continue
                try:
                    ev = json.loads(raw_line)
                except Exception:
                    continue
                if ev.get('type') != 'match':
                    continue
                data = ev.get('data') or {}
                text = (data.get('lines') or {}).get('text', '')
                if text.endswith('\n'):
                    text = text[:-1]
                if text.endswith('\r'):
                    text = text[:-1]
                match = {'path': (data.get('path') or {}).get('text', ''), 'line': data.get('line_number'), 'text': text}
                subs = data.get('submatches') or []
                if subs and isinstance(subs[0].get('start'), int):
                    match['column'] = subs[0]['start'] + 1
                matches.append(match)
        else:
            cmd = ['grep', '-rn', '-I', '--line-number']
            if fixed:
                cmd.append('-F')
            if ignore_case:
                cmd.append('-i')
            if glob:
                cmd.append('--include=' + str(glob))
            cmd += ['--', pattern, resolved]
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
            if proc.returncode not in (0, 1):
                _emit({'ok': False, 'code': 'SEARCH_FAILED', 'error': (proc.stderr.decode('utf-8', 'replace').strip()[:500] or ('grep exited with ' + str(proc.returncode))), 'engine': engine, 'path': resolved, 'resolvedPath': resolved})
                return
            for line in proc.stdout.decode('utf-8', 'replace').splitlines():
                m = re.match(r'^(.*):(\d+):(.*)$', line)
                if not m:
                    continue
                matches.append({'path': m.group(1), 'line': int(m.group(2)), 'text': m.group(3)})
    except subprocess.TimeoutExpired:
        _emit({'ok': False, 'code': 'SEARCH_TIMEOUT', 'error': 'Search timed out after ' + str(timeout) + 's', 'engine': engine, 'path': resolved, 'resolvedPath': resolved})
        return
    total = len(matches)
    shown = matches[:max_results]
    _emit({'ok': True, 'engine': engine, 'path': resolved, 'resolvedPath': resolved, 'matches': shown, 'shown': len(shown), 'total': total, 'truncated': total > len(shown)})

_main()
`;

export async function remoteSearch({
  pattern,
  path: remotePath = '.',
  glob = null,
  fixed = false,
  ignoreCase = false,
  maxResults = 100,
  timeoutSec = 30,
  execFn = execCommand,
  ...targetOpts
} = {}) {
  if (pattern === undefined || pattern === null) {
    return { ok: false, code: 'INVALID_PATTERN', error: 'A search pattern is required' };
  }
  const script = pythonScript(
    {
      pattern: String(pattern),
      path: String(remotePath),
      glob: glob ?? null,
      fixed: Boolean(fixed),
      ignoreCase: Boolean(ignoreCase),
      maxResults: positiveInt(maxResults, 100),
      timeoutSec: positiveInt(timeoutSec, 30),
    },
    PY_SEARCH_BODY, PY_SEARCH_COMMON,
  );
  const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts, {
    timeoutSec: positiveInt(timeoutSec, 30) + 60,
  });
  if (shellError) return shellError;
  if (execError) return execError;
  if (!envelope.ok) return envelopeError(envelope, remotePath);
  return {
    ok: true,
    engine: envelope.engine,
    path: envelope.path !== undefined ? envelope.path : remotePath,
    matches: Array.isArray(envelope.matches) ? envelope.matches : [],
    shown: envelope.shown !== undefined ? envelope.shown : (envelope.matches || []).length,
    total: envelope.total !== undefined ? envelope.total : (envelope.matches || []).length,
    truncated: Boolean(envelope.truncated),
  };
}

const PY_PULL_FIRST_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    if os.path.isdir(resolved):
        _err('FS_IS_DIR', 'Path is a directory: ' + resolved, raw_path, resolved)
        return
    size = os.path.getsize(resolved)
    max_bytes = int(args.get('maxTransferBytes') or 2097152)
    if size > max_bytes:
        _emit({'ok': False, 'code': 'TRANSFER_TOO_LARGE', 'error': 'Remote file is ' + str(size) + ' bytes which exceeds the ' + str(max_bytes) + ' byte transfer limit', 'path': raw_path, 'resolvedPath': resolved, 'size': size, 'maxTransferBytes': max_bytes})
        return
    sha = _sha256_file(resolved)
    want = int(args.get('chunkBytes') or 24576)
    count = min(want, size)
    with open(resolved, 'rb') as f:
        data = f.read(count)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'size': size, 'sha256': sha, 'chunkB64': base64.b64encode(data).decode('ascii'), 'chunkLen': len(data)})

_main()
`;

const PY_PULL_SLICE_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    if not os.path.lexists(resolved):
        _err('FS_NOT_FOUND', 'Path not found: ' + resolved, raw_path, resolved)
        return
    if os.path.isdir(resolved):
        _err('FS_IS_DIR', 'Path is a directory: ' + resolved, raw_path, resolved)
        return
    offset = int(args.get('offset') or 0)
    length = int(args.get('length') or 0)
    with open(resolved, 'rb') as f:
        f.seek(offset)
        data = f.read(length)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'chunkB64': base64.b64encode(data).decode('ascii'), 'chunkLen': len(data)})

_main()
`;

export async function remotePull({
  remotePath,
  localPath,
  maxTransferBytes = 2097152,
  chunkBytes = 24576,
  execFn = execCommand,
  ...targetOpts
} = {}) {
  if (!localPath) {
    return { ok: false, code: 'INVALID_PATH', error: 'localPath is required' };
  }
  const absLocal = path.resolve(String(localPath));
  const maxBytes = positiveInt(maxTransferBytes, 2097152);
  const chunk = positiveInt(chunkBytes, 24576);

  const firstScript = pythonScript(
    { path: String(remotePath ?? ''), chunkBytes: chunk, maxTransferBytes: maxBytes },
    PY_PULL_FIRST_BODY,
  );
  const first = await runRemoteJson(execFn, firstScript, targetOpts);
  if (first.shellError) return first.shellError;
  if (first.execError) return first.execError;
  const env = first.envelope;
  if (!env.ok) {
    const out = envelopeError(env, remotePath);
    out.localPath = absLocal;
    if (env.size !== undefined) out.size = env.size;
    return out;
  }

  const size = env.size;
  const remoteSha = env.sha256;
  const resolvedPath = env.resolvedPath;
  const buffers = [Buffer.from(env.chunkB64 || '', 'base64')];
  let received = buffers[0].length;
  let chunks = 1;

  while (received < size) {
    const want = Math.min(chunk, size - received);
    const sliceScript = pythonScript(
      { path: String(remotePath ?? ''), offset: received, length: want },
      PY_PULL_SLICE_BODY,
    );
    const step = await runRemoteJson(execFn, sliceScript, targetOpts);
    if (step.shellError) return step.shellError;
    if (step.execError) return step.execError;
    if (!step.envelope.ok) {
      const out = envelopeError(step.envelope, remotePath);
      out.localPath = absLocal;
      return out;
    }
    const buf = Buffer.from(step.envelope.chunkB64 || '', 'base64');
    if (buf.length === 0) {
      return {
        ok: false,
        code: 'CHECKSUM_MISMATCH',
        error: `Remote slice at offset ${received} returned 0 bytes before EOF (size=${size})`,
        remotePath,
        resolvedPath,
        localPath: absLocal,
        bytes: size,
        sha256: remoteSha,
      };
    }
    buffers.push(buf);
    received += buf.length;
    chunks++;
  }

  const data = Buffer.concat(buffers);
  const localSha = crypto.createHash('sha256').update(data).digest('hex');
  if (data.length !== size || localSha !== remoteSha) {
    return {
      ok: false,
      code: 'CHECKSUM_MISMATCH',
      error: `Pulled data failed verification (local bytes=${data.length} sha=${localSha}, remote bytes=${size} sha=${remoteSha})`,
      remotePath,
      resolvedPath,
      localPath: absLocal,
      bytes: size,
      sha256: remoteSha,
      actualSha256: localSha,
    };
  }

  const dir = path.dirname(absLocal);
  fs.mkdirSync(dir, { recursive: true });
  const tmpLocal = path.join(dir, `.${path.basename(absLocal)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmpLocal, data);
    fs.renameSync(tmpLocal, absLocal);
  } catch (err) {
    try { fs.unlinkSync(tmpLocal); } catch { /* ignore */ }
    throw err;
  }

  return {
    ok: true,
    remotePath,
    resolvedPath,
    localPath: absLocal,
    bytes: size,
    sha256: remoteSha,
    chunks,
  };
}

const PY_PUSH_INIT_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    code, error, existed, mode = _write_precheck(resolved, bool(args.get('createOnly')), args.get('expectedVersion'))
    if code:
        _emit({'ok': False, 'code': code, 'error': error, 'path': raw_path, 'resolvedPath': resolved})
        return
    code, error, parent = _ensure_parent(resolved, bool(args.get('mkdirp', True)))
    if code:
        _emit({'ok': False, 'code': code, 'error': error, 'path': raw_path, 'resolvedPath': resolved})
        return
    fd, tmp = tempfile.mkstemp(dir=parent, prefix='.cs-push-')
    os.close(fd)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'tmpPath': tmp, 'operation': 'updated' if existed else 'created'})

_main()
`;

const PY_PUSH_APPEND_BODY = String.raw`
def _main():
    args = _args()
    tmp = args.get('tmpPath', '')
    data_b64 = args.get('dataB64') or ''
    data = base64.b64decode(data_b64.encode('ascii')) if data_b64 else b''
    with open(tmp, 'ab') as f:
        f.write(data)
    _emit({'ok': True, 'appended': len(data)})

_main()
`;

const PY_PUSH_FINAL_BODY = String.raw`
def _main():
    args = _args()
    raw_path = args.get('path', '')
    resolved = _resolve(raw_path)
    tmp = args.get('tmpPath', '')
    if not os.path.lexists(tmp):
        _emit({'ok': False, 'code': 'FS_NOT_FOUND', 'error': 'Push temp file not found: ' + tmp, 'path': raw_path, 'resolvedPath': resolved})
        return
    sha = _sha256_file(tmp)
    if args.get('expectedSha256') and sha != args.get('expectedSha256'):
        try:
            os.unlink(tmp)
        except Exception:
            pass
        _emit({'ok': False, 'code': 'CHECKSUM_MISMATCH', 'error': 'Pushed data checksum mismatch before finalize', 'path': raw_path, 'resolvedPath': resolved, 'sha256': sha})
        return
    mode = args.get('mode')
    os.chmod(tmp, mode if mode is not None else 0o644)
    os.replace(tmp, resolved)
    _emit({'ok': True, 'path': raw_path, 'resolvedPath': resolved, 'size': os.path.getsize(resolved), 'sha256': sha})

_main()
`;

async function removeRemoteTmp(execFn, tmpPath, targetOpts) {
  try {
    await runRemoteJson(execFn, `rm -f -- ${posixQuote(tmpPath)}\n`, targetOpts);
  } catch { /* best effort */ }
}

export async function remotePush({
  localPath,
  remotePath,
  createOnly = false,
  expectedVersion = null,
  mkdirp = true,
  maxTransferBytes = 2097152,
  chunkBytes = 24576,
  execFn = execCommand,
  ...targetOpts
} = {}) {
  if (!localPath) {
    return { ok: false, code: 'INVALID_PATH', error: 'localPath is required', remotePath };
  }
  const absLocal = path.resolve(String(localPath));
  const maxBytes = positiveInt(maxTransferBytes, 2097152);
  const chunk = positiveInt(chunkBytes, 24576);

  let stat;
  try {
    stat = fs.statSync(absLocal);
  } catch (err) {
    return {
      ok: false,
      code: err.code === 'ENOENT' ? 'FS_NOT_FOUND' : 'FS_ERROR',
      error: `Local file not accessible: ${absLocal} (${err.message})`,
      localPath: absLocal,
      remotePath,
    };
  }
  if (!stat.isFile()) {
    return { ok: false, code: 'FS_IS_DIR', error: `Local path is not a regular file: ${absLocal}`, localPath: absLocal, remotePath };
  }
  if (stat.size > maxBytes) {
    return {
      ok: false,
      code: 'TRANSFER_TOO_LARGE',
      error: `Local file is ${stat.size} bytes which exceeds the ${maxBytes} byte transfer limit`,
      localPath: absLocal,
      remotePath,
      bytes: stat.size,
      size: stat.size,
      maxTransferBytes: maxBytes,
    };
  }

  const data = fs.readFileSync(absLocal);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const mode = stat.mode & 0o777;

  if (data.length <= chunk) {
    const script = pythonScript(
      {
        path: String(remotePath ?? ''),
        dataB64: data.toString('base64'),
        createOnly: Boolean(createOnly),
        expectedVersion: expectedVersion ?? null,
        mkdirp: Boolean(mkdirp),
        expectedSha256: sha256,
        mode,
      },
      PY_WRITE_BODY, PY_WRITE_COMMON,
    );
    const { envelope, execError, shellError } = await runRemoteJson(execFn, script, targetOpts);
    if (shellError) return shellError;
    if (execError) return execError;
    if (!envelope.ok) {
      const out = envelopeError(envelope, remotePath);
      out.localPath = absLocal;
      return out;
    }
    return {
      ok: true,
      localPath: absLocal,
      remotePath,
      resolvedPath: envelope.resolvedPath,
      operation: envelope.operation,
      bytes: data.length,
      sha256,
      chunks: 1,
    };
  }

  const initScript = pythonScript(
    {
      path: String(remotePath ?? ''),
      createOnly: Boolean(createOnly),
      expectedVersion: expectedVersion ?? null,
      mkdirp: Boolean(mkdirp),
    },
    PY_PUSH_INIT_BODY, PY_WRITE_COMMON,
  );
  const init = await runRemoteJson(execFn, initScript, targetOpts);
  if (init.shellError) return init.shellError;
  if (init.execError) return init.execError;
  if (!init.envelope.ok) {
    const out = envelopeError(init.envelope, remotePath);
    out.localPath = absLocal;
    return out;
  }

  const tmpPath = init.envelope.tmpPath;
  const resolvedPath = init.envelope.resolvedPath;
  const operation = init.envelope.operation;
  let chunks = 0;
  try {
    for (let offset = 0; offset < data.length; offset += chunk) {
      const piece = data.subarray(offset, Math.min(data.length, offset + chunk));
      const appendScript = pythonScript({ tmpPath, dataB64: piece.toString('base64') }, PY_PUSH_APPEND_BODY);
      const step = await runRemoteJson(execFn, appendScript, targetOpts);
      if (step.shellError) throw Object.assign(new Error(step.shellError.error || 'append failed'), { envelope: step.shellError });
      if (step.execError) throw Object.assign(new Error(step.execError.error || 'append failed'), { envelope: step.execError });
      if (!step.envelope.ok) throw Object.assign(new Error(step.envelope.error || 'append failed'), { envelope: step.envelope });
      chunks++;
    }
  } catch (err) {
    await removeRemoteTmp(execFn, tmpPath, targetOpts);
    if (err.envelope) {
      const out = { ok: false, code: err.envelope.code || 'REMOTE_ERROR', error: err.envelope.error || err.message, localPath: absLocal, remotePath, resolvedPath };
      return out;
    }
    return { ok: false, code: 'REMOTE_ERROR', error: err.message, localPath: absLocal, remotePath, resolvedPath };
  }

  const finalScript = pythonScript(
    { path: String(remotePath ?? ''), tmpPath, expectedSha256: sha256, mode },
    PY_PUSH_FINAL_BODY,
  );
  const fin = await runRemoteJson(execFn, finalScript, targetOpts);
  if (fin.shellError) {
    await removeRemoteTmp(execFn, tmpPath, targetOpts);
    return fin.shellError;
  }
  if (fin.execError) {
    await removeRemoteTmp(execFn, tmpPath, targetOpts);
    return fin.execError;
  }
  if (!fin.envelope.ok) {
    const out = envelopeError(fin.envelope, remotePath);
    out.localPath = absLocal;
    return out;
  }

  return {
    ok: true,
    localPath: absLocal,
    remotePath,
    resolvedPath: fin.envelope.resolvedPath || resolvedPath,
    operation,
    bytes: data.length,
    sha256,
    chunks,
  };
}



