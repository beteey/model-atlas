# AGENTS.md — model-atlas 工程与协作规范

本文件约定在 `model-atlas`（「模型纪元」）中开发、修改数据、接入 AI 审核及提交代码时必须遵守的规范。

## 1. 架构与零依赖原则

- **运行环境**：Node.js `>=22`（见 `.nvmrc` 与 `package.json`），全项目使用原生 ES Modules（`.mjs` / 前端 `type="module"`）。
- **零构建与零外部依赖**：前端为纯静态站点（位于 `public/`），后端脚本位于 `scripts/`。**禁止**引入非必要的第三方运行时 `npm` 依赖或前端构建工具。
- **模块化分层**：脚本入口（`scripts/*.mjs`）负责 CLI/IO；核心纯逻辑放在 `scripts/lib/*.mjs`，通过参数注入实现无网络、可确定性复现的单元测试。

## 2. 数据真实性与核验红线

- **收录范围**：仅关注大语言模型（LLM）与视频生成模型的新发布与未来线索；暂不收录语音/音频/实时语音/TTS/ASR 模型及纯应用研究论文。
- **强校验必过**：任何对代码或 `public/data/*.json` 的修改，提交前必须通过：
  - `npm run validate`（0 错误）
  - `npm test`（全部通过）
- **指纹与不可篡改约束**：受管线审核的记录在 `pipelineReview.recordHash` 中绑定核心事实 SHA-256（`recordFingerprint`）。禁止直接手改已核验记录的事实字段而不更新修订记录；仅编辑标记 `milestone` 与存档字段 `archiveUrl` / `archivedAt` 可在不触发指纹失效的前提下补充。
- **禁止伪造摘录或越级标注**：
  - `verified` 记录必须来自真实读取的原文正文（禁止以检索摘要冒充全文）。
  - 自动化管线历史事件仅接受 `official` 或 `paper` 来源；历史存量人工记录可按 `about.html` 说明使用 `press_release` / `vendor_community`；`media` / `community` / `aggregator` 严禁确认历史发布。
  - `ai-*` / `auto-*` 管线生成记录必须保留完整 `pipelineReview` 收据，且 `validate.mjs` 会联合核对 `review/queue.json` 与 `public/data/atlas.json` 的一致性。

## 3. AI 审核接入规范

审核管线已移除本地人工审核后台，统一通过 `scripts/lib/review.mjs` 中的 `aiReviewCandidates` 与 `applyDecision` 运行：

- **默认状态**：未传入自定义 `reviewer` 且未启用 `simulate` 时处于占位模式（`placeholder`），不发起外部读取且不改写正式数据。CLI 默认也不保存纯占位结果；只有显式指定 `--write-placeholder` 且未指定 `--dry-run` 时才写回队列。
- **模拟与预演**：`simulate` 使用本地规则，不调用真实大模型。`npm run review:simulate` 自动附带 `--dry-run`；单独使用 `--simulate` 不保证只读，通过校验后可写入正式数据。
- **真实模型**：环境中有 `DASHSCOPE_API_KEY` 且未指定 `--simulate` 时，`scripts/review.mjs` 通过 `scripts/lib/aliyun.mjs` 创建阿里云 `reviewer`（默认双模型兜底 `qwen4-35b-a3b,qwen4-max`）。支持通过逗号分隔的 `ALIYUN_REVIEW_MODEL` / `ALIYUN_SEARCH_MODEL`（或 `ALIYUN_*_FALLBACK_MODELS`）配置自动降级模型列表：HTTP 403/404/429 在本轮标记为耗尽并切换下一个模型，任意 5xx 仅本次切换，401 鉴权失败或全模型耗尽会立即中止本轮剩余调用并返回非零退出码；实际成功的模型名写入审计记录。密钥只放 `.env.local` 或 CI Secrets（模板见 `.env.example`），禁止写入 `public/`、日志或提交；不得记录服务商错误响应正文。
- **队列调度与重试**：审核前先过滤掉不可发布的社区/聚合源（仅打冷却标记，不占用每轮 `maxCandidates` 名额）；`deferred` 暂缓候选在冷却期到期后会自动重新进入审核（同一修订最多重试 3 次，退避间隔 24h → 72h → 168h）。
- **联网搜索与队列清理**：`scripts/search.mjs` 的搜索结果只有落在 `sources.json` 登记范围内才能入队，且不构成证据；`scripts/cleanup-queue.mjs` 只归档仍为 `pending` 的过期线索，保留链接以便去重，不得删除已决定的记录。
- **接入自定义 `reviewer` 接口签名**：
  - 输入：`{ candidate, source, article, atlas, registry, now, epochStart, simulate }`，其中 `article` 包含 `{ url, text, contentHash, html }`。
  - 输出：必须返回以下动作之一：
    - `{ action: 'placeholder', aiModel, reason }`
    - `{ action: 'reject' | 'defer', mode: 'ai', aiModel, reason }`
    - `{ action: 'publish', mode: 'ai', aiModel, reason, record, evidence }`
