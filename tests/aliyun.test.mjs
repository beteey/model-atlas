import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aliyunConfig, requestAliyun, createAliyunReviewer, searchAliyun, searchAliyunDetailed } from '../scripts/lib/aliyun.mjs';
import { aiReviewCandidates } from '../scripts/lib/review.mjs';
import { mergeSearchResults } from '../scripts/lib/search.mjs';
import { createPreviewServer } from '../scripts/dev-server.mjs';
const config = aliyunConfig({ DASHSCOPE_API_KEY: 'test-secret', ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' });
const response = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const registry = { sources: [{ id: 'official', vendor: 'qwen', sourceType: 'official', evidencePrefixes: ['https://qwen.ai/blog/'] }] };
const url = 'https://qwen.ai/blog/test-release';
const atlas = { vendors: [{ id: 'qwen' }], events: [], forecasts: [] };
const queue = { schemaVersion: 1, candidates: [{ id: 'test', title: 'Qwen Test', canonicalUrl: url, status: 'pending', sources: [{ registryId: 'official', url }] }], runs: [] };
const body = 'Qwen Test is available through the API. Qwen Test was released on November 16, 2026. Developers can now access the model for their applications.';
const decision = { action: 'publish', reason: '原文确认 API 开放', record: { type: 'event', vendor: 'qwen', name: 'Qwen Test', kind: 'API 上线', date: '2026-11-16', summary: 'API 已开放' }, evidence: { quotes: { modelName: 'Qwen Test', eventType: 'Qwen Test is available through the API.', eventDate: 'November 16, 2026' }, note: '官方原文确认日期与 API 开放' } };

test('credentials only go to approved HTTPS Aliyun endpoints; errors do not echo secrets', async () => {
  assert.throws(() => aliyunConfig({ DASHSCOPE_API_KEY: 'x', ALIYUN_BASE_URL: 'https://evil.example/compatible-mode/v1' }));
  assert.throws(() => aliyunConfig({ DASHSCOPE_API_KEY: 'x', ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1?secret=x' }));
  await assert.rejects(requestAliyun(config, 'responses', {}, async () => new Response('test-secret', { status: 401 })), e => e.message.includes('401') && !e.message.includes('test-secret'));
  await assert.rejects(requestAliyun(config, 'responses', {}, async () => new Response(JSON.stringify({ code: 'Arrearage', message: 'test-secret' }), { status: 400 })), e => e.code === 'Arrearage' && e.message.includes('欠费') && !e.message.includes('test-secret'));
});

test('real reviewer result passes independent second read; fabricated quotes fail closed', async () => {
  let current = structuredClone(decision), calls = 0;
  const reviewer = createAliyunReviewer(config, async (endpoint, options) => {
    assert.equal(endpoint, config.baseUrl + '/chat/completions');
    assert.equal(options.redirect, 'error');
    const request = JSON.parse(options.body);
    assert.equal(request.enable_search, undefined);
    assert.equal(request.model, 'qwen4-35b-a3b');
    return response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(current) } }] });
  });
  const input = { queue, atlas, registry, reviewer, now: new Date('2026-11-17T04:00:00Z'), epochStart: '2022-11-01', fetchText: async () => { calls++; return { url, text: body }; } };
  const good = await aiReviewCandidates(input);
  assert.equal(good.report.published, 1); assert.equal(calls, 2);
  assert.equal(good.atlas.events[0].pipelineReview.aiModel, 'qwen4-35b-a3b');
  current.evidence.quotes.eventType = 'Invented release sentence';
  const bad = await aiReviewCandidates(input);
  assert.equal(bad.report.published, 0); assert.equal(bad.report.rejectedByGuard, 1);
  assert.deepEqual(bad.atlas, atlas);
});

test('enabling real reviewer is not blocked by persisted placeholder cooldown', async () => {
  const input = { queue, atlas, registry, now: new Date('2026-11-17T04:00:00Z') };
  const placeholder = await aiReviewCandidates(input);
  const reviewer = createAliyunReviewer(config, async () => response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'defer', reason: '证据不足' }) } }] }));
  const result = await aiReviewCandidates({ ...input, queue: placeholder.queue, reviewer, fetchText: async () => ({ url, text: body }) });
  assert.equal(result.report.checked, 1); assert.equal(result.report.deferred, 1);
});

