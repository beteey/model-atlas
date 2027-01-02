// 模型纪元 · 前端逻辑（无构建步骤，纯静态）
const $ = (s) => document.querySelector(s);
const h = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f = (d) => String(d).replace(/-/g, '.');
const safeColor = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : 'var(--acc)');
const T = (d) => new Date(d + 'T00:00:00Z').getTime();
const DAY = 864e5;
const TRACK_TAIL = 220, TRACK_PAD = 18;
const LABEL_ROWS = 5, LABEL_GAP = 10;
const LEDGER_PREVIEW = 6;
const STALE_FORECAST_DAYS = 30;
const DONE = ['已发布', '已取消', '取消'];
const CLOSED = [...DONE, '发布暂缓', '已暂停', '已过期'];

const ST = { verified: ['已核验', 't-v'], unverified: ['未核验', 't-b'], blocked: ['待复核', 't-b'], unavailable: ['无法读取', 't-u'] };
const FST = { verified: ['已读原帖', 't-m'], unverified: ['未读', 't-b'], blocked: ['待复核', 't-b'], unavailable: ['无法读取', 't-u'] };
const chip = (s, map = ST) => { const a = map[s] || ['未知', 't-b']; return `<span class="tag ${a[1]}">${a[0]}</span>`; };

const SOURCE_TYPE = {
  official: '官方一手', paper: '论文', press_release: '厂商新闻稿', media: '媒体报道',
  vendor_community: '厂商社区文章', community: '社区账号', aggregator: '第三方整理',
};
const tier = (e) => SOURCE_TYPE[e.sourceType] || '来源待核实';
const shortMethod = (m) => {
  const s = String(m || '');
  if (/AI\s*审核/.test(s)) return 'AI 二次核验原文';
  if (/官网规则自动核验/.test(s)) return '官网规则二次核验';
  return s;
};

const ACCOUNT_TYPE = { leaker: '爆料', 'reverse-engineer': '逆向分析', analyst: '行业分析', aggregator: '资讯聚合', commentator: '评论解读', reporter: '记者' };
const OUTCOME = { hit: ['命中', 't-v'], partial: ['部分命中', 't-b'], miss: ['未命中', 't-u'], pending: ['待比对', 't-m'] };

const link = (u, t) => `<a href="${h(u)}" target="_blank" rel="noopener noreferrer">${h(t)}</a>`;
const archiveLink = (s) => s.archiveUrl ? `<a class="arc" href="${h(s.archiveUrl)}" target="_blank" rel="noopener noreferrer" title="存档于 ${h(s.archivedAt || '')}">存档</a>` : '';
const renderChips = (el, items, active, attr, extra = '') => {
  el.innerHTML = items.map(([k, t]) => `<button class="chip" type="button" data-${attr}="${h(k)}" aria-pressed="${active === k}">${h(t)}</button>`).join('') + extra;
};

