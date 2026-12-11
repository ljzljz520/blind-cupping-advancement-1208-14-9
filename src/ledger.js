// Tasting-session ledger.
//
// Every independent tasting session (评次) is archived once and keyed by its
// sessionId. Re-archiving the same session is idempotent: it never adds votes,
// never inflates the sample size and therefore never moves the interval.
// Only genuinely new session ids (a new group of judges) pool into the matchup.
//
// Sessions are stored in a canonical orientation (low id first) so that
// A-vs-B and B-vs-A land on the same matchup and can be pooled safely.

import { analyzeMatchup } from './stats.js';

const SEP = '\u0000';
const pairKey = (lowId, highId) => `${lowId}${SEP}${highId}`;
const canon = (a, b) => (a <= b ? [a, b] : [b, a]);

export function createLedger() {
  return { sessions: new Map() };
}

export function recordSession(ledger, session) {
  if (!session || session.sessionId == null) {
    throw new Error('评次缺少 sessionId');
  }
  const sessionId = String(session.sessionId);
  const existing = ledger.sessions.get(sessionId);
  if (existing) {
    // Same session archived again: a no-op, first write wins. This is the
    // hard guard against re-uploading one session to water down the interval.
    return { session: existing, duplicate: true };
  }

  // Already-canonical records (lowId/highId/aVotes/bVotes) are accepted as-is
  // so a stored ledger can be re-archived verbatim, with no re-orientation.
  if (session.lowId != null && session.highId != null && session.focalId == null) {
    const rec = normalizeCanonical(session);
    ledger.sessions.set(sessionId, rec);
    return { session: rec, duplicate: false };
  }

  const { focalId, otherId } = session;
  if (!focalId || !otherId) throw new Error('评次缺少对局双方');
  if (focalId === otherId) throw new Error('焦点杯与对照杯不能是同一实体');

  const focalVotes = Number(session.focalVotes);
  const otherVotes = Number(session.otherVotes);
  if (
    !Number.isInteger(focalVotes) || !Number.isInteger(otherVotes) ||
    focalVotes < 0 || otherVotes < 0
  ) {
    throw new Error('票数必须是非负整数');
  }
  if (focalVotes + otherVotes === 0) {
    throw new Error('评次不能零票');
  }

  const [lowId, highId] = canon(focalId, otherId);
  const focalIsLow = focalId === lowId;
  const rec = {
    sessionId,
    lowId,
    highId,
    aVotes: focalIsLow ? focalVotes : otherVotes,
    bVotes: focalIsLow ? otherVotes : focalVotes,
    group: session.group ?? null,
    round: session.round ?? null,
  };
  ledger.sessions.set(sessionId, rec);
  return { session: rec, duplicate: false };
}

function normalizeCanonical(session) {
  const aVotes = Number(session.aVotes);
  const bVotes = Number(session.bVotes);
  if (
    !Number.isInteger(aVotes) || !Number.isInteger(bVotes) ||
    aVotes < 0 || bVotes < 0 || aVotes + bVotes === 0
  ) {
    throw new Error('归档评次票数非法');
  }
  const rec = {
    sessionId: String(session.sessionId),
    lowId: session.lowId,
    highId: session.highId,
    aVotes,
    bVotes,
    group: session.group ?? null,
    round: session.round ?? null,
  };
  return rec;
}

export function recordSessions(ledger, sessions) {
  let added = 0;
  let duplicate = 0;
  for (const s of sessions) {
    if (recordSession(ledger, s).duplicate) duplicate++;
    else added++;
  }
  return { added, duplicate, total: ledger.sessions.size };
}

export function removeSession(ledger, sessionId) {
  return ledger.sessions.delete(String(sessionId));
}

export function sessionCount(ledger) {
  return ledger.sessions.size;
}

// Fold every unique session into per-matchup totals once. Rebuilt per refresh,
// which keeps the seating board a pure function of the current ledger.
export function buildIndex(ledger) {
  const index = new Map();
  for (const s of ledger.sessions.values()) {
    const key = pairKey(s.lowId, s.highId);
    let entry = index.get(key);
    if (!entry) {
      entry = {
        lowId: s.lowId,
        highId: s.highId,
        aVotes: 0,
        bVotes: 0,
        sessions: 0,
        groups: new Map(),
      };
      index.set(key, entry);
    }
    entry.aVotes += s.aVotes;
    entry.bVotes += s.bVotes;
    entry.sessions += 1;
    if (s.group != null) {
      entry.groups.set(s.group, (entry.groups.get(s.group) || 0) + 1);
    }
  }
  return index;
}

export function matchupFromIndex(index, focalId, otherId) {
  const [lowId, highId] = canon(focalId, otherId);
  const entry = index.get(pairKey(lowId, highId));
  let focalVotes = 0;
  let otherVotes = 0;
  let sessions = 0;
  if (entry) {
    const focalIsLow = focalId === lowId;
    focalVotes = focalIsLow ? entry.aVotes : entry.bVotes;
    otherVotes = focalIsLow ? entry.bVotes : entry.aVotes;
    sessions = entry.sessions;
  }
  const base = analyzeMatchup({
    id: `${focalId}|${otherId}`,
    focalId,
    otherId,
    focalVotes,
    otherVotes,
  });
  return { ...base, sessions };
}

export function matchupStats(ledger, focalId, otherId) {
  return matchupFromIndex(buildIndex(ledger), focalId, otherId);
}
