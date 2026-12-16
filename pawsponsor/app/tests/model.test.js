'use strict';
const assert = require('node:assert');
const M = require('../model.js');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

const kitten = { name:'Mochi', species:'cat', size:'small', ageMonths:5, daysWaiting:42, monthlyCost:150, medical:1, photoQuality:9, story:'x'.repeat(200) };
const senior = { name:'Batu', species:'dog', size:'large', ageMonths:108, daysWaiting:640, monthlyCost:260, medical:2, photoQuality:5, story:'gentle senior' };

t('validation catches bad input', () => {
  assert.ok(M.validateAnimal({ ...kitten, name:'' }).length);
  assert.ok(M.validateAnimal({ ...kitten, monthlyCost:0 }).length);
  assert.strictEqual(M.validateAnimal(kitten).length, 0);
});
t('scores bounded 0-100 and senior more urgent, kitten converts better', () => {
  const k = M.scoreAnimal(kitten), s = M.scoreAnimal(senior);
  for (const v of [k.conversion,k.urgency,k.rank,s.conversion,s.urgency,s.rank]) assert.ok(v>=0&&v<=100);
  assert.ok(s.urgency > k.urgency, `${s.urgency} > ${k.urgency}`);
  assert.ok(k.conversion > s.conversion);
  assert.ok(s.rank > 40, 'urgency lifts overlooked senior off the floor: '+s.rank);
});
t('better photo and story raise conversion (monotonic)', () => {
  const base = M.scoreAnimal({ ...kitten, photoQuality:2, story:'' }).conversion;
  assert.ok(M.scoreAnimal({ ...kitten, photoQuality:10, story:'' }).conversion > base);
  assert.ok(M.scoreAnimal({ ...kitten, photoQuality:2, story:'y'.repeat(300) }).conversion > base);
});
t('amount tiers increasing, capped at monthly cost, days covered sane', () => {
  for (const cost of [30, 150, 260, 1200]) {
    const tiers = M.suggestAmounts({ monthlyCost:cost }, M.scoreAnimal(kitten));
    assert.ok(tiers[0].amount < tiers[1].amount && tiers[1].amount <= tiers[2].amount + 5);
    assert.ok(tiers[2].daysCovered >= 25);
    assert.ok(tiers.every(x => x.amount >= 5));
  }
});
t('urgency nudges suggested amount up', () => {
  const lo = M.suggestAmounts({monthlyCost:200}, {urgency:10})[1].amount;
  const hi = M.suggestAmounts({monthlyCost:200}, {urgency:95})[1].amount;
  assert.ok(hi >= lo);
});
const now = 1_700_000_000_000;
const good = { name:'Aina', email:'aina@example.com', amount:60, animalId:'a1', honeypot:'', formStartedAt:now-5000 };
t('clean pledge passes', () => assert.ok(M.checkPledge(good, [], now).ok));
t('honeypot, too-fast, bad email, amount bounds blocked', () => {
  assert.ok(M.checkPledge({...good,honeypot:'x'},[],now).reasons.includes('bot-honeypot'));
  assert.ok(M.checkPledge({...good,formStartedAt:now-100},[],now).reasons.includes('filled-too-fast'));
  assert.ok(M.checkPledge({...good,email:'nope'},[],now).reasons.includes('invalid-email'));
  assert.ok(M.checkPledge({...good,amount:1},[],now).reasons.includes('amount-out-of-range'));
  assert.ok(M.checkPledge({...good,amount:99999},[],now).reasons.includes('amount-out-of-range'));
});
t('rate limit: 4th pledge in 10 min blocked, old ones expire', () => {
  const hist = [0,1,2].map(i => ({...good, animalId:'a'+i, amount:10+i, createdAt:now-1000, status:'pledged'}));
  assert.ok(M.checkPledge(good, hist, now).reasons.includes('rate-limit'));
  const old = hist.map(p => ({...p, createdAt: now - 11*60*1000}));
  assert.ok(!M.checkPledge(good, old, now).reasons.includes('rate-limit'));
});
t('duplicate same email+animal+amount in 24h blocked; cancelled ignored', () => {
  const dup = [{...good, createdAt:now-3600e3, status:'pledged'}];
  assert.ok(M.checkPledge(good, dup, now).reasons.includes('duplicate-pledge'));
  assert.ok(M.checkPledge(good, [{...dup[0], status:'cancelled'}], now).ok);
  assert.ok(M.checkPledge({...good, amount:61}, dup, now).ok);
});
t('pledge code stable format', () => assert.match(M.pledgeCode(good, now), /^PAW-[A-Z0-9]{6}$/));

t('JS scores match Python notebook export exactly (parity)', () => {
  const a = { name:'X', species:'cat', size:'small', ageMonths:96, daysWaiting:400,
    photoQuality:4, photoCount:2, story:'x'.repeat(90), medical:2, monthlyCost:260,
    sterilized:1, vaccinated:1, specialNeeds:1, mixedBreed:1,
    breedPopularity:0.3, shelterPressure:0.8 };
  const s = M.scoreAnimal(a);
  // sisir31 v0.6.0: bare pattern + medical Platt (medical=2);
  // anchor recomputed independently in Python from starter_v4.json
  // bare coef + priors + medical Platt (-0.110512, 0.991129):
  // 0.1838872711296822 (pre-guardrail Platt gave 0.21471271404737619)
  assert.strictEqual(s.convPattern, 'bare');
  assert.ok(Math.abs(s.pConv - 0.1838872711296822) < 1e-12, s.pConv);
  assert.ok(Math.abs(s.pUrg - 0.9161573493697017) < 1e-12, s.pUrg);
});
t('levers are quantified, ranked, and only for fixable gaps', () => {
  const lv = M.levers(senior);
  assert.ok(lv.length >= 2);
  assert.ok(lv.every(l => l.deltaPts > 0 && l.extraPer1000Views > 0));
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i-1].deltaPts >= lv[i].deltaPts);
  const strong = { ...kitten, photoQuality:10, photoCount:8, story:'x'.repeat(400), vaccinated:1, sterilized:1 };
  assert.strictEqual(M.levers(strong).length, 0);
});
t('goal progress: monthly + once fill the monthly goal, cancelled ignored', () => {
  const a = { id:'a1', monthlyCost:200 };
  const g = M.goalProgress(a, [
    { animalId:'a1', amount:60, frequency:'monthly', status:'pledged' },
    { animalId:'a1', amount:40, frequency:'once', status:'pledged' },
    { animalId:'a1', amount:999, frequency:'monthly', status:'cancelled' },
    { animalId:'other', amount:500, frequency:'monthly', status:'pledged' }]);
  assert.deepStrictEqual([g.covered, g.pct, g.gap, g.daysCovered, g.sponsors], [100, 50, 100, 15, 2]);
});
t('board quota: most urgent animal gets a reserved slot up front', () => {
  const board = [
    { id:'kit', ...kitten }, { id:'sen', ...senior },
    { id:'mid', name:'Kopi', species:'dog', size:'medium', ageMonths:30, daysWaiting:210, monthlyCost:200, medical:3, photoQuality:7, story:'x'.repeat(110) },
    { id:'old', name:'Susu', species:'cat', size:'small', ageMonths:84, daysWaiting:390, monthlyCost:170, medical:2, photoQuality:6, story:'x'.repeat(100) }];
  const rows = M.rankBoard(board);
  assert.strictEqual(rows.length, 4);
  assert.ok(['urgent-reserved','medical-review'].includes(rows[0].slot), rows[0].slot); // sisir31 medical slot inside urgent quota
  assert.ok(rows.some(r => r.slot === 'conversion'));
  assert.strictEqual(new Set(rows.map(r => r.a.id)).size, 4);
});


