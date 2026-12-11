// Final-review seating board.
//
// Seats are handed out by the *credible range of advantage*, not by raw vote
// count: a matchup only promotes a bean once the whole 95% interval sits on one
// side of 50%. Candidates are ordered by the conservative bound (lower bound of
// the winner's win rate), then by interval narrowness, then by sample volume.
//
// Two hard rules:
//   * an interval that straddles 50% is not seated; it is sent back for retaste;
//   * one physical cup can never occupy two seats, even if it wins two matchups.

import { mulberry32, bernoulliTrials } from './stats.js';
import {
  createLedger,
  buildIndex,
  matchupFromIndex,
  recordSession,
  recordSessions,
  removeSession,
  sessionCount,
} from './ledger.js';

export const STRADDLE_REASON = '区间跨过50%，优势尚不可信';

function strengthOf(r) {
  // Conservative lower bound of the *winning* cup's win rate.
  if (r.lo > 0.5) return { cupId: r.focalId, opponentId: r.otherId, strength: r.lo };
  if (r.hi < 0.5) return { cupId: r.otherId, opponentId: r.focalId, strength: 1 - r.hi };
  return null;
}

// Assign seats from an explicit pool of matchups and a tasting ledger.
// Pure: same pool + same ledger => same seating, regardless of archival order.
export function assignSeats(pool, ledger, seatCount) {
  const index = buildIndex(ledger);
  const analysed = pool.map((p) => {
    const r = matchupFromIndex(index, p.focalId, p.otherId);
    // Keep the scenario's matchup id (so the board maps back to the signed
    // slip); carry the canonical cup pair separately.
    return { ...r, ...p, id: p.id ?? r.id, pairId: r.id, knownP: p.knownP };
  });

  const candidates = [];
  const retaste = [];
  const empty = [];
  for (const r of analysed) {
    if (r.empty || r.total === 0) {
      empty.push(r);
      continue;
    }
    const win = strengthOf(r);
    if (!win) {
      retaste.push({ ...r, reason: STRADDLE_REASON });
      continue;
    }
    candidates.push({
      matchupId: r.id,
      cupId: win.cupId,
      opponentId: win.opponentId,
      strength: win.strength,
      lo: r.lo,
      hi: r.hi,
      width: r.width,
      total: r.total,
      sessions: r.sessions,
      conclusion: r.conclusion,
      knownP: r.knownP,
    });
  }

  candidates.sort((x, y) => {
    if (y.strength !== x.strength) return y.strength - x.strength;
    if (x.width !== y.width) return x.width - y.width;
    if (y.total !== x.total) return y.total - x.total;
    return x.matchupId < y.matchupId ? -1 : x.matchupId > y.matchupId ? 1 : 0;
  });

  const seats = [];
  const waitlist = [];
  const withheld = [];
  const seatByCup = new Map();
  for (const c of candidates) {
    if (seatByCup.has(c.cupId)) {
      withhold(withheld, c, seatByCup.get(c.cupId));
      continue;
    }
    if (seats.length < seatCount) {
      const seat = { seat: seats.length + 1, ...c };
      seats.push(seat);
      seatByCup.set(c.cupId, seat);
    } else {
      waitlist.push(c);
    }
  }

  return {
    seats,
    waitlist,
    withheld,
    retaste,
    empty,
    seatCount,
    remainingSeats: Math.max(0, seatCount - seats.length),
    seatedCups: seats.map((s) => s.cupId),
    waitlistCups: waitlist.map((s) => s.cupId),
    retasteMatchups: retaste.map((r) => r.id),
    analysed,
    sessionCount: sessionCount(ledger),
  };
}

function withhold(withheld, c, kept) {
  withheld.push({
    matchupId: c.matchupId,
    cupId: c.cupId,
    strength: c.strength,
    keptSeat: kept.seat,
    keptByMatchupId: kept.matchupId,
    reason: `同一实杯已占第 ${kept.seat} 席（来自 ${kept.matchupId}），不得重复占席`,
  });
}

// Canonical, order-independent representation of the final seating.
export function signRoster(board) {
  return board.seats.map((s) => ({
    seat: s.seat,
    cupId: s.cupId,
    matchupId: s.matchupId,
    strength: Number(s.strength.toFixed(12)),
    total: s.total,
  }));
}

export function rostersEqual(a, b) {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    return y && x.seat === y.seat && x.cupId === y.cupId &&
      x.matchupId === y.matchupId && x.strength === y.strength && x.total === y.total;
  });
}