async function loadJSON(path) {
  const r = await fetch(path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
  return r.json();
}

function showLoadError(err) {
  const isFile = location.protocol === 'file:';
  $('main').insertAdjacentHTML('afterbegin', `<p class="err" role="alert">数据加载失败：${h(err.message)}。${isFile ? '本页需要通过 HTTP 访问，不能直接双击打开。请在项目目录运行 <code>npm run dev</code> 或 <code>python3 -m http.server -d public 8080</code>，然后访问 <code>http://localhost:8080</code>。' : '请稍后刷新，或到勘误页反馈。'}</p>`);
}

function init({ D, W, SITE }) {
  const V = Object.fromEntries(D.vendors.map((v) => [v.id, v]));
  const A = Object.fromEntries((W.accounts || []).map((a) => [a.id, a]));
  const TZ = SITE.timezone || 'Asia/Taipei';
  document.querySelectorAll('[data-tz]').forEach((el) => { el.textContent = SITE.timezoneLabel || TZ; });
  if (SITE.repo) $('#repo-link').href = SITE.repo;
  if (SITE.issues) $('#issues-link').href = SITE.issues;

  const EPOCH = SITE.epochStart || '2022-11-01';
  const E = D.events.filter((e) => e.date >= EPOCH).sort((a, b) => b.date.localeCompare(a.date));
  const todayKey = () => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const part = (t) => parts.find((p) => p.type === t).value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  };
  let TODAY = todayKey();

  function shiftMonths(date, months) {
    const d = new Date(T(date)), day = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return d.toISOString().slice(0, 10);
  }
  const normModel = (s) => String(s || '').toLowerCase().replace(/[\s_\-\u2010-\u2015/]+/g, '');
  const daysBetween = (from, to) => Math.round((T(to) - T(from)) / DAY);
  const stageMatches = (forecastKind, eventKind) => {
    if (/权重/.test(forecastKind || '')) return /权重/.test(eventKind || '');
    if (/扩大开放/.test(forecastKind || '')) return /广泛开放|正式发布|全面开放/.test(eventKind || '');
    return /正式发布|首次发布|API|上线|预览/.test(eventKind || '');
  };
  const forecastPublished = (x) =>
    DONE.includes(x.status) ||
    Boolean(x.resolvedEventId) ||
    E.some((e) => e.audit?.status === 'verified' && e.vendor === x.vendor && normModel(e.name) === normModel(x.name) && stageMatches(x.kind, e.kind));
  const forecastStale = (x, today = TODAY) => Boolean(x.windowEnd && !CLOSED.includes(x.status) && daysBetween(x.windowEnd, today) > STALE_FORECAST_DAYS);
  const isActiveForecast = (x, today = TODAY) => !CLOSED.includes(x.status) && !forecastPublished(x) && !forecastStale(x, today);
  function forecastState(x, today = TODAY) {
    const closed = CLOSED.includes(x.status);
    const overdue = Boolean(x.windowEnd && x.windowEnd < today && !closed);
    return {
      overdue,
      status: overdue ? '已过期' : x.status,
      dateLabel: x.dateLabel,
      notice: overdue ? `原预测截止 ${f(x.windowEnd)}，官网暂未确认发布。` : '',
    };
  }

  // ---------- 观察名单统计 ----------
  const minN = W.rules?.minResolvedForRate ?? 5;
  function accountStats(a) {
    const rec = a.trackRecord || [];
    const n = (k) => rec.filter((r) => r.outcome === k).length;
    const hit = n('hit'), partial = n('partial'), miss = n('miss'), pending = n('pending');
    const resolved = hit + partial + miss;
    const rate = resolved ? (hit + partial * 0.5) / resolved : null;
    return { hit, partial, miss, pending, resolved, rate, enough: resolved >= minN };
  }
  const rateText = (st) => st.resolved === 0 ? (st.pending ? `待比对 ${st.pending} 条` : '暂无记录') : st.enough ? `命中率 ${Math.round(st.rate * 100)}%` : `已比对 ${st.resolved} 条`;
  const accountBadge = (id) => {
    const a = A[id]; if (!a) return '';
    const st = accountStats(a);
    return `<span class="badge">${h(a.handle || a.name)}${st.enough ? ` · 命中率 ${Math.round(st.rate * 100)}%` : ''}</span>`;
  };

  $('#snap').textContent = f([D.checkedAt, D.historyCheckedAt, D.radarCheckedAt, W.checkedAt].filter(Boolean).sort().at(-1));

  // ---------- 雷达（无有效预测时自动将时间线顶到首屏） ----------
  let rf = 'all';
  const CL = { official: 3, media: 2, estimated: 1, community: 1 };
  const RL = [['all', '全部线索'], ['official', '官方'], ['media', '媒体报道'], ['estimated', '周期推测'], ['community', '社区线索']];
  const CONF_LABEL = { official: '官方计划', media: '媒体报道', estimated: '周期推测', community: '社区传闻' };

  function renderForecastCard(x, i) {
    const state = forecastState(x);
    const metaTime = state.overdue ? `${state.dateLabel} · 已过期` : state.dateLabel;
    const vendor = V[x.vendor];
    const dots = [1, 2, 3].map((j) => `<i class="${j <= (CL[x.confidence] || 1) ? 'on' : ''}"></i>`).join('');
    return `<article class="rc forecast-details" style="--c:${safeColor(vendor?.color)};--i:${i}">
      <button type="button" class="forecast-card-btn" data-f="${h(x.id)}">
        <h3>${h(x.name)}</h3>
        <div class="forecast-preview"><span>${h(vendor?.name || x.vendor)}</span><span>${h(metaTime)}</span></div>
        <div class="meter">${dots}&nbsp;${h(CONF_LABEL[x.confidence] || x.evidenceLabel)}</div>
        <p>${h(x.summary)}</p>
      </button>
    </article>`;
  }

  function radar() {
    const activeAll = D.forecasts.filter((x) => isActiveForecast(x));
    const emptyAll = activeAll.length === 0;
    $('main').classList.toggle('radar-empty', emptyAll);
    $('#rf').hidden = emptyAll;
    if (emptyAll) {
      $('#rg').innerHTML = '<p class="sub" style="margin:0">暂无新预测</p>';
      return;
    }
    renderChips($('#rf'), RL, rf, 'k');
    const L = activeAll.filter((x) => rf === 'all' || x.confidence === rf);
    $('#rg').innerHTML = L.length ? L.map(renderForecastCard).join('') : '<p class="sub">当前分类下暂无新预测</p>';
  }
  $('#rf').onclick = (e) => { const k = e.target.dataset.k; if (k) { rf = k; radar(); } };
  $('#rg').onclick = (e) => { const t = e.target.closest('[data-f]'); if (t) openF(t.dataset.f); };
  radar();

  // ---------- 观察名单（有记录的优先，默认收起空账号） ----------
  let wf = 'all', showEmptyWatch = false;
  function renderWatchCard(a, i) {
    const st = accountStats(a);
    const detail = st.resolved ? `${st.hit} 命中 · ${st.partial} 部分 · ${st.miss} 未中${st.pending ? ` · ${st.pending} 待比对` : ''}` : '';
    const focus = (a.focus || []).map((v) => `<span style="color:${safeColor(V[v]?.color)}">${h(V[v]?.name || v)}</span>`).join('');
    return `<article class="wc" style="--i:${i}">
      <div class="meta"><span>${h(ACCOUNT_TYPE[a.type] || a.type)} · ${h(a.platform)}</span></div>
      <h3>${h(a.name)}<small>${link(a.url, a.handle || a.url)}</small></h3>
      <div class="rate"><b>${h(rateText(st))}</b>${detail ? `<small>${h(detail)}</small>` : ''}</div>
      <div class="focus">${focus}</div>
      <button class="btn" type="button" data-a="${h(a.id)}">历史说法</button>
    </article>`;
  }

  function watch() {
    const accounts = (W.accounts || []).slice().sort((p, q) => {
      const sp = accountStats(p), sq = accountStats(q);
      return (sq.resolved - sp.resolved) || (sq.pending - sp.pending) || ((q.trackRecord || []).length - (p.trackRecord || []).length);
    });
    const vendorsInUse = D.vendors.filter((v) => accounts.some((a) => (a.focus || []).includes(v.id)));
    const emptyCount = accounts.filter((a) => !(a.trackRecord || []).length).length;
    const toggleBtn = wf === 'all' && emptyCount > 0
      ? `<button class="chip chip-ghost" type="button" data-w-empty="1" aria-pressed="${showEmptyWatch}">${showEmptyWatch ? '收起其他账号' : `其他账号（${emptyCount}）`}</button>`
      : '';
    renderChips($('#wf'), [['all', '全部'], ...vendorsInUse.map((v) => [v.id, v.name])], wf, 'w', toggleBtn);
    const L = accounts.filter((a) => (wf !== 'all' ? (a.focus || []).includes(wf) : (showEmptyWatch || (a.trackRecord || []).length > 0)));
    $('#wg').innerHTML = L.length ? L.map(renderWatchCard).join('') : '<p class="sub">暂无跟踪账号。</p>';
  }
  $('#wf').onclick = (e) => {
    if (e.target.dataset.wEmpty) { showEmptyWatch = !showEmptyWatch; watch(); return; }
    const k = e.target.dataset.w; if (k) { wf = k; watch(); }
  };
  $('#wg').onclick = (e) => { const k = e.target.dataset.a; if (k) openA(k); };
  watch();

  // ---------- 时间地图 ----------
  const S = { range: 'all', tier: 'key', view: 'map', vendor: 'all', q: '' };
  const shown = (v) => S.vendor === 'all' || S.vendor === v;
  const rangeStart = () => S.range === '1y' ? shiftMonths(TODAY, -12) : EPOCH;
  const rangeEnd = () => [shiftMonths(TODAY, 3), ...E.map((e) => e.date), ...D.forecasts.filter((x) => isActiveForecast(x)).map((x) => x.windowEnd)].filter(Boolean).sort().at(-1);
  const activeVendors = () => D.vendors.filter((v) => E.some((e) => e.vendor === v.id) || D.forecasts.some((x) => x.vendor === v.id && isActiveForecast(x)));

  function chips() {
    const q = S.q.trim();
    renderChips($('#rng'), [['all', `${EPOCH.slice(0, 4)}.${EPOCH.slice(5, 7)} 至今`], ['1y', '近一年']], S.range, 'r');
    renderChips($('#tr'), [['key', '重要节点'], ['all', '全部记录']], q ? 'all' : S.tier, 't');
    renderChips($('#vw'), [['map', '地图'], ['list', '列表']], S.view, 'v');
    renderChips($('#vf'), [['all', '全部厂商'], ...activeVendors().map((v) => [v.id, v.name])], S.vendor, 'c');
  }

  function items() {
    const q = S.q.trim().toLowerCase(), start = rangeStart();
    const a = E.filter((e) =>
      e.date >= start &&
      (S.tier === 'all' || q || (e.milestone && e.audit?.status === 'verified')) &&
      shown(e.vendor) &&
      (!q || (e.name + (V[e.vendor]?.name || '') + (V[e.vendor]?.zh || '') + (e.tags || []).join('') + e.summary).toLowerCase().includes(q)));
    const b = D.forecasts.filter((x) =>
      isActiveForecast(x) &&
      (!x.windowEnd || x.windowEnd >= start) &&
      shown(x.vendor) &&
      (!q || (x.name + (V[x.vendor]?.name || '') + (V[x.vendor]?.zh || '') + x.summary).toLowerCase().includes(q)));
    return [a, b];
  }

  const labelWidth = (s) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 12 : 6.8), 12);

  function renderList(a, b) {
    const forecastHtml = b.length
      ? '<h4>预期线索</h4>' + b.map((x) => {
        const st = forecastState(x);
        return `<button class="row" type="button" data-f="${h(x.id)}"><small>${h(x.windowEnd ? f(x.windowEnd) : '待定')}</small><span><b>${h(x.name)}</b> <small class="row-meta">${h(V[x.vendor]?.name || x.vendor)} · ${h(x.kind)}</small></span><span class="tag t-m">${h(st.status)}</span></button>`;
      }).join('')
      : '';
    const byYear = {};
    a.forEach((e) => (byYear[e.date.slice(0, 4)] ??= []).push(e));
    const historyHtml = Object.keys(byYear).sort().reverse().map((k) =>
      `<h4>${h(k)}</h4>` + byYear[k].map((e) =>
        `<button class="row" type="button" data-e="${h(e.id)}"><small>${h(f(e.date))}</small><span><b>${h(e.name)}</b> <small class="row-meta">${h(V[e.vendor]?.name || e.vendor)} · ${h(e.kind)}</small></span>${chip(e.audit.status)}</button>`).join('')).join('');
    $('#ls').innerHTML = (forecastHtml + historyHtml) || '<p class="sub">没有匹配的记录。</p>';
  }

  function draw(animate = true) {
    chips();
    const [a, b] = items();
    $('#sc').hidden = S.view !== 'map'; $('#ls').hidden = S.view !== 'list';
    if (S.view === 'list') { renderList(a, b); return; }
    const s0 = rangeStart(), end = rangeEnd(), ppd = S.range === 'all' ? .9 : 2.4, x0 = T(s0);
    const W_ = Math.max(1, Math.round((T(end) - x0) / DAY * ppd));
    const X = (d) => TRACK_PAD + Math.round((T(d) - x0) / DAY * ppd);
    let ticks = '';
    for (let yy = +s0.slice(0, 4); yy <= +end.slice(0, 4); yy++) for (const m of S.range === 'all' ? [1, 7] : [1, 4, 7, 10]) {
      const d = `${yy}-${String(m).padStart(2, '0')}-01`;
      if (d >= s0 && d <= end) ticks += `<div class="tick" style="left:${X(d)}px">${m === 1 ? yy : yy + '.' + m}</div>`;
    }
    const shortKind = (k) => /预览|限量/.test(k) ? '预览' : /权重/.test(k) ? '权重' : /API/.test(k) ? 'API' : /宣布/.test(k) ? '官宣' : '';
    const bDated = b.filter((x) => x.windowEnd);
    const lanes = D.vendors.filter((v) => a.some((e) => e.vendor === v.id && T(e.date) >= x0) || bDated.some((x) => x.vendor === v.id)).map((v) => {
      const ve = a.filter((e) => e.vendor === v.id && T(e.date) >= x0);
      const nameCounts = {};
      ve.forEach((e) => { nameCounts[e.name] = (nameCounts[e.name] || 0) + 1; });
      const rowEnds = Array(LABEL_ROWS).fill(-Infinity);
      const vColor = safeColor(v.color);
      const mk = (o, cls, id, d, nm) => {
        const x = X(d), label = id[0] === 'f' ? `${o.name} · ${forecastState(o).status}` : `${o.name} ${f(d)} · ${o.kind}`;
        const free = rowEnds.findIndex((endX) => endX + LABEL_GAP <= x), lv = free >= 0 ? free : rowEnds.indexOf(Math.min(...rowEnds));
        rowEnds[lv] = x + labelWidth(nm);
        return `<button class="ev ${cls}" type="button" style="left:${x}px;--c:${vColor};--y:${20 + lv * 17}px;--d:${Math.round(x / W_ * 500)}ms" data-${id[0]}="${h(id[1])}" aria-label="${h(label)}" title="${h(label)}"><i></i><span>${h(nm)}</span></button>`;
      };
      const labelOf = (e) => { const sk = nameCounts[e.name] > 1 ? shortKind(e.kind) : ''; return sk ? `${e.name}（${sk}）` : e.name; };
      const evs = [...ve.map((e) => [e.date, e, 0]), ...bDated.filter((x) => x.vendor === v.id).map((x) => [x.windowEnd, x, 1])].sort((p, q) => p[0].localeCompare(q[0]));
      return `<div class="lane"><div class="ln" style="color:${vColor}">${h(v.name)}<small>${h(v.zh)}</small></div><div class="track" style="width:${TRACK_PAD + W_ + TRACK_TAIL}px">${ticks}<div class="today" style="left:${X(TODAY)}px" aria-label="今天 ${h(f(TODAY))}"></div>${evs.map(([d, o, fc]) => fc ? mk(o, 'fc', ['f', o.id], d, o.name + (forecastState(o).overdue ? '（已过期）' : '（预期）')) : mk(o, o.audit.status === 'verified' ? '' : 'bk', ['e', o.id], d, labelOf(o))).join('')}</div></div>`;
    }).join('');
    $('#sc').innerHTML = lanes || '<p class="sub" style="padding:20px">没有匹配的记录。</p>';
    const sc = $('#sc');
    sc.classList.toggle('anim', animate);
    const matchedDates = [...a.map((e) => e.date), ...bDated.map((x) => x.windowEnd)].sort();
    const focusDate = S.q.trim() && matchedDates.length ? matchedDates.at(-1) : TODAY;
    sc.scrollLeft = Math.max(0, X(focusDate) - sc.clientWidth * .55 + 112);
  }
  $('#rng').onclick = (e) => { if (e.target.dataset.r) { S.range = e.target.dataset.r; draw(); } };
  $('#tr').onclick = (e) => { if (e.target.dataset.t) { S.tier = e.target.dataset.t; draw(); } };
  $('#vw').onclick = (e) => { if (e.target.dataset.v) { S.view = e.target.dataset.v; draw(); } };
  $('#vf').onclick = (e) => { if (e.target.dataset.c) { S.vendor = e.target.dataset.c; draw(); } };
  $('#q').oninput = (e) => { S.q = e.target.value; draw(false); };
  const open = (e) => { const t = e.target.closest('[data-e],[data-f]'); if (!t) return; t.dataset.e ? openE(t.dataset.e) : openF(t.dataset.f); };
  $('#sc').onclick = open; $('#ls').onclick = open; draw();

  // ---------- 账本（默认只显示最近 6 条，模型名用按钮支持键盘访问） ----------
  let lf = 'all', ledgerExpanded = false;
  function ledger() {
    const filtered = E.filter((e) => lf === 'all' || e.audit.status === lf);
    const visible = ledgerExpanded ? filtered : filtered.slice(0, LEDGER_PREVIEW);
    renderChips($('#lf'), [['all', '全部'], ['verified', '已核验'], ['blocked', '待复核']], lf, 's');
    $('#lb').innerHTML = visible.map((e) =>
      `<tr data-e="${h(e.id)}"><td>${h(f(e.date))}</td><td>${h(V[e.vendor]?.name || e.vendor)}</td><td class="model-cell"><button type="button" class="row-link" data-e="${h(e.id)}"><b>${h(e.name)}</b></button> <span style="color:var(--mute)">${h(e.kind)}${e.milestone ? ' · 重要节点' : ''}</span></td><td>${h(tier(e))}</td><td>${chip(e.audit.status)}</td></tr>`).join('');
    $('#lm').innerHTML = filtered.length > LEDGER_PREVIEW ? `<button class="btn-more" type="button" data-lm="1">${ledgerExpanded ? '收起' : `展开全部（${filtered.length}）`}</button>` : '';
  }
  $('#lf').onclick = (e) => { if (e.target.dataset.s) { lf = e.target.dataset.s; ledgerExpanded = false; ledger(); } };
  $('#lm').onclick = (e) => { if (e.target.dataset.lm) { ledgerExpanded = !ledgerExpanded; ledger(); } };
  $('#lb').onclick = open; ledger();

  // ---------- 详情弹窗 ----------
  const dlg = $('#dlg');
  const show = (html, forecastId = '') => {
    dlg.dataset.forecast = forecastId;
    dlg.innerHTML = `<div class="dc"><button class="x" type="button" aria-label="关闭" data-close>×</button>${html}</div>`;
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
  };
  dlg.onclick = (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); };

  function openE(id) {
    const e = E.find((x) => x.id === id);
    if (!e) return;
    const a = e.audit, s = a.support, L = ['名称', '日期', '类型'], K = ['modelName', 'eventDate', 'eventType'];
    const checks = K.map((k, i) => `<span>${s[k] === true ? '<span style="color:var(--ok)">✓</span>' : s[k] === false ? '<span style="color:var(--bad)">✗</span>' : '<span style="color:var(--warn)">≈</span>'} ${L[i]}${typeof s[k] === 'string' ? '（回溯命名）' : ''}</span>`).join('');
    const extras = (e.extraSources || []).map((x) => `<p>${link(x.url, x.title)} ${archiveLink(x)}<br><small>${h(x.note)}</small></p>`).join('');
    const timeNote = `${a.verifiedAt ? '核验于 ' + f(a.verifiedAt) : '尚未核验'} · 最近检查 ${f(a.checkedAt)}`;
    show(`<span style="color:${safeColor(V[e.vendor]?.color)};font-weight:600">${h(V[e.vendor]?.name || e.vendor)}</span> · ${h(f(e.date))} · ${h(e.kind)}
<h3>${h(e.name)}</h3>
<p>${h(e.summary)}</p>
${e.tags?.length ? `<p>${e.tags.map((t) => `<span class="tag">${h(t)}</span>`).join(' ')}</p>` : ''}
<h5>核验结论 ${chip(a.status)}</h5>
<div class="chk">${checks}</div>
<p style="margin-top:8px">${h(a.supports)}</p>
${a.note ? `<p style="color:var(--warn)">${h(a.note)}</p>` : ''}
<h5>来源与核验（${h(tier(e))} · ${h(shortMethod(a.method))}）</h5>
<p>${link(e.url, e.url)} ${archiveLink(e)}</p>${extras}
<p><small>${h(timeNote)}</small></p>
<p style="margin-top:16px"><small><a href="${h(SITE.issues || 'about.html#corrections')}" target="_blank" rel="noopener noreferrer">对这条记录提交勘误</a></small></p>`);
  }

  function openF(id) {
    const x = D.forecasts.find((y) => y.id === id);
    if (!x) return;
    const state = forecastState(x);
    const sourcesHtml = x.sources.map((s) =>
      `<p>${chip(s.verification || 'unverified', FST)} ${link(s.url, s.title)} ${archiveLink(s)}<br><small>${h(SOURCE_TYPE[s.sourceType] || s.sourceType || '')}${s.method ? ' · ' + h(shortMethod(s.method)) : ''}${s.publishedAt ? ' · 发布于 ' + h(f(s.publishedAt)) : ''}</small>${s.watchlistId ? '<br>' + accountBadge(s.watchlistId) : ''}<br>${h(s.supports)}</p>${s.quote ? `<div class="q">“${h(s.quote)}”</div>` : ''}`).join('');
    const changesHtml = x.changes.slice().reverse().map((c) => `<div><b>${h(f(c.date))}</b>${h(c.text)}</div>`).join('');
    show(`<span style="color:${safeColor(V[x.vendor]?.color)};font-weight:600">${h(V[x.vendor]?.name || x.vendor)}</span> · ${h(x.evidenceLabel)} · ${h(state.status)}
<h3>${h(x.name)} · ${h(x.kind)}</h3>
<p><b>${state.notice ? '原预计：' : ''}${h(x.dateDetail)}</b></p>
<p>${h(x.summary)}</p>
${state.notice ? `<p class="notice">${h(state.notice)}</p>` : ''}
<h5>来源</h5>${sourcesHtml}
<h5>变更记录</h5><div class="log">${changesHtml}</div>
<p style="margin-top:16px"><small><a href="${h(SITE.issues || 'about.html#corrections')}" target="_blank" rel="noopener noreferrer">对这条线索提交勘误</a></small></p>`, id);
  }

  function openA(id) {
    const a = A[id];
    if (!a) return;
    const st = accountStats(a);
    const rec = (a.trackRecord || []).slice().sort((p, q) => (q.claimedAt || '').localeCompare(p.claimedAt || ''));
    const recHtml = rec.length
      ? `<div class="log">${rec.map((r) => {
        const o = OUTCOME[r.outcome] || OUTCOME.pending;
        return `<div><b>${h(f(r.claimedAt || '—'))}</b><span class="tag ${o[1]}">${o[0]}</span> ${h(r.claim)}${r.claimUrl ? ' ' + link(r.claimUrl, '原帖') : ''}${r.resolvedAt ? `<br><small>比对于 ${h(f(r.resolvedAt))}${r.evidenceUrl ? ' · ' + link(r.evidenceUrl, '官方依据') : ''}${r.note ? ' · ' + h(r.note) : ''}</small>` : ''}</div>`;
      }).join('')}</div>`
      : '<p class="sub">尚未录入。建档方法见 <a href="about.html#watchlist">关于页</a>，欢迎通过仓库提交带原帖链接的说法记录。</p>';
    show(`<span>${h(ACCOUNT_TYPE[a.type] || a.type)} · ${h(a.platform)} · ${a.profileCheckedAt ? '账号核对于 ' + h(f(a.profileCheckedAt)) : '账号待核对'}</span>
<h3>${h(a.name)}</h3>
<p>${link(a.url, a.handle || a.url)}</p>
<p>${h(a.note || '')}</p>
<h5>命中统计</h5>
<p><b>${h(rateText(st))}</b> · 命中 ${st.hit} · 部分命中 ${st.partial} · 未命中 ${st.miss} · 待比对 ${st.pending}</p>
<p><small>命中率 = (命中 + 0.5 × 部分命中) ÷ 已比对数；已比对不足 ${h(minN)} 条时不显示百分比。判定规则见 <a href="about.html#watchlist">关于页</a>。</small></p>
<h5>历史说法（${rec.length}）</h5>${recHtml}`);
  }

  function refreshCurrentDay() {
    const next = todayKey(); if (next === TODAY) return;
    TODAY = next; radar(); draw(false);
    if (dlg.open && dlg.dataset.forecast) openF(dlg.dataset.forecast);
  }
  setInterval(refreshCurrentDay, 60000);
  window.addEventListener('focus', refreshCurrentDay);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshCurrentDay(); });
}

Promise.all([loadJSON('data/atlas.json'), loadJSON('data/watchlist.json'), loadJSON('data/site.json')])
  .then(([D, W, SITE]) => init({ D, W, SITE }))
  .catch((err) => { console.error(err); showLoadError(err); });