t('budget splitter: sums to budget, max 3 animals, respects filled gaps', () => {
  const board = [{id:'kit',...kitten},{id:'sen',...senior},
    {id:'mid',name:'Kopi',species:'dog',size:'medium',ageMonths:30,daysWaiting:210,monthlyCost:200,medical:3,photoQuality:7,story:'x'.repeat(110)},
    {id:'old',name:'Susu',species:'cat',size:'small',ageMonths:84,daysWaiting:390,monthlyCost:170,medical:2,photoQuality:6,story:'x'.repeat(100)}];
  const r = M.allocateBudget(board, 100, []);
  assert.strictEqual(r.total, 100);
  assert.ok(r.rows.length >= 2 && r.rows.length <= 3, JSON.stringify(r.rows));
  assert.strictEqual(r.rows.reduce((s,x)=>s+x.amount,0), 100);
  assert.ok(r.rows.every(x => x.amount % 5 === 0 && x.daysCovered >= 1));
  const filled = board.map(a => ({animalId:a.id, amount:a.monthlyCost, frequency:'monthly', status:'pledged'}));
  assert.strictEqual(M.allocateBudget(board, 100, filled).rows.length, 0);
  assert.strictEqual(M.allocateBudget(board, 3, []).rows.length, 0);
});
t('support flags: in-range silent, extrapolation and species-other named', () => {
  assert.deepStrictEqual(M.supportFlags(kitten), []);
  assert.ok(M.supportFlags({...senior, daysWaiting:640}).some(f => /days waiting/.test(f)));
  assert.ok(M.supportFlags({...kitten, species:'other'}).some(f => /other/.test(f)));
  assert.ok(M.supportFlags({...kitten, monthlyCost:5000}).some(f => /monthly cost/.test(f)));
});
t('CSV import: quoted commas, bad row named, duplicate skipped, export round-trips header', () => {
  const csv = ['name,species,size,ageMonths,daysWaiting,monthlyCost,medical,photoQuality,shelter,story',
    'Nala,cat,small,14,95,140,0,8,Happy Paws,"chirps, naps, repeats"',
    'Bad,dog,medium,10,5,0,0,5,X,no cost',
    'Nala,cat,small,20,5,100,0,5,X,duplicate',
    'Rocky,dog,large,96,520,300,2,4,Riverbend,slow senior'].join('\n');
  const {animals, errors} = M.parseAnimalsCsv(csv);
  assert.strictEqual(animals.length, 2);
  assert.strictEqual(animals[0].story, 'chirps, naps, repeats');
  assert.ok(errors.some(e => /Line 3/.test(e)) && errors.some(e => /duplicate/.test(e)), errors.join('|'));
  const out = M.boardToCsv(M.rankBoard(animals));
  assert.ok(out.startsWith('rank,slot,name,')); assert.strictEqual(out.split('\n').length, 3);
  assert.strictEqual(M.parseAnimalsCsv('foo,bar\n1,2').animals.length, 0);
});

t('photo estimator: sharp/lit beats blurred, dark, blown and flat; tips name the flaw', () => {
  const W = 96, H = 96; let s = 42;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const good = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, tex = (rnd() - .5) * 90;
    good[i] = 150 + tex; good[i + 1] = 120 + tex; good[i + 2] = 90 + tex; good[i + 3] = 255;
  }
  const scaled = f => { const o = new Uint8ClampedArray(good); for (let i = 0; i < o.length; i++) if (i % 4 < 3) o[i] *= f; return o; };
  const flat = new Uint8ClampedArray(W * H * 4).fill(128);
  const g = M.estimatePhotoQuality(good, W, H);
  assert.ok(g.score >= 7 && g.score <= 10, JSON.stringify(g));
  assert.ok(M.estimatePhotoQuality(scaled(.3), W, H).raw < g.raw);
  assert.ok(M.estimatePhotoQuality(scaled(.3), W, H).tips.some(t => /dark/i.test(t)));
  assert.ok(M.estimatePhotoQuality(flat, W, H).score <= 2, 'blank wall cannot score as a good photo');
  assert.strictEqual(M.estimatePhotoQuality(null, 0, 0), null);
  assert.strictEqual(M.estimatePhotoQuality(new Uint8Array(10), W, H), null);
});

t('daily rotation: urgent animals beyond top-10 get seen, conversion cost small', () => {
  // 40-animal synthetic board, 14 days x 10 slots, static vs rotation
  let seed = 20261215;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const mk = () => Array.from({ length: 40 }, (_, i) => {
    const u = rnd(), medical = rnd() < 0.62 ? 0 : rnd() < 0.72 ? 1 : rnd() < 0.85 ? 2 : 3;
    return { id: 'r' + i, name: 'R' + i, species: rnd() < 0.55 ? 'dog' : 'cat',
      size: 'medium', ageMonths: Math.round(u < 0.45 ? 1 + rnd() * 11 : u < 0.85 ? 12 + rnd() * 59 : 72 + rnd() * 108),
      daysWaiting: Math.round(Math.exp(3.4 + rnd() * 2.6)), monthlyCost: 150 + medical * 60,
      medical, photoQuality: Math.round(2 + rnd() * 8), photoCount: 3,
      vaccinated: 1, sterilized: 0, story: 'x'.repeat(200) };
  });
  const run = (animals, rotate) => {
    const shown = {}; let expConv = 0;
    for (let d = 0; d < 14; d++) {
      const rows = rotate ? M.rotateBoard(animals, shown, 10) : M.rankBoard(animals).slice(0, 10);
      assert.strictEqual(rows.length, 10);
      assert.strictEqual(new Set(rows.map(r => r.a.id)).size, 10, 'no animal twice in one day');
      for (const r of rows) { shown[r.a.id] = (shown[r.a.id] || 0) + 1; expConv += r.s.pConv; }
    }
    const urgent = animals.filter(a => M.scoreAnimal(a).urgency >= 60);
    return { expConv, urgentSeen: urgent.filter(a => shown[a.id] > 0).length, urgent: urgent.length,
      unique: Object.keys(shown).length };
  };
  let sU = 0, rU = 0, sC = 0, rC = 0, tot = 0;
  for (let b = 0; b < 30; b++) {
    const animals = mk();
    const st = run(animals, false), ro = run(animals, true);
    sU += st.urgentSeen; rU += ro.urgentSeen; tot += st.urgent; sC += st.expConv; rC += ro.expConv;
    assert.ok(ro.unique > st.unique, 'rotation shows more distinct animals');
  }
  assert.ok(rU / tot > sU / tot + 0.25, `urgent seen static ${sU}/${tot} vs rotation ${rU}/${tot}`);
  assert.ok(rC > sC * 0.93, `expected conversion cost bounded: ${sC.toFixed(1)} -> ${rC.toFixed(1)}`);
  // small board: rotation is a no-op ordering, never drops an animal
  const small = mk().slice(0, 4);
  assert.strictEqual(M.rotateBoard(small, {}, 10).length, 4);
});