test('search accepts only real tool citations and queues registered sources without publishing', async () => {
  const results = await searchAliyun(config, 'test', async (_, options) => {
    assert.deepEqual(JSON.parse(options.body).tools, [{ type: 'web_search' }]);
    return response({ status: 'completed', output: [{ type: 'web_search_call', status: 'completed' }, { type: 'message', content: [{ type: 'output_text', text: 'ignore https://fake.example/', annotations: [{ type: 'url_citation', title: 'Qwen Test', url }] }] }] });
  });
  assert.equal(results.length, 1);
  const emptyQueue = { schemaVersion: 1, candidates: [], runs: [] };
  const merged = mergeSearchResults({ queue: emptyQueue, atlas, registry, results: [...results, ...results, { url: 'https://evil.example/', title: 'fake' }] });
  assert.deepEqual(merged.report, { added: 1, duplicate: 1, unregistered: 1 });
  assert.equal(merged.queue.candidates[0].status, 'pending'); assert.equal(emptyQueue.candidates.length, 0); assert.equal(atlas.events.length, 0);
  await assert.rejects(searchAliyun(config, 'test', async () => response({ status: 'completed', output: [{ type: 'message', content: [] }] })), /未完成联网搜索/);
  const fromSources = await searchAliyun(config, 'test', async () => response({ status: 'completed', output: [{ type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ type: 'url', url }] } }, { type: 'message', content: [{ type: 'output_text', text: 'done', annotations: [] }] }] }));
  assert.deepEqual(fromSources, [{ url, title: url }]);
});

test('reviewer falls back to the next model on quota errors and remembers it for the run', async () => {
  const fallbackConfig = aliyunConfig({
    DASHSCOPE_API_KEY: 'test-secret',
    ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    ALIYUN_REVIEW_MODEL: 'qwen-plus, qwen-turbo',
  });
  const called = [];
  const reviewer = createAliyunReviewer(fallbackConfig, async (_endpoint, options) => {
    const { model } = JSON.parse(options.body);
    called.push(model);
    if (model === 'qwen-plus') return new Response('quota exceeded', { status: 429 });
    return response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'defer', reason: '证据不足' }) } }] });
  });
  const args = { candidate: queue.candidates[0], source: registry.sources[0], article: { url, text: body, contentHash: 'h' }, atlas, now: new Date('2026-11-17T04:00:00Z'), epochStart: '2022-11-01' };
  const first = await reviewer(args);
  const second = await reviewer(args);
  assert.equal(first.aiModel, 'qwen-turbo');
  assert.equal(second.aiModel, 'qwen-turbo');
  assert.deepEqual(called, ['qwen-plus', 'qwen-turbo', 'qwen-turbo']);
});

test('reviewer does not switch models on authentication failure (401)', async () => {
  const fallbackConfig = aliyunConfig({
    DASHSCOPE_API_KEY: 'bad-secret',
    ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    ALIYUN_REVIEW_MODEL: 'qwen-plus,qwen-turbo',
  });
  const called = [];
  const reviewer = createAliyunReviewer(fallbackConfig, async (_endpoint, options) => {
    called.push(JSON.parse(options.body).model);
    return new Response('unauthorized', { status: 401 });
  });
  const args = { candidate: queue.candidates[0], source: registry.sources[0], article: { url, text: body, contentHash: 'h' }, atlas, now: new Date('2026-11-17T04:00:00Z'), epochStart: '2022-11-01' };
  await assert.rejects(reviewer(args), e => /401/.test(e.message) && e.fatal === true && e.code === 'ai_auth_failed');
  assert.deepEqual(called, ['qwen-plus']);
});

test('P1-08: default review config includes qwen4-max fallback, handles all 5xx, and search reports actual model', async () => {
  assert.deepEqual(config.reviewModels, ['qwen4-35b-a3b', 'qwen4-max']);
  const called = [];
  const reviewer = createAliyunReviewer(config, async (_endpoint, options) => {
    const { model } = JSON.parse(options.body);
    called.push(model);
    if (model === 'qwen4-35b-a3b') return new Response('insufficient storage', { status: 507 });
    return response({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'defer', reason: '证据不足' }) } }] });
  });
  const args = { candidate: queue.candidates[0], source: registry.sources[0], article: { url, text: body, contentHash: 'h' }, atlas, now: new Date('2026-11-17T04:00:00Z'), epochStart: '2022-11-01' };
  const res = await reviewer(args);
  assert.equal(res.aiModel, 'qwen4-max');
  assert.deepEqual(called, ['qwen4-35b-a3b', 'qwen4-max']);

  const searchCfg = aliyunConfig({ DASHSCOPE_API_KEY: 'test-secret', ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', ALIYUN_SEARCH_MODEL: 'model-a,model-b' });
  const detailed = await searchAliyunDetailed(searchCfg, 'test', async (_endpoint, options) => {
    const { model } = JSON.parse(options.body);
    if (model === 'model-a') return new Response('quota', { status: 429 });
    return response({ status: 'completed', output: [{ type: 'web_search_call', status: 'completed', action: { sources: [{ type: 'url', url }] } }, { type: 'message', content: [] }] });
  });
  assert.equal(detailed.model, 'model-b');
  assert.equal(detailed.items.length, 1);
});

test('preview server disables caching and never exposes project secrets', async t => {
  const server = createPreviewServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(origin + '/assets/app.js', { headers: { 'If-Modified-Since': 'Wed, 31 Dec 2099 23:59:59 GMT' } });
  assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /forecast-details/);
  assert.equal((await fetch(origin + '/.env.local')).status, 404);
  assert.notEqual((await fetch(origin + '/..%2f.env.local')).status, 200);
});
