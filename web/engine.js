//==============================================================================
// engine.js : cycle-accurate software model of rtl/key_scan.v
//
// One engine.step() == one rising clock edge. The state variables and update
// order mirror the Verilog non-blocking assignments exactly, so the web bench
// shows identical behaviour to the Icarus/Yosys-verified RTL.
//
// Matrix model (diode-less): row/column lines are 8 graph nodes and every
// held switch is an edge. While one row is driven low, a column reads low iff
// the closed-switch network connects it to the active row (flood fill), which
// reproduces phantom/ghost conduction paths.
//==============================================================================

export const PRESS = 1;
export const RELEASE = 0;
const PEND_NONE = 0, PEND_ONE = 1, PEND_TWO = 2;

export class KeyScanEngine {
    // config: { hold: [[lo,hi], ... x16], stall: [lo, hi] | null }
    constructor(config = {}) {
        this.cfg = {
            hold: Array.from({ length: 16 }, () => null),
            stall: null,
            ...config,
        };
        this.reset();
    }

    reset() {
        this.beatCnt = 0;          // 0..15
        this.roundCnt = 0;         // 0..63 wraps
        this.rawQ = new Array(16).fill(0);
        this.keyState = new Array(16).fill(0);
        this.debCnt = new Array(16).fill(0);
        this.pendSlot = new Array(16).fill(PEND_NONE);
        this.pendDir = new Array(16).fill(RELEASE);
        this.evValid = 0;
        this.evKind = RELEASE;
        this.evKey = 0;
        this.tick = 0;             // clock edge count since reset
        this.lastSample = null;    // row/col snapshot of the current beat
        this.lastHandshake = null; // event popped on the previous edge
        this.eventLog = [];        // {tick, round, key, kind, stalled}
        this.trace = [];           // per-beat rows (capped by the UI)
        this.flips = new Array(16).fill(0);
        this.backlogMark = new Array(16).fill(0); // flips decided while ready=0
        this.flipDir = new Array(16).fill(RELEASE);
        this.ghostComb = new Array(16).fill(0);
    }

    //-------------------------------------------------------------- geometry
    get rowIdx() { return this.beatCnt >> 2; }
    get colBeat() { return this.beatCnt & 3; }
    get sampleStrobe() { return this.colBeat === 3; }
    get roundStart() { return this.beatCnt === 0; }
    get scanBeat() { return this.colBeat; }
    rowDrive() {
        // one-hot low: active row bit is 0
        return (~(1 << this.rowIdx)) & 0xF;
    }

    // Physical switch state for a given round (inclusive hold intervals).
    keyHeld(key, round) {
        const iv = this.cfg.hold[key];
        if (!iv) return false;
        const ivs = Array.isArray(iv[0]) ? iv : [iv];
        return ivs.some(([lo, hi]) => round >= lo && round <= hi);
    }

    readyForRound(round) {
        if (!this.cfg.stall) return true;
        const [lo, hi] = this.cfg.stall;
        return !(round >= lo && round <= hi);
    }

    // Diode-less column read via connected-component flood fill.
    readColumns() {
        const visited = new Array(8).fill(false); // 0..3 rows, 4..7 cols
        const queue = [this.rowIdx];
        visited[this.rowIdx] = true;
        const colLow = new Array(4).fill(false);
        let head = 0;
        while (head < queue.length) {
            const node = queue[head++];
            if (node < 4) {
                const r = node;
                for (let c = 0; c < 4; c++) {
                    if (this.keyHeld(r * 4 + c, this.roundCnt) &&
                        !visited[4 + c]) {
                        visited[4 + c] = true;
                        queue.push(4 + c);
                    }
                }
            } else {
                const c = node - 4;
                colLow[c] = true;
                for (let r = 0; r < 4; r++) {
                    if (this.keyHeld(r * 4 + c, this.roundCnt) &&
                        !visited[r]) {
                        visited[r] = true;
                        queue.push(r);
                    }
                }
            }
        }
        // col_sense is low-active; raw closed bit = ~sense
        return colLow.map((low) => (low ? 0 : 1)); // index: sense bits
    }