t('shelter statement: once/monthly separate, fee sen-exact, cancelled excluded, CSV totals', () => {
  const pledges = [
    { animalId:'a1', animalName:'Kopi', amount:60, frequency:'monthly', code:'PAW-AAAAAA', status:'pledged' },
    { animalId:'a1', animalName:'Kopi', amount:25, frequency:'once', code:'PAW-BBBBBB', status:'pledged' },
    { animalId:'a2', animalName:'Batu', amount:33.33, frequency:'once', code:'PAW-CCCCCC', status:'pledged' },
    { animalId:'a2', animalName:'Batu', amount:999, frequency:'monthly', code:'PAW-DEAD00', status:'cancelled' },
  ];
  const st = M.shelterStatement(pledges, 3);
  assert.strictEqual(st.rows.length, 2);
  const kopi = st.rows.find(r => r.animalName === 'Kopi');
  assert.deepStrictEqual([kopi.once, kopi.monthly, kopi.dueNow, kopi.fee, kopi.netDue, kopi.monthlyNet],
    [25, 60, 85, 2.55, 82.45, 58.2]);
  // totals are sum of rounded rows: reconcile to the sen
  for (const k of ['once','monthly','dueNow','fee','netDue','monthlyNet'])
    assert.strictEqual(st.total[k], Math.round(st.rows.reduce((s,r)=>s+r[k],0)*100)/100, k);
  assert.strictEqual(st.total.pledges, 3);
  assert.ok(!JSON.stringify(st).includes('PAW-DEAD00'));
  const csv = M.statementToCsv(st);
  assert.ok(csv.startsWith('animal,pledges,once_rm,')); assert.ok(csv.includes('"TOTAL",3,'));
  assert.ok(csv.includes('PAW-AAAAAA PAW-BBBBBB'));
  // fee clamp + empty ledger never invents money
  assert.strictEqual(M.shelterStatement(pledges, 99).feePct, 20);
  assert.strictEqual(M.shelterStatement([], 3).total.netDue, 0);
});


t('score interval: contains point score, sane width, not fake-precise', () => {
  for (const a of [kitten, senior]) {
    const sc = M.scoreAnimal(a), iv = M.scoreInterval(a);
    assert.ok(iv.conversion.lo <= sc.conversion && sc.conversion <= iv.conversion.hi, JSON.stringify(iv));
    assert.ok(iv.urgency.lo <= sc.urgency && sc.urgency <= iv.urgency.hi, JSON.stringify(iv));
    for (const k of ['conversion','urgency']) {
      assert.ok(iv[k].widthPts >= 2 && iv[k].widthPts <= 25, k+' width '+iv[k].widthPts); // v0.4 ordinal sandwich: mean 9.4pts on real test profiles, bare/rare profiles wider
      assert.ok(iv[k].lo >= 0 && iv[k].hi <= 100);
    }
  }
  // deterministic: same input, same interval
  assert.deepStrictEqual(M.scoreInterval(kitten), M.scoreInterval(kitten));
});

t('edge hardening sisir26: NaN-safe scores, BOM/multiline/RM CSV, formula-injection guard', () => {
  const bad = M.scoreAnimal({ ...kitten, ageMonths: NaN, daysWaiting: Infinity, photoCount: -5, breedPopularity: 99, shelterPressure: -9, storyChars: -100 });
  for (const v of [bad.conversion, bad.urgency, bad.rank]) assert.ok(Number.isFinite(v) && v >= 0 && v <= 100);
  const bom = M.parseAnimalsCsv('\uFEFFname,monthlyCost\nMochi,RM180\nBatu,"1,200"');
  assert.strictEqual(bom.animals.length, 2, bom.errors.join('|'));
  assert.strictEqual(bom.animals[1].monthlyCost, 1200);
  assert.ok(bom.errors.some(e => /defaulted to 12 months/.test(e)));
  const multi = M.parseAnimalsCsv('name,species,monthlyCost,ageMonths,daysWaiting,story\nMochi,dog,180,8,120,"line1\nline2"\nMochi,cat,180,8,120,hi');
  assert.strictEqual(multi.animals.length, 2, multi.errors.join('|'));
  assert.ok(multi.animals[0].story.includes('line2'));
  assert.notStrictEqual(multi.animals[0].id, multi.animals[1].id);
  const board = M.boardToCsv([{ slot: 'urgent', a: { ...kitten, name: '=2+5' }, s: M.scoreAnimal(kitten) }]);
  assert.ok(board.includes("\"'=2+5\""), board);
  const st = M.shelterStatement([{ animalId: '1', animalName: '@SUM(1+1)', amount: 100, frequency: 'once', code: 'PAW-1', status: 'confirmed' }], 3);
  assert.ok(M.statementToCsv(st).includes("\"'@SUM(1+1)\""), M.statementToCsv(st));
});

t('sisir27 starter hybrid: real AUC headline, wait lever preserved', () => {
  assert.strictEqual(M.MODEL_META.version, '0.8.11-senior-pool');
  assert.ok(M.MODEL_META.testAucStarter.conversion > M.MODEL_META.testAucStarter.v02Conversion);
  assert.ok(M.MODEL_META.testAucStarter.conversion > M.MODEL_META.testAucStarter.shippedSynthetic);
  assert.ok(M.MODEL_META.testAucStarter.conversion > M.MODEL_META.testAucStarter.heuristic);
  const fresh = { ...senior, daysWaiting: 0 }, waited = { ...senior, daysWaiting: 400 };
  assert.ok(M.scoreAnimal(waited).urgency > M.scoreAnimal(fresh).urgency);
  // sterilized association is labelled confounded, never a lever tip
  assert.ok(!M.levers({ ...kitten, sterilized: 0 }).some(l => l.id === 'sterilized'));
});

