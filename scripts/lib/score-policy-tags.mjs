// Host identifiers are opaque and may contain '/', other entropy markers
// or even complete policy tags. Consume each declared identifier in full.
// Sampling, horizon and common-training tags can follow a source identifier.
// Query versions reuse their parent decision's entropy declarations.
export function policyTags(receipt, context = receipt?.context) {
  if (typeof receipt?.policyVersion !== 'string') return [];
  const parts = receipt.policyVersion.split('/'), tags = [];
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts[i].startsWith('entropy.') ? 'entropy.'
      : parts[i].startsWith('action-entropy.') ? 'action-entropy.' : null;
    if (prefix) {
      const host = prefix === 'entropy.' ? context?.informationEntropy : context?.actionEntropy;
      if (typeof host?.sourceId === 'string' && host.sourceId.length) {
        const end = i + host.sourceId.split('/').length;
        if (parts.slice(i, end).join('/') === prefix + host.sourceId) {
          i = end - 1;
          continue;
        }
      }
    }
    tags.push(parts[i]);
  }
  return tags;
}
