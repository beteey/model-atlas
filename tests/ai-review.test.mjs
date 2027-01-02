import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_REVIEW_VERSION, aiReviewCandidates, articleText, hash, recordFingerprint } from '../scripts/lib/review.mjs';

const now = new Date('2026-10-22T03:00:00Z');
const officialUrl = 'https://openai.com/index/atlas-test';
const registry = {
  sources: [
    { id: 'official', name: 'OpenAI News', vendor: 'openai', sourceType: 'official', evidencePrefixes: ['https://openai.com/index/'] },
    { id: 'media', name: 'Tech News', vendor: null, sourceType: 'media', evidencePrefixes: ['https://news.example/articles/'] },
  ],
};

function makeFixture(overrides = {}) {
  const candidate = {
    id: 'candidate-1',
    canonicalUrl: officialUrl,
    title: 'Atlas Test Model',
    vendor: 'openai',
    status: 'pending',
    sources: [{ registryId: 'official', url: officialUrl }],
    ...overrides.candidate,
  };
  return {
    queue: { schemaVersion: 1, candidates: [candidate], runs: [] },
    atlas: { vendors: [{ id: 'openai' }, { id: 'anthropic' }], events: [], forecasts: [] },
    registry,
    now,
    epochStart: '2022-11-01',
    ...overrides,
  };
}

test('default placeholder mode marks pending candidates without fetching or mutating atlas', async () => {
  let fetchCalls = 0;
  const f = makeFixture({
    fetchText: async () => { fetchCalls++; throw new Error('should not fetch in placeholder mode'); },
  });
  const out = await aiReviewCandidates(f);
  assert.equal(fetchCalls, 0);
  assert.equal(out.report.mode, 'placeholder');
  assert.equal(out.report.checked, 1);
  assert.equal(out.report.placeholder, 1);
  assert.equal(out.report.published, 0);
  assert.deepEqual(out.atlas, f.atlas);
  const c = out.queue.candidates[0];
  assert.equal(c.status, 'pending');
  assert.equal(c.aiReview.status, 'placeholder');
  assert.equal(c.aiReview.mode, 'placeholder');
  assert.equal(c.aiReview.ruleVersion, AI_REVIEW_VERSION);

  const repeat = await aiReviewCandidates({ ...f, queue: out.queue, atlas: out.atlas });
  assert.equal(repeat.report.checked, 0);
});

test('simulated AI mode extracts evidence and publishes after double read verification', async () => {
  const html = '<article><h1>Atlas Test Model</h1><p>Atlas Test Model is available today through the API. Released October 20, 2026. Developers can now build with reasoning capabilities.</p></article>';
  let reads = 0;
  const f = makeFixture({
    simulate: true,
    fetchText: async (url, options) => {
      reads++;
      await options.validateUrl(url);
      return { url, text: html };
    },
  });
  const out = await aiReviewCandidates(f);
  assert.equal(reads, 2);
  assert.equal(out.report.mode, 'active');
  assert.equal(out.report.published, 1);
  assert.equal(out.atlas.events.length, 1);
  const record = out.atlas.events[0];
  assert.equal(record.vendor, 'openai');
  assert.equal(record.name, 'Atlas Test Model');
  assert.equal(record.kind, 'API 上线');
  assert.equal(record.date, '2026-10-20');
  assert.equal(record.audit.status, 'verified');
  assert.match(record.audit.method, /AI/);
  assert.equal(record.pipelineReview.mode, 'ai');
  assert.equal(record.pipelineReview.by, 'model-atlas-ai');
  assert.equal(record.pipelineReview.recordHash, recordFingerprint(record));
  assert.equal(out.queue.candidates[0].status, 'published');
  assert.equal(out.queue.candidates[0].aiReview.status, 'published');
});

