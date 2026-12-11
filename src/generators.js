// Fixed, seeded tasting panels: calibration set and the three-cup cycle.
import { mulberry32, bernoulliTrials, analyzeMatchup } from './stats.js';

// ---------- 200 fixed calibration groups with known true preference ----------

export function buildCalibrationPanels(seed = 20261211, count = 200) {
  const rng = mulberry32(seed);
  const panels = [];
  for (let i = 0; i < count; i++) {
    // spread true preference across the full (0,1) range, including hard cases
    const knownP = 0.05 + rng() * 0.9;
    // spread panel sizes so evidence width varies a lot
    const n = [6, 10, 20, 40, 80, 150, 300][Math.floor(rng() * 7)];
    const focalVotes = bernoulliTrials(mulberry32(seed + 1000 + i), n, knownP);
    panels.push({
      id: `CAL-${String(i + 1).padStart(3, '0')}`,
      focalId: `物理杯${(i % 4) + 1}号`,
      otherId: '参照杯',
      knownP,
      focalVotes,
      otherVotes: n - focalVotes,
    });
  }
  return panels;
}

export function calibrationReport(panels, level = 0.95) {
  let covered = 0;
  const rows = panels.map((p) => {
    const r = analyzeMatchup(p);
    const hit = r.lo <= p.knownP && p.knownP <= r.hi;
    if (hit) covered++;
    return { panel: p, result: r, hit };
  });
  return {
    covered,
    total: panels.length,
    rate: covered / panels.length,
    targetLo: 182,
    targetHi: 198,
    pass: covered >= 182 && covered <= 198,
    rows,
  };
}

// ---------- 200 sealed samples with a KNOWN advantage ----------
// Distinct from the calibration panels: every sealed sample carries a known
// true win rate strictly above 50% (a real, signed advantage). The 95%
// interval must contain that true value in 184..196 of the 200 samples.

export function buildSealedSamples(seed = 20261213, count = 200) {
  const rng = mulberry32(seed);
  const samples = [];
  for (let i = 0; i < count; i++) {
    // Known advantage spread across the realistic upper range (0.55..0.95).
    const knownP = 0.55 + rng() * 0.4;
    // Enough judges that intervals are informative but not all identical.
    const n = [20, 30, 40, 60, 80, 120, 160, 240][Math.floor(rng() * 8)];
    const votes = bernoulliTrials(mulberry32((seed ^ Math.imul(i + 1, 2654435761)) >>> 0), n, knownP);
    samples.push({
      id: `SEAL-${String(i + 1).padStart(3, '0')}`,
      focalId: `封样杯${(i % 5) + 1}号`,
      otherId: `封样对照${(i % 5) + 1}号`,
      knownP,
      focalVotes: votes,
      otherVotes: n - votes,
    });
  }
  return samples;
}

export function sealedSampleReport(samples, level = 0.95) {
  let covered = 0;
  const rows = samples.map((s) => {
    const r = analyzeMatchup(s);
    const coveredHere = r.lo <= s.knownP && s.knownP <= r.hi;
    if (coveredHere) covered++;
    return { sample: s, result: r, covered: coveredHere, knownAdvantage: s.knownP > 0.5 };
  });
  return {
    covered,
    total: samples.length,
    rate: covered / samples.length,
    targetLo: 184,
    targetHi: 196,
    pass: covered >= 184 && covered <= 196,
    allHaveAdvantage: rows.every((x) => x.knownAdvantage),
    rows,
  };
}

// ---------- ranking demo, including zero-vote empty groups ----------

export function buildRankingDemo() {
  const rng = mulberry32(88021);
  const mk = (id, n, lean) => {
    const focalVotes = n === 0 ? 0 : bernoulliTrials(rng, n, lean);
    return {
      id,
      focalId: `${id}-焦点杯`,
      otherId: `${id}-对照杯`,
      focalVotes,
      otherVotes: n - focalVotes,
    };
  };
  return [
    mk('G1', 300, 0.97),   // near-sweep, huge panel -> narrow interval
    mk('G2', 150, 0.62),
    mk('G3', 40, 0.72),
    { id: 'G4', focalId: 'G4-焦点杯', otherId: 'G4-对照杯', focalVotes: 3, otherVotes: 0 }, // 3/3 sweep, thin
    mk('G5', 20, 0.55),
    mk('G6', 10, 0.3),
    { id: 'G7', focalId: 'G7-焦点杯', otherId: 'G7-对照杯', focalVotes: 0, otherVotes: 0 }, // empty
    { id: 'G8', focalId: 'G8-焦点杯', otherId: 'G8-对照杯', focalVotes: 0, otherVotes: 0 }, // empty
  ];
}

