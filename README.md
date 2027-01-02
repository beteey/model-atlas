# 模型纪元

大模型发布记录站：每条历史发布逐条核验出处，未来发布线索按官方、媒体、周期推测、社区线索分级，社区线索以账号历史命中率作为可信度依据。

纯静态站点，无构建步骤。页面在 `public/`，数据在 `public/data/`。

近期变更见 [CHANGELOG.md](CHANGELOG.md)，工程与审核接入规范见 [AGENTS.md](AGENTS.md)。更新日志中的「未发布」表示本地工作区变更，不代表已提交或部署。

## 本地预览

脚本运行环境为 Node.js 22+，版本约定见 `.nvmrc`。

```bash
npm run dev            # 禁用缓存的本地预览，端口 8080，可用 PORT 修改；或：python3 -m http.server -d public 8080
```

打开 <http://localhost:8080>。页面通过 `fetch` 读取 JSON，直接双击 HTML 打不开数据。

## 目录

```
public/
  index.html  about.html  404.html
  assets/     style.css  app.js  about.js  theme.js  ui.js  404.js  favicon.svg
  data/
    atlas.json      厂商、历史事件、未来线索
    watchlist.json  社区观察名单与历史说法
    sources.json    采集入口与可核验来源范围
    site.json       站点名称、域名、仓库地址与收录起点
  _headers         Cloudflare Pages 安全与缓存头
scripts/
  collect.mjs      采集候选线索
  auto-publish.mjs 官网规则核验与入库
  review.mjs       AI 审核命令入口（有密钥走阿里云，无则占位）
  search.mjs       阿里云联网补查线索
  cleanup-queue.mjs 归档过期待审线索
  dev-server.mjs   本地预览服务
  lib/             采集、排序、审核与证据校验逻辑
  validate.mjs     数据校验（CI 必跑）
  archive.mjs      把已核验来源提交到 Internet Archive
  check-links.mjs  检查来源链接是否失效
  ensure-deployment.mjs 检查并补发部署
  probe-sources.mjs     诊断采集入口
review/
  queue.json       候选队列与审核记录
tests/             回归测试
.github/workflows/ 采集、审核、检查与部署工作流
```

## 自动采集与审核

已接入 GitHub Actions，每 30 分钟采集一次（每小时第 23 和 53 分钟，平台调度可能延迟）。采集与审核分为两阶段：

1. **阶段一：确定性官网规则自动核验（`npm run auto-publish`）**
   先读取 `public/data/sources.json` 的公开 RSS 和官网列表，去重后进入 `review/queue.json`；随后自动核验官网明确已发布的模型，通过后写入正式数据并部署。自动核验只接受登记并启用的所属厂商官网原文：唯一完整模型名、同一发布语句支持的实际开放状态，以及明确事件日期，或“今日”与官网文章发表日期的对应关系。介绍、文档、准备发布、私测邀约、多个模型或日期冲突不会放行。第二次读取必须仍支持同样事实；会保存来源、摘录、日期依据、规则版本与校验记录，标明自动核验。

2. **阶段二：AI 审核管线（`npm run review`）**
   未来计划、媒体报道以及阶段一未自动放行的候选线索进入 AI 审核通道。未配置密钥时运行在占位模式（placeholder），不会修改正式数据或伪造核验结论；配置阿里云密钥后使用真实模型审核。所有 AI 审核结果同样受硬性证据门禁约束：必须提供可核验的 HTTPS 原文摘录，并经二次读取正文 SHA-256 一致性校验和 `scripts/validate.mjs` 校验后才允许入库。

每轮最多处理 24 条候选、并发 3 条，优先按模型发布相关性排序（具体模型发布优先，其次是未来版本与新基础模型线索，再到研究教程、公司和应用新闻）。暂时抓取失败约半小时后重试；证据不足的旧条目约一天后复查，候选或信源政策变化立即重新判断。已忽略、暂缓和已发布的记录不被自动覆盖；同一模型同阶段同日期已收录时自动去重；预测不会自动修改为历史。

在本地运行或预演 AI 审核（需要 Node 22+）：

```bash
cd /Users/xixi/Documents/Codex/model-atlas
npm run review -- --dry-run   # 默认占位预演，不写回正式数据或队列
npm run review:simulate       # 抓取原文并用本地规则模拟审核，不写回正式数据或队列
npm run review                # 默认只输出占位报告，不写回正式数据或队列
```

本地人工审核页面和服务器已移除，`npm run review` 直接运行批量 AI 审核。