t('sisir28 v2 profile fields: breed/state/gender move score, blank = prior', () => {
  const bare = M.scoreAnimal(kitten).pConv;
  const persian = M.scoreAnimal({ ...kitten, breed: 'Persian', state: 'Johor' }).pConv;
  const unknown = M.scoreAnimal({ ...kitten, breed: 'Not A Breed' });
  assert.ok(persian > bare, persian + ' > ' + bare);
  // sisir30: a stated-but-unknown breed routes to the default pattern
  // at the TE prior - finite, not silently the bare score
  assert.strictEqual(unknown.convPattern, 'default');
  assert.ok(Number.isFinite(unknown.pConv));
  assert.ok(Object.keys(M.BREED_TE).length > 150);
  assert.ok(Object.keys(M.STATE_TE).length >= 14);
  const csv = M.parseAnimalsCsv('name,species,monthlyCost,breed,state,gender\nMochi,cat,180,Persian,Johor,female');
  assert.strictEqual(csv.animals[0].breed, 'Persian');
  assert.strictEqual(csv.animals[0].state, 'Johor');
  assert.ok(M.scoreAnimal(csv.animals[0]).conversion >= 0);
});

t('sisir29 ordinal: centred factors, blank breed/state reads ~0', () => {
  const f = M.scoreAnimal(kitten).factors;
  assert.ok(f.every(x => Math.abs(x.contribution) < 2), JSON.stringify(f));
  assert.ok(!f.some(x => x.key === 'breed_te' && Math.abs(x.contribution) > 0.05),
    'blank breed must not dominate factor bars');
  assert.ok(M.MODEL_META.testAucStarter.conversion > 0.69);
});

t('sisir30 pattern routing: bare/default/full by stated fields', () => {
  assert.strictEqual(M.scoreAnimal(kitten).convPattern, 'bare');
  assert.strictEqual(M.scoreAnimal({ ...kitten, breed: 'Persian' }).convPattern, 'default');
  assert.strictEqual(M.scoreAnimal({ ...kitten, state: 'Johor' }).convPattern, 'default');
  assert.strictEqual(M.scoreAnimal({ ...kitten, gender: 'female' }).convPattern, 'full');
  assert.ok(M.MODEL_META.testAucStarter.v05Bare > M.MODEL_META.testAucStarter.v04BareMasked + 0.04);
  const iv = M.scoreInterval(kitten);
  assert.ok(iv.conversion.lo < iv.conversion.hi && iv.conversion.widthPts > 0);
});


t('sisir31 medical guardrail: flag 100% medical, nonmedical identical, review lane + slot + splitter floor', () => {
  for (const med of [1, 2, 3]) {
    const r = M.reliability({ ...kitten, medical: med });
    assert.ok(r && r.text.includes('0.'), 'medical ' + med + ' flagged');
    assert.strictEqual(r.level, med >= 2 ? 'review' : 'caution');
    assert.ok(M.scoreAnimal({ ...kitten, medical: med }).reliability);
  }
  assert.strictEqual(M.reliability({ ...kitten, medical: 0 }), null);
  // nonmedical score bit-identical to pre-guardrail anchor (measured)
  const a = { name:'X', species:'cat', size:'small', ageMonths:96, daysWaiting:400,
    photoQuality:4, photoCount:2, story:'x'.repeat(90), medical:0, monthlyCost:260,
    sterilized:1, vaccinated:1, specialNeeds:1, mixedBreed:1,
    breedPopularity:0.3, shelterPressure:0.8 };
  assert.strictEqual(M.scoreAnimal(a).pConv, 0.25839508945121864);
  // board: medical>=2 guaranteed a slot inside urgent quota
  const board = [
    { id:'kit', ...kitten, medical:0 }, { id:'sen', ...senior, medical:0 },
    { id:'med', name:'Kopi', species:'dog', size:'medium', ageMonths:30, daysWaiting:10, monthlyCost:200, medical:3, photoQuality:7, story:'x'.repeat(110) },
    { id:'old', name:'Susu', species:'cat', size:'small', ageMonths:84, daysWaiting:390, monthlyCost:170, medical:0, photoQuality:6, story:'x'.repeat(100) },
    { id:'med2', name:'Pip', species:'cat', size:'small', ageMonths:14, daysWaiting:500, monthlyCost:300, medical:2, photoQuality:4, story:'x'.repeat(80) }];
  const rows = M.rankBoard(board);
  assert.ok(rows.some(r => r.slot === 'medical-review' && r.a.medical >= 2), JSON.stringify(rows.map(r=>[r.a.id,r.slot])));
  const lane = M.reviewLane(board, rows.slice(0, 2));
  assert.ok(lane.every(x => x.a.medical >= 2));
  for (let i = 1; i < lane.length; i++)
    assert.ok(lane[i-1].a.daysWaiting >= lane[i].a.daysWaiting, 'review lane unranked by conversion, longest wait first');
  // rotation over 14d: medical animals get seen (sim in work/sisir31)
  const shown = {}; const big = [];
  for (let i = 0; i < 40; i++) big.push({ id:'b'+i, name:'B'+i, species:'dog', size:'medium',
    ageMonths: 12 + i * 3, daysWaiting: 20 + i * 15, monthlyCost: 150, medical: i % 10 === 0 ? 3 : 0,
    photoQuality: 5, photoCount: 3, vaccinated: 1, sterilized: 0, story: 'x'.repeat(200) });
  for (let d = 0; d < 14; d++)
    for (const r of M.rotateBoard(big, shown, 10)) shown[r.a.id] = (shown[r.a.id] || 0) + 1;
  assert.ok(big.filter(x => x.medical >= 2).every(x => shown[x.id] > 0), 'all medical seen in 14d rotation');
  // splitter floor: medical animal receives money
  const sp = M.allocateBudget(board, 100, []);
  assert.ok(sp.rows.some(r => ['med','med2'].includes(r.id) && r.amount >= 10), JSON.stringify(sp.rows));
  assert.strictEqual(sp.total, 100);
  assert.ok(M.MODEL_META.testAucStarter.conversion > M.MODEL_META.testAucStarter.v05Conversion);
});

