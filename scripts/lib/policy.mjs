import { hash, normalize, normalizeMatch } from './shared.mjs';

const fail = message => { throw new Error(message); };

export const PUBLISHABLE_SOURCE_TYPES = new Set(['official', 'paper', 'media']);

export const KNOWN_MODEL_NAME = /\b(?:GPT[ -]?\d+(?:\.\d+)*(?:o)?(?:[ -](?:mini|nano|pro|thinking|instant|turbo|astra|sol))?|o[1-9](?:[ -](?:mini|pro))?|Claude[ -](?:(?:Opus|Sonnet|Haiku|Fable|Mythos)[ -]\d+(?:\.\d+)*|\d+(?:\.\d+)*(?:[ -](?:Opus|Sonnet|Haiku))?)|Gemini[ -]\d+(?:\.\d+)*(?:[ -](?:Flash(?:[ -]Lite)?|Pro|Ultra|Nano|Argon|Carbon|Hydrogen|Neon|Deep[ -]Think))?|Gemma[ -]\d+(?:\.\d+)*|DeepSeek[ -](?:V\d+(?:\.\d+)*(?:-(?:Terminus|Exp|Pro|Flash(?:-\d{4})?))?|R\d+(?:-\d{4})?)|Qwen[ -]?\d+(?:\.\d+)*(?:-(?:Max|Plus|Turbo|Omni|VL|\d+B(?:-A\d+B)?))?|Kimi[ -]K\d+(?:\.\d+)*(?:[ -](?:Thinking|Flash|Pro))?|GLM[ -]\d+(?:\.\d+)*(?:[ -](?:Air|Flash|Plus))?|Grok[ -]\d+(?:\.\d+)*(?:[ -](?:Fast|Heavy|mini|Beta))?|Llama[ -]\d+(?:\.\d+)*(?:[ -](?:Scout|Maverick|Behemoth))?|Mistral[ -](?:Large|Medium|Small)[ -]\d+(?:\.\d+)*|Mixtral[ -]\d+x\d+B|MiniMax[ -](?:M\d+(?:\.\d+)*(?:[ -](?:Flash|Lightning))?|01)|Muse[ -](?:Spark|Wonder)|Sora[ -]?\d+(?:\.\d+)*|Veo[ -]?\d+(?:\.\d+)*|Wan[ -]?\d+(?:\.\d+)*|Seedance[ -]?\d+(?:\.\d+)*|Kling[ -]?\d+(?:\.\d+)*|Hailuo[ -]?\d+(?:\.\d+)*|CogVideoX?(?:[ -]?\d+(?:\.\d+)*)?|Vidu[ -]?\d+(?:\.\d+)*|PixVerse[ -]?V?\d+(?:\.\d+)*|Gen[ -]?[34](?:\.\d+)?)\b/i;

const VOICE_NAME_RE = /\b(?:live|realtime|real[- ]?time|audio|voice|speech|tts|asr|whisper|transcribe|captioner)\b|语音|实时语音|语音合成|语音识别/i;
const VOICE_BODY_RE = /\b(?:voice(?:\s+ai)?\s+model|real[- ]?time\s+(?:voice|speech|audio)(?:\s+ai)?\s+model|text[- ]to[- ]speech|speech[- ]to[- ]text|speech\s+recognition|audio\s+generation|speech\s+generation|voice\s+synthesis|live\s+audio\s+model)\b|实时语音模型|语音合成模型|语音识别模型|语音模型|音频生成模型/i;
const GENERAL_MULTIMODAL_RE = /\b(?:flagship|general[- ]purpose|large\s+language\s+model|multimodal\s+(?:model|llm)|video\s+generation|text[- ]to[- ]video)\b|通用多模态|大语言模型|视频生成模型/i;
const SPECIALIST_NAME_RE = /\b(?:guard|shield|embed(?:ding)?|rerank(?:er)?|imagen|dall[ -]?e|midjourney|flux|music|lyria|ocr|robotics?)\b|qwen[ -]?\d+(?:\.\d+)*[ -]?guard/i;
const SPECIALIST_TITLE_RE = /\b(?:image\s+generation|text[- ]to[- ]image|music\s+generation|safety\s+classifier|embedding\s+model|robotics?\s+model)\b|图像生成|文生图|音乐生成|嵌入模型|安全分类/i;
const VIDEO_SIGNAL_RE = /\b(?:video\s+generat\w*|text[- ]to[- ]video|image[- ]to[- ]video|sora|veo|kling|wan\s*\d|seedance|hailuo|cogvideo|vidu|pixverse|runway|luma\s+dream\s+machine)\b|视频生成|文生视频|图生视频/i;
const APP_PAPER_RE = /\b(?:protein\s+(?:design|synthesis|folding)|cell[- ]free\s+protein|drug\s+discovery|clinical\s+trial|wet\s+lab|biological\s+protocol|medical\s+diagnosis|applied\s+to\s+\w+\s+research)\b|蛋白质设计|蛋白质合成|药物研发|临床试验|应用研究论文/i;

