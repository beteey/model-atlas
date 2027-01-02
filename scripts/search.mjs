import { loadLocalEnv, aliyunConfig, searchAliyunDetailed } from './lib/aliyun.mjs';
import { mergeSearchResults } from './lib/search.mjs';
import { isForecastActive, readJson, today, writeJsonAtomic } from './lib/shared.mjs';
loadLocalEnv();

const root = new URL('../', import.meta.url);
const read = p => readJson(new URL(p, root));
const config = aliyunConfig();
const atlas = read('public/data/atlas.json'), registry = read('public/data/sources.json');
const queue = read('review/queue.json');
const dryRun = process.argv.includes('--dry-run');
const at = process.argv.indexOf('--query');
if (at >= 0 && (!process.argv[at + 1] || process.argv[at + 1].startsWith('--'))) throw new Error('--query 后需要查询词');
const limit = Number(process.env.AI_SEARCH_LIMIT || 3);
if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw new Error('AI_SEARCH_LIMIT 必须为 1–12');

const todayStr = today();
const open = atlas.forecasts.filter(f => isForecastActive(f, todayStr));
// Rotate active forecasts so a bounded scheduled run does not always search the first entries.
const offset = open.length ? Math.floor(Date.now() / 1_800_000) % open.length : 0;
const ordered = [...open.slice(offset), ...open.slice(0, offset)];
const queries = at >= 0 ? [process.argv[at + 1]] : ordered.slice(0, Math.max(0, limit - 2)).map(f => `${f.name} 最新官方发布公告 发布日期 截至 ${todayStr}`);
if (at < 0) {
  queries.push(`截至 ${todayStr} 最近七天大语言模型新发布 官方公告 OpenAI Anthropic Google Qwen DeepSeek Kimi GLM MiniMax`);
  if (queries.length < limit) {
    queries.push(`截至 ${todayStr} 最近十四天视频生成模型新发布 官方公告 Sora Veo Wan Seedance Kling Hailuo Runway`);
  }
}

let next = queue;
const reports = [];
const exhausted = new Set();
const usedModels = new Set();
for (const query of queries) {
  try {
    const { model, items } = await searchAliyunDetailed(config, query, fetch, exhausted);
    usedModels.add(model);
    const merged = mergeSearchResults({ queue: next, atlas, registry, results: items });
    next = merged.queue;
    reports.push({ query, status: 'ok', model, ...merged.report });
  } catch (e) {
    reports.push({ query, status: 'failed', code: e.code || 'search_failed', reason: e.message });
    if (e.fatal) break;
  }
}
if (!dryRun && reports.some(r => r.status === 'ok')) {
  next.runs = [...next.runs, { method: 'aliyun-web-search', startedAt: new Date().toISOString(), reports }].slice(-100);
  writeJsonAtomic(new URL('review/queue.json', root), next);
}
console.log(JSON.stringify({ dryRun, models: config.searchModels, usedModels: [...usedModels], reports }, null, 2));
if (reports.every(r => r.status === 'failed')) process.exitCode = 1;
