'use strict';
const M = window.PawModel;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* Synthetic demo animals — invented for this demo, not PetFinder data. */
let board = [
  { id:'demo-mochi', name:'Mochi', species:'cat', size:'small', ageMonths:5, daysWaiting:42, monthlyCost:150, medical:1, photoQuality:9, vaccinated:1, sterilized:0, photoCount:5, breed:'Domestic Short Hair', state:'Selangor', gender:'female', furLength:'short', quantity:1, dewormed:1, hasVideo:1, adoptionFee:0, shelter:'Happy Paws Shelter', story:'Mochi greets every visitor at the gate and naps in the laundry basket. Sponsorship covers her food and kitten vaccinations.' },
  { id:'demo-batu', name:'Batu', species:'dog', size:'large', ageMonths:108, daysWaiting:640, monthlyCost:260, medical:2, photoQuality:5, vaccinated:1, sterilized:1, photoCount:2, breed:'Mixed Breed', state:'Selangor', gender:'male', furLength:'medium', quantity:1, dewormed:1, hasVideo:0, adoptionFee:0, shelter:'Happy Paws Shelter', story:'Batu is a gentle senior who walks slowly and leans on people he trusts. He needs joint medicine every month and has waited almost two years.' },
  { id:'demo-kopi', name:'Kopi', species:'dog', size:'medium', ageMonths:30, daysWaiting:210, monthlyCost:200, medical:3, photoQuality:7, vaccinated:1, sterilized:1, photoCount:4, breed:'Labrador Retriever', state:'Kuala Lumpur', gender:'male', furLength:'short', quantity:1, dewormed:1, hasVideo:0, adoptionFee:50, shelter:'Riverbend Rescue', story:'Kopi was found with a broken leg and is recovering from surgery. He carries his toy everywhere, even to the vet.' },
  { id:'demo-susu', name:'Susu', species:'cat', size:'small', ageMonths:84, daysWaiting:390, monthlyCost:170, medical:2, photoQuality:6, vaccinated:1, sterilized:1, photoCount:3, breed:'Tabby', state:'Pulau Pinang', gender:'female', furLength:'short', quantity:1, dewormed:1, hasVideo:0, adoptionFee:0, shelter:'Riverbend Rescue', story:'Susu is a quiet senior cat who watches the garden from one sunny step. She needs kidney-support food daily.' },
];
let current = null;       // {animal, scores, amounts, selectedAmount}
let photoImg = null;      // HTMLImageElement from local file, never uploaded
let pledgeStartedAt = Date.now();
let pendingPledge = null;

const store = {
  read() { try { return JSON.parse(localStorage.getItem('pawsponsor-pledges') || '[]'); } catch { return []; } },
  write(v) { try { localStorage.setItem('pawsponsor-pledges', JSON.stringify(v)); } catch {} },
};

/* Sisir23 daily rotation: exposure ledger on this device. Today's board
   is 10 slots drawn least-shown-first from quality-capped pools, so an
   urgent animal outside today's top-10 still gets seen this week
   instead of the same ten animals monopolising every day. */
