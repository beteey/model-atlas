import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { aiReviewCandidates } from './lib/review.mjs';
import { loadLocalEnv, aliyunConfig, createAliyunReviewer } from './lib/aliyun.mjs';
loadLocalEnv();

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(fs.readFileSync(new URL(path, root), 'utf8'));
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

const draft = new URL('review/atlas-draft.json', root);
try {
  fs.writeFileSync(draft, JSON.stringify(result.atlas, null, 2) + '\n');
  const checked = spawnSync(process.execPath, ['scripts/validate.mjs'], {
    cwd: root,
    env: { ...process.env, ATLAS_FILE: draft.pathname },
    stdio: 'inherit',
  });
  if (checked.status !== 0) throw new Error('拟发布数据校验失败，没有写入正式数据');

  const { published, rejected, deferred, failed, rejectedByGuard } = result.report;
  const hasRealQueueChanges = published + rejected + deferred + failed + rejectedByGuard > 0;
  if (!dryRun) {
    if (published > 0) fs.renameSync(draft, new URL('public/data/atlas.json', root));
    if (hasRealQueueChanges || writePlaceholder) {
      fs.writeFileSync(new URL('review/queue.json.tmp', root), JSON.stringify(result.queue, null, 2) + '\n');
      fs.renameSync(new URL('review/queue.json.tmp', root), new URL('review/queue.json', root));
    }
  }
} finally {
  fs.rmSync(draft, { force: true });
}

const publishedFlag = !dryRun && result.report.published > 0;
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `published=${publishedFlag}\nmode=${result.report.mode}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const r = result.report;
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n## AI 审核（${r.mode === 'placeholder' ? '模拟占位' : simulate ? '规则模拟' : '阿里云真实模型'}）\n处理 ${r.checked} 条候选：通过发布 ${r.published} 条，忽略 ${r.rejected} 条，暂缓 ${r.deferred} 条，模拟占位 ${r.placeholder} 条，门禁拦截 ${r.rejectedByGuard} 条，跳过 ${r.skipped} 条，抓取失败 ${r.failed} 条。\n`,
  );
}
console.log(JSON.stringify({ dryRun, simulate, ...result.report }, null, 2));
