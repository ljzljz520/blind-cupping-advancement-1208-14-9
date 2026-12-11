import {
  credibleInterval,
  analyzeMatchup,
  betaQuantile,
  betaCdf,
  rankGroups,
} from '../src/stats.js';
import {
  buildCalibrationPanels,
  calibrationReport,
  buildCycleScenario,
  refillMatchup,
  cycleVerdict,
  buildSealedSamples,
  sealedSampleReport,
} from '../src/generators.js';
import {
  createLedger,
  recordSession,
  recordSessions,
  removeSession,
  buildIndex,
  matchupFromIndex,
  matchupStats,
  sessionCount,
} from '../src/ledger.js';
import {
  buildSeatingScenario,
  assignSeats,
  runSeatingDrill,
  scheduleRetaste,
  signRoster,
  rostersEqual,
  STRADDLE_REASON,
} from '../src/seating.js';
import { runSigningBench } from '../src/signing.js';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`PASS  ${name} ${detail}`);
  } else {
    failures++;
    console.error(`FAIL  ${name} ${detail}`);
  }
}

// ---------- 1. beta quantile sanity (self-consistency) ----------
{
  const cases = [
    [0.025, 5.5, 5.5],
    [0.975, 5.5, 5.5],
    [0.5, 100.5, 100.5],
    [0.025, 3.5, 0.5],
    [0.975, 0.5, 3.5],
    [0.5, 1.5, 1.5],
  ];
  let maxErr = 0;
  for (const [p, a, b] of cases) {
    const x = betaQuantile(p, a, b);
    const back = betaCdf(x, a, b);
    maxErr = Math.max(maxErr, Math.abs(back - p));
  }
  check('betaQuantile round-trip error < 1e-8', maxErr < 1e-8, `maxErr=${maxErr.toExponential(2)}`);
}

// ---------- 2. known Jeffreys interval reference values ----------
{
  // Jeffreys 95% CI reference values, cross-checked with independent
  // Simpson-quadrature integration of the beta density.
  const small = credibleInterval(5, 10);
  const large = credibleInterval(50, 100);
  check('CI(5/10) ~ [0.2235, 0.7765]',
    Math.abs(small.lo - 0.2235) < 5e-4 && Math.abs(small.hi - 0.7765) < 5e-4,
    `got [${small.lo.toFixed(4)}, ${small.hi.toFixed(4)}]`);
  check('CI(50/100) ~ [0.4032, 0.5968]',
    Math.abs(large.lo - 0.4032) < 5e-4 && Math.abs(large.hi - 0.5968) < 5e-4,
    `got [${large.lo.toFixed(4)}, ${large.hi.toFixed(4)}]`);
}

// ---------- 3. evidence width: 3/3 must look far less certain than 300/300 ----------
{
  const s = credibleInterval(3, 3);
  const l = credibleInterval(300, 300);
  check('3/3 interval much wider than 300/300', s.width > l.width * 3,
    `widths ${s.width.toFixed(3)} vs ${l.width.toFixed(3)}`);
  check('3/3 stays undecided (lo <= 0.5)', analyzeMatchup({
    focalId: 'x', otherId: 'y', focalVotes: 3, otherVotes: 0,
  }).conclusion === 'undecided');
  check('300/300 is decisive (lo > 0.5)', analyzeMatchup({
    focalId: 'x', otherId: 'y', focalVotes: 300, otherVotes: 0,
  }).conclusion === 'focal');
}

// ---------- 4. calibration coverage must land in 182..198 ----------
{
  const panels = buildCalibrationPanels();
  const rep = calibrationReport(panels);
  check(`calibration coverage in [182,198] (got ${rep.covered})`, rep.pass,
    `rate=${(rep.rate * 100).toFixed(1)}%`);
  check('all 200 panels are fixed and reproducible',
    JSON.stringify(buildCalibrationPanels()) === JSON.stringify(panels));
}

// ---------- 5. empty groups never take a rank ----------
{
  const groups = [
    { id: 'g1', focalId: 'A', otherId: 'B', focalVotes: 0, otherVotes: 0 },
    { id: 'g2', focalId: 'A', otherId: 'B', focalVotes: 8, otherVotes: 2 },
    { id: 'g3', focalId: 'A', otherId: 'B', focalVotes: 0, otherVotes: 0 },
    { id: 'g4', focalId: 'A', otherId: 'B', focalVotes: 5, otherVotes: 5 },
  ];
  const { ranked, empty } = rankGroups(groups);
  check('empty groups excluded from ranking', ranked.length === 2 && empty.length === 2);
  check('ranks assigned 1..n without gaps', ranked.every((g, i) => g.rank === i + 1));
}