test('simulated AI mode rejects non-model news and defers insufficient evidence', async () => {
  const nonModelHtml = '<article><h1>OpenAI opens new London office</h1><p>We are hiring engineers and expanding our workspace in London this quarter for enterprise partnerships and events.</p></article>';
  const f1 = makeFixture({
    simulate: true,
    candidate: { title: 'OpenAI opens new London office and hiring drive' },
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: nonModelHtml }; },
  });
  const rejected = await aiReviewCandidates(f1);
  assert.equal(rejected.report.rejected, 1);
  assert.equal(rejected.atlas.events.length, 0);
  assert.equal(rejected.queue.candidates[0].status, 'rejected');
  assert.equal(rejected.queue.candidates[0].aiReview.status, 'rejected');

  const insufficientHtml = '<article><h1>Atlas Test Model</h1><p>Atlas Test Model is currently being evaluated internally and is not available to external developers yet.</p></article>';
  const f2 = makeFixture({
    simulate: true,
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: insufficientHtml }; },
  });
  const deferred = await aiReviewCandidates(f2);
  assert.equal(deferred.report.deferred, 1);
  assert.equal(deferred.atlas.events.length, 0);
  assert.equal(deferred.queue.candidates[0].status, 'deferred');
  assert.equal(deferred.queue.candidates[0].aiReview.status, 'deferred');
});

