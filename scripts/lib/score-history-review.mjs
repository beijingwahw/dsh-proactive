// One missing read in one complete replay. Conditioning discards only paths
// that used the opposite bit. Skips and reads of the other scope survive
// both answers. Leaf counts carry no probability or execution evidence.
function bounds(paths, excluded) {
  let low = Infinity, high = -Infinity;
  for (const path of paths) {
    if (excluded?.has(path)) continue;
    low = Math.min(low, path.low);
    high = Math.max(high, path.high);
  }
  const width = high - low;
  if (!Number.isSafeInteger(width)) throw Error('invalid-history-review-width');
  const sign = low > 0 ? 'gain' : high < 0 ? 'loss' : width === 0 ? 'tie' : 'unresolved';
  return { low, high, width, sign };
}

// Rank in integer ticks. Convert only the reported values to work-credits.
function credits({ low, high, width, sign }) {
  return { low: low / 20, high: high / 20, width: width / 20, sign };
}

export function rankHistoryReview(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 1024) throw Error('invalid-history-review-paths');
  const reads = new Map();
  for (const path of paths) {
    if (!Number.isSafeInteger(path?.low) || !Number.isSafeInteger(path.high)
      || path.low > path.high || !Array.isArray(path.steps)) throw Error('invalid-history-review-path');
    const seen = new Set();
    for (const { taskId, executed, bit, unknown } of path.steps) {
      if (typeof taskId !== 'string' || !/^window-[1-9]\d*$/.test(taskId)
        || !Number.isSafeInteger(Number(taskId.slice(7))) || seen.has(taskId)
        || typeof unknown !== 'boolean') throw Error('invalid-history-review-step');
      seen.add(taskId);
      if (executed === 'none' && bit === null && !unknown) continue;
      if (!['inspect:root', 'inspect:secondary'].includes(executed) || (bit !== 0 && bit !== 1))
        throw Error('invalid-history-review-read');
      const key = taskId + ':' + executed, known = unknown ? null : bit;
      if (!reads.has(key)) reads.set(key, { taskId, scope: executed.slice(8), known, byBit: [new Set(), new Set()] });
      const read = reads.get(key);
      if (read.known !== known) throw Error('inconsistent-history-review-read');
      if (unknown) read.byBit[bit].add(path);
    }
  }

  const current = bounds(paths);
  const candidates = [...reads.values()].filter(read => read.known === null);
  // In an exact tie keep the earlier task, then root, regardless of leaf order.
  candidates.sort((a, b) => Number(a.taskId.slice(7)) - Number(b.taskId.slice(7))
    || Number(a.scope === 'secondary') - Number(b.scope === 'secondary'));
  let best = null;
  for (const { taskId, scope, byBit } of candidates) {
    if (!byBit[0].size || !byBit[1].size) throw Error('incomplete-history-review-branches');
    const ifZero = bounds(paths, byBit[1]), ifOne = bounds(paths, byBit[0]);
    const worstWidth = Math.max(ifZero.width, ifOne.width);
    const guaranteedReduction = current.width - worstWidth;
    if (guaranteedReduction <= 0) continue;
    const resolvesSign = current.sign === 'unresolved' && ifZero.sign !== 'unresolved' && ifOne.sign !== 'unresolved';
    if (!best || (resolvesSign !== best.resolvesSign ? resolvesSign : guaranteedReduction > best.guaranteedReduction))
      best = { taskId, scope, ifZero, ifOne, worstWidth, guaranteedReduction, resolvesSign };
  }
  return {
    scope: 'One missing bit in this replay, actual minus counterfactual in work-credits. Prefer resolving sign under both answers, then guaranteed narrowing. No path probabilities.',
    candidateCount: candidates.length, current: credits(current),
    recommended: best && { ...best, ifZero: credits(best.ifZero), ifOne: credits(best.ifOne),
      worstWidth: best.worstWidth / 20, guaranteedReduction: best.guaranteedReduction / 20 },
  };
}
