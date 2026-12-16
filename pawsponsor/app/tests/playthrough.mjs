// Local playthrough: drives the real page in headless Chrome via CDP.
// Usage: serve app/ on :8791, then `node tests/playthrough.mjs`
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME || `${process.env.HOME}/.local/chrome-for-testing/chrome-linux64/chrome`;
const URL_ = process.env.APP_URL || 'http://127.0.0.1:8791/index.html';
const chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu',
  '--remote-debugging-port=9333','--window-size=390,844','about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let id = 0; const pending = new Map();
async function main() {
  for (let i = 0; i < 50; i++) { try { await fetch('http://127.0.0.1:9333/json/version'); break; } catch { await sleep(200); } }
  const target = await (await fetch('http://127.0.0.1:9333/json/new?' + encodeURIComponent(URL_), { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result.result.value;
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(1200);
  const assert = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); console.log('ok -', msg); };

  assert(await ev(`document.querySelectorAll('#board li').length`) === 4, 'board renders 4 synthetic animals');
  // Sisir22: judge uploads a fresh photo -> quality measured from pixels on-device
  const photoNote = await ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 192; c.height = 192;
    const x = c.getContext('2d'); let s = 42;
    const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 900; i++) { x.fillStyle = 'rgb(' + (60+rnd()*170|0) + ',' + (60+rnd()*170|0) + ',' + (60+rnd()*170|0) + ')'; x.fillRect(rnd()*192, rnd()*192, 14, 14); }
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'judge-photo.png', { type: 'image/png' }));
    const input = document.querySelector('[name=photo]'); input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    return document.querySelector('#photo-estimate').textContent + ' | slider=' +
      document.querySelector('[name=photoQuality]').value;
  })()`);
  assert(/Measured from your photo/.test(photoNote), 'photo quality measured on-device: ' + photoNote.slice(0, 110));
  assert(await ev(`document.documentElement.scrollWidth <= 391`), 'no horizontal overflow at 390px');
  await ev(`localStorage.clear(); document.querySelector('#sample-btn').click()`);
  await sleep(400);
  assert(await ev(`!document.querySelector('#result').hidden`), 'sample animal -> result panel shows');
  const scores = await ev(`[+document.querySelector('#r-rank').textContent, +document.querySelector('#r-conversion').textContent, +document.querySelector('#r-urgency').textContent]`);
  assert(scores.every(v => v > 0 && v <= 100), 'scores in range: ' + scores.join('/'));
  const ivText = await ev(`document.querySelector('#r-interval').textContent`);
  assert(/90% model interval: conversion \d+–\d+, urgency \d+–\d+/.test(ivText), 'score interval shown, not fake precision: ' + ivText.slice(0, 90));
  const medText = await ev(`document.querySelector('#r-medical').hidden ? '' : document.querySelector('#r-medical').textContent`);
  assert(/Medical-case guardrail/.test(medText) && /AUC 0\.5/.test(medText) && /95% CI 0\.\d{4}-0\.\d{4}/.test(medText), 'medical guardrail banner for Kopi (medical 3): ' + medText.slice(0, 110));
  const supText = await ev(`document.querySelector('#r-supply').textContent`);
  assert(/supply gap/.test(supText) && /never a reason to relabel/.test(supText) && /-11 to -13/.test(supText), 'sisir34 supply counterfactual panel in-page: ' + supText.slice(0, 130));
  assert(/development signal/.test(medText), 'medical banner reframed as development signal');
  assert(await ev(`document.querySelectorAll('#r-amounts .amount').length`) === 3, '3 suggested amounts');
  const cardLen = await ev(`document.querySelector('#card').toDataURL('image/png').length`);
  assert(cardLen > 20000, 'share-card canvas renders non-blank PNG (' + cardLen + ' chars)');
  await sleep(2200); // pass the anti-bot minimum fill time, like a human
  await ev(`{ const f=document.querySelector('#pledge-form');
    f.elements.pname.value='Aina'; f.elements.email.value='aina@example.com'; f.requestSubmit(); }`);
  await sleep(300);
  assert(await ev(`!document.querySelector('#pledge-confirm').hidden`), 'pledge review step shows');
  await ev(`document.querySelector('#pledge-yes').click()`);
  await sleep(300);
  const done = await ev(`document.querySelector('#pledge-done').textContent`);
  assert(/PAW-[A-Z0-9]{6}/.test(done), 'pledge confirmed with code: ' + done.slice(0, 60));
  await sleep(2200);
  await ev(`document.querySelector('#pledge-form').requestSubmit()`);
  await sleep(300);
  const dupErr = await ev(`document.querySelector('#pledge-error').textContent`);
  assert(/already pledged/.test(dupErr), 'duplicate pledge blocked: ' + dupErr.slice(0, 60));
  // Sisir24: shelter statement reconciles the pledge, fee entered by shelter
  const stmt = await ev(`(() => { const f = document.querySelector('#fee-pct');
    f.value = '3'; f.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelector('#statement-out').textContent; })()`);
  assert(/Kopi/.test(stmt) && /net to shelter RM[0-9]+\.[0-9]{2}/.test(stmt) && /Total due now/.test(stmt),
    'shelter statement shows net after entered fee: ' + stmt.slice(0, 120));
  const stmtMath = await ev(`(() => { const t = document.querySelector('#statement-out').textContent;
    const m = t.match(/Total due now RM([0-9.]+) − fees RM([0-9.]+) → net to shelter RM([0-9.]+)/);
    return m ? Math.abs((+m[1] - +m[2]) - +m[3]) : -1; })()`);
  assert(stmtMath >= 0 && stmtMath < 0.005, 'statement total reconciles to the sen (err ' + stmtMath + ')');
  await ev(`document.querySelector('#csv-sample').click(); document.querySelector('#csv-import').click()`);
  await sleep(300);
  assert(await ev(`document.querySelectorAll('#board li').length`) === 8, 'CSV import: board 5 -> 8 animals (sample + CSV)');
  assert(/3 animals imported/.test(await ev(`document.querySelector('#csv-msg').textContent`)), 'CSV import message counts rows');
  await ev(`document.querySelector('#budget-go').click()`);
  await sleep(300);
  const split = await ev(`document.querySelector('#budget-out').textContent`);
  assert(/Total RM100\/month/.test(split), 'budget splitter allocates RM100: ' + split.slice(0, 80));
  await ev(`document.querySelector('[data-open="demo-batu"]').click()`);
  await sleep(300);
  assert(await ev(`!document.querySelector('#r-ood').hidden`), 'OOD honesty flag shows for Batu (640d > training max 634)');
  // Sisir23: daily rotation at shelter scale
  await ev(`localStorage.removeItem('pawsponsor-shown'); document.querySelector('#demo-shelter').click()`);
  await sleep(300);
  assert(await ev(`document.querySelectorAll('#board li').length`) === 10, 'demo shelter: board capped at 10 daily slots');
  const day1 = await ev(`[...document.querySelectorAll('#board li b')].map(e => e.textContent).join('|')`);
  const note1 = await ev(`document.querySelector('#board-note').textContent`);
  assert(/Day 1: showing 10 of 3[0-9] animals/.test(note1), 'board note counts rotation pool: ' + note1.slice(0, 80));
  await ev(`document.querySelector('#board-next-day').click()`);
  await sleep(300);
  const day2 = await ev(`[...document.querySelectorAll('#board li b')].map(e => e.textContent).join('|')`);
  assert(day2 !== day1, 'next day rotates least-shown animals in');
  const laneText = await ev(`document.querySelector('#review-lane').textContent`);
  assert(laneText.length > 10, 'medical review lane renders unranked: ' + laneText.slice(0, 100));
  const boardText = await ev(`document.querySelector('#board').textContent`);
  assert(/medical review slot/.test(boardText), 'board guarantees a medical review slot');
  await ev(`document.querySelector('#board-next-day').click()`);
  await sleep(300);
  const note3 = await ev(`document.querySelector('#board-note').textContent`);
  assert(/Day 3:/.test(note3) && /urgent animals have been shown/.test(note3), 'urgent-seen ledger updates: ' + note3.slice(0, 100));
  assert(await ev(`document.documentElement.scrollWidth <= 391`), 'no horizontal overflow after rotation UI');
  // sisir32: supply-frequency factor visible in-page for a common breed
  const freqNote = await ev(`(() => { const a = { name:'Mochi', species:'cat', size:'small',
    ageMonths:5, daysWaiting:42, monthlyCost:150, medical:0, photoQuality:9,
    story:'x'.repeat(200), breed:'Mixed Breed', state:'Selangor' };
    const s = window.PawModel.scoreAnimal(a);
    const f = s.factors.find(f => f.key === 'breed_freq');
    return s.convPattern + ' p=' + s.pConv.toFixed(4) + ' ' + (f ? f.label + ' ' + f.contribution : 'NO-FACTOR'); })()`);
  assert(/default p=0\.3967 Common breed/.test(freqNote), 'supply-frequency factor in page: ' + freqNote);
  // sisir35: lever bundle panel visible in result (exact combined rescore)
  const bundleText = await ev(`document.querySelector('#r-bundle').textContent`);
  assert(/exact combined rescore, never the sum|No fixable listing gaps/.test(bundleText),
    'lever bundle panel in page: ' + bundleText.slice(0, 80));
  // sisir36: bundle support decomposition visible in-page (prior flagged)
  assert(/Support check/.test(bundleText) && /photo quality, a documented prior/.test(bundleText),
    'sisir36 bundle support check in page: ' + bundleText.slice(0, 160));
  // sisir37: headline measured-first + zero-prior sensitivity in page,
  // tri-state health selects present (unknown expressible)
  assert(/zero-prior gate/.test(bundleText) && /Starter-measured fixes together/.test(bundleText) &&
    /if the photo-quality effect were zero/.test(bundleText),
    'sisir40 gate-first bundle + sensitivity in page: ' + bundleText.slice(0, 160));
  assert(/1,408 rescuer clusters/.test(bundleText) && /95% CI 63-69%/.test(bundleText),
    'sisir41 cluster CI in page: ' + bundleText.slice(0, 200));
  console.log('ok - sisir41 cluster CI visible in bundle panel');
  const tri = await ev(`[...document.querySelectorAll('select[name=vaccinated] option')].map(o=>o.value).join(',')`);
  assert(tri === ',yes,no,unknown', 'tri-state vaccinated select: ' + tri);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(new URL('./playthrough-mobile.png', import.meta.url), Buffer.from(shot.result.data, 'base64'));
  console.log('ok - mobile screenshot saved tests/playthrough-mobile.png');
  ws.close();
}
main().then(() => { chrome.kill(); console.log('\nPLAYTHROUGH PASSED'); })
  .catch(e => { chrome.kill(); console.error(e.message); process.exit(1); });