const BOARD_SLOTS = 10;
const shownStore = {
  read() { try { return JSON.parse(localStorage.getItem('pawsponsor-shown') || '{}'); } catch { return {}; } },
  write(v) { try { localStorage.setItem('pawsponsor-shown', JSON.stringify(v)); } catch {} },
};
let boardDay = 1;
function todaysRows() { return M.rotateBoard(board, shownStore.read(), BOARD_SLOTS); }
function renderBoard() {
  const rows = todaysRows();
  const shown = shownStore.read();
  const urgentTotal = board.filter(a => M.scoreAnimal(a).urgency >= 60).length;
  const todayIds = new Set(rows.map(r => r.a.id));
  const urgentSeen = board.filter(a => M.scoreAnimal(a).urgency >= 60 && (shown[a.id] > 0 || todayIds.has(a.id))).length;
  const note = $('#board-note');
  if (note) note.textContent = board.length > BOARD_SLOTS
    ? `Day ${boardDay}: showing ${rows.length} of ${board.length} animals. ` +
      `${urgentSeen} of ${urgentTotal} urgent animals have been shown so far — ` +
      'rotation draws least-shown animals first, so nobody urgent stays invisible all week.'
    : `Day ${boardDay}: all ${board.length} animals fit today's board. ` +
      'Load the demo shelter or import a CSV list to see daily rotation work.';
  $('#board').innerHTML = rows.map(({ a, s, slot }, i) => `
    <li><span class="rankn">${i + 1}</span>
      <span class="meta"><b>${esc(a.name)} · ${esc(a.species)}</b>
      <span>${a.daysWaiting} days waiting · urgency ${s.urgency} · converts ${s.conversion}${slot === 'urgent-reserved' ? ' · urgent slot' : slot === 'medical-review' ? ' · medical review slot' : ''}${shown[a.id] ? ` · shown ${shown[a.id]}x` : ' · first day shown'}</span></span>
      <span class="pill">${s.rank}</span>
      <button type="button" data-open="${esc(a.id)}">Open</button></li>`).join('');
  document.querySelectorAll('#board [data-open]').forEach(b =>
    b.addEventListener('click', () => showCampaign(board.find(a => a.id === b.dataset.open))));
  const lane = M.reviewLane(board, rows);
  const laneEl = $('#review-lane');
  if (laneEl) {
    laneEl.innerHTML = lane.length ? lane.map(({ a, s }) => `
      <li><span><b>${esc(a.name)} · ${esc(a.species)}</b> · ${a.daysWaiting} days waiting · medical ${a.medical}/3 · urgency ${s.urgency} · conversion read rough (guardrail)</span>
      <button type="button" data-open="${esc(a.id)}">Review</button></li>`).join('')
      : '<li>No ongoing/urgent medical animals off today\'s board.</li>';
    laneEl.querySelectorAll('[data-open]').forEach(b =>
      b.addEventListener('click', () => showCampaign(board.find(a => a.id === b.dataset.open))));
  }
}

function wrapText(ctx, text, x, y, maxW, lineH, maxLines) {
  const words = String(text).split(/\s+/); let line = '', lines = 0;
  for (const w of words) {
    if (ctx.measureText(line + ' ' + w).width > maxW && line) {
      ctx.fillText(line, x, y); y += lineH; line = w; if (++lines >= maxLines) return y;
    } else line = line ? line + ' ' + w : w;
  }
  if (line && lines < maxLines) { ctx.fillText(line, x, y); y += lineH; }
  return y;
}

function drawPaw(ctx, cx, cy, s, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(cx, cy + s * .35, s * .62, s * .48, 0, 0, 7); ctx.fill();
  [[-.85,-.25],[ -.3,-.62],[.3,-.62],[.85,-.25]].forEach(([dx, dy]) => {
    ctx.beginPath(); ctx.ellipse(cx + dx * s, cy + dy * s, s * .26, s * .34, dx * .4, 0, 7); ctx.fill();
  });
}

