// Core statistics: seeded RNG, beta functions, Jeffreys credible intervals.
// Pure functions shared by the page, the web worker and the Node tests.

// ---------- seeded RNG (fixed tasting panels must be reproducible) ----------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bernoulliTrials(rng, n, p) {
  let votes = 0;
  for (let i = 0; i < n; i++) {
    if (rng() < p) votes++;
  }
  return votes;
}

// ---------- log gamma / log beta (Lanczos, g=7, coefficients from NR) ----------

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

export function logGamma(z) {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  z -= 1;
  let x = LANCZOS[0];
  for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export function logBeta(a, b) {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

// ---------- regularized incomplete beta I_x(a,b) ----------

function betaContinuedFraction(a, b, x) {
  const MAXIT = 200;
  const EPS = 3e-14;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function betaCdf(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) +
      a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

function betaPdf(x, a, b) {
  if (x <= 0 || x >= 1) {
    // boundary is infinite for shape < 1, but Newton never lands exactly here
    return 1e-12;
  }
  return Math.exp(-logBeta(a, b) + (a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x));
}

// Inverse regularized incomplete beta via guarded Newton iteration.
export function betaQuantile(p, a, b) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const EPS = 1e-12;
  let x =
    a > 1 && b > 1 ? (a - 1) / (a + b - 2) : a / (a + b);
  x = Math.min(1 - EPS, Math.max(EPS, x));
  for (let i = 0; i < 100; i++) {
    const cdf = betaCdf(x, a, b);
    const err = cdf - p;
    if (Math.abs(err) < 1e-10) break;
    let step = err / betaPdf(x, a, b);
    let nx = x - step;
    let guard = 0;
    while ((nx <= EPS || nx >= 1 - EPS) && guard < 60) {
      step *= 0.5;
      nx = x - step;
      guard++;
    }
    nx = Math.min(1 - EPS, Math.max(EPS, nx));
    if (Math.abs(nx - x) < 1e-12) {
      x = nx;
      break;
    }
    x = nx;
  }
  return x;
}

// ---------- Jeffreys-prior beta-binomial 95% credible interval ----------
// votes = counts for the focal cup, total = votes cast in the matchup.

export function credibleInterval(votes, total, level = 0.95) {
  const a = votes + 0.5;
  const b = total - votes + 0.5;
  const tail = (1 - level) / 2;
  const lo = betaQuantile(tail, a, b);
  const hi = betaQuantile(1 - tail, a, b);
  const mean = a / (a + b);
  return { lo, hi, mean, width: hi - lo, a, b };
}

// Conclusion for one matchup, keyed by PHYSICAL cup id.
// p is P(focal wins a random sip). Interval entirely above .5 => focal advances.
export function analyzeMatchup(matchup) {
  const { id, focalId, otherId, focalVotes, otherVotes, knownP } = matchup;
  const total = focalVotes + otherVotes;
  if (total === 0) {
    return { id, focalId, otherId, focalVotes, otherVotes, total, empty: true, knownP };
  }
  const ci = credibleInterval(focalVotes, total);
  let conclusion;
  if (ci.lo > 0.5) conclusion = 'focal';
  else if (ci.hi < 0.5) conclusion = 'other';
  else conclusion = 'undecided';
  return {
    id,
    focalId,
    otherId,
    focalVotes,
    otherVotes,
    total,
    diff: focalVotes - otherVotes,
    knownP,
    ...ci,
    conclusion,
    empty: false,
  };
}

// Rank non-empty groups by conservative evidence strength (lower credible
// bound of the focal preference), then by interval narrowness, then volume.
// Empty groups are returned separately and never receive a rank.
export function rankGroups(groups) {
  const analyzed = groups.map((g) => analyzeMatchup(g));
  const active = analyzed.filter((g) => !g.empty);
  const empty = analyzed.filter((g) => g.empty);
  active.sort((x, y) => {
    if (y.lo !== x.lo) return y.lo - x.lo;
    if (x.width !== y.width) return x.width - y.width;
    return y.total - x.total;
  });
  active.forEach((g, i) => {
    g.rank = i + 1;
  });
  return { ranked: active, empty };
}

// Certainty grade driven by interval width and where it sits relative to 0.5.
export function certaintyGrade(ci) {
  const w = ci.width;
  const decisive = ci.lo > 0.5 || ci.hi < 0.5;
  let grade;
  if (w < 0.1) grade = '强证据';
  else if (w < 0.25) grade = '中等证据';
  else if (w < 0.5) grade = '弱证据';
  else grade = '证据极薄';
  return { grade, decisive, width: w };
}
