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
} from './generators.js';
import { batchAnalyze } from './batch.js';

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

// ---------- boot ----------

renderCalibration();
renderRanking();
renderSwap();
renderCycle();
$('#swap-btn').addEventListener('click', () => {
  swapped = !swapped;
  renderSwap();
});
$('#reset-swap-btn').addEventListener('click', () => {
  swapped = false;
  renderSwap();
});
$('#bench-btn').addEventListener('click', runBenchmark);
$('#reset-cycle-btn').addEventListener('click', () => {
  scenario = buildCycleScenario();
  renderCycle();
});
