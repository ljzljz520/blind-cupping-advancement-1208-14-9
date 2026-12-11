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
} from '../src/generators.js';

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

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
