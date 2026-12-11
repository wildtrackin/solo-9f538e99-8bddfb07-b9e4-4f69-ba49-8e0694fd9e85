// DOM smoke test that works around jsdom's lack of native ES-module support:
// import the engine as a real ESM, build a sandbox whose module namespace is
// pre-populated, then evaluate app.js inside it against the real page DOM.
import { JSDOM } from '/tmp/solo-develop.Vj5xbBUI/tools/node_modules/jsdom/lib/api.js';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as engine from '../web/engine.js';

const WEB = '/workspace/web';
const html = readFileSync(`${WEB}/index.html`, 'utf8');
const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
});
const { window } = dom;
const alerts = [];
window.alert = (m) => { alerts.push(m); };
window.fetch = async () => ({
    json: async () => JSON.parse(readFileSync(`${WEB}/synth_report.json`, 'utf8')),
});

const appSrc = readFileSync(`${WEB}/app.js`, 'utf8')
    .replace(/^import[^\n]*\n/m, ''); // drop the engine import; injected below

const sandbox = window;
sandbox.console = console;
sandbox.__KEY_SCAN_NO_AUTOINIT__ = true;
for (const [k, v] of Object.entries(engine)) sandbox[k] = v;
vm.createContext(sandbox);
vm.runInContext(appSrc, sandbox, { filename: 'app.js' });

let failures = 0;
const assert = (c, m) => { if (!c) { console.log('FAIL:', m); failures++; } };

// single explicit initialization (auto-init disabled for the harness)
vm.runInContext('init()', sandbox);
await new Promise((r) => setTimeout(r, 50));

const doc = window.document;
assert(doc.querySelectorAll('#cfgTable tbody tr').length === 16, '16 config rows');
assert(doc.querySelectorAll('#matrixView tbody tr').length === 4, 'matrix 4 rows');
assert(doc.querySelector('#synthReport').textContent.includes('128'),
    'synth report rendered');

// before any step the trace is legitimately empty
assert(doc.querySelector('#traceTable tbody').children.length === 0,
    'fresh reset has empty trace');

const before = doc.querySelector('#traceTable tbody').children.length;
doc.querySelector('#btnStep').click();
assert(doc.querySelector('#traceTable tbody').children.length === before + 1,
    'step adds a trace row');

doc.querySelector('#btnRound').click();
assert(doc.querySelector('#traceTable tbody').children.length === before + 17,
    'round step adds 16 trace rows');

doc.querySelector('[data-preset="B"]').click();
doc.querySelector('#btnRun').click();
const items = doc.querySelectorAll('#eventList li');
assert(items.length === 8, `scenario B expected 8 events, got ${items.length}`);
const text = [...items].map((li) => li.textContent).join('|');
assert(/K0/.test(text) && /K4/.test(text), 'event list shows expected keys');

doc.querySelector('[data-preset="ghost"]').click();
doc.querySelector('#btnRun').click();
assert(doc.querySelectorAll('#matrixView tbody tr').length === 4, 'ghost matrix ok');

doc.querySelector('#btnClear').click();
assert(doc.querySelector('#traceTable tbody').children.length === 0,
    'clear resets trace');

// invalid interval input must surface an alert, not crash the page
alerts.length = 0;
doc.querySelector('[data-preset="A"]').click();
doc.querySelector('#cfgTable tbody tr').querySelector('input').value = 'bad';
doc.querySelector('#btnRun').click();
assert(alerts.length > 0, 'invalid interval triggers alert');

if (failures === 0) console.log('PASS: DOM smoke (init, step, run, A/B/ghost, clear, validation)');
process.exit(failures ? 1 : 0);
