import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export const FORECAST_DONE = ['已发布', '已取消', '取消'];
export const FORECAST_CLOSED = [...FORECAST_DONE, '发布暂缓', '已暂停', '已过期'];
export const STALE_FORECAST_DAYS = 30;
const DAY_MS = 86_400_000;

export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const normalize = s => String(s || '').replace(/\s+/g, ' ').trim();
export const normalizeMatch = s => normalize(s)
  .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
  .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
  .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
  .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
export const modelKey = name => normalizeMatch(name).toLowerCase().replace(/[\s_\-/]+/g, '');
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
export const validDay = d => (validDate(d) ? d : null);

export function articleText(html) {
  let body = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const article = body.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  // Article headers often hold the model name and publication date; keep those as evidence.
  body = (article || body).replace(/<(nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  if (!article) body = body.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ');
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return normalize(body.replace(/<[^>]*>/g, ' ').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, key) => {
    if (entities[key]) return entities[key];
    const n = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }));
}

export function extractDatesFromText(text) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const src = String(text || '');
  const found = [];
  for (const m of src.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})(?:T[\d:.+-]+Z?)?/g)) {
    const value = validDay(`${m[1]}-${m[2]}-${m[3]}`);
    found.push({ value, quote: m[0] });
  }
  const english = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi;
  for (const m of src.matchAll(english)) {
    const month = String(months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0');
    const value = validDay(`${m[3]}-${month}-${m[2].padStart(2, '0')}`);
    found.push({ value, quote: m[0] });
  }
  for (const m of src.matchAll(/(20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日/g)) {
    const value = validDay(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
    found.push({ value, quote: m[0] });
  }
  return found;
}

export function canonicalizeUrl(raw, base) {
  const url = new URL(String(raw || '').trim(), base);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('unsafe_url: HTTPS without credentials on port 443 required');
  }
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || /^(?:fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.href;
}

export async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  }));
  return results;
}

export const readJson = path => JSON.parse(fs.readFileSync(path, 'utf8'));

export function writeJsonAtomic(path, data) {
  const temp = path instanceof URL ? new URL(`${path.href}.tmp`) : `${path}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(temp, path);
}

export function isForecastStale(forecast, todayStr = today()) {
  if (!forecast?.windowEnd || FORECAST_CLOSED.includes(forecast.status) || !validDate(forecast.windowEnd) || !validDate(todayStr)) return false;
  const diff = Math.round((Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${forecast.windowEnd}T00:00:00Z`)) / DAY_MS);
  return diff > STALE_FORECAST_DAYS;
}

export function isForecastActive(forecast, todayStr = today()) {
  return Boolean(forecast) && !FORECAST_CLOSED.includes(forecast.status) && !isForecastStale(forecast, todayStr);
}

export function validateAndCommitDrafts({ root, atlas, queue, commitAtlas = false, commitQueue = false, dryRun = false, draftPrefix = 'draft' }) {
  const atlasDraft = new URL(`review/atlas-${draftPrefix}.json`, root);
  const queueDraft = new URL(`review/queue-${draftPrefix}.json`, root);
  try {
    fs.writeFileSync(atlasDraft, JSON.stringify(atlas, null, 2) + '\n');
    fs.writeFileSync(queueDraft, JSON.stringify(queue, null, 2) + '\n');
    const checked = spawnSync(process.execPath, ['scripts/validate.mjs'], {
      cwd: root,
      env: { ...process.env, ATLAS_FILE: atlasDraft.pathname, QUEUE_FILE: queueDraft.pathname },
      stdio: 'inherit',
    });
    if (checked.status !== 0) throw new Error('拟发布数据与队列联合校验失败，没有写入正式数据');
    if (!dryRun) {
      if (commitAtlas) fs.renameSync(atlasDraft, new URL('public/data/atlas.json', root));
      if (commitQueue) fs.renameSync(queueDraft, new URL('review/queue.json', root));
    }
  } finally {
    fs.rmSync(atlasDraft, { force: true });
    fs.rmSync(queueDraft, { force: true });
  }
}
