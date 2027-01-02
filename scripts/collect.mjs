import fs from 'node:fs';
import { collectCandidates } from './lib/collect.mjs';
import { readJson, writeJsonAtomic } from './lib/shared.mjs';

const root = new URL('../', import.meta.url);
const read = path => readJson(new URL(path, root));
const registry = read('public/data/sources.json');
const result = await collectCandidates({ registry, atlas: read('public/data/atlas.json'), queue: read('review/queue.json') });
writeJsonAtomic(new URL('review/queue.json', root), result.queue);

// Track consecutive failures across recent collection runs to flag silently broken sources.
const collectRuns = (result.queue.runs || []).filter(r => Array.isArray(r.sources));
const consecutiveFailures = [];
for (const src of result.report.sources) {
  if (src.status !== 'failed') continue;
  let streak = 0;
  for (let i = collectRuns.length - 1; i >= 0; i--) {
    const entry = collectRuns[i].sources.find(x => x.id === src.id);
    if (entry?.status === 'failed') streak++;
    else break;
  }
  const meta = registry.sources.find(x => x.id === src.id);
  if (streak >= 5 || meta?.sourceType === 'official') {
    consecutiveFailures.push({ id: src.id, official: meta?.sourceType === 'official', streak, error: src.error || '' });
  }
}

console.log(JSON.stringify({ ...result.report, consecutiveFailures }, null, 2));
for (const item of consecutiveFailures) {
  console.warn(`::warning::信源 ${item.id}（${item.official ? '官网' : '非官网'}）已连续失败 ${item.streak} 次：${item.error}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const warnBlock = consecutiveFailures.length
    ? `\n\n### ⚠ 重点/连续失效信源\n` + consecutiveFailures.map(f => `- \`${f.id}\`${f.official ? '（官网）' : ''}：连续失败 ${f.streak} 次（${f.error}）`).join('\n')
    : '';
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## 采集结果\n新增 ${result.report.added} 条候选，失败 ${result.report.failed} 个入口。全部保持待审核，正式数据未修改。\n\n|入口|状态|\n|---|---|\n` +
      result.report.sources.map(s => `|${String(s.id || s.sourceId || '').replaceAll('|', '')}|${s.status}|`).join('\n') +
      warnBlock,
  );
}
// Persist failure details too; the workflow reports an outage after committing the queue.
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `outage=${result.report.sources.every(s => !['ok', 'empty'].includes(s.status))}\n`);
