import { hash, sourceFor } from './review.mjs';

export function mergeSearchResults({ queue, atlas, registry, results, now = new Date() }) {
  const next = structuredClone(queue), at = now.toISOString();
  const canonical = raw => { const u = new URL(raw); u.hash = ''; for (const k of [...u.searchParams.keys()]) if (/^utm_|^(fbclid|gclid)$/.test(k)) u.searchParams.delete(k); u.searchParams.sort(); u.pathname = u.pathname.replace(/\/+$/, '') || '/'; return u.href; };
  const known = new Set([...queue.candidates.map(c => c.canonicalUrl), ...atlas.events.map(e => e.url), ...atlas.forecasts.flatMap(f => f.sources.map(s => s.url))].filter(Boolean).map(canonical));
  const report = { added: 0, duplicate: 0, unregistered: 0 };
  for (const item of results) {
    let url, source;
    try {
      url = canonical(item.url);
      source = registry.sources.find(s => { try { sourceFor(registry, s.id, url); return true; } catch { return false; } });
    } catch { /* Malformed URLs are not candidates. */ }
    if (!source) { report.unregistered++; continue; }
    if (known.has(url)) { report.duplicate++; continue; }
    known.add(url);
    next.candidates.push({ id: `candidate-${hash(url).slice(0, 20)}`, canonicalUrl: url, title: item.title.slice(0, 500),
      discoveredAt: at, lastSeenAt: at, publishedAt: null, vendor: source.vendor || null, status: 'pending',
      sources: [{ registryId: source.id, url, sourceType: source.sourceType }], suggestedKind: 'unknown', review: null,
      discovery: { method: 'aliyun-web-search', at } });
    report.added++;
  }
  return { queue: next, report };
}