// ---------- cup-swap demo: votes are bound to physical cup entities ----------

export function buildSwapDemo() {
  const n = 60;
  const focalVotes = bernoulliTrials(mulberry32(9091), n, 0.72);
  return {
    id: 'SWAP-1',
    focalEntity: '物理杯X',
    otherEntity: '物理杯Y',
    focalVotes,
    otherVotes: n - focalVotes,
  };
}

// ---------- three-cup cyclic scenario ----------
// A beats B (p=.70), B beats C (p=.65), C beats A (p=.60): no Condorcet winner.
// One matchup opens with a single independent judge; the other two are well
// replicated. Each matchup carries its own fixed RNG stream so refill votes
// are independent additions rather than re-rolls.

const CYCLE_DEFS = [
  {
    id: 'PAIR-AB',
    focalId: '物理杯A',
    otherId: '物理杯B',
    knownP: 0.7,
    initial: 60,
    seed: 71001,
  },
  {
    id: 'PAIR-BC',
    focalId: '物理杯B',
    otherId: '物理杯C',
    knownP: 0.65,
    initial: 60,
    seed: 71002,
  },
  {
    id: 'PAIR-CA',
    focalId: '物理杯C',
    otherId: '物理杯A',
    knownP: 0.6,
    initial: 1, // one independent judge only
    seed: 71003,
  },
];

function rollVotes(def, n) {
  const focalVotes = bernoulliTrials(mulberry32(def.seed + def._drawn), n, def.knownP);
  def._drawn += n;
  return { focalVotes, otherVotes: n - focalVotes };
}

export function buildCycleScenario() {
  const defs = CYCLE_DEFS.map((d) => ({ ...d, _drawn: 0 }));
  const matchups = defs.map((def) => {
    const v = rollVotes(def, def.initial);
    return {
      id: def.id,
      focalId: def.focalId,
      otherId: def.otherId,
      knownP: def.knownP,
      ...v,
    };
  });
  return { defs, matchups };
}

// Add `extra` independent judges to one matchup (identified by id).
export function refillMatchup(scenario, matchupId, extra) {
  const def = scenario.defs.find((d) => d.id === matchupId);
  const m = scenario.matchups.find((x) => x.id === matchupId);
  const v = rollVotes(def, extra);
  m.focalVotes += v.focalVotes;
  m.otherVotes += v.otherVotes;
  return m;
}

// Detect a win cycle and decide whether overall promotion may be issued.
export function cycleVerdict(analyzed) {
  const win = {};
  for (const r of analyzed) {
    if (r.conclusion === 'focal') win[r.focalId] = r.otherId;
    else if (r.conclusion === 'other') win[r.otherId] = r.focalId;
  }
  const ids = new Set(analyzed.flatMap((r) => [r.focalId, r.otherId]));
  let hasCycle = false;
  for (const start of ids) {
    let cur = start;
    const seen = new Set();
    while (win[cur] && !seen.has(cur)) {
      seen.add(cur);
      cur = win[cur];
    }
    if (cur === start && seen.size === ids.size) hasCycle = true;
  }
  const undecided = analyzed.filter((r) => r.conclusion === 'undecided');
  const tickets = analyzed
    .filter((r) => r.conclusion !== 'undecided')
    .map((r) => ({
      matchupId: r.id,
      winnerId: r.conclusion === 'focal' ? r.focalId : r.otherId,
      loserId: r.conclusion === 'focal' ? r.otherId : r.focalId,
      knownP: r.knownP,
      knownWinner: r.knownP > 0.5 ? r.focalId : r.otherId,
      agreesWithKnown:
        (r.knownP > 0.5 ? r.focalId : r.otherId) ===
        (r.conclusion === 'focal' ? r.focalId : r.otherId),
    }));
  return {
    hasCycle,
    holdOverall: hasCycle || undecided.length > 0,
    undecidedIds: undecided.map((r) => r.id),
    tickets,
  };
}
