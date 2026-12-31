import fs from 'node:fs';
import { loadLocalEnv, aliyunConfig, searchAliyun } from './lib/aliyun.mjs';
import { mergeSearchResults } from './lib/search.mjs';
import { today } from './lib/review.mjs';
loadLocalEnv();
const root = new URL('../', import.meta.url);
const read = p => JSON.parse(fs.readFileSync(new URL(p, root), 'utf8'));
const config = aliyunConfig();
const atlas = read('public/data/atlas.json'), registry = read('public/data/sources.json');
const queue = read('review/queue.json');
const dryRun = process.argv.includes('--dry-run');
const at = process.argv.indexOf('--query');
if (at >= 0 && (!process.argv[at + 1] || process.argv[at + 1].startsWith('--'))) throw new Error('--query 后需要查询词');
const limit = Number(process.env.AI_SEARCH_LIMIT || 3);
if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw new Error('AI_SEARCH_LIMIT 必须为 1–12');
const open = atlas.forecasts.filter(f => !['已发布', '已取消', '取消'].includes(f.status));
// Rotate unresolved forecasts so a bounded scheduled run does not always search the first entries.
const offset = open.length ? Math.floor(Date.now() / 1_800_000) % open.length : 0;
const ordered = [...open.slice(offset), ...open.slice(0, offset)];
const queries = at >= 0 ? [process.argv[at + 1]] : ordered.slice(0, Math.max(0, limit - 1)).map(f => `${f.name} 最新官方发布公告 发布日期 截至 ${today()}`);
if (at < 0) queries.push(`截至 ${today()} 最近七天大语言模型新发布 官方公告 OpenAI Anthropic Google Qwen DeepSeek Kimi GLM`);
let next = queue; const reports = []; const exhausted = new Set();
for (const query of queries) {
  try {
    const results = await searchAliyun(config, query, fetch, exhausted);
    const merged = mergeSearchResults({ queue: next, atlas, registry, results });
    next = merged.queue; reports.push({ query, status: 'ok', ...merged.report });
  } catch (e) { reports.push({ query, status: 'failed', reason: e.message }); }
}
if (!dryRun && reports.some(r => r.status === 'ok')) {
  next.runs = [...next.runs, { method: 'aliyun-web-search', startedAt: new Date().toISOString(), reports }].slice(-100);
  const temp = new URL('review/queue.json.tmp', root);
  fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n'); fs.renameSync(temp, new URL('review/queue.json', root));
}
console.log(JSON.stringify({ dryRun, model: config.searchModel, models: config.searchModels, reports }, null, 2));
if (reports.every(r => r.status === 'failed')) process.exitCode = 1;
