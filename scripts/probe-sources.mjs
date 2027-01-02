#!/usr/bin/env node
/**
 * 礼貌探测信源：复用正式采集传输层与解析逻辑，只读公开 RSS / 列表页，限并发，不绕过 403。
 * 用法：node scripts/probe-sources.mjs
 */
import fs from 'node:fs';
import { fetchSourceText, parseFeed, parseWebList } from './lib/collect.mjs';
import { readJson, runPool } from './lib/shared.mjs';

const CONCURRENCY = 3;
const registry = readJson(new URL('../public/data/sources.json', import.meta.url));
const jobs = registry.sources.filter(s => s.url && ['rss', 'web_list'].includes(s.kind));

async function probe(job) {
  const out = { id: job.id, name: job.name, vendor: job.vendor, kind: job.kind, status: job.status, url: job.url, http: 0, error: null, items: 0, samples: [], verdict: 'fail', reason: '' };
  try {
    const res = await fetchSourceText(job.url, {
      validateUrl: url => {
        if (new URL(url).origin !== new URL(job.url).origin) throw new Error('cross_origin_redirect');
      },
    });
    out.http = res.status;
    if (job.kind === 'rss') {
      const items = parseFeed(res.text, res.url);
      out.items = items.length;
      out.samples = items.slice(0, 3).map(x => ({ title: x.title, link: x.url, date: x.publishedAt }));
      out.verdict = items.length ? 'ok' : 'empty';
      out.reason = items.length ? `RSS/Atom 解析到 ${items.length} 条` : '像 feed 但未解析出条目';
    } else {
      const items = parseWebList(res.text, job, res.url);
      out.items = items.length;
      out.samples = items.slice(0, 5).map(x => ({ title: x.title, link: x.url, date: null }));
      const looksSpa = res.text.length < 8000 && /__NEXT_DATA__|id="root"|id="app"/i.test(res.text) && !items.length;
      if (items.length >= 2) { out.verdict = 'ok'; out.reason = `列表页解析到 ${items.length} 条链接`; }
      else if (items.length === 1) { out.verdict = 'weak'; out.reason = '仅解析到 1 条链接'; }
      else if (looksSpa) { out.verdict = 'needs_render'; out.reason = '疑似纯前端渲染页，静态 HTML 无文章链接'; }
      else { out.verdict = 'empty'; out.reason = '未匹配到允许前缀下的文章链接'; }
    }
  } catch (error) {
    out.http = error.status || 0;
    out.error = String(error.message || error);
    if (out.http === 401 || out.http === 403) { out.verdict = 'blocked'; out.reason = `HTTP ${out.http}（礼貌停止）`; }
    else if (out.http === 404) { out.verdict = 'missing'; out.reason = 'HTTP 404'; }
    else { out.verdict = 'fail'; out.reason = out.error; }
  }
  await new Promise(r => setTimeout(r, 300));
  return out;
}

const results = await runPool(jobs, CONCURRENCY, probe);
const order = { ok: 0, weak: 1, empty: 2, needs_render: 3, missing: 4, blocked: 5, fail: 6 };
results.sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9) || a.id.localeCompare(b.id));

const summary = {
  probedAt: new Date().toISOString(),
  total: results.length,
  byVerdict: Object.fromEntries(['ok', 'weak', 'empty', 'needs_render', 'missing', 'blocked', 'fail'].map(k => [k, results.filter(r => r.verdict === k).length])),
  results,
};

const outPath = new URL('../tmp/source-probe-report.json', import.meta.url);
fs.mkdirSync(new URL('../tmp', import.meta.url), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');

console.log(`探测完成 ${summary.total} 条 @ ${summary.probedAt}`);
console.log('统计:', summary.byVerdict, '\n');
for (const r of results) {
  const flag = { ok: '✓', weak: '~', empty: '○', needs_render: '◐', missing: '?', blocked: '✗', fail: '✗' }[r.verdict] || '?';
  console.log(`${flag} [${r.verdict}] ${r.id}  HTTP ${r.http}  items=${r.items}  ${r.reason}`);
  if (r.samples?.[0]) console.log(`    例: ${r.samples[0].title?.slice(0, 70) || r.samples[0].link}`);
}
console.log(`\n完整报告: ${outPath.pathname}`);