// Chief judge action: send a thin matchup back for a group of independent
// re-tastings. Each batch is a NEW session id, so it genuinely pools votes.
// Re-running the same retaste round is idempotent via the session ledger.
export function scheduleRetaste(ledger, matchup, opts = {}) {
  const {
    batches = 2,
    judgesPerBatch = 80,
    seed = 20261213,
    group = 'retaste',
    knownP,
    round: explicitRound,
  } = opts;
  const [lowId, highId] = matchup.focalId <= matchup.otherId
    ? [matchup.focalId, matchup.otherId]
    : [matchup.otherId, matchup.focalId];

  let maxRound = 0;
  for (const s of ledger.sessions.values()) {
    if (s.lowId === lowId && s.highId === highId && typeof s.round === 'number') {
      maxRound = Math.max(maxRound, s.round);
    }
  }
  const round = explicitRound ?? maxRound + 1;
  const p = knownP ?? matchup.knownP ?? 0.62;
  const added = [];
  let duplicate = 0;
  for (let b = 0; b < batches; b++) {
    const rng = mulberry32((seed + round * 1009 + b * 97) >>> 0);
    const votes = bernoulliTrials(rng, judgesPerBatch, p);
    const sessionId = `${matchup.id}-R${round}-${b + 1}`;
    const res = recordSession(ledger, {
      sessionId,
      focalId: matchup.focalId,
      otherId: matchup.otherId,
      focalVotes: votes,
      otherVotes: judgesPerBatch - votes,
      group,
      round,
    });
    if (res.duplicate) duplicate++;
    else added.push(sessionId);
  }
  return { added, duplicate, round, judgesPerBatch };
}

// ---------- reproducible 48-for-12 seating drill ----------

const CUP_COUNT = 30;

function cupPool() {
  return Array.from({ length: CUP_COUNT }, (_, i) => `杯${String(i + 1).padStart(2, '0')}`);
}

// Build a deterministic set of matchups and their initial independent sessions.
export function buildSeatingScenario(seed = 20261213, combos = 48) {
  const rng = mulberry32(seed);
  const cups = cupPool();
  const pool = [];
  const sessions = [];
  const usedPairs = new Set();

  const addMatchup = (focalId, otherId, knownP, batches, per, tag) => {
    const key = focalId <= otherId ? `${focalId}|${otherId}` : `${otherId}|${focalId}`;
    if (usedPairs.has(key)) return false;
    usedPairs.add(key);
    const id = `SEAT-${String(pool.length + 1).padStart(2, '0')}`;
    pool.push({ id, focalId, otherId, knownP });
    for (let k = 0; k < batches; k++) {
      const brng = mulberry32((seed ^ ((pool.length * 131 + k * 7) * 2654435761)) >>> 0);
      const votes = bernoulliTrials(brng, per, knownP);
      sessions.push({
        sessionId: `${id}-S${k + 1}`,
        focalId,
        otherId,
        focalVotes: votes,
        otherVotes: per - votes,
        group: k + 1,
        round: k + 1,
        tag,
      });
    }
    return true;
  };

  // Two deliberate "hub" cups each win two matchups, so the one-cup-one-seat
  // rule is exercised in every drill run.
  addMatchup(cups[0], cups[10], 0.9, 2, 120, 'hub');
  addMatchup(cups[0], cups[11], 0.88, 2, 120, 'hub');
  addMatchup(cups[1], cups[12], 0.89, 2, 120, 'hub');
  addMatchup(cups[1], cups[13], 0.87, 2, 120, 'hub');

  // One deliberately thin-but-promising matchup: a real ~70% advantage but only
  // 24 judges, so it opens as a straddle. The chief judge's group retaste
  // (2×80 independent judges) resolves it into a seat, which is the point of
  // the retaste drill. Seeded to land on 14/24 initially.
  {
    const id = 'SEAT-05';
    pool.push({ id, focalId: cups[4], otherId: cups[14], knownP: 0.7, tag: 'thin' });
    usedPairs.add(cups[4] <= cups[14] ? `${cups[4]}|${cups[14]}` : `${cups[14]}|${cups[4]}`);
    const votes = bernoulliTrials(mulberry32(4), 24, 0.7);
    sessions.push({
      sessionId: `${id}-S1`,
      focalId: cups[4],
      otherId: cups[14],
      focalVotes: votes,
      otherVotes: 24 - votes,
      group: 1,
      round: 1,
      tag: 'thin',
    });
  }

  while (pool.length < combos) {
    const i = Math.floor(rng() * cups.length);
    const j = Math.floor(rng() * cups.length);
    if (i === j) continue;
    const a = cups[Math.min(i, j)];
    const b = cups[Math.max(i, j)];
    const mode = rng();
    let knownP;
    if (mode < 0.52) knownP = 0.58 + rng() * 0.30;       // clear advantage
    else if (mode < 0.78) knownP = 0.45 + rng() * 0.10;   // near even -> straddle
    else knownP = 0.30 + rng() * 0.15;                    // focal loses
    const batches = 1 + Math.floor(rng() * 3);
    const per = [40, 60, 80, 120][Math.floor(rng() * 4)];
    addMatchup(a, b, knownP, batches, per, 'random');
  }

  return { seed, pool, sessions, cups };
}

