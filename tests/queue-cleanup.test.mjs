import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupQueue } from '../scripts/lib/queue-cleanup.mjs';

const registry = { sources: [{ id: 'official', vendor: 'openai', sourceType: 'official', evidencePrefixes: ['https://openai.com/index/'] }] };
const now = new Date('2026-12-31T00:00:00Z');
const daysAgo = n => new Date(now.getTime() - n * 86_400_000).toISOString();
const make = (id, title, ageDays, extra = {}) => ({ id, canonicalUrl: `https://openai.com/index/${id}`, title, status: 'pending', discoveredAt: daysAgo(ageDays), lastSeenAt: daysAgo(ageDays), vendor: 'openai', sources: [{ registryId: 'official', url: `https://openai.com/index/${id}`, sourceType: 'official' }], autoReview: { reason: 'x'.repeat(200) }, ...extra });

test('stale off-topic news is archived while fresh and relevant items stay', () => {
  const queue = { candidates: [
    make('funding', 'OpenAI raises new funding', 10),
    make('fresh-funding', 'OpenAI raises new funding', 2),
    make('release', 'GPT-6 launch', 30),
  ] };
  const { queue: out, report } = cleanupQueue({ queue, registry, now });
  const byId = Object.fromEntries(out.candidates.map(c => [c.id, c]));
  assert.equal(byId.funding.status, 'archived');
  assert.equal(byId.funding.autoReview, undefined);
  assert.equal(byId.funding.canonicalUrl, 'https://openai.com/index/funding');
  assert.equal(byId['fresh-funding'].status, 'pending');
  assert.equal(byId.release.status, 'pending');
  assert.equal(report.archived, 1);
});

test('decided candidates are never touched', () => {
  const queue = { candidates: ['published', 'rejected', 'deferred', 'duplicate'].map(status => make(status, 'OpenAI raises new funding', 400, { status })) };
  const { queue: out, report } = cleanupQueue({ queue, registry, now });
  assert.deepEqual(out.candidates, queue.candidates);
  assert.equal(report.archived, 0);
});
