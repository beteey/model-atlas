import { fetchSourceText } from './collect.mjs';
import { extractArticlePublicationDate } from './official-release.mjs';
import { checkModelScope, KNOWN_MODEL_NAME, policyHash, publishableSource, sourceFor } from './policy.mjs';
import { sortReviewCandidates } from './review-order.mjs';
import { articleText, extractDatesFromText, hash, modelKey, normalize, normalizeMatch, runPool, today, validDate } from './shared.mjs';
import { simulateAiDecision } from './simulate.mjs';

export { articleText, hash, normalize, policyHash, simulateAiDecision, sourceFor, today };

export const AI_REVIEW_VERSION = 'ai-review-placeholder-v1';

const fail = message => { throw new Error(message); };
const EVENTS = ['首次宣布', '预览开放', 'API 上线', '正式发布', '权重开放', '论文公开'];
const FORECAST_KINDS = ['计划发布', '正在训练', '发布暂缓'];
const FORBIDDEN_RELEASE_WORDS = /\b(?:plan|planned|planning|expect|expected|will|would|could|may|might|upcoming|soon|aim|hope|not|never|isn't|aren't|won't|cannot|can't|waitlist|invite[- ]only|invitation[- ]only|private\s+preview|closed\s+beta)\b|计划|预计|即将|将于|将在|拟于|尚未|没有|未开放|未发布|未上线|暂未|内测|邀请制|白名单/i;
const TODAY_WORD = /\btoday\b|今日|今天/i;
const MAX_DEFER_ATTEMPTS = 3;

export const candidateRevision = c => hash({ id: c.id, url: c.canonicalUrl, title: c.title, vendor: c.vendor || null, sources: c.sources });
export const confirmationHash = d => hash({ candidateId: d.candidateId, candidateRevision: d.candidateRevision, policyHash: d.policyHash, record: d.record, evidence: d.evidence, reason: d.reason });
export function recordFingerprint(record) {
  const { pipelineReview, archiveUrl, archivedAt, milestone, ...facts } = record;
  if (facts.sources) facts.sources = facts.sources.map(({ archiveUrl, archivedAt, ...source }) => source);
  return hash(facts);
}

function findContainingClauses(body, quote) {
  const results = [];
  let pos = 0;
  while (pos <= body.length) {
    const idx = body.indexOf(quote, pos);
    if (idx < 0) break;
    let start = idx;
    while (start > 0) {
      const ch = body[start - 1];
      if ('。！？'.includes(ch)) break;
      if ('.!?'.includes(ch) && /\s/.test(body[start] || '')) break;
      start--;
    }
    let end = idx + quote.length;
    while (end < body.length) {
      const ch = body[end];
      if ('。！？'.includes(ch)) { end++; break; }
      if ('.!?'.includes(ch) && (end + 1 >= body.length || /\s/.test(body[end + 1]))) { end++; break; }
      end++;
    }
    const sentence = body.slice(start, end).trim();
    const relStart = idx - start;
    const relEnd = relStart + quote.length;
    // Narrow to the semicolon/contrast clause containing the quote without breaking negations.
    const breaks = [...sentence.matchAll(/[;；]|,\s*(?:though|although|while|whereas|but|however)\b|，\s*(?:但是|不过|但|而)/gi)];
    let cStart = 0, cEnd = sentence.length;
    for (const b of breaks) {
      if (b.index + b[0].length <= relStart) cStart = b.index + b[0].length;
      else if (b.index >= relEnd && cEnd === sentence.length) cEnd = b.index;
    }
    results.push({ sentence, clause: sentence.slice(cStart, cEnd).trim() });
    pos = idx + Math.max(1, quote.length);
  }
  return results;
}

