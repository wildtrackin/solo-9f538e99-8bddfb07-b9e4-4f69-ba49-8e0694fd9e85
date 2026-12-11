// Randomized backlog/compression stress test for KeyScanEngine.
// Each trial runs a random key schedule under a ready-low stall window, then
// a quiet drain tail (no holds, ready high). Checks:
//   - 16 beats and 4 column samples per completed round, stall included
//   - no handshake while ready is low; valid is held high when backlogged
//   - the backlog (flips produced during the stall) drains smallest key first
//   - per-key delivered event directions always alternate press/release
//   - after the drain: all keys idle, even event counts, pending slots empty
//   - three-corner ghost: rectangle corners never flip while intact
//   - pair / multi-flip compression counts
import { KeyScanEngine, PRESS, RELEASE } from '../web/engine.js';

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

let failures = 0;
const assert = (cond, msg) => {
    if (!cond) { console.log('FAIL:', msg); failures++; }
};

for (let trial = 0; trial < 40; trial++) {
    const rand = rng(0x9e3779b9 ^ Math.imul(trial, 2654435761));
    const hold = Array.from({ length: 16 }, () => []);
    const activeRounds = 30 + Math.floor(rand() * 10); // +18 drain stays < 64

    for (let k = 0; k < 16; k++) {
        let pos = 1 + Math.floor(rand() * 4);
        while (pos < activeRounds - 2 && rand() < 0.6) {
            const len = 1 + Math.floor(rand() * 5);
            const hi = Math.min(activeRounds - 1, pos + len);
            hold[k].push([pos, hi]);
            pos = hi + 2 + Math.floor(rand() * 3);
        }
    }
    const stallLo = 8 + Math.floor(rand() * 8);
    const stall = [stallLo, Math.min(activeRounds - 3, stallLo + 12)];

    const totalRounds = activeRounds + 18; // quiet drain tail
    const eng = new KeyScanEngine({
        hold: hold.map((iv) => (iv.length ? iv : null)),
        stall,
    });
    eng.runRounds(totalRounds);

    // 1) timing: 16 beats / 4 samples per completed round (labels 1..N-1)
    const beats = {}, samples = {};
    for (const t of eng.trace) {
        beats[t.round] = (beats[t.round] || 0) + 1;
        if (t.sampled) samples[t.round] = (samples[t.round] || 0) + 1;
    }
    for (let r = 1; r < totalRounds; r++) {
        assert(beats[r] === 16, `trial ${trial} round ${r} beats=${beats[r]}`);
        assert(samples[r] === 4, `trial ${trial} round ${r} samples=${samples[r]}`);
    }

    // 2) stall accepts nothing; valid held high at least once while stalled
    let sawValidUnderStall = false;
    for (const t of eng.trace) {
        if (t.round >= stall[0] && t.round <= stall[1]) {
            assert(!t.handshake, `trial ${trial} handshake during stall`);
            if (t.evValidBefore) sawValidUnderStall = true;
        }
    }

    // 3) backlog ordering. Every event marked `stalled` belongs to a key whose
    //    flip was decided while ready was low. The head-of-queue priority rule
    //    means that, among backlogged events, smaller keys drain first; a fresh
    //    post-stall flip may legitimately jump ahead, so we assert relative
    //    order only between consecutive backlogged events in the delivery log.
    const stalledEvents = eng.eventLog.filter((e) => e.stalled);
    if (stalledEvents.length > 0) {
        assert(sawValidUnderStall,
            `trial ${trial} backlog existed but valid never held`);
        for (let i = 1; i < stalledEvents.length; i++) {
            assert(stalledEvents[i].key >= stalledEvents[i - 1].key,
                `trial ${trial} backlog key order violated: ` +
                `${stalledEvents[i - 1].key} then ${stalledEvents[i].key}`);
        }
        assert(stalledEvents.every((e) => e.round > stall[1]),
            `trial ${trial} backlogged event delivered during stall`);
        // a key's backlogged events themselves alternate direction
        const byKey = {};
        for (const e of stalledEvents) {
            (byKey[e.key] ??= []).push(e.kind);
        }
        for (const [k, seq] of Object.entries(byKey)) {
            for (let i = 1; i < seq.length; i++) {
                assert(seq[i] !== seq[i - 1],
                    `trial ${trial} backlogged key ${k} repeated direction`);
            }
        }
    }

    // 4) per-key directions alternate
    const perKey = new Map();
    for (const e of eng.eventLog) {
        const seq = perKey.get(e.key) || [];
        if (seq.length) {
            assert(seq[seq.length - 1] !== e.kind,
                `trial ${trial} key ${e.key} repeated direction`);
        }
        seq.push(e.kind);
        perKey.set(e.key, seq);
    }

    // 5) drained end state
    for (let k = 0; k < 16; k++) {
        assert(eng.keyState[k] === 0,
            `trial ${trial} key ${k} still pressed after drain`);
        assert((perKey.get(k) || []).length % 2 === 0,
            `trial ${trial} key ${k} odd event count`);
        assert(eng.pendSlot[k] === 0,
            `trial ${trial} key ${k} pending slot not drained`);
    }
    assert(eng.evValid === 0, `trial ${trial} ev_valid stuck high`);
}

// Three corners of a 2x2 rectangle held together: all four corners stay
// frozen while the rectangle reads fully closed - no flips, no phantom key 5.
{
    const hold = Array.from({ length: 16 }, () => null);
    hold[0] = [[4, 24]]; hold[1] = [[4, 24]]; hold[4] = [[4, 24]];
    const eng = new KeyScanEngine({ hold, stall: null });
    eng.runRounds(40);
    assert(!eng.eventLog.some((e) => [0, 1, 4, 5].includes(e.key)),
        'ghost rectangle corners flipped while intact');
    assert(eng.keyState.every((v) => v === 0), 'ghost test final state not idle');
}

// Pair compression: one press + one release fully inside the stall emits
// exactly a press then a release.
{
    const hold = Array.from({ length: 16 }, () => null);
    hold[3] = [[23, 26]];
    const eng = new KeyScanEngine({ hold, stall: [21, 40] });
    eng.runRounds(50);
    const ev = eng.eventLog.filter((e) => e.key === 3);
    assert(ev.length === 2 && ev[0].kind === PRESS &&
           ev[1].kind === RELEASE,
        `pair compression gave ${ev.length} events`);
}

// Three backlogged flips (press-release-press) followed by a release outside
// the stall compress to a single press and a single release (net change).
{
    const hold = Array.from({ length: 16 }, () => null);
    hold[7] = [[22, 24], [26, 28]]; // P, R, P decided while stalled, then R
    const eng = new KeyScanEngine({ hold, stall: [21, 40] });
    eng.runRounds(50);
    const ev = eng.eventLog.filter((e) => e.key === 7);
    const kinds = ev.map((e) => e.kind).join(',');
    assert(ev.length === 2 && kinds === `${PRESS},${RELEASE}`,
        `three-flip net compression gave ${ev.length} events: ${kinds}`);
}

if (failures === 0) {
    console.log('PASS: 40 randomized trials + ghost/pair/net-change tests');
} else {
    console.log(`FAIL: ${failures} assertion(s)`);
    process.exit(1);
}
