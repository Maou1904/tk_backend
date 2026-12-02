// Real local Ollama inference only. No relay, production API, database or microphone.
const assert = require('node:assert/strict');
const { createLocalInterpreter } = require('../gas-voice-local');
(async () => {
    const interpreter = createLocalInterpreter();
    for (const [text, expected] of [
        ['ถ่านดำ 2 ถุง', [{ name: 'ถ่านดำ', quantity: 2, unit: 'ถุง' }]],
        ['ถ่านดำสองถุง', [{ name: 'ถ่านดำ', quantity: 2, unit: 'ถุง' }]],
        ['ถ่านดำ 2 ถุง แล้วก็น้ำ 3 ขวด', [{ name: 'ถ่านดำ', quantity: 2, unit: 'ถุง' }, { name: 'น้ำ', quantity: 3, unit: 'ขวด' }]],
    ]) {
        const start = Date.now(); const extraction = await interpreter.extract(text, undefined, 'pos');
        assert.deepEqual(extraction.items, expected); assert.deepEqual(extraction.needsClarification, []);
        console.log(JSON.stringify({ scenario: text, durationMs: Date.now() - start, passed: true }));
    }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