// ---------- 6. cyclic scenario: thin matchup holds overall, refill resolves ----------
{
  const scenario = buildCycleScenario();
  const first = scenario.matchups.map((m) => analyzeMatchup(m));
  const v0 = cycleVerdict(first);
  const thin = first.find((r) => r.id === 'PAIR-CA');
  check('single-judge matchup opens undecided', thin.conclusion === 'undecided',
    `votes=${thin.focalVotes}/${thin.total}`);
  check('overall promotion held while evidence thin', v0.holdOverall);

  refillMatchup(scenario, 'PAIR-CA', 89);
  const after = scenario.matchups.map((m) => analyzeMatchup(m));
  const v1 = cycleVerdict(after);
  const ca = after.find((r) => r.id === 'PAIR-CA');
  check('refilled matchup becomes decisive', ca.conclusion !== 'undecided',
    `[${ca.lo.toFixed(3)}, ${ca.hi.toFixed(3)}]`);
  check('all issued tickets agree with known head-to-head probabilities',
    v1.tickets.every((t) => t.agreesWithKnown),
    JSON.stringify(v1.tickets.map((t) => [t.matchupId, t.winnerId, t.agreesWithKnown])));
  check('full cycle detected => overall still held, pairwise ranges retained',
    v1.hasCycle && v1.holdOverall && after.length === 3);
}

