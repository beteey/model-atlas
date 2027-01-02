import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const baseAtlas = () => JSON.parse(fs.readFileSync(new URL('public/data/atlas.json', root), 'utf8'));
const baseQueue = () => JSON.parse(fs.readFileSync(new URL('review/queue.json', root), 'utf8'));

function runValidate(atlas, queue) {
  const dir = mkdtempSync(join(tmpdir(), 'model-atlas-val-'));
  try {
    const atlasPath = join(dir, 'atlas.json');
    const queuePath = join(dir, 'queue.json');
    fs.writeFileSync(atlasPath, JSON.stringify(atlas));
    fs.writeFileSync(queuePath, JSON.stringify(queue));
    return spawnSync(process.execPath, ['scripts/validate.mjs'], {
      cwd: root,
      env: { ...process.env, ATLAS_FILE: atlasPath, QUEUE_FILE: queuePath },
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('P0-03 & P1-13: validate.mjs rejects missing receipt, media verified event, empty AI quote, missing forecast fields, and orphan published queue items', () => {
  const ok = runValidate(baseAtlas(), baseQueue());
  assert.equal(ok.status, 0, ok.stderr);

  const missingReceipt = baseAtlas();
  const aiEvent = missingReceipt.events.find(e => e.id.startsWith('ai-'));
  assert.ok(aiEvent);
  delete aiEvent.pipelineReview;
  assert.notEqual(runValidate(missingReceipt, baseQueue()).status, 0);

  const mediaEvent = baseAtlas();
  mediaEvent.events[0].sourceType = 'media';
  assert.notEqual(runValidate(mediaEvent, baseQueue()).status, 0);

  const emptyQuote = baseAtlas();
  const aiRec = emptyQuote.events.find(e => e.pipelineReview?.mode === 'ai');
  aiRec.pipelineReview.quotes.eventType = '';
  assert.notEqual(runValidate(emptyQuote, baseQueue()).status, 0);

  const badForecast = baseAtlas();
  badForecast.forecasts[0].name = '';
  badForecast.forecasts[0].status = '';
  assert.notEqual(runValidate(badForecast, baseQueue()).status, 0);

  const orphanQueue = baseQueue();
  orphanQueue.candidates.push({ id: 'orphan-pub', canonicalUrl: 'https://openai.com/index/x', status: 'published', review: { recordId: 'non-existent-id' } });
  assert.notEqual(runValidate(baseAtlas(), orphanQueue).status, 0);
});
