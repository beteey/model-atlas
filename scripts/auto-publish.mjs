import fs from 'node:fs';
import { autoReviewCandidates } from './lib/auto-publish.mjs';
import { readJson, validateAndCommitDrafts } from './lib/shared.mjs';

const root = new URL('../', import.meta.url);
const read = path => readJson(new URL(path, root));
const dryRun = process.argv.includes('--dry-run');
const atlas = read('public/data/atlas.json');
const result = await autoReviewCandidates({
  queue: read('review/queue.json'),
  atlas,
  registry: read('public/data/sources.json'),
  epochStart: read('public/data/site.json').epochStart,
  maxCandidates: Number(process.env.AUTO_REVIEW_LIMIT || 24),
});

validateAndCommitDrafts({
  root,
  atlas: result.atlas,
  queue: result.queue,
  commitAtlas: result.report.published > 0,
  commitQueue: true,
  dryRun,
  draftPrefix: 'auto-draft',
});

const published = !dryRun && result.report.published > 0;
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `published=${published}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const r = result.report;
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## 官网自动核验\n读取 ${r.checked} 条官网线索，通过 ${r.published} 条，已收录 ${r.duplicates} 条，待 AI 审核 ${r.needsReview} 条，抓取失败 ${r.failed} 条。未来预测和不确定信息不会自动发布。\n`);
}
const added = result.atlas.events.filter(e => !atlas.events.some(old => old.id === e.id));
console.log(JSON.stringify({ dryRun, ...result.report, releases: added.map(e => ({ name: e.name, date: e.date, kind: e.kind, url: e.url, evidence: e.pipelineReview.quotes, dateBasis: e.pipelineReview.dateBasis })) }, null, 2));
