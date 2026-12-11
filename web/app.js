//==============================================================================
// app.js : UI controller for the 4x4 matrix scan bench
//==============================================================================
import { KeyScanEngine, PRESS, RELEASE } from './engine.js';

const $ = (sel) => document.querySelector(sel);

const SPEC_HOLD = {
    0: [[0, 19]],
    1: [[10, 30]],
    4: [[10, 30]],
    2: [[25, 30]],
};

let engine = null;
let synthData = null;

// ------------------------------------------------------------- config parse
function parseIntervals(text) {
    const out = [];
    for (const part of text.split(';').map((s) => s.trim()).filter(Boolean)) {
        const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
        if (!m) throw new Error(`区间格式错误: "${part}"，应为 起-止`);
        const lo = parseInt(m[1], 10);
        const hi = parseInt(m[2], 10);
        if (lo > hi || lo < 0 || hi > 63)
            throw new Error(`区间越界: "${part}"（允许 0-63）`);
        out.push([lo, hi]);
    }
    return out.length ? out : null;
}

function intervalsText(iv) {
    if (!iv) return '';
    return iv.map(([lo, hi]) => `${lo}-${hi}`).join(';');
}

function readConfig() {
    const hold = Array.from({ length: 16 }, () => null);
    document.querySelectorAll('#cfgTable tbody tr').forEach((tr) => {
        const key = parseInt(tr.dataset.key, 10);
        hold[key] = parseIntervals(tr.querySelector('input').value);
    });
    const stallText = $('#stallInput').value.trim();
    const stall = stallText ? parseIntervals(stallText)[0] : null;
    const rounds = Math.max(1, Math.min(64,
        parseInt($('#roundsInput').value, 10) || 45));
    return { hold, stall, rounds };
}

function loadPreset(name) {
    const rows = document.querySelectorAll('#cfgTable tbody tr');
    rows.forEach((tr) => {
        const key = parseInt(tr.dataset.key, 10);
        let iv = null;
        if (name === 'A' || name === 'B') iv = SPEC_HOLD[key] || null;
        if (name === 'ghost') {
            if (key === 0 || key === 1 || key === 4) iv = [[5, 20]];
        }
        tr.querySelector('input').value = intervalsText(iv);
    });
    $('#stallInput').value = name === 'B' ? '21-40' : '';
    $('#roundsInput').value = name === 'ghost' ? 30 : 45;
}

// ------------------------------------------------------------- engine build
function newEngine() {
    const cfg = readConfig();
    engine = new KeyScanEngine({ hold: cfg.hold, stall: cfg.stall });
    renderAll();
}
// ------------------------------------------------------------- rendering
function fmtSense(bits4) {
    // bit index c -> display C3..C0, low == closed
    return [3, 2, 1, 0].map((c) => bits4[c] ? '1' : '0').join('');
}

function renderMatrix() {
    const tb = $('#matrixView tbody');
    const curRound = engine.roundCnt;
    let html = '';
    for (let r = 0; r < 4; r++) {
        html += '<tr>';
        for (let c = 0; c < 4; c++) {
            const k = r * 4 + c;
            const held = engine.keyHeld(k, curRound);
            const raw = !!engine.rawQ[k];
            const state = !!engine.keyState[k];
            const ghost = !!engine.ghostComb[k];
            const cls = [held ? 'held' : '', raw ? 'raw' : '',
                         state ? 'state' : '', ghost ? 'ghost' : '']
                .filter(Boolean).join(' ');
            html += `<td class="${cls}">
                       <span class="knum">K${k}</span>
                       <span class="kpos">r${r}c${c}</span>
                     </td>`;
        }
        html += '</tr>';
    }
    tb.innerHTML = html;
}

function renderHandshake() {
    const s = engine.lastSample;
    $('#hsValid').textContent = engine.evValid;
    $('#hsValid').className = engine.evValid ? 'on' : 'off';
    const ready = s ? s.ready : 1;
    $('#hsReady').textContent = ready;
    $('#hsReady').className = ready ? 'on' : 'off';
    $('#hsKind').textContent = engine.evValid
        ? (engine.evKind === PRESS ? '按下' : '松开') : '—';
    $('#hsKey').textContent = engine.evValid ? `K${engine.evKey}` : '—';
    $('#hsRound').textContent = engine.roundCnt;
    $('#hsBeat').textContent = `${engine.beatCnt}/16`;

    const list = $('#eventList');
    list.innerHTML = engine.eventLog.map((e) =>
        `<li class="${e.kind === PRESS ? 'press' : 'release'}">
           t${e.tick} 轮${e.round} · K${e.key}
           ${e.kind === PRESS ? '按下 PRESS' : '松开 RELEASE'}
         </li>`).join('') || '<li>（暂无）</li>';
}

function stateBits(arr16) {
    return arr16.map((b) =>
        `<span class="${b ? 'b1' : 'b0'}">${b}</span>`).join('');
}