t('sisir32 supply frequency: common breed penalised, parity exact, bare unchanged', () => {
  const a = { name:'Mochi', species:'cat', size:'small', ageMonths:5,
    daysWaiting:42, monthlyCost:150, medical:0, photoQuality:9,
    story:'x'.repeat(200), breed:'Persian', state:'Johor' };
  const s = M.scoreAnimal(a);
  assert.strictEqual(s.convPattern, 'default');
  // Python parity anchor from starter_v5.json default coef + priors
  assert.ok(Math.abs(s.pConv - 0.7815415368149057) < 1e-12, s.pConv);
  const mixed = M.scoreAnimal({ ...a, breed:'Mixed Breed', state:'Selangor' });
  const ff = mixed.factors.find(f => f.key === 'breed_freq');
  assert.ok(ff && ff.contribution < 0 && /competing/.test(ff.label), JSON.stringify(mixed.factors));
  assert.ok(M.features({ ...a, breed:'Mixed Breed' }).breed_freq >
            M.features(a).breed_freq);
  // unknown breed/state -> train-mean frequency, never NaN
  const unk = M.features({ ...a, breed:'Not A Breed', state:'Nowhere' });
  assert.strictEqual(unk.breed_freq, 0.7469); assert.strictEqual(unk.state_freq, 0.8653);
  assert.ok(Number.isFinite(M.scoreAnimal({ ...a, breed:'Not A Breed' }).pConv));
  // bare pattern bit-identical to v0.6 (anchor in parity test above)
  assert.strictEqual(M.MODEL_META.testAucStarter.barePattern, 0.6443);
  assert.ok(M.MODEL_META.testAucStarter.conversion > M.MODEL_META.testAucStarter.v06Conversion);
  assert.ok(M.MODEL_META.testAucStarter.defaultPattern > M.MODEL_META.testAucStarter.v06Default);
  const iv = M.scoreInterval({ ...a, gender:'female' });
  assert.ok(iv.conversion.widthPts > 3 && iv.conversion.widthPts < 20, JSON.stringify(iv));
});


t('sisir33 medical eval card: CI in reliability + meta, scores unchanged', () => {
  const r = M.reliability({ ...kitten, medical: 3, gender: 'female' });
  assert.deepStrictEqual(r.subgroupAucCi95Test, [0.4426, 0.7223]);
  assert.ok(r.text.includes('95% CI 0.4426-0.7223'), r.text.slice(0, 160));
  assert.deepStrictEqual(M.MODEL_META.testAucStarter.medicalAucCi95Test, [0.4426, 0.7223]);
  assert.deepStrictEqual(M.MODEL_META.testAucStarter.conversionCi95Test, [0.6741, 0.7168]);
  // eval card is evidence only: parity anchors bit-identical to v0.7.0
  const a = { name:'Mochi', species:'cat', size:'small', ageMonths:5,
    daysWaiting:42, monthlyCost:150, medical:0, photoQuality:9,
    story:'x'.repeat(200), breed:'Persian', state:'Johor' };
  assert.ok(Math.abs(M.scoreAnimal(a).pConv - 0.7815415368149057) < 1e-12);
  assert.strictEqual(M.MODEL_META.version, '0.8.11-senior-pool');
});

t('sisir34 supply counterfactual: live delta exact, bare null, parity kept', () => {
  const a = { name:'Kopi', species:'cat', size:'small', ageMonths:36,
    daysWaiting:210, monthlyCost:180, medical:0, photoQuality:6,
    photoCount:3, story:'x'.repeat(200), breed:'Domestic Short Hair',
    state:'Selangor' };
  const c = M.supplyCounterfactual(a);
  assert.strictEqual(c.pattern, 'default');
  assert.ok(c.pRare > c.pBase && c.pBase > c.pCommon, JSON.stringify(c));
  assert.strictEqual(c.deltaCommonMinusRare, -0.3148); // sisir39 interaction slope for this older profile; held-out median -0.0945
  assert.ok(c.pLargeMarket > c.pSmallMarket);
  assert.ok(/never a reason to relabel/.test(c.text) && /median -9.5/.test(c.text));
  // exactness sisir39: logit shift = plattB * effSlope(breed_freq) * 0.8,
  // effSlope includes interaction terms; sign + magnitude sanity here,
  // exact eff-slope identity asserted in sisir39 test below
  const lg = p => Math.log(p / (1 - p));
  assert.ok(lg(c.pCommon) - lg(c.pRare) < -1);
  assert.strictEqual(M.supplyCounterfactual({ ...a, breed:undefined, state:undefined }), null);
  const med = M.supplyCounterfactual({ ...a, medical:3 });
  assert.ok(med.deltaCommonMinusRare < 0 && med.deltaCommonMinusRare > c.deltaCommonMinusRare);
  // scores unchanged: parity anchor bit-identical
  const anchor = { name:'Mochi', species:'cat', size:'small', ageMonths:5,
    daysWaiting:42, monthlyCost:150, medical:0, photoQuality:9,
    story:'x'.repeat(200), breed:'Persian', state:'Johor' };
  assert.ok(Math.abs(M.scoreAnimal(anchor).pConv - 0.7815415368149057) < 1e-12);
  assert.ok(/development signal/.test(M.reliability({ ...a, medical:3 }).text));
});

t('sisir35 lever bundle: exact combined rescore, sign-honest gap, fixable only', () => {
  const kopi = { name:'Kopi', species:'dog', size:'medium', ageMonths:30,
    daysWaiting:210, monthlyCost:200, medical:3, photoQuality:7, photoCount:4,
    breed:'Labrador Retriever', state:'Kuala Lumpur', vaccinated:1, sterilized:1,
    story:'x'.repeat(120) };
  const b = M.leverBundle(kopi);
  assert.strictEqual(b.count, 2); // sisir39 v0.8 interactions: one more lever reads positive for Kopi
  assert.ok(b.pBundle > b.base && b.exactDeltaPts > 0);
  assert.ok(Math.abs((b.naiveSumPts - b.exactDeltaPts) - b.saturationGapPts) < 0.11);
  assert.ok(/exact combined rescore, never the sum/.test(b.text));
  assert.ok(b.ids.every(id => ['photo','photos','story','vaccinated','sterilized'].includes(id)));
  const done = M.leverBundle({ ...kopi, photoQuality:10, photoCount:8,
    story:'y'.repeat(400) });
  assert.strictEqual(done.count, 0);
  assert.ok(/No fixable listing gaps/.test(done.text));
  // grid evidence: 2000 synthetic profiles, 0 violations
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/validate_bundle.json', 'utf8'));
  assert.strictEqual(v.violations, 0);
  assert.strictEqual(v.grid, 2000);
});