function drawCard() {
  const { animal: a, scores, selectedAmount } = current;
  const c = $('#card'), ctx = c.getContext('2d'), W = c.width, H = c.height;
  ctx.fillStyle = '#0f3d3e'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#eef6f1'; ctx.fillRect(0, 560, W, H - 560);
  if (photoImg) { // cover-crop local photo into top band
    const scale = Math.max(W / photoImg.width, 560 / photoImg.height);
    const w = photoImg.width * scale, h = photoImg.height * scale;
    ctx.drawImage(photoImg, (W - w) / 2, (560 - h) / 2, w, h);
  } else {
    ctx.fillStyle = '#14524f'; ctx.fillRect(0, 0, W, 560);
    drawPaw(ctx, W / 2, 270, 150, '#f2b705');
    drawPaw(ctx, 150, 120, 45, 'rgba(238,246,241,.35)');
    drawPaw(ctx, W - 150, 450, 55, 'rgba(238,246,241,.35)');
  }
  ctx.fillStyle = '#f2b705';
  ctx.beginPath(); ctx.roundRect(48, 48, 430, 74, 37); ctx.fill();
  ctx.fillStyle = '#123332'; ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText(`${a.daysWaiting} days waiting`, 82, 97);
  ctx.fillStyle = '#123332'; ctx.font = 'bold 104px Georgia, serif';
  ctx.fillText(a.name.slice(0, 18), 56, 690);
  ctx.font = '42px system-ui, sans-serif'; ctx.fillStyle = '#4c6660';
  const age = a.ageMonths < 12 ? `${a.ageMonths} months old` : `${Math.round(a.ageMonths / 12 * 10) / 10} years old`;
  ctx.fillText(`${a.species} · ${age}${a.shelter ? ' · ' + a.shelter.slice(0, 34) : ''}`, 58, 752);
  ctx.fillStyle = '#123332'; ctx.font = '44px system-ui, sans-serif';
  const y = wrapText(ctx, a.story || 'Looking for a sponsor to cover monthly care.', 58, 838, W - 116, 58, 4);
  ctx.fillStyle = '#0e7c66'; ctx.beginPath(); ctx.roundRect(56, Math.max(y + 26, 1090), W - 112, 150, 28); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 54px system-ui, sans-serif';
  ctx.fillText(`Sponsor from RM${selectedAmount}/month`, 92, Math.max(y + 26, 1090) + 68);
  ctx.font = '36px system-ui, sans-serif';
  const g = M.goalProgress(a, store.read());
  ctx.fillText(g.gap > 0 ? `RM${g.gap} still needed this month · PawSponsor` : `Monthly goal covered · PawSponsor`, 92, Math.max(y + 26, 1090) + 118);
}

function showCampaign(animal) {
  const scores = M.scoreAnimal(animal);
  const amounts = M.suggestAmounts(animal, scores);
  current = { animal, scores, amounts, selectedAmount: amounts.find(t => t.recommended).amount };
  $('#result').hidden = false; $('#pledge').hidden = false;
  $('#r-name').textContent = animal.name; $('#p-name').textContent = animal.name;
  $('#r-rank').textContent = scores.rank;
  $('#r-conversion').textContent = scores.conversion;
  $('#r-urgency').textContent = scores.urgency;
  const iv = M.scoreInterval(animal);
  $('#r-interval').textContent =
    `90% model interval: conversion ${iv.conversion.lo}–${iv.conversion.hi}, urgency ${iv.urgency.lo}–${iv.urgency.hi}. ` +
    'That is parameter uncertainty of the coefficient estimates (coverage-checked in simulation), not a promise about this animal.';
  const ood = M.supportFlags(animal);
  const oodEl = $('#r-ood');
  oodEl.hidden = !ood.length;
  oodEl.textContent = ood.length ? 'Honesty flag: ' + ood.join('; ') + '. Read this score as rough, not exact.' : '';
  const medEl = $('#r-medical');
  if (medEl) {
    medEl.hidden = !scores.reliability;
    medEl.textContent = scores.reliability ? scores.reliability.text : '';
  }
  const supEl = $('#r-supply');
  if (supEl) {
    const sup = M.supplyCounterfactual(animal);
    supEl.textContent = sup ? sup.text
      : 'Add breed/state above and this panel shows the supply check: the same animal read as a rare breed vs a common breed with many competing listings (starter matched listings: -11 to -13 conversion points).';
  }
  const max = Math.max(...scores.factors.map(f => Math.abs(f.contribution)), .01);
  $('#r-factors').innerHTML = scores.factors.map(f => `
    <li><span>${esc(f.label)}</span>
      <span class="bar"><i class="${f.contribution < 0 ? 'neg' : ''}" style="width:${Math.round(Math.abs(f.contribution) / max * 100)}%"></i></span>
      <b>${f.contribution >= 0 ? '+' : ''}${f.contribution.toFixed(2)}</b></li>`).join('');
  $('#r-tips').innerHTML = scores.tips.map(t => `<li>${esc(t)}</li>`).join('');
  const bundleEl = $('#r-bundle');
  if (bundleEl) bundleEl.textContent = M.leverBundle(animal).text;
  renderAmounts(); drawCard(); renderPledges(); renderGoal();
  pledgeStartedAt = Date.now();
  $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}


