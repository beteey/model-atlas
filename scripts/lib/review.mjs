import { createHash } from 'node:crypto';
import { fetchSourceText } from './collect.mjs';
import { sortReviewCandidates } from './review-order.mjs';

export const AI_REVIEW_VERSION = 'ai-review-placeholder-v1';

export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const candidateRevision = c => hash({ id: c.id, url: c.canonicalUrl, title: c.title, vendor: c.vendor || null, sources: c.sources });
export const policyHash = r => hash({ version: r.policyVersion || 1, sources: r.sources.map(s => ({ id: s.id, vendor: s.vendor, sourceType: s.sourceType, evidencePrefixes: s.evidencePrefixes, autoPublish: s.autoPublish || null })) });
export const confirmationHash = d => hash({ candidateId: d.candidateId, candidateRevision: d.candidateRevision, policyHash: d.policyHash, record: d.record, evidence: d.evidence, reason: d.reason });
export function recordFingerprint(record) {
  const { pipelineReview, archiveUrl, archivedAt, milestone, ...facts } = record;
  if (facts.sources) facts.sources = facts.sources.map(({ archiveUrl, archivedAt, ...source }) => source);
  return hash(facts);
}
const fail = message => { throw new Error(message); };
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
export const normalize = s => String(s || '').replace(/\s+/g, ' ').trim();
const normalizeMatch = s => normalize(s)
  .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
  .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
  .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
  .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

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
export function sourceFor(registry, id, url) {
  const s = registry.sources.find(x => x.id === id);
  let u;
  try { u = new URL(url); } catch { fail('来源 URL 无效'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port && u.port !== '443') fail('来源必须是无凭据的 HTTPS 原文');
  if (!s || !s.evidencePrefixes?.some(prefix => {
    const p = new URL(prefix);
    const path = p.pathname.replace(/\/+$/, '');
    return u.origin === p.origin && (u.pathname === path || u.pathname.startsWith(`${path}/`));
  })) fail('来源不在可核验的原文范围内；转载入口只能发现线索，请补充官网或媒体原文');
  return s;
}

export function applyDecision({ queue, atlas, registry, decision, evidence, actor = 'model-atlas-ai', now = new Date(), epochStart }) {
  if (!actor || !/^[a-z\d][a-z\d-]{0,50}$/i.test(actor)) fail('缺少可信审核人');
  const q = structuredClone(queue), a = structuredClone(atlas), d = decision;
  const c = q.candidates.find(x => x.id === d.candidateId);
  if (!c) fail('候选不存在');
  if (['published', 'rejected', 'duplicate'].includes(c.status)) fail('该候选已经处理，不可重复发布');
  if (d.candidateRevision !== candidateRevision(c)) fail('候选内容已变化，请重新审核');
  const at = now.toISOString(), date = today(now);
  if (['reject', 'defer'].includes(d.action)) {
    if (!normalize(d.reason)) fail('请填写处理原因');
    c.status = d.action === 'reject' ? 'rejected' : 'deferred';
    c.review = {
      by: actor,
      at,
      action: d.action,
      reason: normalize(d.reason),
      ...(d.mode ? { mode: d.mode } : {}),
      ...(d.aiModel ? { aiModel: d.aiModel } : {}),
    };
    return { queue: q, atlas: a, published: false };
  }
  if (d.action !== 'publish') fail('未知审核动作');
  if (d.confirmationHash !== confirmationHash(d)) fail('审核内容已变化，请重新确认当前记录与原文的对应关系');
  if (d.policyHash !== policyHash(registry)) fail('信源政策已变化，请重新审核');
  const r = d.record || {}, e = d.evidence || {};
  const source = sourceFor(registry, e.registryId, e.url);
  sourceFor(registry, e.registryId, evidence?.url);
  const body = normalize(evidence?.text);
  if (!body || body.length < 80 || /^(just a moment|access denied|sign in to continue)/i.test(body)) fail('未取得可核验原文');
  if (hash(body) !== e.contentHash) fail('原文正文已变化，请重新读取并审核');
  if (e.checks?.fullTextRead !== true) fail('请阅读原文后审核');
  if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(r.id || '')) fail('记录 ID 只能含小写字母、数字和连字符');
  if (!a.vendors.some(v => v.id === r.vendor)) fail('未知厂商');
  for (const field of ['name', 'kind', 'summary']) if (!normalize(r[field]) || r[field].length > 2000) fail(`缺少或过长的 ${field}`);
  if (!normalize(e.note)) fail('请说明证据支持的事实');
  if (!['event', 'forecast'].includes(r.type)) fail('必须选择历史事件或未来线索');
  const matchBody = normalizeMatch(body);
  for (const key of ['modelName', 'eventType', 'eventDate']) {
    // No date assertion is made when a forecast's window is explicitly unknown.
    if (key === 'eventDate' && r.type === 'forecast' && !r.windowStart && !r.windowEnd) continue;
    const quote = normalize(e.quotes?.[key]);
    if (e.checks?.[key] !== true || quote.length < 4 || quote.length > 1200) fail(`请核对并填写 ${key} 原文摘录`);
    if (!matchBody.includes(normalizeMatch(quote))) fail(`${key} 摘录不在原文中`);
  }
  if (!normalizeMatch(e.quotes.modelName).toLowerCase().includes(normalizeMatch(r.name).toLowerCase())) fail('模型名称必须与原文摘录一致');
  if (source.sourceType === 'official' && source.vendor !== r.vendor) fail('官方原文所属厂商与模型不一致');
  const receiptMode = d.mode || (actor === 'model-atlas-ai' ? 'ai' : 'manual');
  const method = receiptMode === 'ai'
    ? 'AI 审核原文并逐项摘录证据；发布前再次读取正文比对 SHA-256'
    : '审核人阅读原文并逐项摘录；发布前再次读取正文比对 SHA-256';
  const receipt = {
    mode: receiptMode,
    ...(d.aiModel ? { aiModel: d.aiModel } : {}),
    candidateId: c.id,
    by: actor,
    at,
    decisionHash: hash(d),
    contentHash: e.contentHash,
    policyHash: d.policyHash,
    sourceId: source.id,
    quotes: e.quotes,
    sourceUrl: e.url,
  };
  const events = ['首次宣布', '预览开放', 'API 上线', '正式发布', '权重开放', '论文公开'];
  let record;
  if (r.type === 'event') {
    if (!['official', 'paper'].includes(source.sourceType)) fail('历史发布必须有所属厂商官方原文或论文依据');
    if (source.sourceType === 'paper' && r.kind !== '论文公开') fail('论文只能支持论文公开，不能确认产品已经发布');
    if (!events.includes(r.kind)) fail('请选择明确的历史事件类型');
    if (!validDate(r.date)) fail('事件日期无效');
    if (r.date > date) fail('历史日期在未来，应放入未来线索');
    if (epochStart && r.date < epochStart) fail(`事件早于收录起点 ${epochStart}，本站不收录`);
    if (!['首次宣布', '论文公开'].includes(r.kind) && /\b(plan|planned|expect|expected|will|upcoming|soon|aim|hope|not|never)\b|计划|预计|即将|将于|将在|拟于|尚未|没有|未开放|未发布/i.test(e.quotes.eventType)) fail('该摘录描述计划或尚未可用，不能当成已经发布');
    record = { id: r.id, vendor: r.vendor, name: normalize(r.name), date: r.date, kind: r.kind, summary: normalize(r.summary), url: e.url, sourceType: source.sourceType, tags: [],
      audit: { status: 'verified', checkedAt: date, verifiedAt: date, supports: normalize(e.note), support: { modelName: true, eventDate: true, eventType: true }, method }, pipelineReview: receipt };
  } else {
    if (!['official', 'media'].includes(source.sourceType)) fail('目前仅发布核实后的官方计划或媒体线索，社区与转载留在待审核');
    if (!['计划发布', '正在训练', '发布暂缓'].includes(r.kind)) fail('请选择明确的未来状态');
    for (const field of ['windowStart', 'windowEnd']) if (r[field] && !validDate(r[field])) fail('预测日期无效');
    if (r.windowStart && r.windowEnd && r.windowStart > r.windowEnd) fail('预测窗口顺序错误');
    const confidence = source.sourceType;
    const dateLabel = r.windowStart || r.windowEnd ? [r.windowStart, r.windowEnd].filter(Boolean).join(' — ') : '发布时间待定';
    record = { id: r.id, vendor: r.vendor, name: normalize(r.name), kind: r.kind, confidence, evidenceLabel: confidence === 'official' ? '官方计划' : '媒体报道', status: r.kind, dateLabel,
      dateDetail: normalize(e.note), summary: normalize(r.summary), checkedAt: date,
      ...(r.windowStart ? { windowStart: r.windowStart } : {}), ...(r.windowEnd ? { windowEnd: r.windowEnd } : {}),
      sources: [{ title: source.name || source.id, url: e.url, sourceType: confidence, verification: 'verified', verifiedAt: date, method, supports: normalize(e.note), note: normalize(e.note), quote: normalize(e.quotes.eventType) }],
      changes: [{ date, text: normalize(d.reason) || (receiptMode === 'ai' ? 'AI 核对原文后首次收录。' : '人工核对原文后首次收录。') }], pipelineReview: receipt };
  }
  const target = r.type === 'event' ? a.events : a.forecasts;
  const previous = [...a.events, ...a.forecasts].find(x => x.id === r.id);
  if (previous) {
    if (r.operation !== 'update' || !normalize(d.reason)) fail('ID 已存在；请明确选择更新并说明修改原因');
    if (!target.some(x => x.id === r.id)) fail('不能自动把预测转成历史，请另建已核验事件');
    if (r.baseHash !== hash(previous)) fail('原记录版本已变化，请重新审核');
    if (previous.vendor !== r.vendor) fail('更新不能改变厂商');
    const { revisions = [], ...snapshot } = previous;
    record.revisions = [...revisions, { at, by: actor, reason: normalize(d.reason), previous: snapshot }];
    if (r.type === 'forecast') record.changes = [...(previous.changes || []), ...record.changes];
    if (r.type === 'event') {
      record.tags = previous.tags || [];
      record.extraSources = previous.extraSources || [];
      if (typeof previous.milestone === 'boolean') record.milestone = previous.milestone;
      if (previous.url === e.url && previous.pipelineReview?.contentHash === e.contentHash) for (const k of ['archiveUrl', 'archivedAt']) if (previous[k]) record[k] = previous[k];
    }
    target[target.findIndex(x => x.id === r.id)] = record;
  } else {
    if (r.operation === 'update') fail('要更新的记录不存在');
    if (target.some(x => x.vendor === r.vendor && normalize(x.name).toLowerCase() === normalize(r.name).toLowerCase() && x.kind === r.kind && (r.type === 'forecast' || x.date === r.date))) fail('已存在同模型同类型事件，请选择更新');
    target.push(record);
  }
  // Collection never advances the published data verification dates.
  receipt.recordHash = recordFingerprint(record);
  a[r.type === 'event' ? 'historyCheckedAt' : 'radarCheckedAt'] = date;
  c.status = 'published'; c.review = { ...receipt, action: 'publish', recordId: r.id, recordHash: hash(record), reason: normalize(d.reason) };
  return { queue: q, atlas: a, published: true };
}