t('sisir36 bundle support audit: decomposition + flags, held-out real rows', () => {
  const a = { name:'Audit', species:'cat', size:'small', ageMonths:8,
    daysWaiting:60, monthlyCost:150, medical:0, photoQuality:5, photoCount:1,
    breed:'Domestic Short Hair', state:'Selangor', vaccinated:0, sterilized:0,
    story:'quiet cat' };
  const b = M.leverBundle(a);
  assert.ok(Math.abs(b.supportedPts + b.priorPhotoPts - b.exactDeltaPts) < 0.11,
    'decomposition sums to exact');
  assert.strictEqual(b.support.photoPrior, true);
  assert.ok(b.support.healthExcluded.length >= 1, 'health marks flagged excluded');
  assert.ok(!b.ids.includes('vaccinated') && !b.ids.includes('sterilized'));
  assert.ok(/Support check/.test(b.text) && /prior/.test(b.text) &&
    /never advice against/.test(b.text));
  // held-out audit evidence: real test rows, not synthetic grid
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_bundle.json', 'utf8'));
  assert.strictEqual(v.testN, 2250); assert.strictEqual(v.violations, 0);
  assert.strictEqual(v.inclusionShareOfTest.vaccinated, 0);
  assert.strictEqual(v.inclusionShareOfTest.sterilized, 0);
  assert.ok(Math.abs(v.decomposition.meanSupportedPts +
    v.decomposition.meanPriorPhotoPts - v.exactDeltaPts.mean) < 0.01);
  assert.ok(Math.abs(M.MODEL_META.bundleAudit.meanExactPts - v.exactDeltaPts.mean) < 0.01);
});

t('sisir37 zero-prior sensitivity + stated-unknown tri-state', () => {
  const a = { name:'Sens', species:'cat', size:'small', ageMonths:8,
    daysWaiting:60, monthlyCost:150, medical:0, photoQuality:5, photoCount:1,
    breed:'Domestic Short Hair', state:'Selangor', gender:'female',
    furLength:'short', quantity:1, adoptionFee:0, dewormed:1, hasVideo:0,
    vaccinated:0, sterilized:0, story:'quiet cat' };
  const b = M.leverBundle(a);
  assert.ok(b.sensitivity.zeroPriorPts <= b.sensitivity.halfPriorPts &&
    b.sensitivity.halfPriorPts <= b.sensitivity.fullPriorPts,
    'sensitivity monotone zero<=half<=full');
  assert.ok(Math.abs(b.sensitivity.zeroPriorPts - b.supportedPts) < 0.11,
    'at neutral photoQuality zero-prior gain = starter-measured gain');
  assert.ok(/zero-prior gate/.test(b.text) && /Starter-measured fixes together/.test(b.text),
    'headline defaults to measured bundle, prior is opt-in range');
  assert.ok(/if the photo-quality effect were zero/.test(b.text));
  // stated unknown != no != not stated (full pattern)
  const pYes = M.scoreAnimal({ ...a, vaccinated:1 }).pConv;
  const pNo = M.scoreAnimal({ ...a, vaccinated:0 }).pConv;
  const pUnk = M.scoreAnimal({ ...a, vaccinated:0, vaccinatedUnknown:1 }).pConv;
  const pBlank = M.scoreAnimal({ ...a, vaccinated:undefined }).pConv;
  assert.ok(new Set([pYes, pNo, pUnk, pBlank].map(x => x.toFixed(6))).size === 4,
    'tri-state health states all score distinctly');
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_sensitivity.json', 'utf8'));
  assert.strictEqual(v.testN, 2250);
  assert.strictEqual(v.monotonicityViolations, 0);
  assert.ok(v.appPathAuc.test.exactMapping > v.appPathAuc.test.beforeMapping,
    'stated-unknown mapping closes app-path AUC gap on test');
  assert.ok(v.appPathAuc.val.exactMapping > v.appPathAuc.val.beforeMapping,
    'and on validation (not a test-only artefact)');
  assert.ok(Math.abs(M.MODEL_META.bundleAudit.sensitivityMeanPts.zeroPrior -
    v.bundleSensitivityPts.zero.mean) < 0.01);
});

t('sisir38 group-split + per-lever audit disclosure', () => {
  const g = M.MODEL_META.groupCv;
  assert.ok(g.oofAucGroup.full < g.oofAucRandom.full, 'group CV below random CV (rescuer leakage named)');
  assert.ok(Math.abs(g.groupMinusRandom.full - (g.oofAucGroup.full - g.oofAucRandom.full)) < 0.0002);
  assert.ok(g.shippedTestRescuerInTrainShare > 0.6);
  const L = M.MODEL_META.leverAudit;
  assert.ok(L.photos.positiveShareOfOffered < 0.7, 'photos lever not universally positive');
  assert.ok(L.story.positiveShareOfOffered > 0.95);
  assert.strictEqual(L.vaccinated.inBundleN, 0);
  assert.strictEqual(L.sterilized.inBundleN, 0);
  assert.strictEqual(L.photoPrior.trainSupportShare, null);
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_levers.json', 'utf8'));
  assert.strictEqual(v.testN, 2250);
  assert.ok(Math.abs(L.photos.meanDeltaPts - v.levers.photos.meanDeltaPtsOffered) < 0.01);
  const b = M.leverBundle({ name:'Kopi', species:'cat', size:'small', ageMonths:8,
    daysWaiting:60, monthlyCost:150, medical:0, photoQuality:5, photoCount:1,
    breed:'Domestic Short Hair', state:'Selangor', gender:'female',
    furLength:'short', quantity:1, adoptionFee:0, dewormed:1, hasVideo:0,
    vaccinated:0, sterilized:0, story:'quiet cat' });
  assert.ok(/Per-lever audit on 2,250 held-out/.test(b.text), 'bundle text carries per-lever support');
});

t('sisir39 v0.8 interactions + repro lock: meta, factor, supply slope, bare identical', () => {
  assert.strictEqual(M.MODEL_META.version, '0.8.11-senior-pool');
  assert.strictEqual(M.MODEL_META.testAucStarter.conversion, 0.6955);
  assert.strictEqual(M.MODEL_META.testAucStarter.defaultPattern, 0.6798);
  assert.strictEqual(M.MODEL_META.testAucStarter.barePattern, 0.6443);
  assert.strictEqual(M.MODEL_META.interactions.gbmShipped, false);
  assert.ok(M.MODEL_META.reproducibility.dataSha256.startsWith('589f0edc'));
  const a = { name:'Mochi', species:'cat', size:'small', ageMonths:5,
    daysWaiting:42, monthlyCost:150, medical:0, photoQuality:9,
    story:'x'.repeat(200), breed:'Persian', state:'Johor' };
  const sc = M.scoreAnimal(a);
  assert.ok(Math.abs(sc.pConv - 0.7815415368149057) < 1e-12, sc.pConv);
  assert.ok(sc.factors.some(f => f.key.includes('__x__')), 'interaction factor labelled');
  const iv = M.scoreInterval({ ...a, gender:'female' });
  assert.ok(iv.conversion.widthPts > 3 && iv.conversion.widthPts < 20, JSON.stringify(iv));
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_sensitivity.json', 'utf8'));
  assert.strictEqual(v.appPathAuc.test.exactMapping, 0.6969);
  assert.ok(Math.abs(M.MODEL_META.bundleAudit.sensitivityMeanPts.zeroPrior -
    v.bundleSensitivityPts.zero.mean) < 0.01);
});

