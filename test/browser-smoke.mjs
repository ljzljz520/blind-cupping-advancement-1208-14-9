import { chromium } from '/tmp/node_modules/playwright-core/index.mjs';

const base = 'http://localhost:8099';
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

await page.goto(base, { waitUntil: 'networkidle' });
let pass = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS  ${name} ${extra}`); }
  else { errors.push(`ASSERT FAILED: ${name} ${extra}`); console.error(`FAIL  ${name} ${extra}`); }
};

// 1. calibration panel
const calText = await page.locator('#cal-metrics').innerText();
const covered = /真值落入95%区间\s*\n?\s*(\d+)\s*组/.exec(calText)?.[1];
ok('calibration coverage shown 182..198', Number(covered) >= 182 && Number(covered) <= 198, `covered=${covered}`);
ok('calibration badge passes', (await page.locator('#cal-badge').innerText()).includes('校核通过'));
ok('all 200 calibration rows rendered', await page.locator('#cal-table tbody tr').count() === 200);

// 2. ranking + empty groups
const rankRows = await page.locator('#rank-table tbody tr').count();
const emptyRows = await page.locator('#rank-table tr.empty-row').count();
ok('ranking has 6 active + 2 empty rows', rankRows === 8 && emptyRows === 2, `rows=${rankRows} empty=${emptyRows}`);
const emptyText = await page.locator('#rank-table tr.empty-row').first().innerText();
ok('empty group explicitly excluded', emptyText.includes('不参与排名'));
ok('active rows ranked #1..#6', await page.locator('#rank-table tbody tr:not(.empty-row) td b').allInnerTexts()
  .then((xs) => xs.join(',') === '#1,#2,#3,#4,#5,#6'));

// 3. width contrast
const wc = await page.locator('#width-contrast').innerText();
ok('3/3 labeled undecided while 300/300 advances',
  wc.includes('3票全胜') && wc.includes('300票全胜') &&
  (wc.match(/证据不足/g) || []).length >= 1 && (wc.match(/晋级/g) || []).length >= 1);

// 4. cup swap follows physical entity
const beforeX = await page.locator('#swap-grid .cup-card').first().innerText();
await page.click('#swap-btn');
const afterY = await page.locator('#swap-grid .cup-card').nth(1).innerText();
ok('after swap, cup 1 label sits on physical Y and shows X-entity stats moved',
  afterY.includes('物理杯Y') && afterY.includes('1号杯'));
// the numeric interval attached to physical X must be identical regardless of label
const intervalOf = (card) => /95%区间\s*\n?\s*\[([^\]]+)\]/.exec(card)?.[1];
const xIntervalBefore = intervalOf(beforeX);
const afterFirst = await page.locator('#swap-grid .cup-card').first().innerText();
ok('physical X interval unchanged after label swap', intervalOf(afterFirst) === xIntervalBefore,
  `[${xIntervalBefore}]`);
ok('swap state text explains entity binding', (await page.locator('#swap-state').innerText()).includes('物理杯'));
await page.click('#reset-swap-btn');
const resetFirst = await page.locator('#swap-grid .cup-card').first().innerText();
ok('reset restores original labels', resetFirst.includes('物理杯X') && resetFirst.includes('1号杯'));

// 5. three-cup cycle
let verdict = await page.locator('#cycle-verdict').innerText();
ok('overall promotion held at start', verdict.includes('总体晋级：暂缓'));
ok('thin matchup listed as undecided reason', verdict.includes('PAIR-CA'));
const refillButtons = await page.locator('[data-refill="PAIR-CA"]').count();
ok('per-matchup refill button present', refillButtons === 1);
// keep adding independent judges until the thin matchup turns decisive;
// intervals can legitimately cross 0.5 again as fresh batches land.
for (let i = 0; i < 6; i++) {
  const stillUndecided = await page.locator('#cycle-table .badge.undecided').count();
  if (!stillUndecided) break;
  await page.click('[data-refill="PAIR-CA"]');
}
verdict = await page.locator('#cycle-verdict').innerText();
ok('pairwise ranges retained (3 rows)', await page.locator('#cycle-table tbody tr').count() === 3);
ok('cycle detected and overall still held', verdict.includes('互赢循环') && verdict.includes('总体晋级：暂缓'));
ok('every issued ticket agrees with known probability',
  !verdict.includes('不一致') && (verdict.match(/核对一致/g) || []).length === 3);
ok('all three pairs decisive after refill',
  await page.locator('#cycle-table .badge.undecided').count() === 0);
await page.click('#reset-cycle-btn');
verdict = await page.locator('#cycle-verdict').innerText();
ok('reset restores single-judge undecided state', verdict.includes('PAIR-CA') && verdict.includes('暂缓'));

// 6. 20k batch on 4 workers
await page.click('#bench-btn');
await page.waitForFunction(() => /ms\b/.test(document.querySelector('#bench-result').innerText), { timeout: 15000 });
const bench = await page.locator('#bench-result').innerText();
const ms = Number(/([\d.]+)\s*ms/.exec(bench)?.[1]);
ok('20k batch under 2000ms via workers', ms < 2000 && bench.includes('Worker'), bench.replace(/\s+/g, ' '));
ok('benchmark badge 达标', bench.includes('达标'));

// 7. seating board fills 12 seats with unique physical cups
const seatBadge = await page.locator('#seat-badge').innerText();
ok('seating board shows 12/12 seats', seatBadge.includes('12 / 12') || seatBadge.includes('席位已排满'), seatBadge);
ok('12 seat rows rendered', await page.locator('#seat-table tbody tr').count() === 12);
const seatCups = await page.locator('#seat-table tbody tr td:nth-child(2)').allInnerTexts();
ok('seated beans are unique', new Set(seatCups.map((s) => s.trim())).size === seatCups.length,
  `${new Set(seatCups.map((s) => s.trim())).size} unique of ${seatCups.length}`);

// 8. drill: signed roster equals recomputed roster (including withdrawals)
await page.click('#seat-drill-btn');
await page.waitForFunction(() => /最终座次/.test(document.querySelector('#seat-drill-result').innerText), { timeout: 15000 });
const drillText = await page.locator('#seat-drill-result').innerText();
ok('drill reports a full 12-seat roster', /最终座次（12 席）/.test(drillText), drillText.replace(/\s+/g, ' ').slice(0, 120));
ok('drill signed roster matches recomputed seating', drillText.includes('完全吻合'));
ok('drill executed mid-event withdrawals', drillText.includes('中途撤样'));
await page.click('#seat-reset-btn');
ok('seat reset restores baseline board', (await page.locator('#seat-drill-result').innerText()).includes('尚未跑演练'));

// 8b. chief-judge retaste button actually refills a straddling matchup
const retasteButtons = await page.locator('#seat-retaste [data-retaste]').count();
ok('straddling matchups expose a retaste button', retasteButtons > 0, `buttons=${retasteButtons}`);
const ledgerBefore = await page.locator('#seat-metrics .metric').nth(3).innerText();
const straddledBefore = await page.locator('#seat-retaste tbody tr').count();
await page.locator('#seat-retaste [data-retaste]').first().click();
const ledgerAfter = await page.locator('#seat-metrics .metric').nth(3).innerText();
const straddledAfter = await page.locator('#seat-retaste tbody tr').count();
const sessionsBefore = Number(/(\d+)\s*场/.exec(ledgerBefore)?.[1]);
const sessionsAfter = Number(/(\d+)\s*场/.exec(ledgerAfter)?.[1]);
ok('retaste click adds independent sessions to the ledger', sessionsAfter === sessionsBefore + 2,
  `${sessionsBefore} -> ${sessionsAfter}`);
ok('retaste click settles one straddling matchup out of the retaste queue',
  straddledAfter === straddledBefore - 1,
  `straddled ${straddledBefore} -> ${straddledAfter}`);
await page.click('#seat-reset-btn');

// 9. duplicate watering vs independent retaste
const dedup = await page.locator('#dedup-grid').innerText();
const widths = [...dedup.matchAll(/区间宽度\s*\n?\s*([\d.]+)%/g)].map((m) => Number(m[1]));
ok('hard-copying a session 10x leaves the interval width unchanged',
  widths.length === 3 && Math.abs(widths[0] - widths[1]) < 1e-9, JSON.stringify(widths));
ok('independent retaste narrows the interval', widths.length === 3 && widths[2] < widths[0], JSON.stringify(widths));
const dedupNote = await page.locator('#dedup-note').innerText();
ok('dedup note keeps duplicated vote total equal to baseline', /300/.test(dedupNote), dedupNote);
ok('dedup badge passes', (await page.locator('#dedup-badge').innerText()).includes('核对通过'));

// 10. 200 sealed known-advantage samples cover the truth 184..196
const sealText = await page.locator('#seal-metrics').innerText();
const sealCovered = Number(/真值落入95%区间\s*\n?\s*(\d+)\s*套/.exec(sealText)?.[1]);
ok('sealed coverage 184..196', sealCovered >= 184 && sealCovered <= 196, `covered=${sealCovered}`);
ok('sealed badge passes', (await page.locator('#seal-badge').innerText()).includes('核验通过'));
ok('200 sealed rows rendered', await page.locator('#seal-table tbody tr').count() === 200);

// 11. live signing desk: >=50/sec, refresh P95 < 90ms
await page.click('#live-btn');
await page.waitForFunction(
  () => /稳定收签/.test(document.querySelector('#live-result').innerText),
  { timeout: 20000 },
);
const live = await page.locator('#live-result').innerText();
const intakeVal = Number(/稳定收签\s*\n?\s*(\d+)\s*张\/秒/.exec(live)?.[1]);
const p95Val = Number(/P95\s*\n?\s*([\d.]+)\s*ms/.exec(live)?.[1]);
ok('live intake >= 50/sec', intakeVal >= 50, `intake=${intakeVal}`);
ok('live refresh P95 < 90ms', p95Val < 90, `p95=${p95Val}`);
ok('live no ballots dropped', /500\s*\/\s*500/.test(live));
ok('live badge 达标', (await page.locator('#live-badge').innerText()).includes('达标'));

ok('no page errors', errors.filter((e) => !e.startsWith('ASSERT')).length === 0, errors.join(' | '));
console.log(`\n${errors.length ? 'SMOKE FAILURES: ' + errors.join(' ; ') : `ALL ${pass} BROWSER CHECKS PASSED`}`);
await browser.close();
process.exit(errors.length ? 1 : 0);
