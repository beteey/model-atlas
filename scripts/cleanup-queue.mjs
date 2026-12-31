import fs from 'node:fs';
import { cleanupQueue } from './lib/queue-cleanup.mjs';

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(fs.readFileSync(new URL(path, root), 'utf8'));
const dryRun = process.argv.includes('--dry-run');
const queue = read('review/queue.json');
const before = JSON.stringify(queue).length;
const result = cleanupQueue({ queue, registry: read('public/data/sources.json') });
const after = JSON.stringify(result.queue).length;
if (!dryRun && result.report.archived > 0) {
  const temp = new URL('review/queue.json.tmp', root);
  fs.writeFileSync(temp, JSON.stringify(result.queue, null, 2) + '\n');
  fs.renameSync(temp, new URL('review/queue.json', root));
}
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n## 队列清理\n检查 ${result.report.checked} 条待审线索，归档 ${result.report.archived} 条。\n`);
console.log(JSON.stringify({ dryRun, ...result.report, sizeBefore: before, sizeAfter: after }, null, 2));