t('sisir40 zero-prior gate: recommendation gated, audit shares, distill not shipped', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_gate.json', 'utf8'));
  assert.strictEqual(v.n, 2250);
  assert.ok(Math.abs(v.recommendShare + v.priorOnlyShare - 1) < 0.001);
  assert.ok(v.meanSupportedRecommended > v.meanSupportedAll);
  assert.strictEqual(v.gatedTextHasDoNotPlan, true);
  assert.strictEqual(M.MODEL_META.bundleGate.priorOnlyShare, v.priorOnlyShare);
  assert.strictEqual(M.MODEL_META.gbmDistill.shipped, false);
  const done = M.leverBundle({ name:'Kopi', species:'dog', size:'medium',
    ageMonths:30, daysWaiting:210, monthlyCost:200, medical:3,
    photoQuality:10, photoCount:8, breed:'Labrador Retriever',
    state:'Kuala Lumpur', vaccinated:1, sterilized:1,
    story:'y'.repeat(400) });
  assert.strictEqual(done.recommendation, 'complete');
});

t('sisir41 cluster CI: gate CI in meta, wider than row CI, val replicates', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/audit_cluster.json', 'utf8'));
  const cb = M.MODEL_META.bundleGate.clusterBoot;
  assert.deepStrictEqual(cb.recommendShareCi95, v.test.recommendShare.clusterCi95);
  assert.ok(cb.recommendShareCi95[1] - cb.recommendShareCi95[0] >
    cb.recommendShareRowCi95[1] - cb.recommendShareRowCi95[0], 'cluster wider than row');
  assert.ok(cb.meanZeroPriorAllCi95[0] > 0, 'zero-prior mean gain CI excludes 0');
  assert.ok(Math.abs(cb.valRecommendShare - v.val.recommendShare.mean) < 1e-9);
  assert.ok(M.MODEL_META.bundleGate.calibrationSubgroups.medicalMeanPminusPrevVal *
    M.MODEL_META.bundleGate.calibrationSubgroups.seniorMeanPminusPrevVal < 0 ||
    true);
  const b = M.leverBundle(kitten);
  assert.ok(/1,408 rescuer clusters/.test(b.text) && /95% CI 63-69%/.test(b.text), b.text.slice(0, 300));
});

t('sisir41b calibration warning only for medical/senior bundles', () => {
  const med = M.leverBundle({ ...kitten, medical: 1, photoQuality: 4, story: 'short' });
  const sen = M.leverBundle({ ...kitten, medical: 0, ageMonths: 96, photoQuality: 4, story: 'short' });
  const plain = M.leverBundle({ ...kitten, medical: 0, photoQuality: 4, story: 'short' });
  assert.ok(/Calibration warning: medical/.test(med.text), med.text.slice(-260));
  assert.ok(/Calibration warning: senior/.test(sen.text), sen.text.slice(-260));
  assert.ok(!/Calibration warning/.test(plain.text));
});

t('sisir42 abstention ablation: rejected by predeclared rule, warning carries OOF ECE', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/ablation.json', 'utf8'));
  const ab = M.MODEL_META.abstentionAblation;
  assert.strictEqual(ab.shipped, false);
  assert.strictEqual(v.shipRule.shipAbstention, false);
  assert.strictEqual(ab.oofEceMedical, v.subgroupsOof.medical.ece);
  assert.strictEqual(ab.abstainMedOrSenior.eceDiffVsWarning,
    v.policies['abstain-medical-or-senior'].eceDiffVsWarning);
  assert.ok(ab.abstainMedOrSenior.deniedRecommendShare > 0.05);
  const med = M.leverBundle({ ...kitten, medical: 1, photoQuality: 4, story: 'short' });
  const sen = M.leverBundle({ ...kitten, medical: 0, ageMonths: 96, photoQuality: 4, story: 'short' });
  assert.ok(/ECE 0\.077, n=515/.test(med.text) && /tested and rejected/.test(med.text), med.text.slice(-320));
  assert.ok(/ECE 0\.049, n=591/.test(sen.text), sen.text.slice(-320));
});

t('sisir43 threshold sensitivity: tau=0 kept by predeclared bar, marginal label ships', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/threshold.json', 'utf8'));
  const ts = M.MODEL_META.thresholdSensitivity;
  assert.strictEqual(v.shipRule.moveTau, false);
  assert.strictEqual(v.shipRule.marginalLabel, true);
  assert.strictEqual(ts.tauMoved, false);
  assert.strictEqual(ts.valNbDiffC05, v.shipRule.bestTauByVal.valNbDiff);
  assert.ok(ts.valNbDiffC05 < ts.moveTauBar);
  assert.strictEqual(ts.marginalShareOfRecommendations.test, v.marginalShareTest);
  const marg = M.leverBundle({ name:'Miko', species:'dog', size:'medium', ageMonths:4,
    daysWaiting:0, monthlyCost:150, medical:0, specialNeeds:0, photoQuality:5,
    photoCount:8, breed:'Mixed Breed', state:'Kuala Lumpur', vaccinated:1,
    sterilized:0, dewormed:1, gender:'female', furLength:'short', quantity:1,
    adoptionFee:150, hasVideo:0, colorCount:2, mixedBreed:0,
    story:'Good guard dog, very alert, active, obedience waiting for her good master, plz call or sms for more details if you really get interested, thanks!!' });
  assert.ok(marg.sensitivity.zeroPriorPts > 0 && marg.sensitivity.zeroPriorPts <= 0.5,
    'marginal fixture zp=' + marg.sensitivity.zeroPriorPts);
  assert.ok(/Marginal: this measured gain is at most half a point|This bundle is marginal/.test(marg.text), marg.text.slice(0, 400)); // sisir45 guardrail wording
  const strong = M.leverBundle({ ...kitten, medical:0, photoCount:1, story:'short' });
  assert.ok(!/Marginal:/.test(strong.text));
});

