// Parity test: the JS engine must reproduce the spec event sequences that
// the Verilog testbench checks. Run with: node sim/engine_parity.mjs
import { KeyScanEngine, PRESS, RELEASE } from '../web/engine.js';

function specHold() {
    // key0 rounds 0..19, keys1/4 rounds 10..30, key2 rounds 25..30
    const hold = Array.from({ length: 16 }, () => null);
    hold[0] = [[0, 19]];
    hold[1] = [[10, 30]];
    hold[4] = [[10, 30]];
    hold[2] = [[25, 30]];
    return hold;
}

const expectedA = [
    [0, PRESS], [0, RELEASE], [1, PRESS], [4, PRESS],
    [2, PRESS], [1, RELEASE], [2, RELEASE], [4, RELEASE],
];
const expectedB = [
    [0, PRESS], [0, RELEASE], [1, PRESS], [1, RELEASE],
    [2, PRESS], [2, RELEASE], [4, PRESS], [4, RELEASE],
];

function run(stall) {
    const eng = new KeyScanEngine({ hold: specHold(), stall });
    eng.runRounds(60);
    return eng.eventLog.map((e) => [e.key, e.kind]);
}

let failures = 0;
function check(name, got, expected) {
    const ok = got.length === expected.length &&
        got.every(([k, d], i) => k === expected[i][0] && d === expected[i][1]);
    console.log(`${ok ? 'PASS' : 'FAIL'} [${name}] ${got.length} events`);
    if (!ok) {
        failures++;
        console.log('  got     ', got);
        console.log('  expected', expected);
    }
}

check('A no-stall', run(null), expectedA);
check('B stall 21..40', run([21, 40]), expectedB);

// Structural property checks on a fresh engine
const eng = new KeyScanEngine({ hold: specHold(), stall: null });
eng.runRounds(24);
// ghost rectangle {0,1,4,5} must appear while keys 0,1,4 are held
const ghostSeen = eng.trace.some((t) =>
    t.ghost[0] && t.ghost[1] && t.ghost[4] && t.ghost[5]);
console.log(`${ghostSeen ? 'PASS' : 'FAIL'} ghost rectangle detected`);
if (!ghostSeen) failures++;

// every fully completed round must contain exactly 16 beats and four samples.
// Round 0 only contains its round-start edge in the trace (its remaining
// beats carry round label 1), and the in-flight final round is partial.
const beats = {};
const samples = {};
for (const t of eng.trace) {
    beats[t.round] = (beats[t.round] || 0) + 1;
    if (t.sampled) samples[t.round] = (samples[t.round] || 0) + 1;
}
const completeRounds = Object.keys(beats).map(Number)
    .filter((r) => r !== 0 && r !== eng.roundCnt);
const beatOk = completeRounds.length > 0 &&
    completeRounds.every((r) => beats[r] === 16 && samples[r] === 4);
console.log(`${beatOk ? 'PASS' : 'FAIL'} 16 beats / 4 samples per round`);
if (!beatOk) failures++;

process.exit(failures ? 1 : 0);
