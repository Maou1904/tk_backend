const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { validateExtraction } = require('../pos-voice-schema');
const { createGasVoiceAI } = require('../gas-voice-ai');
const { createLocalInterpreter } = require('../gas-voice-local');
const raw = { items: [{ name: 'ถ่านดำ', quantity: 2, unit: 'ถุง' }], needsClarification: [] };
test('POS extraction grounds all three fields together and rejects invented prices, units, names and counts', () => {
    for (const text of ['ถ่านดำ 2 ถุง', 'ขอถ่านดำสองถุง', 'ถ่านดำ ๒ ถุง']) assert.deepEqual(validateExtraction(raw, text).items, raw.items);
    for (const text of ['ถ่านดำ 12 ถุง', 'ถ่านดำสิบสองถุง', 'ถ่านดำ 1.2 ถุง', 'ถ่านดำ 3 ถุง น้ำ 2 ขวด', 'ถ่านดำ 2 แพ็ค']) {
        assert.throws(() => validateExtraction(raw, text), { code: 'VOICE_AI_INVALID' });
    }
    assert.throws(() => validateExtraction({ ...raw, price: 1 }, 'ถ่านดำ 2 ถุง'));
    assert.throws(() => validateExtraction({ ...raw, items: [{ ...raw.items[0], name: 'ถ่านขาว' }] }, 'ถ่านดำ 2 ถุง'));
    assert.ok(validateExtraction(raw, 'ไม่เอาถ่านดำ 2 ถุง').errors.length);
    assert.deepEqual(validateExtraction({ items: [{ name: 'ถ่านดำ', quantity: 1000, unit: 'ถุง' }], needsClarification: [] }, 'ถ่านดำ 1,000 ถุง').items[0].quantity, 1000);
});
test('old workers remain gas-only; capable workers relay and validate POS jobs', async () => {
    const { publicKey } = crypto.generateKeyPairSync('ed25519');
    const service = createGasVoiceAI({ env: { GAS_VOICE_AI_ENABLED: 'true', GAS_VOICE_WORKER_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } });
    const worker = 'a'.repeat(32);
    service.heartbeat(worker, true);
    assert.equal(service.status('pos').enabled, false);
    await assert.rejects(service.parse('ถ่านดำ 2 ถุง', 1, undefined, 'pos'), { code: 'VOICE_AI_OFFLINE' });
    service.heartbeat(worker, true, ['gas', 'pos']);
    assert.equal(service.status('pos').enabled, true);
    const result = service.parse('ถ่านดำ 2 ถุง', 1, undefined, 'pos');
    const job = await service.poll(worker);
    assert.equal(job.kind, 'pos');
    service.complete(job.id, worker, raw);
    assert.deepEqual((await result).items, raw.items);
});
test('local interpreter selects the retail JSON schema and validates the model response', async () => {
    let request;
    const interpreter = createLocalInterpreter({ fetchImpl: async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:11434/api/chat'); request = JSON.parse(options.body);
        return { ok: true, json: async () => ({ done_reason: 'stop', message: { content: JSON.stringify(raw) } }) };
    } });
    assert.deepEqual(await interpreter.extract('ถ่านดำ 2 ถุง', undefined, 'pos'), raw);
    assert.ok(request.format.properties.items.items.properties.unit);
});
