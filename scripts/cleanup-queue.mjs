import fs from 'node:fs';
import { cleanupQueue } from './lib/queue-cleanup.mjs';
import { readJson, writeJsonAtomic } from './lib/shared.mjs';

const root = new URL('../', import.meta.url);
const read = path => readJson(new URL(path, root));
const dryRun = process.argv.includes('--dry-run');
const queue = read('review/queue.json');
const before = JSON.stringify(queue).length;
const result = cleanupQueue({ queue, registry: read('public/data/sources.json') });
const after = JSON.stringify(result.queue).length;
if (!dryRun && result.report.archived > 0) {
  writeJsonAtomic(new URL('review/queue.json', root), result.queue);
}
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## 队列清理\n检查 ${result.report.checked} 条待审线索，归档 ${result.report.archived} 条。\n`);
console.log(JSON.stringify({ dryRun, ...result.report, sizeBefore: before, sizeAfter: after }, null, 2));
