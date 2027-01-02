import { extractDatesFromText, hash, modelKey, normalize, today } from './shared.mjs';
import { checkModelScope, KNOWN_MODEL_NAME } from './policy.mjs';

const NON_MODEL_NEWS = /\b(?:acquir\w*|funding|raises?|invests?|hires?|hiring|joins?|office|partnership|advertis\w*|ad stack|ads|signups|conference|summit|webinar|plugin|mini app|robot(?:ics)?|music|speech|voice|audio|tts|asr|realtime|ocr|embedding|classifier|image generation)\b|融资|收购|招聘|任命|合作|广告|峰会|会议|办公室|插件|小程序|机器人|图像生成|语音合成|语音识别|实时语音/i;
const FORBIDDEN_RELEASE_WORDS = /\b(plan|planned|expect|expected|will|upcoming|soon|aim|hope|not|never)\b|计划|预计|即将|将于|将在|拟于|尚未|没有|未开放|未发布/i;
const RELEASE_CUE = /\b(?:available(?:\s+today)?|released?|launch(?:ed|ing)?|now\s+live|open[- ]weights?|open[- ]sourc\w*|api\s+access)\b|正式发布|已发布|已上线|正式上线|预览开放|权重开放|已开源|开放权重|首次宣布/i;
const FORECAST_CUE = /\b(?:plan(?:s|ned)?|expect(?:ed)?|upcoming|will\s+(?:release|launch|be available)|currently training|delay(?:ed)?|postponed)\b|计划发布|预计发布|正在训练|发布暂缓|延期/i;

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
    return { action: 'reject', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：非基础模型发布或未来线索' };
  }
  const body = normalize(article?.text);
  if (!body || body.length < 80 || /^(just a moment|access denied|sign in to continue)/i.test(body)) {
    return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：原文正文不足或受限，暂缓处理' };
  }
  const vendor = source?.vendor || candidate?.vendor;
  if (!vendor || !atlas?.vendors?.some(v => v.id === vendor)) {
    return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：无法确定所属厂商，暂缓处理' };
  }
  const modelName = findModelInBody(candidate, body);
  if (!modelName) {
    return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：原文未确认明确的模型名称，暂缓处理' };
  }
  const scope = checkModelScope({ name: modelName, title, text: body, sourceType: source?.sourceType });
  if (!scope.allowed) {
    return { action: 'reject', mode: 'ai', aiModel: 'ai-simulator-v1', reason: `AI 模拟审核：${scope.reason}` };
  }
  const sentences = body.split(/(?<=[。！？])|(?<=[.!?])(?:\s+|$)/u).map(normalize).filter(s => s.length >= 4 && s.length <= 1200);
  const modelQuote = pickQuote(sentences, modelName, modelName);
  if (!modelQuote) {
    return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：模型名称缺少可核对的原文摘录，暂缓处理' };
  }
  const todayStr = today(now);
  const releaseSentence = ['official', 'paper'].includes(source?.sourceType)
    ? sentences.find(s => (source.sourceType === 'paper' ? /\b(?:paper|arxiv|propose|introduce)\b|论文/i.test(s) : RELEASE_CUE.test(s)) && !FORBIDDEN_RELEASE_WORDS.test(s))
    : null;
  const historicalDates = extractDatesFromText(body).filter(d => d.value && d.value <= todayStr && (!epochStart || d.value >= epochStart));

  if (releaseSentence && historicalDates.length) {
    const dateMatch = historicalDates[0];
    const dateQuote = pickQuote(sentences, dateMatch.quote, dateMatch.quote);
    let kind = '正式发布';
    if (source.sourceType === 'paper') kind = '论文公开';
    else if (/\b(?:preview|experimental|beta)\b|预览/i.test(`${releaseSentence} ${title}`)) kind = '预览开放';
    else if (/\b(?:open[- ]?(?:model[- ]?)?weights?|open[- ]?sourc\w*)\b|权重|开源/i.test(releaseSentence)) kind = '权重开放';
    else if (/\bAPI\b/i.test(releaseSentence)) kind = 'API 上线';
    const id = 'ai-' + hash([vendor, modelKey(modelName), kind, dateMatch.value]).slice(0, 16);
    const exists = (atlas.events || []).some(e => e.id === id || (e.vendor === vendor && normalize(e.name).toLowerCase() === normalize(modelName).toLowerCase() && e.kind === kind && e.date === dateMatch.value));
    if (exists) {
      return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：与已收录事件重复，暂缓处理' };
    }
    return {
      action: 'publish',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核通过，原文支持名称、事件类型与发布日期',
      record: { id, type: 'event', vendor, name: modelName, kind, date: dateMatch.value, summary: `${modelName} ${kind}（AI 模拟审核原文，日期 ${dateMatch.value}）。`, operation: 'create' },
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
    const id = 'ai-' + hash([vendor, modelKey(modelName), kind, 'forecast']).slice(0, 16);
    const exists = (atlas.forecasts || []).some(x => x.id === id || (x.vendor === vendor && normalize(x.name).toLowerCase() === normalize(modelName).toLowerCase() && x.kind === kind));
    if (exists) {
      return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：与已有未来线索重复，暂缓处理' };
    }
    return {
      action: 'publish',
      mode: 'ai',
      aiModel: 'ai-simulator-v1',
      reason: 'AI 模拟审核通过，原文支持未来发布线索',
      record: { id, type: 'forecast', vendor, name: modelName, kind, windowStart: '', windowEnd: '', summary: `${modelName} ${kind}（AI 模拟审核原文，时间待定）。`, operation: 'create' },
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

  return { action: 'defer', mode: 'ai', aiModel: 'ai-simulator-v1', reason: 'AI 模拟审核：原文证据不足，暂缓处理' };
}
