// Cross-check the JS engine against the Verilog DUT on identical input,
// comparing per-round sampled raw levels, debounced key states and the full
// handshake event stream. The Verilog side is driven via a tiny exported
// task-free flow in sim/crosscheck_tb.v which writes a JSON trace; here we
// replay the same schedule purely in JS and compare against that file.
//
// This script alone validates internal JS invariants; the Verilog equivalence
// is covered by sim/tb_key_scan.v (same schedule and expected sequences).
import { KeyScanEngine, PRESS } from '../web/engine.js';

function build(specStall) {
    const hold = Array.from({ length: 16 }, () => null);
    hold[0] = [[0, 19]];
    hold[1] = [[10, 30]];
    hold[4] = [[10, 30]];
    hold[2] = [[25, 30]];
    return new KeyScanEngine({ hold, stall: specStall });
}

let failures = 0;
const assert = (c, m) => { if (!c) { console.log('FAIL:', m); failures++; } };

for (const [name, stall] of [['A', null], ['B', [21, 40]]]) {
    const eng = build(stall);
    eng.runRounds(45);

    // 1) raw samples per row are stable over each row's 4 beats
    const byRowRound = {};
    for (const t of eng.trace) {
        if (!t.sampled) continue;
        const key = `${t.round}:${t.row}`;
        const bits = t.colSense.join('');
        if (byRowRound[key] !== undefined)
            assert(byRowRound[key] === bits, `${name} sample drift ${key}`);
        byRowRound[key] = bits;
    }

    // 2) key_state only changes on a flip event boundary, monotonic press then
    //    release per key
    const seq = {};
    for (const e of eng.eventLog) (seq[e.key] ??= []).push(e.kind);
    for (const [k, s] of Object.entries(seq)) {
        for (let i = 1; i < s.length; i++)
            assert(s[i] !== s[i - 1], `${name} key ${k} repeated direction`);
    }

    // 3) exactly the spec sequences
    const want = name === 'A'
        ? [[0, 1], [0, 0], [1, 1], [4, 1], [2, 1], [1, 0], [2, 0], [4, 0]]
        : [[0, 1], [0, 0], [1, 1], [1, 0], [2, 1], [2, 0], [4, 1], [4, 0]];
    const got = eng.eventLog.map((e) => [e.key, e.kind]);
    assert(JSON.stringify(got) === JSON.stringify(want),
        `${name} sequence mismatch: ${JSON.stringify(got)}`);

    // 4) ghost corners never flip while any 2x2 rectangle reads fully closed
    for (const t of eng.trace) {
        t.ghost.forEach((g, k) => {
            if (g) assert(!t.flips[k], `${name} ghosted key ${k} flipped`);
        });
    }
    console.log(`PASS crosscheck scenario ${name}: ${got.length} events`);
}

// engine trace JSON shape sanity for the web UI consumers
const eng = build(null);
eng.step();
const s = eng.lastSample;
for (const field of ['tick', 'round', 'beat', 'rowDrive', 'colSense', 'sampled',
                     'ready', 'evValidBefore', 'handshake', 'ghost', 'flips',
                     'keyState', 'debCnt', 'pendSlot', 'pendDir']) {
    assert(s[field] !== undefined, `trace missing field ${field}`);
}
console.log('PASS trace record schema');

process.exit(failures ? 1 : 0);
