// 数据校验：任何一条不通过都会让 CI 失败，阻止部署
import fs from 'node:fs';
import { checkModelScope, sourceFor } from './lib/policy.mjs';
import { recordFingerprint, validateAiReceipt } from './lib/review.mjs';
import { validateAutomaticReceipt } from './lib/auto-publish.mjs';
import { STALE_FORECAST_DAYS, normalize, today as todayTaipei, validDate as isDate } from './lib/shared.mjs';

const read = p => JSON.parse(fs.readFileSync(new URL(`../public/data/${p}`, import.meta.url), 'utf8'));
const atlas = process.env.ATLAS_FILE ? JSON.parse(fs.readFileSync(process.env.ATLAS_FILE, 'utf8')) : read('atlas.json');
const watch = read('watchlist.json');
const site = read('site.json');
const registry = read('sources.json');
const queuePath = process.env.QUEUE_FILE || (!process.env.ATLAS_FILE ? new URL('../review/queue.json', import.meta.url) : null);
const queue = queuePath && fs.existsSync(queuePath) ? JSON.parse(fs.readFileSync(queuePath, 'utf8')) : null;

const errors = [];
const warnings = [];
const err = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

const isHttps = u => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const today = todayTaipei();

const VERIFICATION = new Set(['verified', 'unverified', 'blocked', 'unavailable']);
const SOURCE_TYPES = new Set(['official', 'paper', 'press_release', 'media', 'vendor_community', 'community', 'aggregator']);
const SOURCE_KINDS = new Set(['rss', 'web_list', 'json_list', 'x', 'manual', 'deferred']);
const SOURCE_STATUSES = new Set(['ready', 'weak', 'blocked', 'deferred']);
const CONFIDENCE = new Set(['official', 'media', 'estimated', 'community']);
const OUTCOMES = new Set(['hit', 'partial', 'miss', 'pending']);
const SNIPPET_ONLY = /检索摘录|未直接打开原页/;
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const PIPELINE_ID = /^(?:auto|ai)-/;
const epochStart = site.epochStart;
if (!isDate(epochStart)) err('site.json', 'epochStart 缺失或格式错误（收录起点，如 2022-11-01）');

// 厂商校验
const vendorIds = new Set();
for (const v of atlas.vendors) {
  if (!v.id || !/^[a-z0-9-]+$/.test(v.id)) err(`vendor ${v.id}`, '厂商 ID 只能包含小写字母、数字和连字符');
  if (vendorIds.has(v.id)) err(`vendor ${v.id}`, '重复的厂商 ID');
  if (!normalize(v.name)) err(`vendor ${v.id}`, '缺少厂商名称');
  if (v.color && !HEX_COLOR.test(v.color)) err(`vendor ${v.id}`, `厂商颜色格式无效：${v.color}`);
  vendorIds.add(v.id);
}

// 信源注册表校验
if (!Array.isArray(registry?.sources)) {
  err('sources.json', 'sources 必须是数组');
} else {
  const sourceIds = new Set();
  for (const s of registry.sources) {
    const sw = `source ${s.id || '(missing)'}`;
    if (!s.id || !/^[a-z0-9-]+$/.test(s.id)) err(sw, '信源 ID 只能包含小写字母、数字和连字符');
    if (sourceIds.has(s.id)) err(sw, '重复信源 ID');
    sourceIds.add(s.id);
    if (!SOURCE_KINDS.has(s.kind)) err(sw, `kind 无效：${s.kind}`);
    if (!SOURCE_STATUSES.has(s.status)) err(sw, `status 无效：${s.status}`);
    if (!SOURCE_TYPES.has(s.sourceType)) err(sw, `sourceType 无效：${s.sourceType}`);
    if (s.vendor && !vendorIds.has(s.vendor)) err(sw, `未知厂商 ${s.vendor}`);
    if (s.url && !isHttps(s.url)) err(sw, `url 必须是 https：${s.url}`);
    if (s.evidencePrefixes !== undefined) {
      if (!Array.isArray(s.evidencePrefixes)) err(sw, 'evidencePrefixes 必须是数组');
      else for (const p of s.evidencePrefixes) if (!isHttps(p)) err(sw, `evidencePrefix 必须是 https：${p}`);
    }
  }
}

const ids = new Set();
const checkId = (kind, id) => {
  if (!id || !/^[a-z0-9-]+$/.test(id)) err(`${kind} ${id}`, 'ID 只能包含小写字母、数字和连字符');
  if (ids.has(id)) err(`${kind} ${id}`, '重复 ID');
  ids.add(id);
};

const checkSource = (where, s, { requireType = true } = {}) => {
  if (!isHttps(s.url)) err(where, `来源链接必须是 https：${s.url}`);
  if (requireType && !SOURCE_TYPES.has(s.sourceType)) err(where, `sourceType 无效：${s.sourceType}`);
  if (s.archiveUrl && !isHttps(s.archiveUrl)) err(where, 'archiveUrl 必须是 https');
  if (s.archivedAt && !isDate(s.archivedAt)) err(where, 'archivedAt 日期格式错误');
};