const NON_MODEL_NEWS = /\b(?:acquir\w*|funding|raises?|invests?|hires?|hiring|joins?|office|partnership|advertis\w*|ad stack|ads|signups|conference|summit|webinar|plugin|mini app|robot(?:ics)?|music|speech|ocr|embedding|classifier|image generation|video generation)\b|融资|收购|招聘|任命|合作|广告|峰会|会议|办公室|插件|小程序|机器人|图像生成|视频生成|语音合成/i;
const KNOWN_MODEL_NAME = /\b(?:GPT[ -]?\d+(?:\.\d+)*(?:o)?(?:[ -](?:mini|nano|pro|thinking|instant|turbo))?|o[1-9](?:[ -](?:mini|pro))?|Claude[ -](?:(?:Opus|Sonnet|Haiku|Fable)[ -]\d+(?:\.\d+)*|\d+(?:\.\d+)*(?:[ -](?:Opus|Sonnet|Haiku))?)|Gemini[ -]\d+(?:\.\d+)*(?:[ -](?:Flash(?:[ -]Lite)?|Pro|Ultra|Nano|Argon|Live|Deep[ -]Think))?|Gemma[ -]\d+(?:\.\d+)*|DeepSeek[ -](?:V\d+(?:\.\d+)*|R\d+)|Qwen[ -]?\d+(?:\.\d+)*|Kimi[ -]K\d+(?:\.\d+)*|GLM[ -]\d+(?:\.\d+)*|Grok[ -]\d+(?:\.\d+)*|Llama[ -]\d+(?:\.\d+)*|Mistral[ -](?:Large|Medium|Small)[ -]\d+(?:\.\d+)*|Mixtral[ -]\d+x\d+B|MiniMax[ -]M\d+(?:\.\d+)*|Muse[ -](?:Spark|Wonder))\b/i;
const FORBIDDEN_RELEASE_WORDS = /\b(plan|planned|expect|expected|will|upcoming|soon|aim|hope|not|never)\b|计划|预计|即将|将于|将在|拟于|尚未|没有|未开放|未发布/i;
const RELEASE_CUE = /\b(?:available(?:\s+today)?|released?|launch(?:ed|ing)?|now\s+live|open[- ]weights?|open[- ]sourc\w*|api\s+access)\b|正式发布|已发布|已上线|正式上线|预览开放|权重开放|已开源|开放权重|首次宣布/i;
const FORECAST_CUE = /\b(?:plan(?:s|ned)?|expect(?:ed)?|upcoming|will\s+(?:release|launch|be available)|currently training|delay(?:ed)?|postponed)\b|计划发布|预计发布|正在训练|发布暂缓|延期/i;