- **防幻觉硬门禁**：即使 AI 返回 `publish`，`aiReviewCandidates` 仍会执行**第二次独立原文读取**并交给 `applyDecision` 校验：
  - 收录范围统一由 `scripts/lib/policy.mjs` 的 `checkModelScope` 拦截专有语音/音频/TTS/ASR、图像/音乐/安全分类器及应用研究论文，放行通用大语言模型与视频生成模型；
  - `quotes.modelName`、`quotes.eventType`、`quotes.eventDate`（无确定窗口的 forecast 除外）必须是当前读取正文中的精确子串；
  - 历史事件日期不可在未来且不可早于 `site.json` 的 `epochStart`，且 `quotes.eventDate` 中的具体日期必须与 `record.date` 一致（若仅含 `Today` 则必须绑定 HTML 头部唯一发表日期）；
  - 检查 `quotes.eventType` 在原文中的完整分句上下文：拦截截断否定词、疑问句、计划/内测措辞及跨模型拼接，并核验所选事件类型的语义支撑；
  - 任何门禁校验失败将 fail-closed，记录 `rejected_by_guard` 并保持候选为 `pending`。

## 4. 前端安全规范

- **内容安全策略（CSP）**：必须严格遵守 `public/_headers` 中的 `script-src 'self'`，**禁止在任何 HTML 文件中编写内联 `<script>`**，所有页面脚本应以外部文件形式放在 `public/assets/` 下引入。
- **防 XSS**：`public/assets/*.js` 中所有拼装到 `innerHTML` 的动态文本必须通过转义函数 `h()` 处理；外部链接必须包含 `rel="noopener noreferrer"`。
- **Meta 一致性**：所有面向用户的 HTML 页面需保持一致的 `color-scheme`、`theme-color` 及 Open Graph 基础 Meta 标签。

## 5. Git 提交与文件规范

- **换行与格式**：遵守 `.editorconfig`（UTF-8、LF、2 空格缩进、末尾换行）和 `.gitattributes`（统一 LF，防止跨平台行尾差异导致 SHA-256 指纹不一致）。
- **不要提交系统临时文件**：严禁提交 `.DS_Store`、草稿文件（`review/*.tmp`、`review/atlas*-draft.json`）及无关构建产物。
- **文档同步**：功能、命令、配置或审核行为变化时，同步更新 `README.md`，并在 `CHANGELOG.md` 记录重要变更；工程约束变化同步本文件。尚未发布的改动放在「未发布」下，不将本地实现写成已部署状态。常规采集数据无需逐条重复到 Markdown。
- **Commit Message 规范**：采用 Conventional Commits 前缀：
  - `feat:` 新功能或架构能力
  - `fix:` Bug 修复或安全加固
  - `data:` 正式数据或观察名单更新
  - `ui:` 页面样式与交互调整
  - `ci:` GitHub Actions 工作流调整
  - `docs:` 文档与规范更新
  - `chore:` 日常维护或脚本整理