function renderGoal() {
  if (!current) return;
  const g = M.goalProgress(current.animal, store.read());
  const el = $('#goal');
  if (!el) return;
  el.innerHTML = `<p><strong>RM${g.covered} of RM${g.goal}/month covered (${g.pct}%)</strong>
    · ${g.sponsors} sponsor${g.sponsors === 1 ? '' : 's'} on this device
    · ≈${g.daysCovered} days of care${g.gap > 0 ? ` · RM${g.gap} still needed` : ' · goal reached'}</p>
    <div class="goalbar" role="progressbar" aria-valuenow="${g.pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${g.pct}%"></i></div>`;
}

function renderAmounts() {
  $('#r-amounts').innerHTML = current.amounts.map(t => `
    <button type="button" class="amount" role="radio" aria-checked="${t.amount === current.selectedAmount}" data-amt="${t.amount}">
      <span><strong>RM${t.amount}</strong>${t.recommended ? '<span class="rec">Suggested</span>' : ''}</span>
      <span>${esc(t.label)}<br>≈ ${t.daysCovered} days of care</span></button>`).join('');
  document.querySelectorAll('[data-amt]').forEach(b => b.addEventListener('click', () => {
    current.selectedAmount = Number(b.dataset.amt);
    document.querySelector('#pledge-form [name=amount]').value = current.selectedAmount;
    renderAmounts(); drawCard();
  }));
  document.querySelector('#pledge-form [name=amount]').value = current.selectedAmount;
}

function renderPledges() {
  const list = store.read().filter(p => p.status !== 'cancelled');
  $('#my-pledges').innerHTML = list.length ? list.map(p => `
    <li><span><b>${esc(p.code)}</b> · RM${p.amount} ${p.frequency === 'monthly' ? '/month' : 'once'} for ${esc(p.animalName)}</span>
    <button type="button" data-cancel="${esc(p.code)}">Cancel</button></li>`).join('')
    : '<li>No pledges yet on this device.</li>';
  document.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', () => {
    store.write(store.read().map(p => p.code === b.dataset.cancel ? { ...p, status: 'cancelled' } : p));
    renderPledges(); renderStatement(); if (current) renderGoal();
  }));
}

/* Sisir24 shelter statement: treasurer reconciles provider payout
   against pledge codes; fee is the shelter's own entered rate. */
const rm2 = (v) => 'RM' + Number(v).toFixed(2);
function currentStatement() {
  return M.shelterStatement(store.read(), Number($('#fee-pct').value));
}
function renderStatement() {
  const el = $('#statement-out');
  if (!el) return;
  const st = currentStatement();
  el.innerHTML = st.rows.length ? st.rows.map(r =>
    `<li><span><b>${esc(r.animalName)}</b> · ${r.pledges} pledge${r.pledges === 1 ? '' : 's'} (${esc(r.codes.join(', '))})<br>` +
    `once ${rm2(r.once)} + monthly ${rm2(r.monthly)} = due now ${rm2(r.dueNow)}` +
    (st.feePct > 0 ? ` − provider fee ${rm2(r.fee)}` : '') +
    ` → <b>net to shelter ${rm2(r.netDue)}</b>` +
    (r.monthly > 0 ? ` · then ${rm2(r.monthlyNet)}/month recurring` : '') +
    `</span></li>`).join('') +
    `<li><span><b>Total due now ${rm2(st.total.dueNow)}` +
    (st.feePct > 0 ? ` − fees ${rm2(st.total.fee)}` : '') +
    ` → net to shelter ${rm2(st.total.netDue)}</b>` +
    (st.total.monthly > 0 ? ` · recurring ${rm2(st.total.monthlyNet)}/month after that` : '') +
    `</span></li>`
    : '<li>No active pledges yet — pledge above and the statement builds itself.</li>';
}