function matchesEventKindSemantic(kind, clause, name, title) {
  if (kind === 'API 上线') return /\bAPI\b|接口/i.test(clause);
  if (kind === '权重开放') return /\b(?:open[- ]?(?:model[- ]?)?weights?|weights|open[- ]?sourc\w*|hugging\s*face|github)\b|权重|开源/i.test(clause);
  if (kind === '预览开放') return /\b(?:preview|beta|experimental|early\s+access|alpha)\b|预览|测试|实验/i.test(`${clause} ${name} ${title}`);
  if (kind === '正式发布') return /\b(?:available|released?|launch(?:ed|ing)?|live|rolling\s+out|rolled\s+out|introduc\w*|open(?:ed)?|public(?:ly)?)\b|发布|上线|开放|推出/i.test(clause);
  if (kind === '首次宣布') return /\b(?:announc\w*|introduc\w*|unveil\w*|debut\w*|reveal\w*|launch\w*|releas\w*)\b|宣布|发布|推出|亮相/i.test(clause);
  if (kind === '论文公开') return /\b(?:paper|arxiv|report|propos\w*|introduc\w*|present\w*|publish\w*)\b|论文|报告/i.test(clause);
  return true;
}

function assertEventSemantics({ matchBody, quote, kind, name, title }) {
  const normQuote = normalizeMatch(quote);
  const contexts = findContainingClauses(matchBody, normQuote);
  if (!contexts.length) fail('eventType 摘录不在原文中');
  const targetKey = modelKey(name);
  const checkForbidden = !['首次宣布', '论文公开'].includes(kind);
  let sawForbidden = false;
  let sawCrossModel = false;
  for (const { clause } of contexts) {
    if (/[?？]/.test(clause)) { sawForbidden = true; continue; }
    if (checkForbidden && (FORBIDDEN_RELEASE_WORDS.test(normQuote) || FORBIDDEN_RELEASE_WORDS.test(clause))) {
      sawForbidden = true;
      continue;
    }
    const mentioned = [...clause.matchAll(new RegExp(KNOWN_MODEL_NAME.source, 'gi'))].map(m => modelKey(m[0]));
    if (mentioned.length && !mentioned.some(k => k === targetKey || k.includes(targetKey) || targetKey.includes(k))) {
      sawCrossModel = true;
      continue;
    }
    if (!matchesEventKindSemantic(kind, clause, name, title)) continue;
    return;
  }
  if (sawForbidden) fail('该摘录上下文描述计划、疑问或尚未可用，不能当成已经发布');
  if (sawCrossModel) fail('该摘录指向其他模型，不能跨模型拼接发布证据');
  fail(`该摘录上下文不能证明「${kind}」已经发生`);
}

function assertEventDateBinding({ quote, eventTypeQuote, date, articleDate }) {
  const parsed = extractDatesFromText(normalizeMatch(quote)).filter(d => d.value);
  if (parsed.length) {
    const values = [...new Set(parsed.map(d => d.value))];
    if (!values.includes(date)) fail('日期摘录与记录日期不一致');
    return;
  }
  if ((TODAY_WORD.test(quote) || TODAY_WORD.test(eventTypeQuote || '')) && articleDate && articleDate === date) return;
  fail('日期摘录缺少与记录一致的具体日期，且无法绑定文章发布日期');
}

