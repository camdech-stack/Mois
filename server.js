// Serveur sans dépendance : fichiers statiques + API (comptes, synchronisation, groupes).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

let db = { users: {}, sessions: {}, groups: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch (_) {}
let saving = false, dirty = false;
function persist() {
  dirty = true;
  if (saving) return;
  saving = true;
  setImmediate(() => {
    dirty = false;
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => {
      if (!err) fs.rename(tmp, DB_FILE, () => done());
      else done();
    });
    function done() { saving = false; if (dirty) persist(); }
  });
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const id = () => crypto.randomBytes(8).toString('hex');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, Object.assign({ 'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff' }, headers));
  res.end(isObj ? JSON.stringify(body) : body);
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 1e6) { reject(new HttpError(413, 'Trop volumineux')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch (_) { reject(new HttpError(400, 'JSON invalide')); } });
    req.on('error', reject);
  });
}

// Limitation basique des tentatives d'authentification
const attempts = new Map();
function throttle(req) {
  const ip = req.socket.remoteAddress || '?';
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (list.length >= 30) throw new HttpError(429, 'Trop de tentatives, réessaie dans quelques minutes.');
  list.push(now); attempts.set(ip, list);
}

const clean = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
async function hashPw(pw, salt) { return (await scrypt(pw, salt, 64)).toString('hex'); }

function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { userId, t: Date.now() };
  persist();
  return token;
}
function auth(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const s = token && db.sessions[sha(token)];
  const user = s && db.users[s.userId];
  if (!user) throw new HttpError(401, 'Non connecté');
  return { user, token };
}
const publicUser = u => ({ id: u.id, name: u.name, email: u.email });

function groupView(g, me) {
  return {
    id: g.id, name: g.name, code: g.code, owner: g.owner === me,
    members: g.members.map(uid => {
      const u = db.users[uid]; if (!u) return null;
      const s = u.summary || {};
      return { id: uid, name: u.name, me: uid === me, startDate: s.startDate || null, best: s.best || 0,
        saved: s.saved || 0, items: s.items || 0, mode: s.mode || null };
    }).filter(Boolean),
    messages: g.messages.slice(-50)
  };
}
function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = ''; for (let i = 0; i < 6; i++) c += alphabet[crypto.randomInt(alphabet.length)];
    if (!Object.values(db.groups).some(g => g.code === c)) return c;
  }
}