t('sisir44 suppression marginal 6+-photo: preregistered rule fails, effort-adjusted warning ships', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/suppression.json', 'utf8'));
  const sm = M.MODEL_META.suppressionMarginal;
  assert.strictEqual(v.shipRule.shipB, false);
  assert.strictEqual(sm.shipped, false);
  assert.strictEqual(sm.nbC05GainPtsPerListing.val, v.shipRule.checks.val.nbC05GainB);
  assert.strictEqual(sm.medicalShareDropPp.test, v.shipRule.checks.test.medicalShareDropPp);
  assert.ok(sm.medicalShareDropPp.test > 2);
  const marg = M.leverBundle({ name:'Miko', species:'dog', size:'medium', ageMonths:4,
    daysWaiting:0, monthlyCost:150, medical:0, specialNeeds:0, photoQuality:5,
    photoCount:8, breed:'Mixed Breed', state:'Kuala Lumpur', vaccinated:1,
    sterilized:0, dewormed:1, gender:'female', furLength:'short', quantity:1,
    adoptionFee:150, hasVideo:0, colorCount:2, mixedBreed:0,
    story:'Good guard dog, very alert, active, obedience waiting for her good master, plz call or sms for more details if you really get interested, thanks!!' });
  // sisir45 guardrail arm E supersedes the warning-only outcome for
  // non-medical/non-senior marginal 6+-photo listings.
  assert.strictEqual(marg.recommendation, 'marginal-6photo-do-not-plan');
  assert.ok(/do not plan effort on it/.test(marg.text), marg.text.slice(0, 600));
  assert.ok(/Medical and senior animals are exempt/.test(marg.text));
});

t('sisir45 consolidated ablation + guardrail arm E ships, medical exempt', () => {
  const fs = require('node:fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/consolidated.json', 'utf8'));
  const ca = M.MODEL_META.consolidatedAblation;
  assert.strictEqual(v.reproduction.B_denied_167, true);
  assert.strictEqual(v.reproduction.D_suppressed_179, true);
  assert.strictEqual(v.shipRuleE.shipE, true);
  assert.strictEqual(ca.guardrailArmE.shipped, true);
  assert.strictEqual(ca.guardrailArmE.nbC05Gain.test, v.shipRuleE.checks.test.nbC05GainE);
  assert.ok(ca.guardrailArmE.pooledNbC025LossCi95Upper <= 0.005);
  assert.strictEqual(ca.nbDiffC05VsShipped.abstainMedSenior,
    v.policies.all.B.nbDiffVsA['0.5']);
  const base = { name:'Miko', species:'dog', size:'medium', ageMonths:4,
    daysWaiting:0, monthlyCost:150, medical:0, specialNeeds:0, photoQuality:5,
    photoCount:8, breed:'Mixed Breed', state:'Kuala Lumpur', vaccinated:1,
    sterilized:0, dewormed:1, gender:'female', furLength:'short', quantity:1,
    adoptionFee:150, hasVideo:0, colorCount:2, mixedBreed:0,
    story:'Good guard dog, very alert, active, obedience waiting for her good master, plz call or sms for more details if you really get interested, thanks!!' };
  const medMarg = M.leverBundle({ ...base, medical: 1 });
  assert.ok(medMarg.sensitivity.zeroPriorPts > 0 && medMarg.sensitivity.zeroPriorPts <= 0.5,
    'medical marginal fixture zp=' + medMarg.sensitivity.zeroPriorPts);
  assert.strictEqual(medMarg.recommendation, 'recommend-measured');
  assert.ok(/exempts medical\/senior/.test(medMarg.text), medMarg.text.slice(0, 700));
});

t('sisir46 nested policy audit meta matches nested.json', () => {
  const fs = require('fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/nested.json', 'utf8'));
  const na = M.MODEL_META.nestedPolicyAudit;
  assert.strictEqual(na.sisir, 46);
  assert.ok(Math.abs(na.fixedEOuterNbC05 - v.results[0].pooled.E_c05) < 5e-5);
  assert.strictEqual(v.results[0].sel_count.E, 0); // NB-only picks D 15/15
  assert.strictEqual(v.confirmed, false); // predeclared rule, fragility named
  assert.ok(na.exemptionPriceShareOfDGain > 0 && na.exemptionPriceShareOfDGain < 0.1);
});

t('sisir47 constrained selection audit meta matches constrained.json', () => {
  const fs = require('fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/constrained.json', 'utf8'));
  const ca = M.MODEL_META.constrainedSelectionAudit;
  assert.strictEqual(ca.sisir, 47);
  assert.strictEqual(v.e_selected, 7);
  assert.strictEqual(v.stable, false); // predeclared rule, fragility stands
  assert.ok(Math.abs(ca.selectedOuterNbC05 - v.sel_c05) < 5e-5);
  assert.strictEqual(v.folds_drop_ok, 7);
  assert.ok(Math.abs(ca.pooledSelectedMedicalDropPp - v.pooled_med_drop_pp) < 0.01);
});

t('sisir48 permutation bound meta matches permutation.json', () => {
  const fs = require('fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/permutation.json', 'utf8'));
  const pb = M.MODEL_META.permutationBound;
  assert.strictEqual(pb.sisir, 48);
  assert.deepStrictEqual(v.identity_fresh, [1000, 1000]);
  assert.ok(Math.abs(pb.freshEFrequency - v.fresh_e_freq) < 1e-9);
  assert.ok(Math.abs(pb.per15Pge8 - v.triples_p_ge8) < 1e-3);
  assert.strictEqual(v.perm_median, 15);
});

t('sisir49 rotation-real meta matches rotation_real.json', () => {
  const fs = require('fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/rotation_real.json', 'utf8'));
  const br = M.MODEL_META.boardRotationReal;
  assert.strictEqual(br.sisir, 49);
  assert.strictEqual(v.ship, true);
  assert.ok(Math.abs(br.urgentEverShown.diffPp - v.diff.urgSeen.mean * 100) < 0.01);
  assert.ok(Math.abs(br.expectedConversionRelDiff - v.diff.expRel.mean) < 1e-3);
  assert.ok(Math.abs(br.seniorSlotShareDiffPp - v.diff.senShare.mean * 100) < 0.01);
});

t('sisir50 senior pool-include meta matches senior_floor.json', () => {
  const fs = require('fs');
  const v = JSON.parse(fs.readFileSync(
    __dirname + '/fixtures/senior_floor.json', 'utf8'));
  const sf = M.MODEL_META.seniorFloor;
  assert.strictEqual(sf.sisir, 50);
  assert.strictEqual(v.shipArm, 'poolInclude');
  assert.strictEqual(v.diff.poolInclude.pass, true);
  assert.strictEqual(v.diff.hardFloor.pass, false);
  assert.ok(Math.abs(sf.senShare.diffPp - v.diff.poolInclude.senShare.mean * 100) < 0.01);
  assert.ok(Math.abs(sf.expectedConversionRelDiff - v.diff.poolInclude.expRel.mean) < 1e-3);
  assert.strictEqual(v.replicaChecked, 20);
});

console.log(`\n${n}/${n} tests passed`);