function applyDecisionMutable({ queue: q, atlas: a, registry, decision: d, evidence, actor = 'model-atlas-ai', now = new Date(), epochStart }) {
  if (!actor || !/^[a-z\d][a-z\d-]{0,50}$/i.test(actor)) fail('缺少可信审核人');
  const c = q.candidates.find(x => x.id === d.candidateId);
  if (!c) fail('候选不存在');
  if (['published', 'rejected', 'duplicate'].includes(c.status)) fail('该候选已经处理，不可重复发布');
  if (d.candidateRevision !== candidateRevision(c)) fail('候选内容已变化，请重新审核');
  const at = now.toISOString(), date = today(now);
  if (['reject', 'defer'].includes(d.action)) {
    if (!normalize(d.reason)) fail('请填写处理原因');
    const prevAttempts = c.status === 'deferred' && c.review?.candidateRevision === d.candidateRevision ? (c.review?.attempts || 1) : 0;
    c.status = d.action === 'reject' ? 'rejected' : 'deferred';
    c.review = {
      by: actor,
      at,
      action: d.action,
      reason: normalize(d.reason),
      candidateRevision: d.candidateRevision,
      ...(d.action === 'defer' ? { attempts: prevAttempts + 1 } : {}),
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
  const scope = checkModelScope({ name: r.name, title: c.title, text: body, summary: r.summary, kind: r.kind, sourceType: source.sourceType });
  if (!scope.allowed) fail(scope.reason);
  const matchBody = normalizeMatch(body);
  for (const key of ['modelName', 'eventType', 'eventDate']) {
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
  let record;
  if (r.type === 'event') {
    if (!['official', 'paper'].includes(source.sourceType)) fail('历史发布必须有所属厂商官方原文或论文依据');
    if (source.sourceType === 'paper' && r.kind !== '论文公开') fail('论文只能支持论文公开，不能确认产品已经发布');
    if (!EVENTS.includes(r.kind)) fail('请选择明确的历史事件类型');
    if (!validDate(r.date)) fail('事件日期无效');
    if (r.date > date) fail('历史日期在未来，应放入未来线索');
    if (epochStart && r.date < epochStart) fail(`事件早于收录起点 ${epochStart}，本站不收录`);
    assertEventDateBinding({ quote: e.quotes.eventDate, eventTypeQuote: e.quotes.eventType, date: r.date, articleDate: evidence?.articleDate || null });
    assertEventSemantics({ matchBody, quote: e.quotes.eventType, kind: r.kind, name: r.name, title: c.title || '' });
    record = {
      id: r.id, vendor: r.vendor, name: normalize(r.name), date: r.date, kind: r.kind, summary: normalize(r.summary), url: e.url, sourceType: source.sourceType, tags: [],
      audit: { status: 'verified', checkedAt: date, verifiedAt: date, supports: normalize(e.note), support: { modelName: true, eventDate: true, eventType: true }, method },
      pipelineReview: receipt,
    };
  } else {
    if (!['official', 'media'].includes(source.sourceType)) fail('目前仅发布核实后的官方计划或媒体线索，社区与转载留在待审核');
    if (!FORECAST_KINDS.includes(r.kind)) fail('请选择明确的未来状态');
    for (const field of ['windowStart', 'windowEnd']) if (r[field] && !validDate(r[field])) fail('预测日期无效');
    if (r.windowStart && r.windowEnd && r.windowStart > r.windowEnd) fail('预测窗口顺序错误');
    const confidence = source.sourceType;
    const dateLabel = r.windowStart || r.windowEnd ? [r.windowStart, r.windowEnd].filter(Boolean).join(' — ') : '发布时间待定';
    record = {
      id: r.id, vendor: r.vendor, name: normalize(r.name), kind: r.kind, confidence, evidenceLabel: confidence === 'official' ? '官方计划' : '媒体报道', status: r.kind, dateLabel,
      dateDetail: normalize(e.note), summary: normalize(r.summary), checkedAt: date,
      ...(r.windowStart ? { windowStart: r.windowStart } : {}), ...(r.windowEnd ? { windowEnd: r.windowEnd } : {}),
      sources: [{ title: source.name || source.id, url: e.url, sourceType: confidence, verification: 'verified', verifiedAt: date, method, supports: normalize(e.note), note: normalize(e.note), quote: normalize(e.quotes.eventType) }],
      changes: [{ date, text: normalize(d.reason) || (receiptMode === 'ai' ? 'AI 核对原文后首次收录。' : '人工核对原文后首次收录。') }],
      pipelineReview: receipt,
    };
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
  receipt.recordHash = recordFingerprint(record);
  a[r.type === 'event' ? 'historyCheckedAt' : 'radarCheckedAt'] = date;
  c.status = 'published';
  c.review = { ...receipt, action: 'publish', recordId: r.id, recordHash: receipt.recordHash, reason: normalize(d.reason) };
  return { queue: q, atlas: a, published: true };
}

export function applyDecision(args) {
  return applyDecisionMutable({ ...args, queue: structuredClone(args.queue), atlas: structuredClone(args.atlas) });
}

export function validateAiReceipt(record, registry, { isForecast = false } = {}) {
  const receipt = record.pipelineReview;
  if (receipt?.mode !== 'ai') return;
  if (receipt.by !== 'model-atlas-ai' || !receipt.at || !receipt.candidateId || !receipt.aiModel) fail('AI 核验收据缺少审核元信息');
  for (const key of ['decisionHash', 'contentHash', 'policyHash', 'recordHash']) {
    if (!/^[a-f0-9]{64}$/.test(receipt[key] || '')) fail(`AI 核验收据缺少完整 ${key}`);
  }
  const source = sourceFor(registry, receipt.sourceId, receipt.sourceUrl);
  if (!isForecast) {
    if (!['official', 'paper'].includes(source.sourceType) || record.url !== receipt.sourceUrl) fail('AI 历史事件收据来源与记录不符');
  } else if (!['official', 'media'].includes(source.sourceType)) {
    fail('AI 未来线索收据来源类型不合法');
  }
  for (const key of ['modelName', 'eventType']) {
    const q = normalize(receipt.quotes?.[key]);
    if (q.length < 4 || q.length > 1200) fail(`AI 核验收据缺少 ${key} 原文摘录`);
  }
  if (!normalizeMatch(receipt.quotes.modelName).toLowerCase().includes(normalizeMatch(record.name).toLowerCase())) fail('AI 核验收据模型名与摘录不一致');
  if (!isForecast || record.windowStart || record.windowEnd) {
    const dq = normalize(receipt.quotes?.eventDate);
    if (dq.length < 4 || dq.length > 1200) fail('AI 核验收据缺少 eventDate 原文摘录');
  }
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
    fatalError: null,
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

  const isEligible = candidate => {
    const rev = candidateRevision(candidate);
    const prev = candidate.aiReview;
    const sameContext = prev?.reviewKey === reviewKey && prev.ruleVersion === AI_REVIEW_VERSION && prev.policyHash === policy && prev.candidateRevision === rev;
    if (candidate.status === 'pending') {
      return !(sameContext && prev.retryAfter > at);
    }
    if (candidate.status === 'deferred') {
      // Allow deferred candidates to re-enter review once retryAfter elapses (up to MAX_DEFER_ATTEMPTS per revision).
      if (!activeMode) return false;
      const attempts = candidate.review?.candidateRevision === rev ? (candidate.review?.attempts || 1) : 0;
      if (attempts >= MAX_DEFER_ATTEMPTS) return false;
      return !(sameContext && prev.retryAfter > at);
    }
    return false;
  };

  const ordered = sortReviewCandidates(queue.candidates, registry).filter(isEligible);

  if (!activeMode) {
    const selected = ordered.slice(0, maxCandidates);
    const updates = new Map();
    for (const candidate of selected) {
      report.checked++;
      const decision = simulateAiDecision({ candidate, simulate: false, now, epochStart });
      updates.set(candidate.id, {
        ...candidate,
        aiReview: stamp({ status: 'placeholder', mode: 'placeholder', model: decision.aiModel || 'ai-placeholder-v1', reason: decision.reason }, candidate),
      });
      report.placeholder++;
    }
    return {
      queue: { ...queue, candidates: queue.candidates.map(c => updates.get(c.id) || structuredClone(c)) },
      atlas: structuredClone(atlas),
      report,
    };
  }

  // Separate unreviewable sources BEFORE slicing maxCandidates so community/aggregator items never steal LLM slots.
  const reviewable = [];
  const aiPatches = new Map();
  for (const candidate of ordered) {
    const check = publishableSource(candidate, registry);
    if (!check.source) {
      aiPatches.set(candidate.id, stamp({ status: 'skipped', code: check.code, reason: check.reason }, candidate, 7 * 24 * 60 * 60 * 1000));
      report.checked++;
      report.skipped++;
    } else {
      reviewable.push({ candidate, source: check.source });
    }
  }
  const tasks = reviewable.slice(0, maxCandidates);
  const activeReviewer = typeof reviewer === 'function' ? reviewer : simulateAiDecision;
  let fatalError = null;

  const outcomes = await runPool(tasks, concurrency, async ({ candidate, source }) => {
    if (fatalError) return { kind: 'aborted' };
    const validateUrl = url => sourceFor(registry, source.id, url);
    let first, article;
    try {
      first = await fetchText(candidate.canonicalUrl, { validateUrl });
      sourceFor(registry, source.id, first.url);
      const text = articleText(first.text);
      article = { url: first.url, text, contentHash: hash(text), html: first.text, articleDate: extractArticlePublicationDate(first.text) };
    } catch (error) {
      return { kind: 'failed', code: 'source_unavailable', reason: String(error.message || error).slice(0, 300) };
    }
    if (fatalError) return { kind: 'aborted' };
    let aiOut;
    try {
      aiOut = await activeReviewer({ candidate, source, article, atlas, registry, now, epochStart, simulate });
    } catch (error) {
      const code = error?.code || (error?.status === 401 ? 'ai_auth_failed' : 'ai_error');
      const reason = String(error.message || error).slice(0, 300);
      if (error?.fatal || error?.status === 401 || code === 'ai_auth_failed' || code === 'ai_arrearage' || code === 'ai_models_exhausted') {
        fatalError = { code, reason };
        return { kind: 'fatal', code, reason };
      }
      return { kind: 'failed', code, reason };
    }
    if (aiOut?.action === 'publish') {
      try {
        const second = await fetchText(first.url, { validateUrl });
        sourceFor(registry, source.id, second.url);
        const secondText = articleText(second.text);
        return { kind: 'decision', source, article, second: { url: second.url, text: secondText, articleDate: extractArticlePublicationDate(second.text) }, aiOut };
      } catch (error) {
        return { kind: 'failed', code: 'source_unavailable', reason: String(error.message || error).slice(0, 300) };
      }
    }
    return { kind: 'decision', source, article, aiOut };
  });

  const resultQueue = structuredClone(queue);
  const resultAtlas = structuredClone(atlas);
  if (fatalError) report.fatalError = fatalError;

  for (let index = 0; index < tasks.length; index++) {
    const { candidate } = tasks[index];
    const outcome = outcomes[index];
    if (!outcome || outcome.kind === 'aborted') continue;
    report.checked++;

    if (outcome.kind === 'fatal') {
      report.failed++;
      // Keep candidate pending without poisoning it as source_unavailable.
      continue;
    }
    if (outcome.kind === 'failed') {
      aiPatches.set(candidate.id, stamp({ status: 'failed', code: outcome.code || 'source_unavailable', reason: outcome.reason }, candidate, 30 * 60 * 1000));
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
        applyDecisionMutable({ queue: resultQueue, atlas: resultAtlas, registry, decision, actor: 'model-atlas-ai', now, epochStart });
        const target = resultQueue.candidates.find(c => c.id === candidate.id);
        const attempts = target?.review?.attempts || 1;
        const retryMs = aiOut.action === 'reject' ? 0 : (attempts === 1 ? 24 : attempts === 2 ? 72 : 168) * 60 * 60 * 1000;
        aiPatches.set(candidate.id, stamp({
          status: aiOut.action === 'reject' ? 'rejected' : 'deferred',
          mode: 'ai',
          model: decision.aiModel,
          reason: normalize(aiOut.reason),
        }, candidate, retryMs));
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
        applyDecisionMutable({ queue: resultQueue, atlas: resultAtlas, registry, decision, evidence: second, actor: 'model-atlas-ai', now, epochStart });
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

  for (const c of resultQueue.candidates) {
    if (aiPatches.has(c.id)) c.aiReview = aiPatches.get(c.id);
  }
  return { queue: resultQueue, atlas: resultAtlas, report };
}