    // 2x2 full-closed rectangle detection on last round's samples.
    computeGhost() {
        const g = new Array(16).fill(0);
        for (let r1 = 0; r1 < 4; r1++) {
            for (let r2 = r1 + 1; r2 < 4; r2++) {
                for (let c1 = 0; c1 < 4; c1++) {
                    for (let c2 = c1 + 1; c2 < 4; c2++) {
                        if (this.rawQ[r1 * 4 + c1] && this.rawQ[r1 * 4 + c2] &&
                            this.rawQ[r2 * 4 + c1] && this.rawQ[r2 * 4 + c2]) {
                            g[r1 * 4 + c1] = 1; g[r1 * 4 + c2] = 1;
                            g[r2 * 4 + c1] = 1; g[r2 * 4 + c2] = 1;
                        }
                    }
                }
            }
        }
        return g;
    }

    headPending() {
        for (let k = 0; k < 16; k++) {
            if (this.pendSlot[k] !== PEND_NONE) return k;
        }
        return -1;
    }

    // One rising clock edge.
    step() {
        this.tick++;
        this.lastHandshake = null;

        // Snapshot inputs at this edge
        const ready = this.readyForRound(this.roundCnt) ? 1 : 0;
        const colSense = this.readColumns(); // 4-bit, bit c: 0 = closed

        // ---- combinational decisions based on current (pre-edge) state ----
        this.ghostComb = this.computeGhost();
        this.flips = new Array(16).fill(0);
        this.flipDir = new Array(16).fill(RELEASE);
        for (let k = 0; k < 16; k++) {
            if (!this.ghostComb[k] &&
                this.rawQ[k] !== this.keyState[k] &&
                this.debCnt[k] === 2) {
                this.flips[k] = 1;
                this.flipDir[k] = this.rawQ[k];
            }
        }
        const headBefore = this.headPending();

        // next-state scratch (Verilog NBA semantics)
        let nextValid = this.evValid;
        let nextKind = this.evKind;
        let nextKey = this.evKey;
        const nextSlot = this.pendSlot.slice();
        const nextDir = this.pendDir.slice();
        const nextBacklogMark = this.backlogMark.slice();

        // 1) handshake / load. The output register is driven from the priority
        //    head (smallest buffered key). A handshake pops the head and drops
        //    valid for one cycle; the load branch re-arbitrates the next head
        //    on the following clock. While ready is low valid/payload hold, so
        //    no event is lost and the backlog drains smallest key first.
        let poppedKey = -1;
        if (this.evValid && ready) {
            poppedKey = headBefore;
            nextValid = 0;
        } else if (!this.evValid && headBefore >= 0) {
            nextValid = 1;
            nextKey = headBefore;
            nextKind = this.pendDir[headBefore];
        }
        // evValid && !ready: register holds (valid stays asserted)

        // 2) per-key pending array: pop then push, smallest key first
        for (let k = 0; k < 16; k++) {
            let slot = nextSlot[k];
            let dir = nextDir[k];

            if (this.evValid && ready && poppedKey === k) {
                if (slot === PEND_ONE) {
                    slot = PEND_NONE;
                } else if (slot === PEND_TWO) {
                    slot = PEND_ONE;
                    dir = dir ? RELEASE : PRESS;
                } else {
                    slot = PEND_NONE;
                }
            }

            if (this.roundStart && this.flips[k]) {
                const fdir = this.flipDir[k];
                if (slot === PEND_NONE) {
                    slot = PEND_ONE; dir = fdir;
                } else if (slot === PEND_ONE) {
                    slot = (fdir === dir) ? PEND_ONE : PEND_TWO;
                } else if (slot === PEND_TWO) {
                    slot = PEND_ONE; dir = fdir;
                }
            }
            nextSlot[k] = slot;
            nextDir[k] = dir;
        }

        // 3) round-start debounce / state update
        const nextDeb = this.debCnt.slice();
        const nextState = this.keyState.slice();
        let nextRound = this.roundCnt;
        if (this.roundStart) {
            nextRound = (this.roundCnt + 1) & 63;
            for (let k = 0; k < 16; k++) {
                if (this.ghostComb[k]) {
                    // frozen: hold state and counter
                } else if (this.rawQ[k] === this.keyState[k]) {
                    nextDeb[k] = 0;
                } else if (this.debCnt[k] === 2) {
                    nextState[k] = this.rawQ[k];
                    nextDeb[k] = 0;
                    // a flip decided while ready is low enters the backlog
                    if (!ready) nextBacklogMark[k] = 1;
                } else {
                    nextDeb[k] = this.debCnt[k] + 1;
                }
            }
        }

        // 4) scan sequencing + last-beat column sampling
        const nextRaw = this.rawQ.slice();
        if (this.sampleStrobe) {
            const r = this.rowIdx;
            for (let c = 0; c < 4; c++) {
                nextRaw[r * 4 + c] = colSense[c] ? 0 : 1; // low sense => closed
            }
        }
        const nextBeat = (this.beatCnt + 1) & 15;

        // record handshake event (the one just popped). `stalled` marks any
        // event belonging to a key whose flip was decided while ready was low;
        // the mark persists until the key's whole backlog has drained.
        if (this.evValid && ready && poppedKey >= 0) {
            const rec = {
                tick: this.tick,
                round: this.roundCnt,
                key: poppedKey,
                kind: this.pendDir[poppedKey],
                stalled: !!this.backlogMark[poppedKey],
            };
            this.eventLog.push(rec);
            this.lastHandshake = rec;
            // the key has fully drained only when no pending slot remains
            if (nextSlot[poppedKey] === PEND_NONE) {
                nextBacklogMark[poppedKey] = 0;
            }
        }

        // beat trace round label. At a round-start edge roundCnt still holds
        // the OLD round and increments to roundCnt+1 this edge, so the beat
        // belongs to round (roundCnt+1-1) = roundCnt. On all later edges
        // roundCnt already equals the round in progress.
        const traceRound = this.roundCnt;
        const sample = {
            tick: this.tick,
            round: traceRound,
            roundStart: this.roundStart,
            beat: this.beatCnt,
            row: this.rowIdx,
            colBeat: this.colBeat,
            rowDrive: this.rowDrive(),
            colSense: colSense.slice(),
            sampled: this.sampleStrobe,
            ready,
            evValidBefore: this.evValid,
            evKind: this.evKind,
            evKey: this.evKey,
            handshake: !!(this.evValid && ready),
            ghost: this.ghostComb.slice(),
            flips: this.flips.slice(),
            flipDir: this.flipDir.slice(),
            keyState: this.keyState.slice(),
            debCnt: this.debCnt.slice(),
            pendSlot: this.pendSlot.slice(),
            pendDir: this.pendDir.slice(),
        };
        this.lastSample = sample;
        this.trace.push(sample);
        if (this.trace.length > 4096) this.trace.shift();

        // commit next state
        this.evValid = nextValid;
        this.evKind = nextKind;
        this.evKey = nextKey;
        this.pendSlot = nextSlot;
        this.pendDir = nextDir;
        this.backlogMark = nextBacklogMark;
        this.debCnt = nextDeb;
        this.keyState = nextState;
        this.roundCnt = nextRound;
        this.rawQ = nextRaw;
        this.beatCnt = nextBeat;
        return sample;
    }

    // Run whole rounds until a round boundary past `rounds` has been reached.
    runRounds(rounds) {
        const targetTick = this.tick + rounds * 16;
        while (this.tick < targetTick) this.step();
    }
}