function triState(f, key) {
  const v = f.get(key);
  if (v === 'yes') return { [key]: 1 };
  if (v === 'no') return { [key]: 0 };
  if (v === 'unknown') return { [key]: 0, [key + 'Unknown']: 1 };
  return { [key]: undefined };
}
$('#animal-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const animal = {
    id: 'user-' + Date.now().toString(36),
    name: String(f.get('name') || '').trim(), species: f.get('species'), size: f.get('size'),
    ageMonths: Number(f.get('ageMonths')), daysWaiting: Number(f.get('daysWaiting')),
    monthlyCost: Number(f.get('monthlyCost')), medical: Number(f.get('medical')),
    photoQuality: Number(f.get('photoQuality')), shelter: String(f.get('shelter') || '').trim(),
    story: String(f.get('story') || '').trim(),
    breed: String(f.get('breed') || '').trim() || undefined,
    state: f.get('state') || undefined, gender: f.get('gender') || undefined,
    furLength: f.get('furLength') || undefined,
    quantity: f.get('quantity') === '' ? undefined : Number(f.get('quantity')),
    adoptionFee: f.get('adoptionFee') === '' ? undefined : Number(f.get('adoptionFee')),
    // sisir37 tri-state: yes=1, no=0, unknown=stated-unknown dummy,
    // not stated=undefined (population average). Unchecked used to
    // silently mean not-stated, so "no" was inexpressible.
    ...triState(f, 'vaccinated'), ...triState(f, 'sterilized'),
    ...triState(f, 'dewormed'),
    hasVideo: f.get('hasVideo') ? 1 : undefined,
  };
  const errors = M.validateAnimal(animal);
  const err = $('#form-error');
  if (errors.length) { err.textContent = errors.join(' '); err.hidden = false; return; }
  err.hidden = true;
  const file = ev.target.photo.files[0];
  const finish = () => { board = [animal, ...board.filter(a => a.id !== animal.id)]; renderBoard(); showCampaign(animal); };
  if (file) {
    const img = new Image();
    img.onload = () => { photoImg = img; finish(); };
    img.onerror = () => { photoImg = null; finish(); };
    img.src = URL.createObjectURL(file);
  } else { photoImg = null; finish(); }
});

document.querySelector('[name=photoQuality]').addEventListener('input', (e) =>
  $('#photo-val').textContent = e.target.value + '/10');

/* Sisir22: measure photo quality from the actual pixels, on-device.
   Downscale to 96px, run the pure estimator in model.js, set the slider
   (still manually adjustable) and show the diagnosis. No upload. */
document.querySelector('[name=photo]').addEventListener('change', (e) => {
  const file = e.target.files[0], note = $('#photo-estimate');
  if (!file) { note.hidden = true; return; }
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      const scale = Math.min(1, 96 / Math.max(img.width, img.height));
      c.width = Math.max(8, Math.round(img.width * scale));
      c.height = Math.max(8, Math.round(img.height * scale));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const est = M.estimatePhotoQuality(
        ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (!est) throw new Error('unmeasurable');
      const slider = document.querySelector('[name=photoQuality]');
      slider.value = est.score;
      $('#photo-val').textContent = est.score + '/10 (measured)';
      note.textContent = `Measured from your photo on this device: ${est.score}/10 ` +
        `(exposure ${est.components.exposure}, sharpness ${est.components.sharpness}, ` +
        `contrast ${est.components.contrast}). ${est.tips[0]} ` +
        'Heuristic pixel measure, not a trained model — adjust the slider if it looks wrong.';
    } catch {
      note.textContent = 'Could not measure that photo here — set photo quality with the slider.';
    }
    note.hidden = false;
    URL.revokeObjectURL(img.src);
  };
  img.onerror = () => {
    note.textContent = 'Could not read that photo here — set photo quality with the slider.';
    note.hidden = false;
  };
  img.src = URL.createObjectURL(file);
});

$('#sample-btn').addEventListener('click', () => {
  const form = $('#animal-form');
  Object.entries({ name:'Kopi', species:'dog', size:'medium', ageMonths:30, daysWaiting:210,
    monthlyCost:200, medical:3, photoQuality:7, breed:'Labrador Retriever', state:'Kuala Lumpur', shelter:'Riverbend Rescue',
    story:'Kopi was found with a broken leg and is recovering from surgery. He carries his toy everywhere, even to the vet.' })
    .forEach(([k, v]) => { form.elements.namedItem(k).value = v; });
  $('#photo-val').textContent = '7/10';
  form.requestSubmit();
});

