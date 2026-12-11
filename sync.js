// Automatic sync through a private GitHub repository.
// The data file is gzipped and encrypted on the device (AES-GCM, key derived from your
// passphrase with PBKDF2), so GitHub only ever stores unreadable bytes.

const CFG_KEY = 'budget.sync';
const FILE = 'budget-data.enc.json';
const API = 'https://api.github.com';

export function getConfig() { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch { return null; } }
export function setConfig(c) { c ? localStorage.setItem(CFG_KEY, JSON.stringify(c)) : localStorage.removeItem(CFG_KEY); keyCache = null; }

// ---------- Crypto ----------
const b64 = buf => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
let keyCache = null;
async function deriveKey(pass, salt) {
  const id = pass + '|' + b64(salt);
  if (keyCache?.id === id) return keyCache.key;
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  keyCache = { id, key }; return key;
}
const canGzip = typeof CompressionStream !== 'undefined';
async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }

async function encrypt(obj, pass, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let bytes = new TextEncoder().encode(JSON.stringify(obj));
  if (canGzip) bytes = await pipe(bytes, new CompressionStream('gzip'));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(pass, salt), bytes);
  return { format: 'budget-sync', v: 1, gz: canGzip, salt: b64(salt), iv: b64(iv), data: b64(ct) };
}
async function decrypt(env, pass) {
  if (env.format !== 'budget-sync') throw new Error('Unrecognised sync file');
  let bytes;
  try { bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, await deriveKey(pass, unb64(env.salt)), unb64(env.data))); }
  catch { throw Object.assign(new Error('Wrong passphrase'), { code: 'pass' }); }
  if (env.gz) {
    if (!canGzip) throw new Error('This browser is too old to read the synced data');
    bytes = await pipe(bytes, new DecompressionStream('gzip'));
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

// ---------- GitHub ----------
// Requests from a web page must pass GitHub's CORS check: only Authorization, Content-Type,
// If-* and X-Requested-With may be added (Accept is always allowed), and no redirects.
// So: no extra headers, no fetch cache option (Firefox turns it into Cache-Control/Pragma
// headers), and exact URLs with no trailing slash. A timestamp parameter avoids stale GETs.
async function gh(cfg, path, opts = {}) {
  let url = `${API}/repos/${cfg.repo}${path ? '/' + path : ''}`;
  if (!opts.method || opts.method === 'GET') url += (url.includes('?') ? '&' : '?') + 't=' + Date.now();
  try {
    return await fetch(url, {
      ...opts,
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', ...(opts.headers || {}) },
    });
  } catch (e) {
    if (!navigator.onLine) throw new Error('You’re offline.');
    throw new Error(`Couldn’t reach GitHub (${e.message || e.name}). If you use a content blocker or strict tracking protection, allow api.github.com for this site.`);
  }
}

const ghError = async (r, what) => {
  let msg = ''; try { msg = (await r.json()).message || ''; } catch {}
  const hint = r.status === 401 ? 'The access token is wrong or has expired.' :
    r.status === 403 ? 'The token doesn’t have permission (needs Contents: Read and write on this repo).' :
    r.status === 404 ? 'Repository not found — check the name, and that the token can access it.' : '';
  return Object.assign(new Error(`${what} failed (${r.status}). ${hint || msg}`), { status: r.status });
};

// Returns { sha, env } or null if the file doesn't exist yet
async function pull(cfg) {
  const r = await gh(cfg, `contents/${FILE}`);
  if (r.status === 404) {
    const repo = await gh(cfg, '');
    if (!repo.ok) throw await ghError(repo, 'Opening repository');
    return null;
  }
  if (!r.ok) throw await ghError(r, 'Downloading');
  const meta = await r.json();
  let text;
  if (meta.content && meta.encoding === 'base64') text = new TextDecoder().decode(unb64(meta.content.replace(/\n/g, '')));
  else { // over 1 MB: fetch the blob directly
    const b = await gh(cfg, `git/blobs/${meta.sha}`, { headers: { Accept: 'application/vnd.github.raw' } });
    if (!b.ok) throw await ghError(b, 'Downloading');
    text = await b.text();
  }
  return { sha: meta.sha, env: JSON.parse(text) };
}

async function push(cfg, env, sha) {
  const body = { message: `Sync from ${cfg.device || 'device'}`, content: b64(new TextEncoder().encode(JSON.stringify(env))) };
  if (sha) body.sha = sha;
  const r = await gh(cfg, `contents/${FILE}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw await ghError(r, 'Uploading');
  return { sha: (await r.json()).content.sha };
}

// ---------- Sync loop ----------
// getLocal(): current state; isDirty(): unsynced local changes?; apply(state): replace local state;
// merge(local, remote): combined state. Returns 'pulled' | 'pushed' | 'merged' | 'unchanged'.
export async function syncOnce({ getLocal, isDirty, apply, merge, markClean, forcePush = false }) {
  const cfg = getConfig(); if (!cfg) return 'off';
  for (let attempt = 0; attempt < 4; attempt++) {
    const remote = await pull(cfg);
    let state = getLocal(), changed = false, result = 'unchanged';
    if (remote && !forcePush) {
      if (remote.sha !== cfg.lastSha) {
        const theirs = await decrypt(remote.env, cfg.pass);
        if (isDirty()) { state = merge(state, theirs); result = 'merged'; }
        else { state = theirs; result = 'pulled'; }
        changed = true;
      }
    }
    const needPush = forcePush || !remote || isDirty() || result === 'merged';
    if (needPush) {
      const env = await encrypt(state, cfg.pass, remote?.env?.salt);
      const res = await push(cfg, env, remote?.sha);
      if (res.conflict) { if (changed) apply(state, { dirty: true }); continue; } // someone else pushed; go round again
      cfg.lastSha = res.sha;
      if (result === 'unchanged') result = 'pushed';
    } else {
      cfg.lastSha = remote.sha;
    }
    cfg.lastSync = new Date().toISOString(); setConfig(cfg);
    if (changed) apply(state, { dirty: false });
    markClean();
    return result;
  }
  throw new Error('Kept clashing with another device — try again in a moment.');
}

// Checks repo + token + passphrase before saving the settings
export async function testConfig(cfg) {
  const remote = await pull(cfg);
  if (remote) await decrypt(remote.env, cfg.pass);
  return remote ? 'existing' : 'new';
}

// Setup code: lets you copy the settings to another device without retyping the token
export const makeSetupCode = cfg => 'BUDGET1:' + btoa(JSON.stringify({ repo: cfg.repo, token: cfg.token, pass: cfg.pass }));
export function readSetupCode(code) {
  const m = code.trim().match(/^BUDGET1:(.+)$/); if (!m) throw new Error('That isn’t a setup code');
  const o = JSON.parse(atob(m[1])); if (!o.repo || !o.token || !o.pass) throw new Error('Setup code is incomplete');
  return o;
}