const watchIds = new Set(watch.accounts.map(a => a.id));

// Pipeline records remain bound to the exact facts verified by either review route.
for (const record of [...atlas.events, ...atlas.forecasts]) {
  const isForecast = atlas.forecasts.includes(record);
  const review = record.pipelineReview;
  if (!review) {
    if (PIPELINE_ID.test(record.id || '')) err(record.id, '管线生成 ID 缺失 pipelineReview 核验收据，不可绕过指纹保护');
    continue;
  }
  if (review.recordHash !== recordFingerprint(record)) err(record.id, '记录内容与核验版本不一致');
  try {
    if (review.mode === 'automatic' && isForecast) throw new Error('未来预测不能由自动发布通道放行');
    validateAutomaticReceipt(record, registry);
    validateAiReceipt(record, registry, { isForecast });
    const s = sourceFor(registry, review.sourceId, review.sourceUrl);
    if (s.sourceType === 'official' && s.vendor !== record.vendor) err(record.id, '官方来源所属厂商不一致');
  } catch (error) { err(record.id, error.message); }
}

// 历史事件
for (const e of atlas.events) {
  const w = `event ${e.id}`;
  checkId('event', e.id);
  if (!vendorIds.has(e.vendor)) err(w, `未知厂商 ${e.vendor}`);
  if (!isDate(e.date)) err(w, `日期格式错误：${e.date}`);
  if (e.date > today) err(w, `历史事件日期在未来：${e.date}，应放入 forecasts`);
  if (isDate(epochStart) && e.date < epochStart) err(w, `早于收录起点 ${epochStart}：本站只记录大规模应用之后的发布`);
  if (!Array.isArray(e.tags)) err(w, 'tags 必须是数组（可为空）');
  if ('milestone' in e && typeof e.milestone !== 'boolean') err(w, 'milestone 只能是 true / false');
  if (!normalize(e.name) || !normalize(e.kind) || !normalize(e.summary)) err(w, '缺少 name / kind / summary');
  const scope = checkModelScope({ name: e.name, summary: e.summary, kind: e.kind, sourceType: e.sourceType });
  if (!scope.allowed) err(w, scope.reason);
  checkSource(w, e);
  (e.extraSources || []).forEach((x, i) => checkSource(`${w} extraSources[${i}]`, x));

  const a = e.audit || {};
  if (!VERIFICATION.has(a.status)) err(w, `audit.status 无效：${a.status}`);
  if (!isDate(a.checkedAt)) err(w, 'audit.checkedAt 缺失或格式错误');
  if (!a.supports) err(w, 'audit.supports 必须说明来源支持了什么');
  const sup = a.support || {};
  for (const k of ['modelName', 'eventDate', 'eventType']) if (!(k in sup)) err(w, `audit.support.${k} 缺失`);
  if (a.status === 'verified') {
    if (!isDate(a.verifiedAt)) err(w, '已核验记录必须有 verifiedAt');
    if (sup.eventDate !== true || sup.eventType !== true) err(w, '已核验记录的日期与事件类型必须都被来源支持');
    if (sup.modelName === false) err(w, '已核验记录的模型名称不能为“不支持”');
    if (SNIPPET_ONLY.test(a.method || '')) err(w, '只读到检索摘录的来源不能标为已核验');
    if (['media', 'community', 'aggregator'].includes(e.sourceType)) err(w, '媒体、社区或第三方整理来源不能单独确认历史事件');
    if (!e.archiveUrl) warn(w, '已核验但尚无存档链接（运行 npm run archive）');
  } else if (a.verifiedAt) {
    err(w, '未核验的记录不应有 verifiedAt');
  }
}