function extractDatesFromBody(text) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const found = [];
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) {
    const value = `${m[1]}-${m[2]}-${m[3]}`;
    if (validDate(value)) found.push({ value, quote: m[0] });
  }
  const english = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi;
  for (const m of text.matchAll(english)) {
    const month = String(months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0');
    const value = `${m[3]}-${month}-${m[2].padStart(2, '0')}`;
    if (validDate(value)) found.push({ value, quote: m[0] });
  }
  for (const m of text.matchAll(/(20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日/g)) {
    const value = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if (validDate(value)) found.push({ value, quote: m[0] });
  }
  return found;
}

function findModelInBody(candidate, body) {
  const title = normalize(candidate?.title);
  const cleanedTitle = title.replace(/^(?:introducing|announcing|meet|welcome|正式发布|发布)\s+/i, '').replace(/[:：].*$/, '').trim();
  const candidates = [
    title.match(KNOWN_MODEL_NAME)?.[0],
    body.match(KNOWN_MODEL_NAME)?.[0],
    cleanedTitle,
    title,
  ].filter(v => v && v.length >= 3);
  const lowerBody = body.toLowerCase();
  for (const item of candidates) {
    const idx = lowerBody.indexOf(item.toLowerCase());
    if (idx >= 0) return body.slice(idx, idx + item.length);
  }
  return null;
}

function pickQuote(sentences, needle, fallback) {
  const match = sentences.find(s => s.length >= 4 && s.length <= 1200 && s.toLowerCase().includes(needle.toLowerCase()));
  if (match) return match;
  return fallback && fallback.length >= 4 && fallback.length <= 1200 ? fallback : null;
}

export function simulateAiDecision({ candidate, source, article, atlas, now = new Date(), epochStart, simulate = false } = {}) {
  if (!simulate) {
    return {
      action: 'placeholder',
      aiModel: 'ai-placeholder-v1',
      reason: 'AI 审核模拟占位：当前未配置真实大模型审核接口，候选保留待审状态',
    };
  }
  const title = normalize(candidate?.title);
  if (NON_MODEL_NEWS.test(title) && !KNOWN_MODEL_NAME.test(title)) {
    return {
      action: 'reject',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核：非基础模型发布或未来线索',
    };
  }
  const body = normalize(article?.text);
  if (!body || body.length < 80 || /^(just a moment|access denied|sign in to continue)/i.test(body)) {
    return {
      action: 'defer',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核：原文正文不足或受限，暂缓处理',
    };
  }
  const vendor = source?.vendor || candidate?.vendor;
  if (!vendor || !atlas?.vendors?.some(v => v.id === vendor)) {
    return {
      action: 'defer',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核：无法确定所属厂商，暂缓处理',
    };
  }
  const modelName = findModelInBody(candidate, body);
  if (!modelName) {
    return {
      action: 'defer',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核：原文未确认明确的模型名称，暂缓处理',
    };
  }
  const sentences = body.split(/(?<=[。！？])|(?<=[.!?])(?:\s+|$)/u).map(normalize).filter(s => s.length >= 4 && s.length <= 1200);
  const modelQuote = pickQuote(sentences, modelName, modelName);
  if (!modelQuote) {
    return {
      action: 'defer',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核：模型名称缺少可核对的原文摘录，暂缓处理',
    };
  }
  const todayStr = today(now);
  const releaseSentence = ['official', 'paper'].includes(source?.sourceType)
    ? sentences.find(s => (source.sourceType === 'paper' ? /\b(?:paper|arxiv|propose|introduce)\b|论文/i.test(s) : RELEASE_CUE.test(s)) && !FORBIDDEN_RELEASE_WORDS.test(s))
    : null;
  const historicalDates = extractDatesFromBody(body).filter(d => d.value <= todayStr && (!epochStart || d.value >= epochStart));

  if (releaseSentence && historicalDates.length) {
    const dateMatch = historicalDates[0];
    const dateQuote = pickQuote(sentences, dateMatch.quote, dateMatch.quote);
    let kind = '正式发布';
    if (source.sourceType === 'paper') kind = '论文公开';
    else if (/\b(?:preview|experimental|beta)\b|预览/i.test(`${releaseSentence} ${title}`)) kind = '预览开放';
    else if (/\b(?:open[- ]?(?:model[- ]?)?weights?|open[- ]?sourc\w*)\b|权重|开源/i.test(releaseSentence)) kind = '权重开放';
    else if (/\bAPI\b/i.test(releaseSentence)) kind = 'API 上线';
    const modelKey = normalize(modelName).toLowerCase().replace(/[\s_-]+/g, '');
    const id = 'ai-' + hash([vendor, modelKey, kind, dateMatch.value]).slice(0, 16);
    const exists = (atlas.events || []).some(e => e.id === id || (e.vendor === vendor && normalize(e.name).toLowerCase() === normalize(modelName).toLowerCase() && e.kind === kind && e.date === dateMatch.value));
    if (exists) {
      return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：与已收录事件重复，暂缓处理' };
    }
    return {
      action: 'publish',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核通过，原文支持名称、事件类型与发布日期',
      record: {
        id,
        type: 'event',
        vendor,
        name: modelName,
        kind,
        date: dateMatch.value,
        summary: `${modelName} ${kind}（AI 模拟审核原文，日期 ${dateMatch.value}）。`,
        operation: 'create',
      },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash || hash(body),
        quotes: { modelName: modelQuote, eventType: releaseSentence, eventDate: dateQuote },
        note: `AI 模拟核对原文：${modelName} ${kind}（${dateMatch.value}）`,
        checks: { fullTextRead: true, modelName: true, eventDate: true, eventType: true },
      },
    };
  }

  const forecastSentence = ['official', 'media'].includes(source?.sourceType)
    ? sentences.find(s => FORECAST_CUE.test(s))
    : null;
  if (forecastSentence) {
    const kind = /\b(?:delay(?:ed)?|postponed)\b|暂缓|延期/i.test(forecastSentence) ? '发布暂缓' : /\btraining\b|正在训练/i.test(forecastSentence) ? '正在训练' : '计划发布';
    const modelKey = normalize(modelName).toLowerCase().replace(/[\s_-]+/g, '');
    const id = 'ai-' + hash([vendor, modelKey, kind, 'forecast']).slice(0, 16);
    const exists = (atlas.forecasts || []).some(x => x.id === id || (x.vendor === vendor && normalize(x.name).toLowerCase() === normalize(modelName).toLowerCase() && x.kind === kind));
    if (exists) {
      return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：与已有未来线索重复，暂缓处理' };
    }
    return {
      action: 'publish',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核通过，原文支持未来发布线索',
      record: {
        id,
        type: 'forecast',
        vendor,
        name: modelName,
        kind,
        windowStart: '',
        windowEnd: '',
        summary: `${modelName} ${kind}（AI 模拟审核原文，时间待定）。`,
        operation: 'create',
      },
      evidence: {
        registryId: source.id,
        url: article.url,
        contentHash: article.contentHash || hash(body),
        quotes: { modelName: modelQuote, eventType: forecastSentence, eventDate: '' },
        note: `AI 模拟核对原文：${modelName} ${kind}`,
        checks: { fullTextRead: true, modelName: true, eventDate: true, eventType: true },
      },
    };
  }

  return {
    action: 'defer',
    mode: 'ai',
    aiModel: 'ai-simulator-v1',
    reason: 'AI 模拟审核：原文证据不足，暂缓处理',
  };
}