function renderTrace() {
    const body = $('#traceTable tbody');
    const rows = engine.trace.slice(-400);
    body.innerHTML = rows.map((t) => {
        const flipPills = [];
        t.flips.forEach((f, k) => {
            if (f) {
                const isPress = t.flipDir[k] === PRESS;
                flipPills.push(
                    `<span class="pill ${isPress ? 'press' : 'release'}">` +
                    `K${k}${isPress ? '按' : '松'}</span>`);
            }
        });
        t.ghost.forEach((g, k) => {
            if (g) flipPills.push(`<span class="pill ghost">K${k}冻结</span>`);
        });
        const sense = fmtSense(t.colSense);
        const senseCells = [3, 2, 1, 0].map((c) =>
            t.colSense[c] ? 'high' : 'low').join(' ');
        return `<tr class="${[
            t.sampled ? 'sample-row' : '',
            t.handshake ? 'handshake-row' : '',
            !t.ready ? 'stall-row' : '',
        ].join(' ')}">
          <td>${t.tick}</td>
          <td>${t.round}</td>
          <td>${t.beat}</td>
          <td>${t.rowDrive.toString(2).padStart(4, '0')}</td>
          <td><span class="${senseCells}">${sense}</span></td>
          <td>${t.sampled ? '采✓' : ''}</td>
          <td>${t.ready}</td>
          <td>${t.evValidBefore}</td>
          <td>${t.handshake ? '握手✓' : ''}</td>
          <td>${flipPills.join(' ') || '—'}</td>
          <td class="keystate-bits">${stateBits(t.keyState)}</td>
        </tr>`;
    }).join('');
    const scroll = $('.table-scroll');
    scroll.scrollTop = scroll.scrollHeight;
}

function renderAll() {
    renderMatrix();
    renderHandshake();
    renderTrace();
}

// ------------------------------------------------------------- synth panel
async function loadSynth() {
    try {
        const resp = await fetch('synth_report.json');
        synthData = await resp.json();
    } catch (err) {
        $('#synthReport').innerHTML =
            '<span class="fail">未找到 synth_report.json，请先运行综合脚本。</span>';
        return;
    }
    const ok = synthData.latches === 0 &&
               synthData.ff_bits <= synthData.ff_budget;
    $('#synthReport').innerHTML =
        `触发器位数：<b>${synthData.ff_bits}</b> / 预算 ${synthData.ff_budget}\n` +
        `触发器单元：${synthData.ff_cells}（均为同步复位 SDFF）\n` +
        `锁存器数量：<b>${synthData.latches}</b>\n` +
        (ok ? '<span class="pass">PASS：无锁存器，FF 位数满足约束</span>'
            : '<span class="fail">FAIL：约束未满足</span>');
    $('#ffTable').innerHTML =
        '<tr><th>寄存器</th><th>位数</th><th>RTL 宽度</th></tr>' +
        Object.entries(synthData.groups).map(([k, v]) =>
            `<tr><td>${k}</td><td>${v.bits}</td><td>${v.rtl_width}</td></tr>`
        ).join('') +
        `<tr><td><b>合计</b></td><td><b>${synthData.ff_bits}</b></td><td></td></tr>`;
}

// ------------------------------------------------------------- build config UI
function buildConfigTable() {
    const tb = document.querySelector('#cfgTable tbody');
    let html = '';
    for (let k = 0; k < 16; k++) {
        const r = Math.floor(k / 4), c = k % 4;
        html += `<tr data-key="${k}">
                   <td>K${k}</td><td>r${r},c${c}</td>
                   <td><input type="text" placeholder="如 0-19" /></td>
                 </tr>`;
    }
    tb.innerHTML = html;
}

// ------------------------------------------------------------- wire controls
function runRounds() {
    try {
        const cfg = readConfig();
        // rebuild only if configuration changed meaningfully; simplest safe
        // approach: keep current engine if it has no steps, else apply config
        if (engine.tick > 0) newEngine();
        engine.runRounds(cfg.rounds);
        renderAll();
    } catch (err) {
        alert(err.message);
    }
}

function init() {
    buildConfigTable();
    loadPreset('A');
    newEngine();
    loadSynth();

    $('#btnSpec').addEventListener('click', () => { loadPreset('A'); newEngine(); });
    $('#btnClear').addEventListener('click', () => {
        document.querySelectorAll('#cfgTable input').forEach((i) => i.value = '');
        $('#stallInput').value = '';
        newEngine();
    });
    $('#btnRun').addEventListener('click', runRounds);
    $('#btnStep').addEventListener('click', () => { engine.step(); renderAll(); });
    $('#btnRound').addEventListener('click', () => {
        for (let i = 0; i < 16; i++) engine.step();
        renderAll();
    });
    $('#btnReset').addEventListener('click', newEngine);
    document.querySelectorAll('.presets button').forEach((btn) => {
        btn.addEventListener('click', () => {
            loadPreset(btn.dataset.preset);
            newEngine();
        });
    });
}

// Self-start in a real browser. The guard also makes the module safe to load
// in headless test harnesses that drive init() explicitly.
if (typeof document !== 'undefined' &&
    !window.__KEY_SCAN_NO_AUTOINIT__) {
    document.addEventListener('DOMContentLoaded', init);
}