export function policyHash(registry) {
  return hash({
    version: registry.policyVersion || 1,
    sources: registry.sources.map(s => ({
      id: s.id,
      vendor: s.vendor,
      sourceType: s.sourceType,
      evidencePrefixes: s.evidencePrefixes,
      autoPublish: s.autoPublish || null,
    })),
  });
}

export function sourceFor(registry, id, url) {
  const s = registry.sources.find(x => x.id === id);
  let u;
  try { u = new URL(url); } catch { fail('来源 URL 无效'); }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) fail('来源必须是无凭据的 HTTPS 原文');
  if (!s || !s.evidencePrefixes?.some(prefix => {
    const p = new URL(prefix);
    const path = p.pathname.replace(/\/+$/, '');
    return u.origin === p.origin && (u.pathname === path || u.pathname.startsWith(`${path}/`));
  })) fail('来源不在可核验的原文范围内；转载入口只能发现线索，请补充官网或媒体原文');
  return s;
}

export function verifiableSource(candidate, registry) {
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

export function publishableSource(candidate, registry) {
  const source = verifiableSource(candidate, registry);
  if (!source) return { source: null, code: 'unverifiable_source', reason: '来源不在可核验原文范围内，跳过 AI 审核' };
  if (!PUBLISHABLE_SOURCE_TYPES.has(source.sourceType)) {
    return { source: null, code: 'non_publishable_source', reason: '社区或聚合来源仅作线索发现，不直接进入 AI 发布审核' };
  }
  return { source, code: null, reason: null };
}

/**
 * Unified inclusion scope: LLMs (including general multimodal LLMs) and video generation models only.
 * Excludes dedicated voice/audio/realtime/TTS/ASR models, other specialist models, and application papers.
 */
export function checkModelScope({ name = '', title = '', text = '', summary = '', kind = '', sourceType = '' } = {}) {
  const cleanName = normalizeMatch(name);
  const cleanTitle = normalizeMatch(title);
  const cleanSummary = normalizeMatch(summary);
  const leadText = normalizeMatch(text).slice(0, 1200);
  const head = `${cleanName} ${cleanTitle} ${cleanSummary}`.trim();

  if (VOICE_NAME_RE.test(cleanName)) {
    return { allowed: false, code: 'out_of_scope_voice', reason: '专有语音/音频/实时语音模型不在本站收录范围（仅收录大语言模型与视频生成模型）' };
  }
  const hasVideo = VIDEO_SIGNAL_RE.test(`${head} ${leadText}`);
  const isGeneralMultimodal = GENERAL_MULTIMODAL_RE.test(`${cleanTitle} ${cleanSummary} ${leadText}`);
  if ((VOICE_BODY_RE.test(cleanTitle) || VOICE_BODY_RE.test(cleanSummary) || VOICE_BODY_RE.test(leadText)) && !hasVideo && !isGeneralMultimodal) {
    return { allowed: false, code: 'out_of_scope_voice', reason: '专有语音/音频/TTS/ASR 模型不在本站收录范围' };
  }
  if (SPECIALIST_NAME_RE.test(cleanName) || (SPECIALIST_TITLE_RE.test(`${cleanTitle} ${cleanSummary}`) && !hasVideo && !isGeneralMultimodal)) {
    return { allowed: false, code: 'out_of_scope_specialist', reason: '图像生成/音乐/安全分类/嵌入/机器人等专用模型不在本站收录范围' };
  }
  if (APP_PAPER_RE.test(`${cleanTitle} ${cleanSummary} ${leadText}`) && (kind === '论文公开' || sourceType === 'paper' || !/\b(?:introducing|announcing|releasing)\s+(?:our\s+)?(?:new|latest|next)\s+(?:foundation|language|video)\s+model\b/i.test(`${cleanTitle} ${leadText}`))) {
    return { allowed: false, code: 'out_of_scope_application_paper', reason: '基于已有模型的应用研究论文不属于新模型发布，不在本站收录范围' };
  }
  return { allowed: true };
}