async function api(req, res, url) {
  const m = req.method, p = url.pathname;
  if (m === 'POST' && (p === '/api/register' || p === '/api/login')) {
    throttle(req);
    const b = await readJson(req);
    const email = clean(b.email, 200).toLowerCase();
    const pw = String(b.password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Adresse e-mail invalide');
    if (p === '/api/register') {
      const name = clean(b.name, 30);
      if (!name) throw new HttpError(400, 'Indique un prénom ou pseudo');
      if (pw.length < 8) throw new HttpError(400, 'Mot de passe : 8 caractères minimum');
      if (Object.values(db.users).some(u => u.email === email)) throw new HttpError(409, 'Un compte existe déjà avec cet e-mail');
      const salt = crypto.randomBytes(16).toString('hex');
      const u = { id: id(), name, email, salt, hash: await hashPw(pw, salt), state: null, summary: null, createdAt: Date.now() };
      db.users[u.id] = u;
      return send(res, 200, { token: newSession(u.id), user: publicUser(u), state: null });
    }
    const u = Object.values(db.users).find(x => x.email === email);
    const ok = u && crypto.timingSafeEqual(Buffer.from(await hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
    if (!ok) throw new HttpError(401, 'E-mail ou mot de passe incorrect');
    return send(res, 200, { token: newSession(u.id), user: publicUser(u), state: u.state });
  }

  const { user, token } = auth(req);

  if (m === 'GET' && p === '/api/me') return send(res, 200, { user: publicUser(user), state: user.state });
  if (m === 'POST' && p === '/api/logout') { delete db.sessions[sha(token)]; persist(); return send(res, 200, { ok: true }); }
  if (m === 'DELETE' && p === '/api/me') {
    for (const g of Object.values(db.groups)) { g.members = g.members.filter(x => x !== user.id); if (!g.members.length) delete db.groups[g.id]; }
    for (const [k, s] of Object.entries(db.sessions)) if (s.userId === user.id) delete db.sessions[k];
    delete db.users[user.id]; persist();
    return send(res, 200, { ok: true });
  }
  if (m === 'PUT' && p === '/api/state') {
    const b = await readJson(req);
    if (!b.state || typeof b.state !== 'object') throw new HttpError(400, 'État manquant');
    const incoming = Number(b.state.updatedAt) || 0;
    const current = user.state && Number(user.state.updatedAt) || 0;
    if (incoming >= current) { user.state = b.state; }
    const s = b.summary || {};
    user.summary = { startDate: clean(s.startDate, 40) || null, best: Math.max(0, Number(s.best) || 0),
      saved: Math.max(0, Number(s.saved) || 0), items: Math.max(0, Number(s.items) || 0), mode: clean(s.mode, 12) || null };
    if (b.name) user.name = clean(b.name, 30) || user.name;
    persist();
    return send(res, 200, { ok: true, state: user.state });
  }

  if (m === 'GET' && p === '/api/groups') {
    return send(res, 200, { groups: Object.values(db.groups).filter(g => g.members.includes(user.id)).map(g => groupView(g, user.id)) });
  }
  if (m === 'POST' && p === '/api/groups') {
    const b = await readJson(req);
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Donne un nom au groupe');
    if (Object.values(db.groups).filter(g => g.members.includes(user.id)).length >= 10) throw new HttpError(400, 'Limite de 10 groupes atteinte');
    const g = { id: id(), name, code: newCode(), owner: user.id, members: [user.id], messages: [] };
    db.groups[g.id] = g; persist();
    return send(res, 200, { group: groupView(g, user.id) });
  }
  if (m === 'POST' && p === '/api/groups/join') {
    throttle(req);
    const b = await readJson(req);
    const code = clean(b.code, 10).toUpperCase();
    const g = Object.values(db.groups).find(x => x.code === code);
    if (!g) throw new HttpError(404, 'Code introuvable');
    if (g.members.length >= 50) throw new HttpError(400, 'Ce groupe est complet');
    if (!g.members.includes(user.id)) g.members.push(user.id);
    persist();
    return send(res, 200, { group: groupView(g, user.id) });
  }
  let mm = p.match(/^\/api\/groups\/([a-f0-9]+)\/(leave|messages)$/);
  if (m === 'POST' && mm) {
    const g = db.groups[mm[1]];
    if (!g || !g.members.includes(user.id)) throw new HttpError(404, 'Groupe introuvable');
    if (mm[2] === 'leave') {
      g.members = g.members.filter(x => x !== user.id);
      if (!g.members.length) delete db.groups[g.id]; else if (g.owner === user.id) g.owner = g.members[0];
      persist();
      return send(res, 200, { ok: true });
    }
    const b = await readJson(req);
    const text = clean(b.text, 280);
    if (!text) throw new HttpError(400, 'Message vide');
    g.messages.push({ id: id(), userId: user.id, name: user.name, text, t: Date.now() });
    if (g.messages.length > 200) g.messages = g.messages.slice(-200);
    persist();
    return send(res, 200, { group: groupView(g, user.id) });
  }
  throw new HttpError(404, 'Route inconnue');
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Interdit');
  fs.readFile(file, (err, buf) => {
    if (err) {
      if (path.extname(rel)) return send(res, 404, 'Introuvable');
      return fs.readFile(path.join(PUBLIC, 'index.html'), (e2, b2) => e2 ? send(res, 404, 'Introuvable') : send(res, 200, b2, { 'Content-Type': MIME['.html'] }));
    }
    const ext = path.extname(file);
    send(res, 200, buf, { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600' });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
    else send(res, 405, 'Méthode non autorisée');
  } catch (e) {
    if (e instanceof HttpError) send(res, e.code, { error: e.message });
    else { console.error(e); send(res, 500, { error: 'Erreur serveur' }); }
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Mois Sans prêt sur http://localhost:${PORT}`));
module.exports = server;
