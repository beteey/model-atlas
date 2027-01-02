import fs from 'node:fs';
import { aiReviewCandidates } from './lib/review.mjs';
import { loadLocalEnv, aliyunConfig, createAliyunReviewer } from './lib/aliyun.mjs';
import { readJson, validateAndCommitDrafts } from './lib/shared.mjs';
loadLocalEnv();

const root = new URL('../', import.meta.url);
const read = path => readJson(new URL(path, root));
const dryRun = process.argv.includes('--dry-run');
const simulate = process.argv.includes('--simulate') || process.env.AI_REVIEW_SIMULATE === 'true';
const writePlaceholder = process.argv.includes('--write-placeholder');
const reviewer = !simulate && process.env.DASHSCOPE_API_KEY?.trim() ? createAliyunReviewer(aliyunConfig()) : undefined;
const maxCandidates = Number(process.env.AI_REVIEW_LIMIT || 24);

const atlas = read('public/data/atlas.json');
const queue = read('review/queue.json');
const registry = read('public/data/sources.json');
const site = read('public/data/site.json');

const result = await aiReviewCandidates({
  queue,
  atlas,
  registry,
  simulate,
  reviewer,
  maxCandidates,
  epochStart: site.epochStart,
});

const { published, rejected, deferred, failed, skipped, rejectedByGuard, fatalError } = result.report;
const hasRealQueueChanges = published + rejected + deferred + failed + skipped + rejectedByGuard > 0;
validateAndCommitDrafts({
  root,
  atlas: result.atlas,
  queue: result.queue,
  commitAtlas: published > 0,
  commitQueue: hasRealQueueChanges || writePlaceholder,
  dryRun,
  draftPrefix: 'review-draft',
});

const publishedFlag = !dryRun && published > 0;
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `published=${publishedFlag}\nmode=${result.report.mode}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const r = result.report;
  const fatalNote = r.fatalError ? `\n> ⚠ 审核中断：${r.fatalError.code} — ${r.fatalError.reason}\n` : '';
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n## AI 审核（${r.mode === 'placeholder' ? '模拟占位' : simulate ? '规则模拟' : '阿里云真实模型'}）\n处理 ${r.checked} 条候选：通过发布 ${r.published} 条，忽略 ${r.rejected} 条，暂缓 ${r.deferred} 条，模拟占位 ${r.placeholder} 条，门禁拦截 ${r.rejectedByGuard} 条，跳过 ${r.skipped} 条，失败 ${r.failed} 条。${fatalNote}\n`,
  );
}
console.log(JSON.stringify({ dryRun, simulate, ...result.report }, null, 2));

const processedNonSkipped = result.report.checked - skipped;
if (fatalError || (processedNonSkipped > 0 && failed === processedNonSkipped && published + rejected + deferred === 0)) {
  process.exitCode = 1;
}
