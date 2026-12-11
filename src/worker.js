// Batch interval worker: each message is one chunk of groups.
// The page splits 20k groups across ~4 workers so all cores are used.
import { analyzeMatchup } from './stats.js';

self.onmessage = (e) => {
  const { taskId, groups } = e.data;
  const t0 = performance.now();
  const results = groups.map((g) => analyzeMatchup(g));
  self.postMessage({
    taskId,
    results,
    count: results.length,
    ms: performance.now() - t0,
  });
};