$('#download-card').addEventListener('click', () => {
  $('#card').toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pawsponsor-${current.animal.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
});

$('#share-card').addEventListener('click', async () => {
  const text = `${current.animal.name} has waited ${current.animal.daysWaiting} days. Sponsor from RM${current.selectedAmount}/month.`;
  try {
    const blob = await new Promise(r => $('#card').toBlob(r, 'image/png'));
    const file = new File([blob], 'pawsponsor-card.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], text });
    else if (navigator.share) await navigator.share({ title: 'PawSponsor', text });
    else { await navigator.clipboard.writeText(text); alert('Share text copied — download the card to attach it.'); }
  } catch { /* user cancelled share sheet */ }
});

$('#pledge-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  pendingPledge = {
    name: String(f.get('pname') || '').trim(), email: String(f.get('email') || '').trim(),
    amount: Number(f.get('amount')), frequency: f.get('frequency'),
    honeypot: String(f.get('website') || ''), formStartedAt: pledgeStartedAt,
    animalId: current.animal.id, animalName: current.animal.name,
  };
  const check = M.checkPledge(pendingPledge, store.read(), Date.now());
  const err = $('#pledge-error');
  if (!check.ok) {
    err.textContent = check.reasons.map(r => M.REASON_TEXT[r]).join(' ');
    err.hidden = false; pendingPledge = null; return;
  }
  err.hidden = true;
  $('#pledge-summary').textContent =
    `${pendingPledge.name}, you are pledging RM${pendingPledge.amount} ${pendingPledge.frequency === 'monthly' ? 'every month' : 'once'} for ${pendingPledge.animalName}. No payment is taken in this demo.`;
  $('#pledge-confirm').hidden = false;
  $('#pledge-done').hidden = true;
});

$('#pledge-no').addEventListener('click', () => { $('#pledge-confirm').hidden = true; pendingPledge = null; });

$('#pledge-yes').addEventListener('click', () => {
  if (!pendingPledge) return;
  const now = Date.now();
  const check = M.checkPledge(pendingPledge, store.read(), now); // re-check at confirm time
  const err = $('#pledge-error');
  if (!check.ok) { err.textContent = check.reasons.map(r => M.REASON_TEXT[r]).join(' '); err.hidden = false; return; }
  const record = { ...pendingPledge, code: M.pledgeCode(pendingPledge, now), createdAt: now, status: 'pledged' };
  delete record.honeypot; delete record.formStartedAt;
  store.write([record, ...store.read()]);
  $('#pledge-confirm').hidden = true;
  const done = $('#pledge-done');
  done.textContent = `Pledge recorded: ${record.code} — RM${record.amount} for ${record.animalName}. In production, the shelter's payment link would be emailed to ${record.email}.`;
  done.hidden = false;
  pendingPledge = null; pledgeStartedAt = Date.now();
  renderPledges(); renderStatement(); renderGoal(); drawCard();
});

