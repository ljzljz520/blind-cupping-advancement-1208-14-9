import {
  analyzeMatchup,
  rankGroups,
  certaintyGrade,
  mulberry32,
} from './stats.js';
import {
  buildCalibrationPanels,
  calibrationReport,
  buildRankingDemo,
  buildSwapDemo,
  buildCycleScenario,
  refillMatchup,
  cycleVerdict,
  buildSealedSamples,
  sealedSampleReport,
} from './generators.js';
import { batchAnalyze } from './batch.js';
import { createLedger, recordSessions, matchupStats } from './ledger.js';
import {
  buildSeatingScenario,
  assignSeats,
  runSeatingDrill,
  scheduleRetaste,
} from './seating.js';
import { runSigningBench } from './signing.js';

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function widthClass(width) {
  if (width < 0.1) return 'thin';
  if (width < 0.25) return 'mid';
  return 'wide';
}

function conclusionBadge(r) {
  if (r.empty) return '<span class="badge">空组</span>';
  const map = {
    focal: `<span class="badge focal">${esc(r.focalId)} 晋级</span>`,
    other: `<span class="badge other">${esc(r.otherId)} 晋级</span>`,
    undecided: '<span class="badge undecided">证据不足</span>',
  };
  return map[r.conclusion];
}

// Horizontal credible-interval bar across a 0..1 track with a 0.5 midline.
function ciBar(r) {
  const cls = widthClass(r.width);
  const left = r.lo * 100;
  const w = r.width * 100;
  const tick = r.mean * 100;
  return `
    <div class="ci-track">
      <div class="ci-midline" style="left:50%"></div>
      <div class="ci-bar ${cls}" style="left:${left}%;width:${w}%"></div>
      <div class="ci-tick" style="left:${tick}%"></div>
    </div>
    <div class="ci-label mono">95%区间 [${pct(r.lo)}, ${pct(r.hi)}] · 宽 ${pct(r.width)}</div>`;
}

// ---------- calibration ----------