**真实 AI 审核（阿里云百炼）**：把 `.env.example` 复制为 `.env.local` 并填写 `DASHSCOPE_API_KEY`、`ALIYUN_BASE_URL`（阿里云 HTTPS 兼容地址）后，`npm run review` 会自动改用阿里云模型审核（默认双模型兜底 `qwen4-35b-a3b,qwen4-max`）。`ALIYUN_REVIEW_MODEL` / `ALIYUN_SEARCH_MODEL` 支持填逗号分隔的模型列表，也可用 `ALIYUN_REVIEW_FALLBACK_MODELS` / `ALIYUN_SEARCH_FALLBACK_MODELS` 单独配置备用模型；当某个模型遇到限额/无权限/不存在（HTTP 403、404、429）时，本轮自动切换到下一个模型并记住已耗尽的模型，任意 5xx 仅本次尝试切换，密钥错误（401）或全部模型耗尽会立即中止本轮并报错。没有密钥时仍是占位模式；加 `--simulate` 则始终使用本地规则模拟（云端 `review.yml` 启用 `simulate` 时强制仅预演）。无论哪种模式，AI 给出的“发布”结论都必须通过收录范围检查、原文摘录上下文、日期绑定和二次读取校验才会入库。

**联网补查**：`npm run search`（预览用 `npm run search:preview`）让阿里云联网搜索模型（默认 `qwen4-max`，可用 `ALIYUN_SEARCH_MODEL` 更换）搜索活跃未过期的预测线索、最近七天大语言模型及最近十四天视频生成模型发布。搜到的链接只有落在 `sources.json` 已登记的可核验范围内才会进入待审队列，其余直接丢弃；搜索结果本身不算证据。每轮最多 `AI_SEARCH_LIMIT`（默认 3，范围 1–12）个查询，没有密钥时云端自动跳过。

**队列清理**：`npm run cleanup`（预览用 `npm run cleanup:preview`）把长期无人处理的待审线索压缩成只保留核心去重字段的精简归档记录，这样采集仍能去重，但队列文件不再无限变大。保留期按相关性分：0 分 7 天、1 分 60 天、2 分 180 天、3 分 365 天。已发布、已忽略、暂缓和重复的记录不受影响。采集工作流每轮在提交前自动执行一次，并在推送前联合校验 `atlas.json` 与 `queue.json`。

| 参数 | 当前行为 |
| --- | --- |
| `--dry-run` | 生成临时草稿并校验，结束后清理；不写回正式数据或队列 |
| `--simulate` / `AI_REVIEW_SIMULATE=true` | 抓取原文、执行规则模拟；未同时指定 `--dry-run` 时，通过证据门禁的结果可写入正式数据 |
| `--write-placeholder` | 非预演时允许写回占位结果到队列；默认不持久化纯占位结果 |
| `AI_REVIEW_LIMIT` | AI 审核批次上限，默认 24，允许 1–120；CLI 并发固定为 3 |

非预演时，有发布、拒绝、暂缓、跳过、抓取失败或门禁拦截结果会自动写回队列；纯占位结果需显式指定 `--write-placeholder` 才保存。社区/聚合来源在审核前先过滤打冷却标记，不占用每轮 24 条审核额度；`deferred` 暂缓候选在冷却时间到期后会自动重试（同一修订最多重试 3 次）。

云端采集工作流会按步骤限制超时，并在提交前执行最终一致性校验；补部署脚本（`scripts/ensure-deployment.mjs`）会比对整个 `public/` 目录树指纹，避免页面资源更新后漏补部署。手动审核工作流启用 `simulate` 时强制走 `--dry-run`。