function verifiableSource(candidate, registry) {
  for (const entry of candidate.sources || []) {
    try {
      const s = sourceFor(registry, entry.registryId, candidate.canonicalUrl);
      if (s) return s;
    } catch { /* Try next registered source. */ }
  }
  for (const source of registry.sources || []) {
    if (!source.evidencePrefixes?.length) continue;
    try {
      return sourceFor(registry, source.id, candidate.canonicalUrl);
    } catch { /* Continue searching matching prefix. */ }
  }
  return null;
}

export async function aiReviewCandidates({ queue, atlas, registry, fetchText = fetchSourceText, reviewer, simulate = false, now = new Date(), maxCandidates = 24, concurrency = 3, epochStart }) {
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 120 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6) {
    fail('AI 审核批次或并发参数无效');
  }
  const policy = policyHash(registry);
  const at = now.toISOString();
  const activeMode = simulate === true || typeof reviewer === 'function';
  const reviewKey = reviewer?.reviewKey || (activeMode ? 'simulation' : 'placeholder');
  const report = {
    mode: activeMode ? 'active' : 'placeholder',
    checked: 0,
    published: 0,
    rejected: 0,
    deferred: 0,
    placeholder: 0,
    skipped: 0,
    failed: 0,
    rejectedByGuard: 0,
  };
  const stamp = (review, candidate, retryMs = 24 * 60 * 60 * 1000) => ({
    ...review,
    ...(retryMs ? { retryAfter: new Date(now.getTime() + retryMs).toISOString() } : {}),
    checkedAt: at,
    ruleVersion: AI_REVIEW_VERSION,
    reviewKey,
    policyHash: policy,
    candidateRevision: candidateRevision(candidate),
  });

  const eligible = sortReviewCandidates(queue.candidates, registry).filter(candidate => {
    if (candidate.status !== 'pending') return false;
    const prev = candidate.aiReview;
    if (prev?.reviewKey === reviewKey && prev.ruleVersion === AI_REVIEW_VERSION && prev.policyHash === policy && prev.candidateRevision === candidateRevision(candidate) && prev.retryAfter > at) {
      return false;
    }
    return true;
  });
  const selected = eligible.slice(0, maxCandidates);

  if (!activeMode) {
    const updates = new Map();
    for (const candidate of selected) {
      report.checked++;
      const decision = simulateAiDecision({ candidate, simulate: false, now, epochStart });
      updates.set(candidate.id, {
        ...candidate,
        aiReview: stamp({
          status: 'placeholder',
          mode: 'placeholder',
          model: decision.aiModel || 'ai-placeholder-v1',
          reason: decision.reason,
        }, candidate),
      });
      report.placeholder++;
    }
    return {
      queue: { ...queue, candidates: queue.candidates.map(c => updates.get(c.id) || structuredClone(c)) },
      atlas: structuredClone(atlas),
      report,
    };
  }

  const activeReviewer = typeof reviewer === 'function' ? reviewer : simulateAiDecision;
  const tasks = selected.map(candidate => ({ candidate, source: verifiableSource(candidate, registry) }));
  const outcomes = new Array(tasks.length);
  let cursor = 0;

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const index = cursor++;
      const { candidate, source } = tasks[index];
      if (!source) {
        outcomes[index] = { kind: 'skipped', code: 'unverifiable_source', reason: '来源不在可核验原文范围内，跳过 AI 审核' };
        continue;
      }
      if (!['official', 'paper', 'media'].includes(source.sourceType)) {
        outcomes[index] = { kind: 'skipped', code: 'non_publishable_source', reason: '社区或聚合来源仅作线索发现，不直接进入 AI 发布审核' };
        continue;
      }
      const validateUrl = url => sourceFor(registry, source.id, url);
      try {
        const first = await fetchText(candidate.canonicalUrl, { validateUrl });
        sourceFor(registry, source.id, first.url);
        const text = articleText(first.text);
        const article = { url: first.url, text, contentHash: hash(text), html: first.text };
        const aiOut = await activeReviewer({ candidate, source, article, atlas, registry, now, epochStart, simulate });
        if (aiOut?.action === 'publish') {
          const second = await fetchText(first.url, { validateUrl });
          sourceFor(registry, source.id, second.url);
          const secondText = articleText(second.text);
          outcomes[index] = { kind: 'decision', source, article, second: { url: second.url, text: secondText }, aiOut };
        } else {
          outcomes[index] = { kind: 'decision', source, article, aiOut };
        }
      } catch (error) {
        outcomes[index] = { kind: 'failed', reason: String(error.message || error).slice(0, 300) };
      }
    }
  }));

  let resultQueue = structuredClone(queue);
  let resultAtlas = structuredClone(atlas);
  const aiPatches = new Map();

  for (let index = 0; index < tasks.length; index++) {
    const { candidate } = tasks[index];
    const outcome = outcomes[index];
    report.checked++;

    if (outcome.kind === 'skipped') {
      aiPatches.set(candidate.id, stamp({ status: 'skipped', code: outcome.code || 'unverifiable_source', reason: outcome.reason || '来源不在可核验原文范围内，跳过 AI 审核' }, candidate));
      report.skipped++;
      continue;
    }
    if (outcome.kind === 'failed') {
      aiPatches.set(candidate.id, stamp({ status: 'failed', code: 'source_unavailable', reason: outcome.reason }, candidate, 30 * 60 * 1000));
      report.failed++;
      continue;
    }

    const { source, article, second, aiOut } = outcome;
    if (!aiOut || aiOut.action === 'placeholder') {
      aiPatches.set(candidate.id, stamp({ status: 'placeholder', mode: 'placeholder', model: aiOut?.aiModel || 'ai-placeholder-v1', reason: aiOut?.reason || 'AI 审核模拟占位：候选保留待审状态' }, candidate));
      report.placeholder++;
      continue;
    }

    if (aiOut.action === 'reject' || aiOut.action === 'defer') {
      try {
        const decision = {
          candidateId: candidate.id,
          candidateRevision: candidateRevision(candidate),
          policyHash: policy,
          action: aiOut.action,
          mode: 'ai',
          aiModel: aiOut.aiModel || 'ai-simulator-v1',
          reason: aiOut.reason,
        };
        const applied = applyDecision({ queue: resultQueue, atlas: resultAtlas, registry, decision, actor: 'model-atlas-ai', now, epochStart });
        resultQueue = applied.queue;
        resultAtlas = applied.atlas;
        aiPatches.set(candidate.id, stamp({
          status: aiOut.action === 'reject' ? 'rejected' : 'deferred',
          mode: 'ai',
          model: decision.aiModel,
          reason: normalize(aiOut.reason),
        }, candidate, aiOut.action === 'reject' ? 0 : 24 * 60 * 60 * 1000));
        report[aiOut.action === 'reject' ? 'rejected' : 'deferred']++;
      } catch (error) {
        aiPatches.set(candidate.id, stamp({ status: 'rejected_by_guard', mode: 'ai', model: aiOut.aiModel || 'ai-simulator-v1', reason: error.message }, candidate));
        report.rejectedByGuard++;
      }
      continue;
    }

    if (aiOut.action === 'publish') {
      try {
        const decision = {
          candidateId: candidate.id,
          candidateRevision: candidateRevision(candidate),
          policyHash: policy,
          action: 'publish',
          mode: 'ai',
          aiModel: aiOut.aiModel || 'ai-simulator-v1',
          reason: aiOut.reason || 'AI 审核通过',
          record: aiOut.record,
          evidence: {
            registryId: aiOut.evidence?.registryId || source.id,
            url: aiOut.evidence?.url || article.url,
            contentHash: aiOut.evidence?.contentHash || article.contentHash,
            quotes: aiOut.evidence?.quotes || {},
            note: aiOut.evidence?.note || aiOut.reason || 'AI 审核原文并核对发布依据',
            checks: aiOut.evidence?.checks || { fullTextRead: true, modelName: true, eventType: true, eventDate: true },
          },
        };
        decision.confirmationHash = confirmationHash(decision);
        const applied = applyDecision({ queue: resultQueue, atlas: resultAtlas, registry, decision, evidence: second, actor: 'model-atlas-ai', now, epochStart });
        resultQueue = applied.queue;
        resultAtlas = applied.atlas;
        aiPatches.set(candidate.id, stamp({
          status: 'published',
          mode: 'ai',
          model: decision.aiModel,
          recordId: decision.record?.id,
          reason: normalize(decision.reason),
        }, candidate, 0));
        report.published++;
      } catch (error) {
        aiPatches.set(candidate.id, stamp({ status: 'rejected_by_guard', mode: 'ai', model: aiOut.aiModel || 'ai-simulator-v1', reason: error.message }, candidate));
        report.rejectedByGuard++;
      }
      continue;
    }

    aiPatches.set(candidate.id, stamp({ status: 'rejected_by_guard', mode: 'ai', model: aiOut.aiModel || 'ai-simulator-v1', reason: `未知 AI 审核动作：${aiOut.action}` }, candidate));
    report.rejectedByGuard++;
  }

  resultQueue.candidates = resultQueue.candidates.map(c => (aiPatches.has(c.id) ? { ...c, aiReview: aiPatches.get(c.id) } : c));
  return { queue: resultQueue, atlas: resultAtlas, report };
}
