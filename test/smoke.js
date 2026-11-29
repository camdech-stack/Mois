// Test de fumée : API (comptes, synchro, groupes) sur un serveur temporaire.
const assert = require('assert'), os = require('os'), fs = require('fs'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mois-'));
const server = require('../server');
server.listen(0, async () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (p, method = 'GET', body, token) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  try {
    let r = await call('/api/register', 'POST', { name: 'Ana', email: 'ana@example.com', password: 'motdepasse1' });
    assert.equal(r.status, 200); const a = r.json.token;
    r = await call('/api/register', 'POST', { name: 'Ben', email: 'ben@example.com', password: 'motdepasse2' }); const b = r.json.token;
    assert.equal((await call('/api/register', 'POST', { name: 'X', email: 'ana@example.com', password: 'motdepasse1' })).status, 409);
    assert.equal((await call('/api/login', 'POST', { email: 'ana@example.com', password: 'faux' })).status, 401);
    assert.equal((await call('/api/me')).status, 401);
    r = await call('/api/state', 'PUT', { state: { v: 1, updatedAt: 5, startDate: '2026-11-01T00:00:00Z' }, summary: { startDate: '2026-11-01T00:00:00Z', best: 3, saved: 12.5, items: 20, mode: 'sucre' } }, a);
    assert.equal(r.status, 200);
    r = await call('/api/login', 'POST', { email: 'ana@example.com', password: 'motdepasse1' });
    assert.equal(r.json.state.startDate, '2026-11-01T00:00:00Z');
    r = await call('/api/groups', 'POST', { name: 'Famille' }, a); assert.equal(r.status, 200);
    const gid = r.json.group.id, code = r.json.group.code;
    r = await call('/api/groups/join', 'POST', { code: code.toLowerCase() }, b); assert.equal(r.json.group.members.length, 2);
    r = await call(`/api/groups/${gid}/messages`, 'POST', { text: '<b>Courage</b>' }, b); assert.equal(r.json.group.messages.length, 1);
    r = await call('/api/groups', 'GET', null, a); assert.equal(r.json.groups[0].members.find(m => m.me).saved, 12.5);
    assert.equal((await call('/api/groups/join', 'POST', { code: 'ZZZZZZ' }, a)).status, 404);
    assert.equal((await call(`/api/groups/${gid}/leave`, 'POST', {}, b)).status, 200);
    const res = await fetch(base + '/../server.js'); assert.notEqual(res.status, 500);
    assert.equal((await fetch(base + '/%2e%2e/server.js')).status === 200 && (await (await fetch(base + '/%2e%2e/server.js')).text()).includes('createServer'), false);
    console.log('API OK');
  } catch (e) { console.error(e); process.exitCode = 1; }
  server.close(); setTimeout(() => process.exit(), 200);
});