- [采集运行记录](https://github.com/beteey/model-atlas/actions/workflows/collect.yml)
- [AI 审核运行记录](https://github.com/beteey/model-atlas/actions/workflows/review.yml)
- [部署运行记录](https://github.com/beteey/model-atlas/actions/workflows/deploy.yml)

`review/` 不在网站发布目录中；队列和审核记录保存在 Git 仓库，仓库若公开则也可被查看，不适合保存私密信息。网络正文仅用于当前审核，不整篇写入仓库。采集和审核共用写入队列，失败的 Git 推送不会强行覆盖远端。机器人提交不会自动触发另一个 push 工作流，因此审核任务会显式启动部署。

本机读取来源会使用 macOS 已启用的 HTTPS 回环代理（如果有）；GitHub 定时采集直接运行在云端，电脑无需保持开启。来源网页有地区差异、动态内容或无法提取正文时，暂缓处理。

手动启动完整云端流程：`gh workflow run collect.yml`。`npm run collect` 只收集本地线索；`npm run auto-publish -- --dry-run` 预演官网规则自动核验且不改正式数据，`npm run auto-publish` 才写入本地核验结果。云端提交后会对照最近成功部署的正式数据，未上线或上次部署失败时自动补发。回归检查：`npm test`。`scripts/probe-sources.mjs` 仍仅用于诊断入口。GLM 当前是单页更新日志，页内新增条目和 X 原帖暂需手动补充，不拼造独立文章链接。

## 手动维护已有资料

每周来源检查只将 HTTP 404/410 计为疑似失效并提醒。付费、登录、限流等访问限制和暂时网络故障分别记录在运行报告中，不视为链接失效，也不代表正文已核实。

1. 改 `public/data/*.json`。
2. `npm run validate`，有错误必须先修。
3. 新增已核验来源后跑 `npm run archive`，自动补存档链接。
4. 提交并推送到 `main`，CI 校验通过后自动部署。

校验会拦下这些情况：重复 ID、未知厂商、日期格式错误、历史事件日期在未来、非 https 链接、“已核验”却没有核验日期或只读到检索摘录、分级高于证据所能支撑的级别、社区来源没有关联观察名单账号、社区说法没有原帖链接、已比对说法没有官方依据。

## 收录范围与重要节点

时间线从 `site.json` 的 `epochStart`（2022-11-01）开始，更早的事件会被校验拦下。首页默认只显示 `"milestone": true` 的事件，切到「全部记录」才显示其余条目。自动采集的新发布默认不带这个标记，旗舰级发布需要手动补上；`milestone` 不计入核验指纹，改它不会让自动核验记录失效。

首页支持外观切换、导航随滚动高亮、时间地图拖拽和按 `/` 聚焦搜索。发布预测仅展示未结束的线索，已发布或已取消的条目保留在数据中但不显示在预测区。发布预测默认仅显示模型标题、时间和状态，点击标题展开说明、可信等级与来源，支持键盘操作；时间地图对标签避让，已发布线索不再绘制为预期节点。

## 添加社区说法

在 `watchlist.json` 对应账号的 `trackRecord` 中追加：

```json
{
  "claim": "暗示 Fable 5.5 本周上线",
  "claimUrl": "https://x.com/…/status/…",
  "claimedAt": "2026-10-15",
  "windowEnd": "2026-10-22",
  "outcome": "pending"
}
```

原帖没有给日期（如只说 “soon”）时，`windowEnd` 取发帖后 30 天并在 `note` 里写明。时间窗过期超过 10 天仍无对应官方事件即判为 `miss`；时间窗结束后更新 `outcome`（`hit` / `partial` / `miss`），并补 `resolvedAt`、`evidenceUrl`，有对应历史事件时填 `eventId`。具体判定口径见 `public/data/watchlist.json` 中的 `rules`。

把一条社区说法挂到未来线索上：在 forecast 的 `sources` 中加一条 `"sourceType": "community"`，并填 `"watchlistId": "账号 id"`。

## 部署

先改 `public/data/site.json` 里的 `url`、`repo`、`issues`。

### 方案 A：Cloudflare Pages（推荐，国内访问通常更稳）

1. 把仓库推到 GitHub。
2. Cloudflare 控制台 → Workers & Pages → Create → Pages → Connect to Git，选这个仓库。
3. Framework preset 选 None，Build command 留空，Build output directory 填 `public`。
4. 部署后得到 `*.pages.dev` 域名；可在 Custom domains 绑定自己的域名。
5. 在 GitHub 仓库 Settings → Secrets and variables → Actions → Variables 新建 `DEPLOY_TARGET=cloudflare`，关闭 GitHub Pages 部署任务，只保留校验。

注意：Cloudflare 的 Git 集成不会等 GitHub Actions 校验通过再部署。想要“校验不过就不上线”，可在 Cloudflare 里关掉自动部署、改用 `wrangler pages deploy public` 从 Actions 推送。

不用 Git 也可以直接上传：`npx wrangler pages deploy public --project-name model-atlas`。

### 方案 B：GitHub Pages

1. 推到 GitHub 的 `main` 分支。
2. 仓库 Settings → Pages → Source 选 GitHub Actions。
3. 推送后 `.github/workflows/deploy.yml` 会先校验、再部署，地址为 `https://<用户名>.github.io/model-atlas/`。

GitHub Pages 不读取 `_headers`，安全头只在 Cloudflare 上生效。

## 许可

数据 CC BY 4.0，代码 MIT。
