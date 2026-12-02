// Exercises the authenticated application against a disposable local database.
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Client } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const connection = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
    host: process.env.DB_HOST || 'localhost', port: process.env.DB_PORT || 5432, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
};
const hostname = connection.connectionString ? new URL(connection.connectionString).hostname : connection.host;
assert(['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname), 'Only local PostgreSQL is allowed');
const database = `tingkum_pos_voice_test_${crypto.randomBytes(6).toString('hex')}`;
const password = crypto.randomBytes(24).toString('hex');
const admin = new Client({ ...connection, database: 'postgres' });
let client, child, base, token, created = false;
async function api(route, body, expected = 200, auth = true) {
    const res = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth && token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    const data = await res.json(); assert.equal(res.status, expected, `${route}: ${JSON.stringify(data)}`); return data;
}
(async () => {
    await admin.connect(); await admin.query(`CREATE DATABASE ${database}`); created = true;
    client = new Client({ ...connection, database }); await client.connect();
    const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port; await new Promise(resolve => server.close(resolve)); base = `http://127.0.0.1:${port}`;
    const env = { ...process.env, PORT: String(port), NODE_ENV: 'production', DEFAULT_OWNER_USERNAME: 'voice_qa', DEFAULT_OWNER_PASSWORD: password, DB_NAME: database, TZ: 'Asia/Bangkok' };
    if (connection.connectionString) { const url = new URL(connection.connectionString); url.pathname = `/${database}`; env.DATABASE_URL = url.toString(); }
    else env.DATABASE_URL = '';
    child = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, windowsHide: true, stdio: 'ignore' });
    let ready = false;
    for (let i = 0; i < 100; i++) {
        assert.equal(child.exitCode, null, 'Temporary backend exited');
        try { if ((await fetch(base + '/health')).ok) { ready = true; break; } } catch { /* Starting */ }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(ready, 'Temporary backend started');
    token = (await api('/api/auth/login', { username: 'voice_qa', password })).token;
    const session = await api('/api/app-sessions/today'); const sessionId = session.session_id;
    const route = `/api/pos-sessions/${sessionId}/cart/voice-items`;
    const a = (await client.query("INSERT INTO products (barcode,name,price,stock,unit) VALUES ('voice-1','ถ่านดำ',25,10,'ถุง') RETURNING id")).rows[0].id;
    const b = (await client.query("INSERT INTO products (barcode,name,price,stock,unit) VALUES ('voice-2','น้ำ',10,1,'ขวด') RETURNING id")).rows[0].id;
    const line = { productId: a, quantity: 2, unit: 'ถุง' };
    await api(route, { items: [line] }, 401, false);
    await api(route, { items: [line] }, 409);
    await api(`/api/app-sessions/${sessionId}/open`, {});
    for (const items of [[], [{ ...line, quantity: -1 }], [{ ...line, quantity: 1.5 }], [{ ...line, quantity: 1001 }], [line, line]]) await api(route, { items }, 400);
    await api(route, { items: [{ ...line, unit: 'แพ็ค' }] }, 409);
    await api(route, { items: [{ ...line, productId: 999999 }] }, 409);
    const added = await api(route, { items: [{ ...line, price: 1 }] }, 201);
    assert.equal(added.items.find(l => l.id === String(a)).quantity, 2);
    assert.equal(added.items.find(l => l.id === String(a)).price, 25);
    await api(route, { items: [line, { productId: b, quantity: 2, unit: 'ขวด' }] }, 409);
    assert.equal((await api(`/api/pos-sessions/${sessionId}/cart`)).items.find(l => l.id === String(a)).quantity, 2);
    const calls = await Promise.all([api(route, { items: [{ ...line, quantity: 5 }] }, 201), api(route, { items: [{ ...line, quantity: 5 }] }, 409)]);
    assert.equal(calls.length, 2);
    const cart = await api(`/api/pos-sessions/${sessionId}/cart`);
    assert.equal(cart.items.find(l => l.id === String(a)).quantity, 7);
    assert.equal((await client.query('SELECT stock FROM products WHERE id = $1', [a])).rows[0].stock, 10);
    assert.equal(Number((await client.query('SELECT COUNT(*) FROM sales_records')).rows[0].count), 0);
    console.log('PASS: authenticated/open-shop checks, exact units, quantity limits, database prices, atomic batches and concurrent stock checks; no sale created');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
    if (child?.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
    await client?.end();
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [database]); await admin.query(`DROP DATABASE ${database}`); }
    await admin.end();
});