// 未来线索
for (const x of atlas.forecasts) {
  const w = `forecast ${x.id}`;
  checkId('forecast', x.id);
  if (!vendorIds.has(x.vendor)) err(w, `未知厂商 ${x.vendor}`);
  for (const field of ['name', 'kind', 'status', 'summary', 'dateLabel', 'dateDetail', 'evidenceLabel']) {
    if (!normalize(x[field])) err(w, `缺少必填字段 ${field}`);
  }
  const scope = checkModelScope({ name: x.name, summary: x.summary, kind: x.kind });
  if (!scope.allowed) err(w, scope.reason);
  if (!CONFIDENCE.has(x.confidence)) err(w, `confidence 无效：${x.confidence}`);
  if (!isDate(x.checkedAt)) err(w, 'checkedAt 缺失或格式错误');
  for (const k of ['windowStart', 'windowEnd']) if (x[k] && !isDate(x[k])) err(w, `${k} 格式错误`);
  if (x.windowStart && x.windowEnd && x.windowStart > x.windowEnd) err(w, '时间窗起点晚于终点');
  if (x.resolvedEventId && !atlas.events.some(e => e.id === x.resolvedEventId)) err(w, `resolvedEventId 不存在：${x.resolvedEventId}`);
  if (!x.sources?.length) err(w, '未来线索至少需要一条来源');
  if (!x.changes?.length) err(w, '未来线索必须有变更记录');
  (x.changes || []).forEach((c, i) => { if (!isDate(c.date)) err(`${w} changes[${i}]`, '日期格式错误'); });

  const verifiedTypes = new Set();
  (x.sources || []).forEach((s, i) => {
    const sw = `${w} sources[${i}]`;
    checkSource(sw, s);
    if (!VERIFICATION.has(s.verification)) err(sw, `verification 无效：${s.verification}`);
    if (s.verification === 'verified') {
      if (!isDate(s.verifiedAt)) err(sw, '已核验来源必须有 verifiedAt');
      if (SNIPPET_ONLY.test(s.method || '')) err(sw, '只读到检索摘录的来源不能标为已核验');
      verifiedTypes.add(s.sourceType);
    }
    if (s.sourceType === 'community') {
      if (!s.watchlistId) err(sw, '社区账号来源必须通过 watchlistId 关联观察名单');
      else if (!watchIds.has(s.watchlistId)) err(sw, `watchlistId 不存在：${s.watchlistId}`);
    }
  });
  if (x.confidence === 'official' && !verifiedTypes.has('official')) err(w, '标为“官方”但没有已核验的官方来源');
  if (x.confidence === 'media' && !verifiedTypes.has('media') && !verifiedTypes.has('official')) err(w, '标为“媒体报道”但没有已核验的媒体或官方来源');
}

// 观察名单
const accIds = new Set();
for (const a of watch.accounts) {
  const w = `account ${a.id}`;
  if (!a.id || !/^[a-z0-9-]+$/.test(a.id)) err(w, '账号 ID 只能包含小写字母、数字和连字符');
  if (accIds.has(a.id)) err(w, '重复账号 ID');
  accIds.add(a.id);
  if (!isHttps(a.url)) err(w, '账号主页必须是 https');
  (a.focus || []).forEach(v => { if (!vendorIds.has(v)) err(w, `focus 中的未知厂商 ${v}`); });
  if (a.profileCheckedAt && !isDate(a.profileCheckedAt)) err(w, 'profileCheckedAt 格式错误');
  if (!a.profileCheckedAt) warn(w, '账号信息尚未核对（profileCheckedAt 为空）');
  (a.trackRecord || []).forEach((r, i) => {
    const rw = `${w} trackRecord[${i}]`;
    if (!r.claim) err(rw, '缺少说法内容 claim');
    if (!isHttps(r.claimUrl)) err(rw, '每条说法必须附 https 原帖链接 claimUrl');
    if (!isDate(r.claimedAt)) err(rw, 'claimedAt 缺失或格式错误');
    if (!OUTCOMES.has(r.outcome)) err(rw, `outcome 无效：${r.outcome}`);
    if (r.outcome !== 'pending') {
      if (!isDate(r.resolvedAt)) err(rw, '已比对的说法必须有 resolvedAt');
      if (r.outcome !== 'miss' && !isHttps(r.evidenceUrl)) err(rw, '命中 / 部分命中必须附官方依据 evidenceUrl');
      if (r.eventId && !atlas.events.some(e => e.id === r.eventId)) err(rw, `eventId 不存在：${r.eventId}`);
    } else if (r.windowEnd && isDate(r.windowEnd)) {
      const grace = Number.isInteger(watch.rules?.missGraceDays) ? watch.rules.missGraceDays : STALE_FORECAST_DAYS;
      const overdue = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${r.windowEnd}T00:00:00Z`)) / 86_400_000);
      if (overdue > grace) warn(rw, `时间窗已过期超过 ${grace} 天仍为 pending，建议结算为 miss`);
    }
  });
}

// 队列与正式数据交叉核对（存在队列时生效）
if (queue) {
  if (queue.schemaVersion !== 1 || !Array.isArray(queue.candidates)) {
    err('queue.json', '队列 schema 无效');
  } else {
    const atlasById = new Map([...atlas.events, ...atlas.forecasts].map(r => [r.id, r]));
    for (const c of queue.candidates) {
      if (c.status !== 'published') continue;
      const rid = c.review?.recordId;
      if (!rid || !atlasById.has(rid)) {
        err(`queue ${c.id}`, `队列标为 published，但正式数据中缺少对应记录 ${rid || '(empty)'}`);
      }
    }
  }
}

if (site.url && !isHttps(site.url)) err('site.json', 'url 必须是 https');
if (/YOUR_GITHUB_USERNAME|example\.com/.test(JSON.stringify(site))) warn('site.json', '仍是占位值，部署前请填写 url / repo / issues');

for (const m of warnings) console.warn('⚠ ' + m);
for (const m of errors) console.error('✗ ' + m);
console.log(`\n${atlas.events.length} 条事件（${atlas.events.filter(e => e.milestone).length} 个重要节点），${atlas.forecasts.length} 条线索，${watch.accounts.length} 个账号；${errors.length} 个错误，${warnings.length} 个提醒。`);
process.exit(errors.length ? 1 : 0);