$('#csv-sample').addEventListener('click', () => {
  $('#csv-input').value = [
    'name,species,size,ageMonths,daysWaiting,monthlyCost,medical,photoQuality,shelter,story',
    'Nala,cat,small,14,95,140,0,8,Happy Paws Shelter,"Nala chirps at birds from the window and sleeps in a shoebox."',
    'Rocky,dog,large,96,520,300,2,4,Riverbend Rescue,"Rocky is a slow senior who loves short walks and warm blankets."',
    'Pip,cat,small,3,12,120,1,9,Happy Paws Shelter,"Pip chases bottle caps and falls asleep mid-game."',
  ].join('\n');
});
$('#csv-import').addEventListener('click', () => {
  const { animals, errors } = M.parseAnimalsCsv($('#csv-input').value);
  const msg = $('#csv-msg'); msg.hidden = false;
  if (animals.length) {
    const ids = new Set(animals.map(a => a.id));
    board = [...animals, ...board.filter(a => !ids.has(a.id))];
    renderBoard();
  }
  msg.textContent = `${animals.length} animal${animals.length === 1 ? '' : 's'} imported to the board.` +
    (errors.length ? ' ' + errors.join(' ') : '');
  if (animals.length) $('#board').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('#csv-export').addEventListener('click', () => {
  const blob = new Blob([M.boardToCsv(M.rankBoard(board))], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'pawsponsor-board.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
});
$('#budget-go').addEventListener('click', () => {
  const budget = Number($('#budget-amt').value);
  const { rows, total, unallocated } = M.allocateBudget(board, budget, store.read());
  $('#budget-out').innerHTML = rows.length ? rows.map(r =>
    `<li><span><b>RM${r.amount}/month → ${esc(r.name)}</b> · covers ${r.pctOfGap}% of its remaining gap (≈${r.daysCovered} days of care) · urgency ${r.urgency}</span>
     <button type="button" data-open="${esc(r.id)}">Open</button></li>`).join('') +
    `<li><span>Total RM${total}/month${unallocated > 0 ? ` · RM${unallocated} left unallocated (gaps filled or under RM5)` : ''}</span></li>`
    : '<li>Enter at least RM5 — every board animal may already be fully covered on this device.</li>';
  document.querySelectorAll('#budget-out [data-open]').forEach(b =>
    b.addEventListener('click', () => showCampaign(board.find(a => a.id === b.dataset.open))));
});

$('#board-next-day').addEventListener('click', () => {
  const shown = shownStore.read();
  for (const r of todaysRows()) shown[r.a.id] = (shown[r.a.id] || 0) + 1;
  shownStore.write(shown);
  boardDay++;
  renderBoard();
});
/* Deterministic 24-animal synthetic shelter so a judge can see rotation
   at real shelter scale in two taps (invented animals, labelled demo). */
$('#demo-shelter').addEventListener('click', () => {
  let seed = 20261215;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const names = ['Abu','Bintang','Comel','Duku','Emas','Fifi','Gajah','Hana','Ikan','Jambu','Kilat','Luna','Mangga','Nangka','Oyen','Pandan','Qaseh','Rimba','Sagu','Tompok','Ubi','Violet','Wira','Yam'];
  const demo = names.map((name, i) => {
    const u = rnd();
    const medical = rnd() < 0.55 ? 0 : rnd() < 0.7 ? 1 : rnd() < 0.87 ? 2 : 3;
    return { id: 'demo-shelter-' + i, name, species: rnd() < 0.55 ? 'dog' : 'cat',
      size: ['small', 'medium', 'large'][Math.floor(rnd() * 3)],
      ageMonths: Math.round(u < 0.4 ? 2 + rnd() * 10 : u < 0.8 ? 12 + rnd() * 59 : 72 + rnd() * 96),
      daysWaiting: Math.round(14 + rnd() * 620), monthlyCost: Math.round(110 + rnd() * 300 + medical * 50),
      medical, photoQuality: Math.round(3 + rnd() * 7), photoCount: 1 + Math.floor(rnd() * 6),
      vaccinated: rnd() < 0.8 ? 1 : 0, sterilized: rnd() < 0.5 ? 1 : 0,
      shelter: 'Demo Shelter (synthetic)',
      story: name + ' is a synthetic demo animal waiting for a sponsor to cover monthly care.' };
  });
  const ids = new Set(demo.map(a => a.id));
  board = [...demo, ...board.filter(a => !ids.has(a.id))];
  renderBoard();
  $('#board').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

$('#fee-pct').addEventListener('input', renderStatement);
$('#statement-export').addEventListener('click', () => {
  const blob = new Blob([M.statementToCsv(currentStatement())], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'pawsponsor-statement.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
});

/* Breed/state pickers from the model's starter tables (no network). */
$('#breed-list').innerHTML = Object.keys(M.BREED_TE).sort()
  .map(b => `<option value="${esc(b)}">`).join('');
document.querySelector('[name=state]').innerHTML =
  '<option value="">Not stated</option>' + Object.keys(M.STATE_TE).sort()
    .map(st => `<option value="${esc(st)}">${esc(st)}</option>`).join('');
renderBoard();
renderStatement();