// Run the full drill: initial tasting -> mid-event withdrawals -> retaste ->
// final seating, then reproduce the seating from a *re-archived* copy of the
// final ledger (shuffled order, every session archived twice). The reproduced
// roster must equal the one signed at the table.
export function runSeatingDrill(opts = {}) {
  const {
    seed = 20261213,
    combos = 48,
    seatCount = 12,
    withdrawalCount = 7,
    scenario: providedScenario,
  } = opts;

  const scenario = providedScenario || buildSeatingScenario(seed, combos);
  const { pool, sessions } = scenario;
  const ledger = createLedger();
  recordSessions(ledger, sessions);

  const trace = [];
  const boardBefore = assignSeats(pool, ledger, seatCount);
  trace.push({
    step: 'initial',
    sessions: sessionCount(ledger),
    seated: boardBefore.seats.length,
    retaste: boardBefore.retaste.length,
  });

  // Mid-event withdrawal: pull whole sessions at deterministic ids.
  const order = [...ledger.sessions.keys()];
  const wrng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const withdrawn = [];
  while (withdrawn.length < withdrawalCount && order.length > 0) {
    const idx = Math.floor(wrng() * order.length);
    const sid = order.splice(idx, 1)[0];
    if (removeSession(ledger, sid)) withdrawn.push(sid);
  }
  const boardAfterWithdrawal = assignSeats(pool, ledger, seatCount);
  trace.push({
    step: 'withdraw',
    withdrawn: withdrawn.length,
    seated: boardAfterWithdrawal.seats.length,
    retaste: boardAfterWithdrawal.retaste.length,
  });

  // Chief judge sends a still-straddling matchup back for a group retaste. A
  // thin-but-promising matchup (tagged 'thin') is preferred so the drill shows
  // one group of extra judges settling it; otherwise the closest-to-decided
  // straddle is chosen.
  let retasted = null;
  const retasteTargets = boardAfterWithdrawal.retaste
    .filter((r) => r.total > 0)
    .sort((a, b) => {
      const ta = a.tag === 'thin' ? 0 : 1;
      const tb = b.tag === 'thin' ? 0 : 1;
      if (ta !== tb) return ta - tb;
      if (a.hi !== b.hi) return a.hi - b.hi;
      return a.id < b.id ? -1 : 1;
    });
  if (retasteTargets.length > 0) {
    const target = retasteTargets[0];
    const res = scheduleRetaste(ledger, target, {
      batches: 2,
      judgesPerBatch: 80,
      seed,
      knownP: target.knownP,
    });
    retasted = { matchupId: target.id, ...res };
    trace.push({
      step: 'retaste',
      matchupId: target.id,
      added: res.added.length,
      judges: res.added.length * res.judgesPerBatch,
    });
  }

  const finalBoard = assignSeats(pool, ledger, seatCount);
  const signedRoster = signRoster(finalBoard);

  // Reproduce from the same final tasting data, re-archived from scratch in a
  // shuffled order and with every session duplicated. Any order- or
  // duplicate-sensitivity would show up as a roster mismatch.
  const archived = [...ledger.sessions.values()].map((s) => ({ ...s }));
  const shuffled = seededShuffle(archived, (seed ^ 0x85ebca6b) >>> 0);
  const replica = createLedger();
  recordSessions(replica, shuffled);
  recordSessions(replica, shuffled); // duplicate archive: no-op
  recordSessions(replica, shuffled);
  const replicaBoard = assignSeats(pool, replica, seatCount);
  const replicaRoster = signRoster(replicaBoard);

  return {
    seed,
    combos,
    seatCount,
    ledger,
    pool,
    board: finalBoard,
    signedRoster,
    replicaRoster,
    match: rostersEqual(signedRoster, replicaRoster),
    trace,
    retasted,
    withdrawn,
    sessionsAfter: sessionCount(ledger),
  };
}

function seededShuffle(arr, seed) {
  const rng = mulberry32(seed);
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