function renderCalibration() {
  const panels = buildCalibrationPanels();
  const rep = calibrationReport(panels);
  $('#cal-badge').innerHTML = rep.pass
    ? '<span class="badge pass">校核通过</span>'
    : '<span class="badge fail">校核失败</span>';
  $('#cal-metrics').innerHTML = `
    <div class="metric"><div class="k">固定试饮组</div><div class="v">${rep.total}</div></div>
    <div class="metric"><div class="k">真值落入95%区间</div><div class="v">${rep.covered} 组</div></div>
    <div class="metric"><div class="k">实际覆盖率</div><div class="v">${pct(rep.rate)}</div></div>
    <div class="metric"><div class="k">要求窗口</div><div class="v">${rep.targetLo}–${rep.targetHi} 组</div></div>`;
  const rows = rep.rows
    .map(({ panel, result, hit }) => `
      <tr>
        <td>${esc(panel.id)}</td>
        <td class="mono">${pct(panel.knownP)}</td>
        <td class="mono">${panel.focalVotes} / ${panel.focalVotes + panel.otherVotes}</td>
        <td class="ci-cell">${ciBar(result)}</td>
        <td>${hit ? '<span class="badge pass">包住</span>' : '<span class="badge fail">脱靶</span>'}</td>
      </tr>`)
    .join('');
  $('#cal-table').innerHTML = `
    <table><thead><tr>
      <th>组号</th><th>已知真实偏好率</th><th>得票</th><th>95%可信区间（焦点杯胜率）</th><th>真值核对</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

// ---------- ranking with empty groups excluded ----------

function renderRanking() {
  const { ranked, empty } = rankGroups(buildRankingDemo());
  const rows = ranked
    .map((r) => {
      const { grade, decisive } = certaintyGrade(r);
      return `
      <tr>
        <td><b>#${r.rank}</b></td>
        <td>${esc(r.id)}</td>
        <td class="mono">${r.focalVotes} : ${r.otherVotes}</td>
        <td class="mono">${r.diff > 0 ? '+' : ''}${r.diff}</td>
        <td class="ci-cell">${ciBar(r)}</td>
        <td>${grade}${decisive ? '' : '（跨50%）'}</td>
        <td>${conclusionBadge(r)}</td>
      </tr>`;
    })
    .join('');
  const emptyRows = empty
    .map((r) => `
      <tr class="empty-row">
        <td>—</td><td>${esc(r.id)}</td><td>0 : 0</td><td>—</td>
        <td>无票，不生成区间，不参与排名</td><td>—</td><td><span class="badge">空组</span></td>
      </tr>`)
    .join('');
  $('#rank-table').innerHTML = `
    <table><thead><tr>
      <th>排名</th><th>组别</th><th>得票数</th><th>分差</th>
      <th>95%可信区间</th><th>证据强度</th><th>结论</th>
    </tr></thead><tbody>${rows}${emptyRows}</tbody></table>`;
  renderWidthContrast();
}

// Explicit 3/3 vs 300/300 side-by-side: same sweep, very different certainty.
function renderWidthContrast() {
  const thin = analyzeMatchup({ id: 't', focalId: '焦点杯', otherId: '对照杯', focalVotes: 3, otherVotes: 0 });
  const thick = analyzeMatchup({ id: 'T', focalId: '焦点杯', otherId: '对照杯', focalVotes: 300, otherVotes: 0 });
  const card = (r, label) => `
    <div class="cup-card">
      <h3>${label}（${r.focalVotes}票全胜）</h3>
      <div class="kv"><span>点估计胜率</span><b>${pct(r.mean)}</b></div>
      <div class="kv"><span>95%区间</span><b>[${pct(r.lo)}, ${pct(r.hi)}]</b></div>
      <div class="kv"><span>区间宽度</span><b>${pct(r.width)}</b></div>
      <div style="margin-top:10px">${ciBar(r)}</div>
      <div style="margin-top:10px">${conclusionBadge(r)}</div>
      <div class="swap-note">${certaintyGrade(r).grade}：${r.width < 0.1 ? '窄区间，结论笃定' : '宽区间，胜率仍可能低于50%，不能给晋级'}</div>
    </div>`;
  $('#width-contrast').innerHTML = card(thin, '小样本') + card(thick, '大样本');
}

// ---------- cup-number swap follows the physical entity ----------

let swapState = buildSwapDemo();
let swapped = false;

function renderSwap() {
  const d = swapState;
  // Stats always bind to physical entities; only the printed cup numbers move.
  const xLabel = swapped ? '2号杯（贴在物理杯X上）' : '1号杯（贴在物理杯X上）';
  const yLabel = swapped ? '1号杯（贴在物理杯Y上）' : '2号杯（贴在物理杯Y上）';
  const rx = analyzeMatchup({
    id: d.id, focalId: '物理杯X', otherId: '物理杯Y',
    focalVotes: d.focalVotes, otherVotes: d.otherVotes,
  });
  const ry = analyzeMatchup({
    id: d.id, focalId: '物理杯Y', otherId: '物理杯X',
    focalVotes: d.otherVotes, otherVotes: d.focalVotes,
  });
  const cardFor = (entity, label, r) => `
    <div class="cup-card">
      <h3><span class="entity-tag">${esc(entity)}</span> 现显示为 ${esc(label)}</h3>
      <div class="kv"><span>该实体得票</span><b>${r.focalVotes}</b></div>
      <div class="kv"><span>胜率点估计</span><b>${pct(r.mean)}</b></div>
      <div class="kv"><span>95%区间</span><b>[${pct(r.lo)}, ${pct(r.hi)}]</b></div>
      <div style="margin-top:10px">${ciBar(r)}</div>
      <div style="margin-top:10px">${conclusionBadge(r)}</div>
    </div>`;
  $('#swap-grid').innerHTML = cardFor('物理杯X', xLabel, rx) + cardFor('物理杯Y', yLabel, ry);
  $('#swap-state').textContent = swapped
    ? '杯号已互换：1号/2号标签对调，但区间与晋级结论跟着物理杯X、Y走，标签下的数字整体对调。'
    : '初始贴号：物理杯X=1号杯，物理杯Y=2号杯。';
}

// ---------- three-cup cycle ----------

let scenario = buildCycleScenario();

function renderCycle() {
  const analyzed = scenario.matchups.map((m) => analyzeMatchup(m));
  const verdict = cycleVerdict(analyzed);
  const rows = analyzed
    .map((r) => `
      <tr>
        <td>${esc(r.id)}<div class="swap-note">${esc(r.focalId)} vs ${esc(r.otherId)}</div></td>
        <td class="mono">${r.focalVotes} : ${r.otherVotes}</td>
        <td class="mono">${pct(r.knownP)}</td>
        <td class="ci-cell">${ciBar(r)}</td>
        <td>${conclusionBadge(r)}</td>
        <td>
          <button class="secondary" data-refill="${esc(r.id)}">
            补 40 位独立评委（当前 ${r.total} 票）
          </button>
        </td>
      </tr>`)
    .join('');
  $('#cycle-table').innerHTML = `
    <table><thead><tr>
      <th>对局</th><th>得票</th><th>已知对饮概率</th><th>逐对95%区间</th><th>逐对结论</th><th>补票</th>
    </tr></thead><tbody>${rows}</tbody></table>`;

  document.querySelectorAll('[data-refill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      refillMatchup(scenario, btn.dataset.refill, 40);
      renderCycle();
    });
  });

  const box = $('#cycle-verdict');
  const holdReasons = [];
  if (verdict.undecidedIds.length) {
    holdReasons.push(`证据不足对局：${verdict.undecidedIds.join('、')}（区间跨过50%）`);
  }
  if (verdict.hasCycle) holdReasons.push('已形成互赢循环，不存在孔多塞总冠军');
  const ticketHtml = verdict.tickets
    .map((t) => `
      <li>${esc(t.matchupId)}：晋级签 → <b>${esc(t.winnerId)}</b>
        （已知概率 ${pct(t.knownP)} 指向 ${esc(t.knownWinner)}，
        ${t.agreesWithKnown ? '<span class="badge pass">核对一致</span>' : '<span class="badge fail">不一致</span>'}）</li>`)
    .join('');
  box.className = `verdict-box${verdict.holdOverall ? '' : ' clear'}`;
  box.innerHTML = `
    <div style="font-weight:700;color:var(--${verdict.holdOverall ? 'hold' : 'good'})">
      ${verdict.holdOverall ? '总体晋级：暂缓' : '总体晋级：可颁'}
    </div>
    <ul class="tickets">
      ${holdReasons.map((x) => `<li>${esc(x)}</li>`).join('')}
      <li>逐对比较范围全部保留，不按总票数压平排序</li>
    </ul>
    <div style="margin-top:8px;font-weight:600">已颁出的逐对晋级签：</div>
    <ul class="tickets">${ticketHtml || '<li>暂无决定性对局</li>'}</ul>`;
}

// ---------- 20k / 4-core batch benchmark ----------

async function runBenchmark() {
  const btn = $('#bench-btn');
  btn.disabled = true;
  $('#bench-result').textContent = '正在四核并行计算 20,000 组…';
  const rng = mulberry32(515151);
  const groups = Array.from({ length: 20000 }, (_, i) => {
    const n = 5 + Math.floor(rng() * 295);
    const focalVotes = Math.floor(rng() * (n + 1));
    return { id: `B${i}`, focalId: 'A', otherId: 'B', focalVotes, otherVotes: n - focalVotes };
  });
  // yield once so the button state paints before the heavy run
  await new Promise((r) => setTimeout(r, 30));
  const out = await batchAnalyze(groups, 4);
  const ok = out.results.length === 20000 &&
    out.results.every((r) => Number.isFinite(r.lo) && Number.isFinite(r.hi));
  $('#bench-result').innerHTML = `
    <span class="badge ${out.ms < 2000 && ok ? 'pass' : 'fail'}">
      ${out.ms < 2000 && ok ? '达标' : '未达标'}
    </span>
    模式：${out.mode === 'workers' ? `${out.workers} 个 Worker 并行（机器 ${navigator.hardwareConcurrency || 4} 逻辑核）` : '主线程兜底'}
    · 耗时 <b class="mono">${out.ms.toFixed(0)} ms</b> / 20,000 组（限值 2000 ms）
    · 结果完整：${ok ? '是' : '否'}`;
  btn.disabled = false;
}

// ---------- final-review seating board ----------

const seatScenario = buildSeatingScenario();
let seatLedger = createLedger();
recordSessions(seatLedger, seatScenario.sessions);
let seatBoard = assignSeats(seatScenario.pool, seatLedger, 12);
let lastDrill = null;

function retasteButtonFor(r) {
  return `<button class="secondary" data-retaste="${esc(r.id)}">加测再尝（补 2×80 位独立评委）</button>`;
}

function renderSeating() {
  const b = seatBoard;
  $('#seat-badge').innerHTML = b.seats.length === b.seatCount
    ? '<span class="badge pass">席位已排满</span>'
    : `<span class="badge hold">已定 ${b.seats.length}/${b.seatCount}</span>`;
  $('#seat-metrics').innerHTML = `
    <div class="metric"><div class="k">终审席位</div><div class="v">${b.seats.length} / ${b.seatCount}</div></div>
    <div class="metric"><div class="k">退回加测再尝</div><div class="v">${b.retaste.length} 组</div></div>
    <div class="metric"><div class="k">同杯让席</div><div class="v">${b.withheld.length} 组</div></div>
    <div class="metric"><div class="k">评次台账</div><div class="v">${b.sessionCount} 场</div></div>`;

  const seatRows = b.seats
    .map((s) => `
      <tr>
        <td><span class="seat-no">${s.seat}</span></td>
        <td><span class="seat-cup">${esc(s.cupId)}</span></td>
        <td>${esc(s.matchupId)}<div class="swap-note">胜 ${esc(s.opponentId)}</div></td>
        <td class="strength-num">${pct(s.strength)}</td>
        <td class="mono">[${pct(s.lo)}, ${pct(s.hi)}]</td>
        <td class="mono">${pct(s.width)} · ${s.total} 票 · ${s.sessions} 场</td>
      </tr>`)
    .join('');
  $('#seat-table').innerHTML = `
    <table><thead><tr>
      <th>席次</th><th>入选实杯</th><th>来源对局</th><th>优势下限</th><th>95%区间</th><th>区间宽 · 样本</th>
    </tr></thead><tbody>${seatRows || '<tr><td colspan="6">暂无够格的逐对结论</td></tr>'}</tbody></table>`;

  const retasteRows = b.retaste
    .map((r) => `
      <tr>
        <td>${esc(r.id)}<div class="swap-note">${esc(r.focalId)} vs ${esc(r.otherId)}</div></td>
        <td class="mono">${r.focalVotes} : ${r.otherVotes}</td>
        <td class="mono">[${pct(r.lo)}, ${pct(r.hi)}]</td>
        <td class="mono">${pct(r.width)} · ${r.total} 票 · ${r.sessions} 场</td>
        <td><span class="badge undecided">证据不足</span></td>
        <td>${retasteButtonFor(r)}</td>
      </tr>`)
    .join('');
  $('#seat-retaste').innerHTML = `
    <table><thead><tr>
      <th>对局</th><th>得票</th><th>95%区间</th><th>区间宽 · 样本</th><th>状态</th><th>主审动作</th>
    </tr></thead><tbody>${retasteRows || '<tr><td colspan="6">所有对局都已明确，无待加测组合</td></tr>'}</tbody></table>`;
  document.querySelectorAll('[data-retaste]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = seatScenario.pool.find((p) => p.id === btn.dataset.retaste);
      if (!target) return;
      scheduleRetaste(seatLedger, {
        id: target.id,
        focalId: target.focalId,
        otherId: target.otherId,
        knownP: target.knownP,
      }, { batches: 2, judgesPerBatch: 80, seed: 20261213 });
      seatBoard = assignSeats(seatScenario.pool, seatLedger, 12);
      renderSeating();
    });
  });

  const withheldRows = b.withheld
    .map((w) => `
      <tr>
        <td>${esc(w.cupId)}</td>
        <td>${esc(w.matchupId)}</td>
        <td class="mono">${pct(w.strength)}</td>
        <td>第 ${w.keptSeat} 席（${esc(w.keptByMatchupId)}）已占该杯</td>
      </tr>`)
    .join('');
  const waitRows = b.waitlist
    .map((w) => `
      <tr>
        <td>${esc(w.cupId)}</td>
        <td>${esc(w.matchupId)}</td>
        <td class="mono">${pct(w.strength)}</td>
        <td>席位已满，列候补</td>
      </tr>`)
    .join('');
  $('#seat-others').innerHTML = `
    <table><thead><tr><th>实杯</th><th>对局</th><th>优势下限</th><th>处理</th></tr></thead>
    <tbody>${withheldRows}${waitRows}${(!withheldRows && !waitRows) ? '<tr><td colspan="4">无同杯让席或候补</td></tr>' : ''}</tbody></table>`;
}

function renderDrillResult(drill) {
  const box = $('#seat-drill-result');
  box.className = `verdict-box${drill.match ? ' clear' : ''}`;
  const trace = drill.trace
    .map((t) => {
      if (t.step === 'initial') return `<div class="trace-line">开局：台账 <b>${t.sessions}</b> 场，定席 <b>${t.seated}</b>，待加测 <b>${t.retaste}</b></div>`;
      if (t.step === 'withdraw') return `<div class="trace-line">中途撤样：撤下 <b>${t.withdrawn}</b> 场，定席 <b>${t.seated}</b>，待加测 <b>${t.retaste}</b></div>`;
      return `<div class="trace-line">加测再尝：<b>${esc(t.matchupId)}</b> 补 <b>${t.added}</b> 组共 <b>${t.judges}</b> 位独立评委</div>`;
    })
    .join('');
  const roster = drill.signedRoster
    .map((s) => `<li>第 ${s.seat} 席 · <b>${esc(s.cupId)}</b>（${esc(s.matchupId)}，优势下限 ${pct(s.strength)}）</li>`)
    .join('');
  box.innerHTML = `
    <div style="font-weight:700;color:var(--${drill.match ? 'good' : 'bad'})">
      ${drill.match ? '现场签与重算座次完全吻合' : '座次与现场签不一致'}
    </div>
    ${trace}
    <div style="margin-top:8px;font-weight:600">最终座次（${drill.seatCount} 席）</div>
    <ul class="tickets">${roster}</ul>`;
}

$('#seat-drill-btn').addEventListener('click', () => {
  lastDrill = runSeatingDrill({ scenario: seatScenario, seatCount: 12 });
  seatLedger = createLedger();
  recordSessions(seatLedger, [...lastDrill.ledger.sessions.values()]);
  seatBoard = assignSeats(seatScenario.pool, seatLedger, 12);
  renderSeating();
  renderDrillResult(lastDrill);
});

$('#seat-reset-btn').addEventListener('click', () => {
  seatLedger = createLedger();
  recordSessions(seatLedger, seatScenario.sessions);
  seatBoard = assignSeats(seatScenario.pool, seatLedger, 12);
  lastDrill = null;
  renderSeating();
  $('#seat-drill-result').className = 'verdict-box';
  $('#seat-drill-result').innerHTML = '<div class="trace-line">尚未跑演练。开局排桌已按现有台账生成。</div>';
});

// ---------- duplicate watering vs independent retaste ----------

function renderDedup() {
  const seedBase = [
    { sessionId: '评次-01', focalId: '焦点杯P', otherId: '对照杯Q', focalVotes: 46, otherVotes: 54 },
    { sessionId: '评次-02', focalId: '焦点杯P', otherId: '对照杯Q', focalVotes: 39, otherVotes: 61 },
    { sessionId: '评次-03', focalId: '焦点杯P', otherId: '对照杯Q', focalVotes: 58, otherVotes: 42 },
  ];
  const baseLedger = createLedger();
  recordSessions(baseLedger, seedBase);
  const base = matchupStats(baseLedger, '焦点杯P', '对照杯Q');

  // Same three sessions hard-copied ten times, each copy under the SAME ids.
  const watered = createLedger();
  for (let i = 0; i < 10; i++) recordSessions(watered, seedBase);
  const afterWater = matchupStats(watered, '焦点杯P', '对照杯Q');

  // Ten genuinely new, independent retaste groups (fresh ids, new judges).
  const retastedLedger = createLedger();
  recordSessions(retastedLedger, seedBase);
  const fresh = Array.from({ length: 10 }, (_, i) => ({
    sessionId: `复尝-${String(i + 1).padStart(2, '0')}`,
    focalId: '焦点杯P',
    otherId: '对照杯Q',
    focalVotes: [52, 57, 48, 61, 55, 50, 59, 53, 56, 54][i],
    otherVotes: 100 - [52, 57, 48, 61, 55, 50, 59, 53, 56, 54][i],
  }));
  recordSessions(retastedLedger, fresh);
  const afterRetaste = matchupStats(retastedLedger, '焦点杯P', '对照杯Q');

  const unchanged = base.lo === afterWater.lo && base.hi === afterWater.hi &&
    base.total === afterWater.total;
  const narrowed = afterRetaste.width < base.width;

  const card = (title, r, note, cls) => `
    <div class="cup-card">
      <h3>${title}</h3>
      <div class="kv"><span>样本票数</span><b>${r.total}（${r.sessions} 场评次）</b></div>
      <div class="kv"><span>95%区间</span><b>[${pct(r.lo)}, ${pct(r.hi)}]</b></div>
      <div class="kv"><span>区间宽度</span><b>${pct(r.width)}</b></div>
      <div style="margin-top:10px">${ciBar(r)}</div>
      <div class="swap-note ${cls}">${note}</div>
    </div>`;
  $('#dedup-grid').innerHTML =
    card('原始 3 场评次', base, '基准区间', '') +
    card('同一评次硬复制 10 份', afterWater,
      unchanged ? '<span class="dup-highlight">去重生效：区间与票数完全不变</span>' : '异常：复制改动了区间', '') +
    card('补入 10 组独立复尝', afterRetaste,
      narrowed ? '<span class="dup-highlight">样本增加，区间较基准收窄</span>' : '异常：复尝未收窄', '');
  $('#dedup-note').innerHTML =
    `去重判据：评次台账按 sessionId 归档，重复归档为幂等空操作。` +
    `复制后票数 ${afterWater.total}（应仍为 ${base.total}），` +
    `独立复尝后票数 ${afterRetaste.total}，区间宽度 ${pct(base.width)} → ${pct(afterRetaste.width)}。`;
  $('#dedup-badge').innerHTML = unchanged && narrowed
    ? '<span class="badge pass">去重与复尝核对通过</span>'
    : '<span class="badge fail">核对失败</span>';
}

// ---------- 200 sealed samples with a known advantage ----------

function renderSealed() {
  const samples = buildSealedSamples();
  const rep = sealedSampleReport(samples);
  $('#seal-badge').innerHTML = rep.pass
    ? '<span class="badge pass">封样核验通过</span>'
    : '<span class="badge fail">封样核验失败</span>';
  $('#seal-metrics').innerHTML = `
    <div class="metric"><div class="k">已知优势封样</div><div class="v">${rep.total} 套</div></div>
    <div class="metric"><div class="k">真值落入95%区间</div><div class="v">${rep.covered} 套</div></div>
    <div class="metric"><div class="k">实际覆盖率</div><div class="v">${pct(rep.rate)}</div></div>
    <div class="metric"><div class="k">要求窗口</div><div class="v">${rep.targetLo}–${rep.targetHi} 套</div></div>`;
  const rows = rep.rows
    .map(({ sample, result, covered }) => `
      <tr>
        <td>${esc(sample.id)}</td>
        <td class="mono">${pct(sample.knownP)}</td>
        <td class="mono">${sample.focalVotes} / ${sample.focalVotes + sample.otherVotes}</td>
        <td class="ci-cell">${ciBar(result)}</td>
        <td>${covered ? '<span class="badge pass">包住</span>' : '<span class="badge fail">脱靶</span>'}</td>
      </tr>`)
    .join('');
  $('#seal-table').innerHTML = `
    <table><thead><tr>
      <th>封样</th><th>已知真实优势</th><th>得票</th><th>95%可信区间</th><th>真值核对</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

// ---------- live signing desk ----------

async function runLiveBench() {
  const btn = $('#live-btn');
  btn.disabled = true;
  $('#live-result').textContent = '正在模拟双通道高并发收签与余席刷新…';
  await new Promise((r) => setTimeout(r, 30));
  const out = await runSigningBench({ clients: 2, perClient: 250, readers: 4, delayMs: 12 });
  const intakeOk = out.intakePerSec >= out.targetIntakePerSec;
  const refreshOk = out.refresh.p95 < out.refresh.targetP95Ms;
  $('#live-badge').innerHTML = `<span class="badge ${out.pass ? 'pass' : 'fail'}">${out.pass ? '达标' : '未达标'}</span>`;
  $('#live-result').innerHTML = `
    <div class="live-metric"><span class="badge ${intakeOk ? 'pass' : 'fail'}">${intakeOk ? '收签达标' : '收签不足'}</span>
      稳定收签 <b>${out.intakePerSec.toFixed(0)}</b> 张/秒（目标 ≥ ${out.targetIntakePerSec}）</div>
    <div class="live-metric"><span class="badge ${refreshOk ? 'pass' : 'fail'}">${refreshOk ? '刷新达标' : '刷新超时'}</span>
      余席刷新 P95 <b>${out.refresh.p95.toFixed(3)} ms</b>（目标 &lt; ${out.refresh.targetP95Ms} ms）
      · P50 ${out.refresh.p50.toFixed(3)} ms · P99 ${out.refresh.p99.toFixed(3)} ms · 样本 ${out.refresh.samples}</div>
    <div class="live-metric">收签 <b>${out.accepted}</b> / ${out.total} 张（无丢弃，重复 ${out.duplicates}）
      · 双通道各 ${out.clients} 路 · 余席 <b>${out.remaining}</b> · 已占席 ${out.seated}</div>`;
  btn.disabled = false;
}

// ---------- boot ----------

renderCalibration();
renderRanking();
renderSwap();
renderCycle();
renderSeating();
renderDedup();
renderSealed();
$('#live-badge').innerHTML = '<span class="badge hold">未运行</span>';
$('#swap-btn').addEventListener('click', () => {
  swapped = !swapped;
  renderSwap();
});
$('#reset-swap-btn').addEventListener('click', () => {
  swapped = false;
  renderSwap();
});
$('#bench-btn').addEventListener('click', runBenchmark);
$('#live-btn').addEventListener('click', runLiveBench);
$('#reset-cycle-btn').addEventListener('click', () => {
  scenario = buildCycleScenario();
  renderCycle();
});