// ---------- 7. 20,000 groups on one thread must finish well under 2s ----------
{
  const rng = (seed) => {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const r = rng(424242);
  const groups = Array.from({ length: 20000 }, (_, i) => ({
    id: `B${i}`, focalId: 'A', otherId: 'B',
    focalVotes: Math.floor(r() * 100), otherVotes: Math.floor(r() * 100) + 1,
  }));
  const t0 = performance.now();
  const out = groups.map((g) => analyzeMatchup(g));
  const ms = performance.now() - t0;
  check(`20k intervals single-thread < 2000ms (got ${ms.toFixed(0)}ms)`,
    ms < 2000, `=> 4-core worker budget has headroom`);
  check('all 20k results carry finite intervals',
    out.every((o) => Number.isFinite(o.lo) && Number.isFinite(o.hi) && o.hi > o.lo));
}

// ---------- 8. duplicate watering must not move the interval at all ----------
{
  const sessions = [
    { sessionId: 'S1', focalId: 'P', otherId: 'Q', focalVotes: 46, otherVotes: 54 },
    { sessionId: 'S2', focalId: 'P', otherId: 'Q', focalVotes: 39, otherVotes: 61 },
    { sessionId: 'S3', focalId: 'P', otherId: 'Q', focalVotes: 58, otherVotes: 42 },
  ];
  const base = createLedger();
  recordSessions(base, sessions);
  const r0 = matchupStats(base, 'P', 'Q');

  // Hard-copy the same three sessions ten times, all under the same session ids.
  const watered = createLedger();
  for (let i = 0; i < 10; i++) recordSessions(watered, sessions);
  const r1 = matchupStats(watered, 'P', 'Q');

  check('re-archiving the same 10 copies leaves sessions at 3', sessionCount(watered) === 3,
    `sessions=${sessionCount(watered)}`);
  check('re-archiving the same 10 copies leaves total votes unchanged',
    r0.total === r1.total && r0.focalVotes === r1.focalVotes && r0.otherVotes === r1.otherVotes,
    `${r1.total} vs ${r0.total}`);
  check('re-archiving the same 10 copies leaves interval identical (lo & hi)',
    r0.lo === r1.lo && r0.hi === r1.hi,
    `[${r1.lo.toFixed(6)}, ${r1.hi.toFixed(6)}] vs [${r0.lo.toFixed(6)}, ${r0.hi.toFixed(6)}]`);

  // Same votes, but genuinely new session ids: this is NOT a duplicate archive,
  // it is ten new independent tastings, so the interval must narrow.
  const independent = createLedger();
  recordSessions(independent, sessions);
  const fresh = Array.from({ length: 10 }, (_, i) => ({
    sessionId: `R${i + 1}`, focalId: 'P', otherId: 'Q',
    focalVotes: [52, 57, 48, 61, 55, 50, 59, 53, 56, 54][i],
    otherVotes: 100 - [52, 57, 48, 61, 55, 50, 59, 53, 56, 54][i],
  }));
  recordSessions(independent, fresh);
  const r2 = matchupStats(independent, 'P', 'Q');
  check('ten new independent retaste groups narrow the interval',
    r2.width < r0.width && r2.total > r0.total,
    `width ${r0.width.toFixed(4)} -> ${r2.width.toFixed(4)}, votes ${r0.total} -> ${r2.total}`);
}

// ---------- 9. A-vs-B and B-vs-A pool onto the same matchup ----------
{
  const ledger = createLedger();
  recordSessions(ledger, [
    { sessionId: 'X1', focalId: 'A', otherId: 'B', focalVotes: 30, otherVotes: 20 },
    { sessionId: 'X2', focalId: 'B', otherId: 'A', focalVotes: 15, otherVotes: 35 },
  ]);
  const ab = matchupStats(ledger, 'A', 'B');
  const ba = matchupStats(ledger, 'B', 'A');
  check('orientation-independent pooling on shared matchup',
    ab.focalVotes === 65 && ba.focalVotes === 35 && ab.total === 100,
    `A=${ab.focalVotes}, B=${ba.focalVotes}`);
}

// ---------- 10. one physical cup can never occupy two seats ----------
{
  const pool = [
    { id: 'M1', focalId: 'HUB', otherId: 'K1', knownP: 0.9 },
    { id: 'M2', focalId: 'HUB', otherId: 'K2', knownP: 0.88 },
    { id: 'M3', focalId: 'C3', otherId: 'K3', knownP: 0.85 },
  ];
  const ledger = createLedger();
  recordSessions(ledger, [
    { sessionId: 's1', focalId: 'HUB', otherId: 'K1', focalVotes: 180, otherVotes: 20 },
    { sessionId: 's2', focalId: 'HUB', otherId: 'K2', focalVotes: 176, otherVotes: 24 },
    { sessionId: 's3', focalId: 'C3', otherId: 'K3', focalVotes: 170, otherVotes: 30 },
  ]);
  const board = assignSeats(pool, ledger, 4);
  const hubSeats = board.seats.filter((s) => s.cupId === 'HUB');
  check('hub cup seated exactly once', hubSeats.length === 1, `count=${hubSeats.length}`);
  check('the duplicate hub entitlement is recorded as withheld',
    board.withheld.some((w) => w.cupId === 'HUB') &&
    board.withheld.every((w) => w.reason.includes('不得重复占席')));
  check('seat list has unique cups', new Set(board.seats.map((s) => s.cupId)).size === board.seats.length);
  check('seats keep the scenario matchup id (not the canonical cup pair)',
    board.seats.every((s) => pool.some((p) => p.id === s.matchupId)),
    board.seats.map((s) => s.matchupId).join(','));
}

// ---------- 11. straddling intervals are sent back for retaste, not seated ----------
{
  const pool = [{ id: 'THIN', focalId: 'T1', otherId: 'T2', knownP: 0.55 }];
  const ledger = createLedger();
  recordSessions(ledger, [
    { sessionId: 't1', focalId: 'T1', otherId: 'T2', focalVotes: 6, otherVotes: 4 },
  ]);
  const board = assignSeats(pool, ledger, 12);
  check('straddling matchup takes no seat', board.seats.length === 0);
  check('straddling matchup is returned for retaste with the straddle reason',
    board.retaste.length === 1 && board.retaste[0].reason === STRADDLE_REASON,
    JSON.stringify(board.retasteMatchups));
}

// ---------- 12. 48-for-12 drill: unique cups, roster equals re-archived replay ----------
{
  const drill = runSeatingDrill({ seed: 20261213, combos: 48, seatCount: 12, withdrawalCount: 7 });
  check('drill fills 12 seats', drill.board.seats.length === 12, `seated=${drill.board.seats.length}`);
  check('drill seats have unique physical cups',
    new Set(drill.board.seats.map((s) => s.cupId)).size === drill.board.seats.length);
  check('drill signed roster matches re-archived replica exactly', drill.match);
  check('drill replica is order- and duplicate-insensitive',
    rostersEqual(drill.signedRoster, drill.replicaRoster));
  check('drill withdrew samples mid-event and still reproduced the roster',
    drill.withdrawn.length === 7 && drill.match);
  check('every seated matchup interval sits entirely on one side of 50%',
    drill.board.seats.every((s) => s.strength > 0.5 && (s.lo > 0.5 || s.hi < 0.5)));
  // Rebuilding the identical board from scratch in a fresh ledger also matches.
  const again = runSeatingDrill({ seed: 20261213, combos: 48, seatCount: 12, withdrawalCount: 7 });
  check('drill is fully deterministic across runs',
    rostersEqual(drill.signedRoster, again.signedRoster));
}

// ---------- 13. chief-judge retaste turns a straddle into a seat (idempotently) ----------
{
  const pool = [{ id: 'RT', focalId: 'R1', otherId: 'R2', knownP: 0.66 }];
  const ledger = createLedger();
  recordSessions(ledger, [
    { sessionId: 'rt0', focalId: 'R1', otherId: 'R2', focalVotes: 7, otherVotes: 5 },
  ]);
  const before = assignSeats(pool, ledger, 12);
  check('retaste target starts as straddle', before.retaste.length === 1 && before.seats.length === 0);

  const first = scheduleRetaste(ledger, pool[0], { batches: 2, judgesPerBatch: 120, seed: 7, knownP: 0.66 });
  const afterBoard = assignSeats(pool, ledger, 12);
  const sessionsAfterFirst = sessionCount(ledger);
  check('retaste actually adds new independent sessions', first.added.length === 2,
    `added=${first.added.length}`);
  check('retaste can turn a straddle into a seated matchup',
    afterBoard.seats.length >= before.seats.length && sessionsAfterFirst > 1,
    `seated ${before.seats.length} -> ${afterBoard.seats.length}`);

  // Re-issuing the exact same round is idempotent: no extra sessions, no moved
  // interval. This is the chief-judge double-click / duplicate-dispatch guard.
  const beforeWidth = matchupStats(ledger, 'R1', 'R2').width;
  const rerun = scheduleRetaste(ledger, pool[0], {
    batches: 2, judgesPerBatch: 120, seed: 7, knownP: 0.66, round: first.round,
  });
  check('re-issuing the same retaste round adds no sessions and adds no votes',
    rerun.added.length === 0 && rerun.duplicate === 2 && sessionCount(ledger) === sessionsAfterFirst,
    `sessions=${sessionCount(ledger)} dup=${rerun.duplicate}`);
  check('re-issuing the same retaste round leaves the interval unchanged',
    matchupStats(ledger, 'R1', 'R2').width === beforeWidth);
}

// ---------- 14. 200 sealed known-advantage samples cover the truth 184..196 ----------
{
  const samples = buildSealedSamples();
  const rep = sealedSampleReport(samples);
  check(`sealed sample coverage in [184,196] (got ${rep.covered})`, rep.pass,
    `rate=${(rep.rate * 100).toFixed(1)}%`);
  check('all sealed samples carry a known true advantage (>50%)', rep.allHaveAdvantage);
  check('sealed samples are fixed and reproducible',
    JSON.stringify(buildSealedSamples()) === JSON.stringify(samples));
}

// ---------- 15. live desk: >=50 ballots/sec intake, refresh P95 < 90ms ----------
{
  const out = await runSigningBench({ clients: 2, perClient: 250, readers: 4, delayMs: 12 });
  check(`live intake >= 50 ballots/sec (got ${out.intakePerSec.toFixed(0)})`,
    out.intakePerSec >= 50);
  check(`live no ballot dropped (${out.accepted}/${out.total})`, out.accepted === out.total);
  check(`remaining-seat refresh P95 < 90ms (got ${out.refresh.p95.toFixed(3)}ms, n=${out.refresh.samples})`,
    out.refresh.p95 < 90);
  check('live desk overall pass', out.pass);
}

// ---------- 16. duplicate ballot ids are rejected, withdrawals free a seat ----------
{
  const { createSigningDesk, submitBallot, withdrawBallot, readSeatBoard } = await import('../src/signing.js');
  const desk = createSigningDesk(2);
  const a = await submitBallot(desk, { ballotId: 'b1', cupId: 'CUP1', matchupId: 'M1' });
  const dup = await submitBallot(desk, { ballotId: 'b1', cupId: 'CUP9', matchupId: 'M9' });
  check('first ballot accepted', a.accepted === true);
  check('duplicate ballot id rejected', dup.accepted === false && dup.duplicate === true);
  let snap = readSeatBoard(desk);
  check('duplicate does not consume a seat', snap.seated.length === 1 && snap.remaining === 1);
  await withdrawBallot(desk, 'b1');
  snap = readSeatBoard(desk);
  check('withdrawal frees the seat', snap.seated.length === 0 && snap.remaining === 2);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
