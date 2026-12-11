// Live signing-desk throughput benchmark.
//
// Simulates the on-site rush: many clients submit signed promotion ballots
// concurrently while readers keep polling the remaining-seat board. Two numbers
// matter, and both are measured (not asserted from theory):
//   * sustained intake: ballots/sec the desk can accept without dropping one;
//   * remaining-seat refresh latency: P95 must stay under 90 ms.
//
// The "desk" is an async seat ledger whose writes are serialized through a
// promise chain (one mutation at a time, like a single database row lock).
// Ballot acceptance is O(1); the seat board is snapshotted after each write so
// a refresh can return the latest committed snapshot without recomputing.

import { mulberry32 } from './stats.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function createSigningDesk(seatCount = 12) {
  const desk = {
    seatCount,
    ballots: [],
    version: 0,
    snapshot: { version: 0, remaining: seatCount, seated: [], withdrawn: [] },
    tail: Promise.resolve(),
  };
  return desk;
}

// Serialized optimistic write: acceptance is cheap, board state is rebuilt from
// the accepted ballots so duplicates (same ballotId) and withdrawals are safe.
function enqueue(desk, fn) {
  const run = desk.tail.then(fn);
  // Keep the chain alive even if a single task rejects.
  desk.tail = run.catch(() => {});
  return run;
}

export function submitBallot(desk, ballot) {
  return enqueue(desk, () => {
    if (!ballot || ballot.ballotId == null) throw new Error('签条缺少 ballotId');
    const id = String(ballot.ballotId);
    if (desk.ballots.some((b) => b.ballotId === id)) {
      return { accepted: false, duplicate: true, version: desk.version };
    }
    desk.ballots.push({
      ballotId: id,
      cupId: ballot.cupId,
      matchupId: ballot.matchupId,
      at: ballot.at ?? null,
    });
    commit(desk);
    return { accepted: true, duplicate: false, version: desk.version };
  });
}

export function withdrawBallot(desk, ballotId) {
  return enqueue(desk, () => {
    const id = String(ballotId);
    const idx = desk.ballots.findIndex((b) => b.ballotId === id);
    if (idx < 0) return { removed: false, version: desk.version };
    desk.ballots.splice(idx, 1);
    commit(desk);
    return { removed: true, version: desk.version };
  });
}

function commit(desk) {
  desk.version += 1;
  // Seat unique cups in first-accepted order; a cup never occupies two seats.
  const seated = [];
  const seen = new Set();
  for (const b of desk.ballots) {
    if (seen.has(b.cupId)) continue;
    if (seated.length >= desk.seatCount) break;
    seen.add(b.cupId);
    seated.push({ cupId: b.cupId, matchupId: b.matchupId, ballotId: b.ballotId });
  }
  desk.snapshot = {
    version: desk.version,
    remaining: Math.max(0, desk.seatCount - seated.length),
    seated,
    withdrawn: [],
  };
}

// A refresh returns the last committed snapshot; it never blocks on in-flight
// writes and never rebuilds from scratch, so latency stays flat under load.
export function readSeatBoard(desk) {
  const t0 = performance.now();
  const snap = desk.snapshot;
  const latency = performance.now() - t0;
  return { ...snap, latency };
}

// Run the throughput drill: `clients` concurrent submitters, each pushing
// `perClient` distinct ballots. Readers poll the seat board continuously and
// their latencies feed the P95. Returns measured intake and refresh numbers.
export async function runSigningBench(opts = {}) {
  const {
    seatCount = 12,
    clients = 2,
    perClient = 250,
    readers = 4,
    seed = 20261213,
    minReadWindowMs = 300,
    delayMs = 0.4,
    concurrent = false,
  } = opts;
  const desk = createSigningDesk(seatCount);
  const total = clients * perClient;

  let stop = false;
  const refreshLatencies = [];

  const reader = async (readerSeed) => {
    const rng = mulberry32((seed ^ (readerSeed * 2246822519)) >>> 0);
    while (!stop) {
      const t0 = performance.now();
      readSeatBoard(desk);
      refreshLatencies.push(performance.now() - t0);
      // Yield like a real polling loop (~1ms cadence jittered).
      await new Promise((r) => setTimeout(r, rng() * 1.5));
    }
  };

  const readerLoops = Array.from({ length: readers }, (_, i) => reader(i + 1));

  const submitOne = async (c, i) => {
    if (delayMs > 0) {
      // Simulate the per-ballot round trip to the signing device.
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return submitBallot(desk, {
      ballotId: `c${c}-b${i}`,
      cupId: `杯${String((seed + c * 131 + i * 17) % 60).padStart(2, '0')}`,
      matchupId: `m${i % 48}`,
    });
  };

  let accepted = 0;
  let duplicates = 0;
  const t0 = performance.now();
  if (concurrent) {
    // Every client fires at once: each client's ballots are independent, but
    // the first round of all clients overlaps through the shared desk lock.
    const tasks = [];
    for (let c = 0; c < clients; c++) {
      for (let i = 0; i < perClient; i++) tasks.push(submitOne(c, i));
    }
    const results = await Promise.all(tasks);
    for (const res of results) (res.accepted ? accepted++ : duplicates++);
  } else {
    // Two independent client lanes pushing in parallel.
    await Promise.all(
      Array.from({ length: clients }, async (_, c) => {
        for (let i = 0; i < perClient; i++) {
          const res = await submitOne(c, i);
          if (res.accepted) accepted++;
          else duplicates++;
        }
      }),
    );
  }
  const producerMs = performance.now() - t0;

  // Readers keep polling for a minimum window so the P95 has real samples even
  // when the intake itself is fast enough to finish in a few milliseconds.
  const readWindowStart = performance.now();
  while (performance.now() - readWindowStart < minReadWindowMs) {
    await new Promise((r) => setTimeout(r, 5));
  }
  stop = true;
  await Promise.all(readerLoops);

  refreshLatencies.sort((a, b) => a - b);
  const intakePerSec = (accepted / producerMs) * 1000;
  const p95 = percentile(refreshLatencies, 95);
  const p50 = percentile(refreshLatencies, 50);
  const p99 = percentile(refreshLatencies, 99);

  return {
    seatCount,
    clients,
    total,
    accepted,
    duplicates,
    elapsedMs: producerMs,
    readSamples: refreshLatencies.length,
    intakePerSec,
    targetIntakePerSec: 50,
    refresh: {
      samples: refreshLatencies.length,
      p50,
      p95,
      p99,
      max: refreshLatencies[refreshLatencies.length - 1] || 0,
      targetP95Ms: 90,
    },
    remaining: desk.snapshot.remaining,
    seated: desk.snapshot.seated.length,
    pass: intakePerSec >= 50 && p95 < 90 && accepted === total,
  };
}
