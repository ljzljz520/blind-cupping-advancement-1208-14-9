// 4-core batch runner: worker pool with a main-thread fallback.
import { analyzeMatchup } from './stats.js';

function chunk(arr, pieces) {
  const size = Math.ceil(arr.length / pieces);
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function runOnWorkers(groups, workers) {
  const pieces = chunk(groups, workers.length);
  return new Promise((resolve, reject) => {
    const results = new Array(workers.length);
    let pending = workers.length;
    const t0 = performance.now();
    workers.forEach((w, i) => {
      const onMsg = (e) => {
        results[i] = e.data.results;
        pending--;
        if (pending === 0) {
          resolve({ results: results.flat(), ms: performance.now() - t0, mode: 'workers' });
        }
      };
      w.addEventListener('message', onMsg, { once: true });
      w.addEventListener('error', reject, { once: true });
      w.postMessage({ taskId: i, groups: pieces[i] });
    });
  });
}

function runOnMainThread(groups) {
  const t0 = performance.now();
  const results = groups.map((g) => analyzeMatchup(g));
  return Promise.resolve({ results, ms: performance.now() - t0, mode: 'main-thread' });
}

export async function batchAnalyze(groups, workerCount = 4) {
  const cores = navigator.hardwareConcurrency || workerCount;
  const wanted = Math.max(1, Math.min(workerCount, cores, groups.length));
  const workers = [];
  try {
    for (let i = 0; i < wanted; i++) {
      workers.push(new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
    }
    const out = await runOnWorkers(groups, workers);
    workers.forEach((w) => w.terminate());
    return { ...out, workers: wanted };
  } catch (err) {
    workers.forEach((w) => w.terminate());
    return runOnMainThread(groups);
  }
}
