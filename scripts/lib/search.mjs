import { sourceFor } from './policy.mjs';
import { canonicalizeUrl, hash } from './shared.mjs';

export function mergeSearchResults({ queue, atlas, registry, results, now = new Date() }) {
  const next = structuredClone(queue), at = now.toISOString();
  // Match collect.mjs: skip already-queued candidates and published history events,
  // while keeping forecast source URLs eligible for official release verification.
  const known = new Set([
    ...(queue.candidates || []).map(c => c.canonicalUrl),
    ...(atlas.events || []).flatMap(e => [e.url, ...(e.extraSources || []).map(s => s.url)]),
  ].filter(Boolean).map(u => { try { return canonicalizeUrl(u); } catch { return null; } }).filter(Boolean));
  const report = { added: 0, duplicate: 0, unregistered: 0 };
  for (const item of results) {
    let url, source;
    try {
      url = canonicalizeUrl(item.url);
      source = registry.sources.find(s => { try { sourceFor(registry, s.id, url); return true; } catch { return false; } });
    } catch { /* Malformed URLs are not candidates. */ }
    if (!source) { report.unregistered++; continue; }
    if (known.has(url)) { report.duplicate++; continue; }
    known.add(url);
    next.candidates.push({
      id: `candidate-${hash(url).slice(0, 20)}`, canonicalUrl: url, title: item.title.slice(0, 500),
      discoveredAt: at, lastSeenAt: at, publishedAt: null, vendor: source.vendor || null, status: 'pending',
      sources: [{ registryId: source.id, url, sourceType: source.sourceType }], suggestedKind: 'unknown', review: null,
      discovery: { method: 'aliyun-web-search', at },
    });
    report.added++;
  }
  return { queue: next, report };
}