test('evidence guardrail blocks hallucinated quotes and future historical dates from AI reviewer', async () => {
  const html = '<article><h1>Atlas Test Model</h1><p>Atlas Test Model is available today through the API. Released October 20, 2026. Developers can test it now.</p></article>';
  const text = articleText(html);

  const hallucinatedOut = await aiReviewCandidates(makeFixture({
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: html }; },
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm-v1',
      reason: 'Mock AI decision with hallucinated quote',
      record: { id: 'ai-hallucinated', type: 'event', vendor: 'openai', name: 'Atlas Test Model', kind: 'API 上线', date: '2026-10-20', summary: 'API available.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: hash(text),
        quotes: { modelName: 'Atlas Test Model', eventType: 'Fabricated quote absent from text', eventDate: '2026-10-20' },
        note: 'Attempted hallucinated quote',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(hallucinatedOut.report.rejectedByGuard, 1);
  assert.equal(hallucinatedOut.report.published, 0);
  assert.equal(hallucinatedOut.atlas.events.length, 0);
  assert.equal(hallucinatedOut.queue.candidates[0].status, 'pending');
  assert.equal(hallucinatedOut.queue.candidates[0].aiReview.status, 'rejected_by_guard');

  const futureDateOut = await aiReviewCandidates(makeFixture({
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: html.replace('October 20, 2026', '2099-01-01') }; },
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm-v1',
      reason: 'Mock AI decision with future historical date',
      record: { id: 'ai-future-date', type: 'event', vendor: 'openai', name: 'Atlas Test Model', kind: 'API 上线', date: '2099-01-01', summary: 'API available.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'Atlas Test Model', eventType: 'Atlas Test Model is available today through the API.', eventDate: '2099-01-01' },
        note: 'Future date in history',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(futureDateOut.report.rejectedByGuard, 1);
  assert.equal(futureDateOut.report.published, 0);
  assert.equal(futureDateOut.atlas.events.length, 0);
  assert.equal(futureDateOut.queue.candidates[0].status, 'pending');
  assert.equal(futureDateOut.queue.candidates[0].aiReview.status, 'rejected_by_guard');
});

test('guardrail accepts equivalent Unicode hyphens and skips non-publishable community sources', async () => {
  const html = '<article><h1>Introducing GPT\u20116.3 Astra</h1><p>GPT\u20116.3 Astra is available today through the API. Released December 11, 2026. Developers can now use it.</p></article>';
  const out = await aiReviewCandidates(makeFixture({
    now: new Date('2027-01-01T00:00:00Z'),
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: html }; },
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm-v1',
      reason: 'AI normalized Unicode hyphen to ASCII hyphen',
      record: { id: 'ai-gpt63-astra', type: 'event', vendor: 'openai', name: 'GPT-6.3 Astra', kind: 'API 上线', date: '2026-12-11', summary: 'API available.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'GPT\u20116.3 Astra', eventType: 'GPT-6.3 Astra is available today through the API.', eventDate: 'Released December 11, 2026.' },
        note: 'Official announcement with non-breaking hyphen',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(out.report.published, 1);
  assert.equal(out.report.rejectedByGuard, 0);

  let called = 0;
  const communityRegistry = {
    sources: [{ id: 'community', name: 'Community Feed', vendor: null, sourceType: 'community', evidencePrefixes: ['https://community.example/'] }],
  };
  const skipped = await aiReviewCandidates(makeFixture({
    registry: communityRegistry,
    candidate: { canonicalUrl: 'https://community.example/post', sources: [{ registryId: 'community', url: 'https://community.example/post' }] },
    fetchText: async () => { called++; throw new Error('should not fetch community source'); },
    reviewer: async () => { called++; throw new Error('should not invoke reviewer for community source'); },
  }));
  assert.equal(called, 0);
  assert.equal(skipped.report.skipped, 1);
  assert.equal(skipped.queue.candidates[0].aiReview.code, 'non_publishable_source');
});

test('P0-01: guardrail blocks mismatched event date, truncated negation, and cross-model splicing', async () => {
  const html = '<article><h1>GPT-99</h1><p>Released November 16, 2026. GPT-99 is not available through the API. Claude Opus 4.1 is available today through the API.</p></article>';
  const baseFetch = async (url, options) => { await options.validateUrl(url); return { url, text: html }; };

  const wrongDate = await aiReviewCandidates(makeFixture({
    now: new Date('2026-11-20T00:00:00Z'),
    candidate: { title: 'GPT-99' },
    fetchText: baseFetch,
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm',
      reason: 'Date mismatch exploit',
      record: { id: 'ai-wrong-date', type: 'event', vendor: 'openai', name: 'GPT-99', kind: 'API 上线', date: '2025-01-01', summary: 'API.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'GPT-99', eventType: 'available through the API', eventDate: 'November 16, 2026' },
        note: 'Mismatched date and truncated negation',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(wrongDate.report.published, 0);
  assert.equal(wrongDate.report.rejectedByGuard, 1);

  const truncatedNegation = await aiReviewCandidates(makeFixture({
    now: new Date('2026-11-20T00:00:00Z'),
    candidate: { title: 'GPT-99' },
    fetchText: baseFetch,
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm',
      reason: 'Truncated negation exploit',
      record: { id: 'ai-neg', type: 'event', vendor: 'openai', name: 'GPT-99', kind: 'API 上线', date: '2026-11-16', summary: 'API.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'GPT-99', eventType: 'available through the API', eventDate: 'November 16, 2026' },
        note: 'Truncated negation',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(truncatedNegation.report.published, 0);
  assert.equal(truncatedNegation.report.rejectedByGuard, 1);

  const crossModel = await aiReviewCandidates(makeFixture({
    now: new Date('2026-11-20T00:00:00Z'),
    candidate: { title: 'GPT-99' },
    fetchText: baseFetch,
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm',
      reason: 'Cross model splice',
      record: { id: 'ai-cross', type: 'event', vendor: 'openai', name: 'GPT-99', kind: 'API 上线', date: '2026-11-16', summary: 'API.' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'GPT-99', eventType: 'Claude Opus 4.1 is available today through the API.', eventDate: 'November 16, 2026' },
        note: 'Cross model quote',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(crossModel.report.published, 0);
  assert.equal(crossModel.report.rejectedByGuard, 1);
});

test('P0-01: Today quote requires verified article publication metadata matching record date', async () => {
  const noMetaHtml = '<article><h1>Atlas Test Model</h1><p>Today, we are releasing Atlas Test Model through the API for all developers worldwide.</p></article>';
  const withMetaHtml = `<meta property="article:published_time" content="2026-10-20">${noMetaHtml}`;
  const makeRev = () => async ({ article, source }) => ({
    action: 'publish',
    mode: 'ai',
    aiModel: 'mock-llm',
    reason: 'Today release',
    record: { id: 'ai-today-test', type: 'event', vendor: 'openai', name: 'Atlas Test Model', kind: 'API 上线', date: '2026-10-20', summary: 'API 上线。' },
    evidence: {
      registryId: source.id,
      url: article.url,
      contentHash: article.contentHash,
      quotes: { modelName: 'Atlas Test Model', eventType: 'Today, we are releasing Atlas Test Model through the API', eventDate: 'Today, we are releasing Atlas Test Model' },
      note: 'Today release with metadata',
      checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
    },
  });
  const blocked = await aiReviewCandidates(makeFixture({
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: noMetaHtml }; },
    reviewer: makeRev(),
  }));
  assert.equal(blocked.report.published, 0);
  assert.equal(blocked.report.rejectedByGuard, 1);

  const allowed = await aiReviewCandidates(makeFixture({
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: withMetaHtml }; },
    reviewer: makeRev(),
  }));
  assert.equal(allowed.report.published, 1);
  assert.equal(allowed.queue.candidates[0].review.recordHash, allowed.atlas.events[0].pipelineReview.recordHash);
});

test('P0-02: guardrail blocks voice models and application research papers', async () => {
  const voiceHtml = '<article><h1>Gemini 4 Live</h1><p>Released November 16, 2026. Gemini 4 Live is our real-time voice AI model available today through the API.</p></article>';
  const voiceOut = await aiReviewCandidates(makeFixture({
    now: new Date('2026-11-20T00:00:00Z'),
    atlas: { vendors: [{ id: 'google' }], events: [], forecasts: [] },
    registry: { sources: [{ id: 'google', vendor: 'google', sourceType: 'official', evidencePrefixes: ['https://blog.google/'] }] },
    candidate: { canonicalUrl: 'https://blog.google/gemini-4-live', title: 'Gemini 4 Live', vendor: 'google', sources: [{ registryId: 'google', url: 'https://blog.google/gemini-4-live' }] },
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: voiceHtml }; },
    reviewer: async ({ article, source }) => ({
      action: 'publish',
      mode: 'ai',
      aiModel: 'mock-llm',
      reason: 'Voice release',
      record: { id: 'ai-voice', type: 'event', vendor: 'google', name: 'Gemini 4 Live', kind: 'API 上线', date: '2026-11-16', summary: '实时语音模型。' },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash,
        quotes: { modelName: 'Gemini 4 Live', eventType: 'Gemini 4 Live is our real-time voice AI model available today through the API.', eventDate: 'Released November 16, 2026.' },
        note: 'Voice model',
        checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    }),
  }));
  assert.equal(voiceOut.report.published, 0);
  assert.equal(voiceOut.report.rejectedByGuard, 1);
});

test('P1-04: deferred candidates retry after cooldown expires', async () => {
  const html = '<article><h1>Atlas Test Model</h1><p>Atlas Test Model is available today through the API. Released October 20, 2026. Developers can build with it now.</p></article>';
  let step = 0;
  const reviewer = async ({ article, source }) => {
    step++;
    if (step === 1) return { action: 'defer', mode: 'ai', aiModel: 'mock-llm', reason: '初次证据不足' };
    return {
      action: 'publish', mode: 'ai', aiModel: 'mock-llm', reason: '复审确认发布',
      record: { id: 'ai-retry-ok', type: 'event', vendor: 'openai', name: 'Atlas Test Model', kind: 'API 上线', date: '2026-10-20', summary: 'API 已上线。' },
      evidence: {
        registryId: source.id, url: article.url, contentHash: article.contentHash,
        quotes: { modelName: 'Atlas Test Model', eventType: 'Atlas Test Model is available today through the API.', eventDate: 'Released October 20, 2026.' },
        note: '二次复审通过', checks: { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
      },
    };
  };
  reviewer.reviewKey = 'mock:v1';
  const f1 = makeFixture({
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: html }; },
    reviewer,
  });
  const first = await aiReviewCandidates(f1);
  assert.equal(first.report.deferred, 1);
  assert.equal(first.queue.candidates[0].status, 'deferred');

  // Before 24h retryAfter: skipped by cooldown
  const tooSoon = await aiReviewCandidates({ ...f1, queue: first.queue, atlas: first.atlas, now: new Date(now.getTime() + 6 * 3600_000) });
  assert.equal(tooSoon.report.checked, 0);

  // After 48h: re-enters review and publishes
  const retried = await aiReviewCandidates({ ...f1, queue: first.queue, atlas: first.atlas, now: new Date(now.getTime() + 48 * 3600_000) });
  assert.equal(retried.report.checked, 1);
  assert.equal(retried.report.published, 1);
  assert.equal(retried.atlas.events.length, 1);
});

test('P1-05: non-publishable community sources never steal maxCandidates slots from official items', async () => {
  const mixedRegistry = {
    sources: [
      { id: 'official', name: 'OpenAI News', vendor: 'openai', sourceType: 'official', evidencePrefixes: ['https://openai.com/index/'] },
      { id: 'community', name: 'Community Feed', vendor: null, sourceType: 'community', evidencePrefixes: ['https://community.example/'] },
    ],
  };
  const commCandidates = Array.from({ length: 5 }, (_, i) => ({
    id: `comm-${i}`, canonicalUrl: `https://community.example/post-${i}`, title: `GPT-7 launch rumor ${i}`, vendor: 'openai', status: 'pending',
    publishedAt: '2026-10-22', sources: [{ registryId: 'community', url: `https://community.example/post-${i}` }],
  }));
  const officialCandidate = {
    id: 'off-1', canonicalUrl: officialUrl, title: 'OpenAI note', vendor: 'openai', status: 'pending',
    publishedAt: '2026-10-20', sources: [{ registryId: 'official', url: officialUrl }],
  };
  const reviewed = [];
  const out = await aiReviewCandidates(makeFixture({
    registry: mixedRegistry,
    queue: { schemaVersion: 1, candidates: [...commCandidates, officialCandidate], runs: [] },
    maxCandidates: 1,
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: '<article><h1>OpenAI note</h1><p>Long enough body text for testing candidate scheduling without stealing slots.</p></article>' }; },
    reviewer: async ({ candidate }) => { reviewed.push(candidate.id); return { action: 'defer', mode: 'ai', aiModel: 'mock', reason: '无发布' }; },
  }));
  assert.deepEqual(reviewed, ['off-1']);
  assert.equal(out.report.skipped, 5);
  assert.equal(out.report.deferred, 1);
});

test('P1-07: fatal AI auth failure aborts remaining candidates without poisoning them as source_unavailable', async () => {
  const c1 = { id: 'c1', canonicalUrl: 'https://openai.com/index/a', title: 'GPT-7 A', vendor: 'openai', status: 'pending', sources: [{ registryId: 'official', url: 'https://openai.com/index/a' }] };
  const c2 = { id: 'c2', canonicalUrl: 'https://openai.com/index/b', title: 'GPT-7 B', vendor: 'openai', status: 'pending', sources: [{ registryId: 'official', url: 'https://openai.com/index/b' }] };
  let reviewerCalls = 0;
  const out = await aiReviewCandidates(makeFixture({
    queue: { schemaVersion: 1, candidates: [c1, c2], runs: [] },
    concurrency: 1,
    fetchText: async (url, options) => { await options.validateUrl(url); return { url, text: '<article><h1>GPT-7</h1><p>Long enough body text for testing fatal auth error short-circuiting across batch items.</p></article>' }; },
    reviewer: async () => {
      reviewerCalls++;
      const err = new Error('阿里云 HTTP 401');
      err.status = 401;
      err.code = 'ai_auth_failed';
      err.fatal = true;
      throw err;
    },
  }));
  assert.equal(reviewerCalls, 1);
  assert.equal(out.report.fatalError?.code, 'ai_auth_failed');
  assert.equal(out.queue.candidates[0].aiReview, undefined);
  assert.equal(out.queue.candidates[1].aiReview, undefined);
});
