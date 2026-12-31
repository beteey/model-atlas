import { relevanceScore } from './review-order.mjs';

// Days a still-pending candidate may wait, by relevance score. Higher relevance waits longer.
export const RETENTION_DAYS = { 0: 7, 1: 60, 2: 180, 3: 365 };

/**
 * Collapse stale pending candidates into small tombstones. Tombstones keep the URL so collection
 * still de-duplicates, but drop review detail so queue.json stops growing without bound.
 * Published, rejected, deferred and duplicate records are never touched.
 */
export function cleanupQueue({ queue, registry, now = new Date() }) {
  const report = { checked: 0, archived: 0, byScore: { 0: 0, 1: 0, 2: 0, 3: 0 }, kept: 0 };
  const candidates = queue.candidates.map(candidate => {
    if (candidate.status !== 'pending') return candidate;
    report.checked++;
    const score = relevanceScore(candidate, registry);
    const seen = Date.parse(candidate.discoveredAt || candidate.lastSeenAt || '');
    const ageDays = Number.isFinite(seen) ? (now.getTime() - seen) / 86_400_000 : 0;
    if (ageDays <= RETENTION_DAYS[score]) { report.kept++; return candidate; }
    report.archived++; report.byScore[score]++;
    return {
      id: candidate.id, canonicalUrl: candidate.canonicalUrl, title: candidate.title,
      discoveredAt: candidate.discoveredAt, lastSeenAt: candidate.lastSeenAt, publishedAt: candidate.publishedAt ?? null,
      vendor: candidate.vendor ?? null, status: 'archived',
      sources: (candidate.sources || []).map(({ registryId, url, sourceType }) => ({ registryId, url, sourceType })),
      archive: { at: now.toISOString(), reason: `相关性 ${score} 分，超过 ${RETENTION_DAYS[score]} 天未被处理` },
    };
  });
  return { queue: { ...queue, candidates }, report };
}
