/* UNIT_BOUNDARY_DESCRIPTION: The Agent runtime tab.
 * Own state (R*), own click handler (data-ra / data-a="rrefresh"), talks to /rt/* only. Texts come from i18n.js (t, tn, srv, LOC, LANG).
 * index.html calls RT.render() when the tab is shown, RT.load() on start, RT.label()/RT.busy() for the header button. */
const RT = (() => {
  let R = "@@SNAPSHOT_RT@@";
  let live = false, loading = true, err = null, poll = null, autoDone = false, msg = null;
  let view = 'overview', group = 'none', filter = 'all', cfilter = 'all', dim = 'model', scope = 'all', days = 14, metric = 'calls', openSet = new Set();
  let evFilter = 'all', confirmWake = false, confirmTimer = null, showAllRows = false, showAllEv = false;
  let colorMaps = {}, colorKey = null;

  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const HC = {'claude-code':'#c2410c', pi:'#7c3aed', codex:'#047857', bob:'#1d4ed8', hermes:'#be185d', copilot:'#4b5563'};
  const hcol = h => HC[h] || '#64748b';
  const PAL = ['#4c78a8','#f58518','#54a24b','#e45756','#72b7b2','#b279a2','#eeca3b','#9d755d','#ff9da6','#2f6f9f','#d95f02','#7570b3','#66a61e','#a6761d'];
  const MISSING = '__missing', OTHER = '__other';
  const fmtDT = iso => iso ? new Date(iso).toLocaleString(LOC(), {day:'numeric', month:'numeric', hour:'2-digit', minute:'2-digit'}) : '';
  const fmtD = d => { const [, m, dd] = d.split('-'); return `${+dd}. ${+m}.`; };
  function ago(iso) {
    if (!iso) return t('ago.never');
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (m < 1) return t('ago.now');
    if (m < 60) return t('ago.min', {n: m});
    const h = Math.round(m / 60);
    return h < 24 ? t('ago.hour', {n: h}) : fmtDT(iso);
  }
  function dur(a, b) {
    const s = Math.max(0, Math.round((new Date(b || Date.now()) - new Date(a)) / 1000));
    return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
  }
  const num = n => Math.round(n).toLocaleString(LOC());
  const dec = x => LANG === 'cs' ? String(x).replace('.', ',') : String(x);
  const usd = m => { const v = m / 1e6; return v >= 100 ? '$' + Math.round(v).toLocaleString(LOC()) : '$' + dec(v.toFixed(v >= 1 ? 2 : 3)); };
  const isoDay = k => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
  const lastDays = n => Array.from({length: n}, (_, i) => isoDay(n - 1 - i));

  const alias = m => { const a = (R && R.aliasMap && R.aliasMap[m]) || []; return a.length ? a.join('/') : ''; };
  const mlabel = m => m === MISSING ? t('rt.model.missing') : m === OTHER ? t('rt.model.other') : m === 'unknown' ? t('rt.model.unknown') : m;

  const provs = () => (R && R.providers) || {};
  const agentOf = id => ((R && R.agents) || []).find(x => x.id === id);
  const cname = id => { const p = provs()[id]; return p ? p.name + (p.gone ? ' ' + t('rt.connGone') : '') : id; };
  function grantedAt(aid, d) {
    const h = ((R && R.connHist) || {})[aid];
    if (h && h.length) { let m = h[0].map; h.forEach(x => { if (!x.from || x.from.slice(0, 10) <= d) m = x.map; }); return m; }
    const m = {}; ((agentOf(aid) || {}).granted || []).forEach(g => { if (g.alias) m[g.alias] = g.id; });
    return m;
  }
  const cdOf = (aid, d) => (((R && R.connDays) || {})[d] || {})[aid] || null;
  function connOf(aid, model, d) {
    const cd = cdOf(aid, d);
    if (cd) {
      const ids = Object.keys(cd.c), al = id => (provs()[id] || {}).alias;
      const pin = (cd.m || {})[model] || (ids.length === 1 ? ids[0] : null);
      if (pin) return {id: pin, alias: al(pin) || ''};
      const seen = new Set([...((((agentOf(aid) || {}).modelAlias || {})[model]) || []), ...(((R.aliasMap || {})[model]) || [])]);
      const c = ids.filter(i => seen.has(al(i)));
      if (c.length === 1) return {id: c[0], alias: al(c[0]) || ''};
      return {id: null, alias: (c.length ? c : ids).map(cname).join(' / ')};
    }
    const g = grantedAt(aid, d), ag = agentOf(aid), seen = new Set((((ag || {}).modelAlias || {})[model]) || []);
    let c = [...seen].filter(a => g[a]);
    if (!c.length) c = ((R.aliasMap || {})[model] || []).filter(a => g[a]);
    if (c.length > 1 && ag && ag.chat && c.includes(ag.chat.alias)) c = [ag.chat.alias];
    if (!c.length && model !== 'unknown' && Object.keys(g).length === 1) c = Object.keys(g);
    return c.length === 1 ? {id: g[c[0]], alias: c[0]} : {id: null, alias: c.join('/') || alias(model)};
  }
  const ckey = c => c.id || '?' + c.alias;
  const clabel = c => c.id ? cname(c.id) : (c.alias || t('rt.connUnknown'));
  const cTitle = c => c.id ? t('rt.connT', {name: cname(c.id), alias: c.alias, id: c.id}) : t('rt.connAmbig');
  const cpre = c => `<span class="rt-mut" title="${e(cTitle(c))}">${e(clabel(c))} · </span>`;
  const sharedWith = id => { const p = provs()[id]; return !p ? [] : Object.entries(provs()).filter(([i, q]) => i !== id && q.alias === p.alias && !q.gone).map(([, q]) => q.name); };

  const skey = (aid, m, d) => { if (dim === 'model') return m; const c = connOf(aid, m, d); return dim === 'conn' ? ckey(c) : ckey(c) + '\u0001' + m; };
  function slabel(k) {
    if (k === MISSING || k === OTHER || dim === 'model') return mlabel(k);
    const [ck, m] = k.split('\u0001'), id = ck.startsWith('?') ? null : ck;
    const nm = id ? cname(id) : (ck.slice(1) || t('rt.connUnknown'));
    return dim === 'conn' ? nm : nm + ' · ' + mlabel(m);
  }
  function cells(d, ids) {
    const out = {}, add = (k, v) => { const o = out[k] = out[k] || [0, 0, 0]; o[0] += v[0]; o[1] += v[1]; o[2] += v[2]; };
    Object.entries((R.days || {})[d] || {}).forEach(([aid, ms]) => {
      if (ids && !ids.includes(aid)) return;
      if (dim === 'conn' && cdOf(aid, d)) return;
      Object.entries(ms).forEach(([m, v]) => add(skey(aid, m, d), v));
    });
    if (dim === 'conn') Object.entries((R.connDays || {})[d] || {}).forEach(([aid, cd]) => { if (!ids || ids.includes(aid)) Object.entries(cd.c).forEach(([cid, v]) => add(cid, v)); });
    return out;
  }
  function colors() {
    if (!R || colorKey === R.version + dim) return;
    const tot = {}, mt = {}, ds = new Set([...Object.keys(R.days || {}), ...Object.keys(R.connDays || {})]);
    ds.forEach(d => Object.entries(cells(d, null)).forEach(([k, v]) => tot[k] = (tot[k] || 0) + v[0]));
    Object.values(R.days || {}).forEach(d => Object.values(d).forEach(ms => Object.entries(ms).forEach(([m, v]) => mt[m] = (mt[m] || 0) + v[0])));
    const mk = x => { const mp = {}; Object.keys(x).sort((a, b) => x[b] - x[a]).forEach((m, i) => mp[m] = PAL[i % PAL.length]); return mp; };
    colorMaps = {model: mk(mt), cur: mk(tot)};
    colorKey = R.version + dim;
  }
  const col = (m, cur) => m === MISSING ? '#aab2c0' : m === OTHER ? '#c8ccd4' : ((cur ? colorMaps.cur : colorMaps.model) || {})[m] || '#94a3b8';

  const stLabel = s => ['running', 'starting', 'hibernating', 'hibernated'].includes(s) ? t('rt.state.' + s) : (s || '?');
  const top = () => ((R && R.agents) || []).filter(a => !a.spawnedBy);
  const busy = () => !!R && R.collect && R.collect.status === 'running';

  function rows(dates, ids) {
    const out = {};
    dates.forEach(d => {
      const day = (R.days || {})[d] || {};
      Object.entries(day).forEach(([aid, ms]) => {
        if (ids && !ids.includes(aid)) return;
        Object.entries(ms).forEach(([m, v]) => {
          const c = connOf(aid, m, d), k = aid + '|' + m + '|' + ckey(c);
          const r = out[k] = out[k] || {agent: aid, model: m, conn: c, calls: 0, usd: 0, list: 0, first: d, last: d};
          r.calls += v[0]; r.usd += v[1]; r.list += v[2];
          if (d < r.first) r.first = d; if (d > r.last) r.last = d;
        });
      });
    });
    return Object.values(out).filter(r => r.calls > 0);
  }
  function missing(dates, ids, which, byConn) {
    let tt = 0, k = 0;
    dates.forEach(d => (ids || Object.keys(R.daily || {})).forEach(aid => {
      const dt = ((R.daily || {})[aid] || {})[d]; if (!dt) return;
      tt += dt[which];
      const cd = byConn && cdOf(aid, d);
      if (cd) { Object.values(cd.c).forEach(v => k += v[which]); return; }
      const ms = (((R.days || {})[d] || {})[aid]) || {};
      Object.values(ms).forEach(v => k += v[which]);
    }));
    const m = tt - k;
    return m > Math.max(which ? 20000 : 3, tt * 0.08) ? m : 0;
  }
  const agentName = id => { const a = agentOf(id); return a ? a.name : id; };

  const chipH = h => `<span class="rt-chip h" style="background:${hcol(h)}" title="${e(t('rt.t.harness'))}">${e(h || '?')}</span>`;
  const chipP = (p, al) => `<span class="rt-chip p" title="${e(t('rt.t.provider'))}">${e(p || '?')}${al ? ` <i>${e(al)}</i>` : ''}</span>`;
  const chipM = m => `<span class="rt-chip m" title="${e(t('rt.t.model'))}">${e(m || t('rt.model.auto'))}</span>`;
  const chipS = s => s && Object.keys(s).length ? `<span class="rt-chip s" title="${e(t('rt.t.settings'))}">${e(Object.entries(s).map(([k, v]) => `${k}: ${v}`).join(', '))}</span>` : '';
  const baseChips = c => c ? chipH(c.harness) + chipP(c.provider, c.alias) + chipM(c.model) : '';
  const cfgChips = c => c ? baseChips(c) + chipS(c.settings) : '';
  const same = (a, b) => a && b && a.harness === b.harness && a.providerId === b.providerId && a.model === b.model && JSON.stringify(a.settings) === JSON.stringify(b.settings);

  function usageBlock(a, dates, label) {
    const rs = rows(dates, [a.id]).sort((x, y) => y.calls - x.calls);
    const miss = missing(dates, [a.id], 0);
    if (!rs.length && !miss) return `<div class="rt-mut">${e(t('rt.noCalls', {label}))}</div>`;
    const tot = rs.reduce((s, r) => s + r.calls, 0) + miss;
    const defM = a.chat && a.chat.model;
    const seg = rs.map(r => `<span style="width:${100 * r.calls / tot}%;background:${col(r.model)}" title="${e(r.model)}: ${num(r.calls)}"></span>`).join('')
      + (miss ? `<span style="width:${100 * miss / tot}%;background:${col(MISSING)}"></span>` : '');
    const lines = rs.slice(0, 5).map(r => `<span class="sw" style="background:${col(r.model)}"></span><span class="n" title="${e(r.model)}">${cpre(r.conn)}${e(mlabel(r.model))}${r.model !== defM ? `<span class="rt-off" title="${e(t('rt.offDefaultT'))}">${e(t('rt.offDefault'))}</span>` : ''}</span><span class="v">${num(r.calls)}×</span><span class="v">${Math.round(100 * r.calls / tot)} %</span>`).join('')
      + (rs.length > 5 ? `<span></span><span class="rt-mut">${e(t('rt.moreModels', {n: rs.length - 5}))}</span><span></span><span></span>` : '')
      + (miss ? `<span class="sw" style="background:${col(MISSING)}"></span><span class="n rt-warn">${e(t('rt.missingCalls', {n: num(miss)}))}</span><span class="v"></span><span class="v"></span>` : '');
    return `<div class="rt-mut">${e(t('rt.nCalls', {label, n: num(tot)}))}</div><div class="rt-stack">${seg}</div><div class="rt-use">${lines}</div>`;
  }
  function usageLine(a) {
    const dates = lastDays(7), rs = rows(dates, [a.id]).sort((x, y) => y.calls - x.calls), miss = missing(dates, [a.id], 0);
    const tot = rs.reduce((s, r) => s + r.calls, 0) + miss, defM = a.chat && a.chat.model;
    if (!tot) return `<h4>${e(t('rt.used7'))}</h4><div class="rt-mut">${e(t('rt.noCallsShort'))}</div>`;
    const chips = rs.slice(0, 4).map(r => `<span class="rt-chip m" title="${e(t('rt.callsT', {m: r.model, n: num(r.calls)}))}"><i class="sw" style="background:${col(r.model)};width:8px;height:8px;border-radius:2px;display:inline-block"></i><i title="${e(cTitle(r.conn))}">${e(clabel(r.conn))}</i>${e(mlabel(r.model))} <i>${Math.round(100 * r.calls / tot)} %</i>${r.model !== defM ? `<span class="rt-off">${e(t('rt.offDefault'))}</span>` : ''}</span>`).join('');
    const more = rs.length > 4 ? `<span class="rt-mut">${e(t('rt.moreN', {n: rs.length - 4}))}</span>` : '';
    const mm = miss ? `<span class="rt-chip s rt-warn" title="${e(t('rt.missingT'))}">${e(t('rt.missingShort', {n: num(miss)}))}</span>` : '';
    const seg = rs.map(r => `<span style="width:${100 * r.calls / tot}%;background:${col(r.model)}"></span>`).join('') + (miss ? `<span style="width:${100 * miss / tot}%;background:${col(MISSING)}"></span>` : '');
    return `<h4>${e(t('rt.used7n', {n: num(tot)}))}</h4><div class="rt-stack">${seg}</div><div class="rt-line">${chips}${more}${mm}</div>`;
  }
  function childRows(a) {
    const sr = Object.values((R && R.subruns) || {}).filter(r => r.parent === a.id);
    const liveK = sr.filter(r => !r.gone), done = sr.filter(r => r.gone && Date.now() - new Date(r.lastSeen) < 864e5)
      .sort((x, y) => (y.firstSeen || '').localeCompare(x.firstSeen || ''));
    const row = r => `<div class="rt-sub-row"><span class="rt-dot ${r.gone ? 'sleep' : ''}"></span><b>${e(r.name)}</b>${chipH(r.harness)}${chipP(r.provider, r.alias)}${chipM(r.model)}${chipS(r.settings)}<span class="rt-mut">${e(r.gone ? t('rt.ranFor', {dur: dur(r.firstSeen, r.lastSeen), ago: ago(r.goneAt)}) : t('rt.runningFor', {dur: dur(r.createdAt || r.firstSeen)}))}</span></div>`;
    let h = '';
    if (liveK.length) h += `<h4>${e(t('rt.subsLive', {n: liveK.length}))}</h4>` + liveK.map(row).join('');
    if (done.length) h += `<details data-k="done-${a.id}" ${openSet.has('done-' + a.id) ? 'open' : ''}><summary>${e(t('rt.subsDone', {n: done.length}))}</summary>${done.map(row).join('')}</details>`;
    const kept = (a.kept || []);
    if (kept.length) h += `<h4>${e(t('rt.subsKept', {n: kept.length}))}</h4>` + kept.map(k => `<div class="rt-sub-row" style="padding-left:${k.depth * 14}px"><b>${e(k.name)}</b>${k.harness ? chipH(k.harness) : ''}${k.model ? chipM(k.model) : ''}${k.until ? `<span class="rt-mut">${e(t('rt.until', {dt: fmtDT(k.until)}))}</span>` : ''}</div>`).join('');
    return h;
  }
  function card(a) {
    const c = a.chat || {}, sleep = a.state === 'hibernated';
    let notes = '';
    if (a.channel && !same(a.channel, a.chat)) notes += `<div class="rt-line"><span class="rt-lbl">${e(t('rt.chan'))}</span>${cfgChips(a.channel)}</div>`;
    if (a.scheduled && !same(a.scheduled, a.chat)) notes += `<div class="rt-line"><span class="rt-lbl">${e(t('rt.sched'))}</span>${cfgChips(a.scheduled)}</div>`;
    if (a.subagentDefault) notes += `<div class="rt-line"><span class="rt-lbl">${e(t('rt.subDefault'))}</span><span class="rt-chip s">${e(t('rt.profile', {p: a.subagentDefault.profileId || '–'}))}${a.subagentDefault.settings ? ' · ' + e(JSON.stringify(a.subagentDefault.settings)) : ''}</span></div>`;
    const ov = (a.schedules && a.schedules.overrides) || [];
    if (ov.length) {
      const k = 'ov-' + a.id;
      notes += `<details data-k="${k}" ${openSet.has(k) ? 'open' : ''}><summary>${e(tn('rt.override', ov.length))}</summary>${ov.map(o => `<div class="rt-sub-row"><b>${e(o.name)}</b>${o.harness ? chipH(o.harness) : ''}${o.model ? (o.alias ? chipP(grantedAt(a.id, isoDay(0))[o.alias] ? cname(grantedAt(a.id, isoDay(0))[o.alias]) : o.alias, o.alias) : '') + chipM(o.model) : ''}${chipS(o.settings)}${o.profile ? `<span class="rt-chip s">${e(t('rt.profile', {p: o.profile}))}</span>` : ''}${o.enabled ? '' : `<span class="rt-mut">${e(t('rt.disabled'))}</span>`}</div>`).join('')}</details>`;
    }
    const kids = childRows(a);
    const setl = c.settings && Object.keys(c.settings).length ? `<div class="rt-line"><span class="rt-lbl">${e(t('rt.settingsLbl'))}</span>${chipS(c.settings)}</div>` : '';
    const under = `<div class="rt-under">${setl}${notes}${kids}${usageLine(a)}</div>`;
    const k = 'u-' + a.id;
    const meta = [a.templateHarness && c.harness && a.templateHarness !== c.harness ? e(t('rt.m.template', {a: a.templateHarness, b: c.harness})) : '', a.schedules ? e(t('rt.m.sched', {e: a.schedules.enabled, n: a.schedules.total})) : '', a.sessions30 ? e(t('rt.m.sessions', {n: a.sessions30 + (a.sessions30 >= 200 ? '+' : '')})) : '',
      a.lastSessionAt ? e(t('rt.m.last', {ago: ago(a.lastSessionAt)})) : '', sleep && a.dataAt ? e(t('rt.dataAt', {dt: fmtDT(a.dataAt)}).replace(/^ · /, '')) : '', (a.granted || []).length ? `${e(t('rt.m.providers', {list: ''}))}${a.granted.map(g => e(g.name)).join(', ')}` : ''].filter(Boolean).join(' · ');
    return `<div class="card">
      <div class="card-h"><span class="rt-dot ${sleep ? 'sleep' : ''}" title="${e(stLabel(a.state))}"></span><b>${e(a.name)}</b><span class="grow"></span>${c.harness ? baseChips(c) : `<span class="rt-mut">${e(t('rt.notLoaded'))}</span>`}</div>
      <details data-k="${k}" ${openSet.has(k) ? 'open' : ''}><summary>${e(t('rt.details'))}</summary>${under}<h4 class="lbl" style="margin-top:12px">${e(t('rt.models30'))}</h4>${usageBlock(a, lastDays(30), t('rt.last30'))}${meta ? `<div class="rt-mut" style="margin-top:8px">${meta}</div>` : ''}</details>
    </div>`;
  }
  function summary(list) {
    const cnt = (f) => { const m = {}; list.forEach(a => { const k = f(a); if (k) m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((x, y) => y[1] - x[1]); };
    const hs = cnt(a => a.chat && a.chat.harness), ps = cnt(a => a.chat && a.chat.provider), ms = cnt(a => a.chat && a.chat.model), cs = cnt(a => a.chat && a.chat.providerId);
    return `<div class="stats">
      <div class="stat hot"><b>${list.filter(a => a.state === 'running').length}<span style="font-size:14px;color:var(--mut)"> / ${list.length}</span></b><span>${e(t('rt.st.running'))}</span></div>
      <div class="stat"><b>${hs.length}</b><span>${e(t('rt.st.harness'))}</span></div>
      <div class="stat"><b>${ps.length}</b><span>${e(t('rt.st.provider'))}</span></div>
      <div class="stat"><b>${ms.length}</b><span>${e(t('rt.st.model'))}</span></div></div>
      <div class="rt-sum"><button class="rt-chip ${filter === 'all' ? 'on' : ''}" data-ra="filter" data-v="all">${e(t('rt.all'))}</button>${hs.map(([h, n]) => `<button class="rt-chip h ${filter === h ? 'on' : ''}" style="background:${hcol(h)}" data-ra="filter" data-v="${e(h)}">${e(h)} · ${n}</button>`).join('')}</div>
      <div class="rt-sum">${cs.map(([id, n]) => { const p = provs()[id] || {}, held = list.filter(a => (a.granted || []).some(g => g.id === id)).length; return `<button class="rt-chip p ${cfilter === id ? 'on' : ''}" data-ra="cfilter" data-v="${e(id)}" title="${e(t('rt.connChipT', {id, n, h: held}))}">${e(cname(id))} <i>${e(p.alias || '')}</i> · ${n}</button>`; }).join('')}</div>`;
  }
  function overview() {
    let list = top().slice().sort((x, y) => (x.state === 'running' ? 0 : 1) - (y.state === 'running' ? 0 : 1) || x.name.localeCompare(y.name, LANG));
    const all = list;
    if (filter !== 'all') list = list.filter(a => a.chat && a.chat.harness === filter);
    if (cfilter !== 'all') list = list.filter(a => a.chat && a.chat.providerId === cfilter);
    let h = summary(all);
    h += `<div class="toolbar" style="margin-top:10px">${e(t('rt.groupBy'))} <span class="seg">${[['none', t('rt.g.none')], ['harness', 'harness'], ['provider', t('rt.g.conn')], ['model', 'model']].map(([v, l]) => `<button class="${group === v ? 'on' : ''}" data-ra="group" data-v="${v}">${l}</button>`).join('')}</span></div>`;
    if (group === 'none') return h + list.map(card).join('');
    const key = a => (a.chat && (group === 'provider' ? a.chat.provider : a.chat[group])) || t('rt.notSet');
    const groups = {}; list.forEach(a => (groups[key(a)] = groups[key(a)] || []).push(a));
    return h + Object.entries(groups).sort((x, y) => y[1].length - x[1].length).map(([k, l]) => `<div class="grp">${e(k)} · ${l.length}</div>${l.map(card).join('')}`).join('');
  }

  function chart(dates, ids) {
    colors();
    const val = v => metric === 'calls' ? v[0] : (v[1] + v[2]) / 1e6;
    const tot = {};
    dates.forEach(d => Object.entries(cells(d, ids)).forEach(([k, v]) => tot[k] = (tot[k] || 0) + val(v)));
    const order = Object.keys(tot).sort((a, b) => tot[b] - tot[a]), topM = order.slice(0, 9), restM = new Set(order.slice(9));
    const series = dates.map(d => {
      const s = {};
      Object.entries(cells(d, ids)).forEach(([k0, v]) => { const k = restM.has(k0) ? OTHER : k0; s[k] = (s[k] || 0) + val(v); });
      const ms = missing([d], ids, metric === 'calls' ? 0 : 1, dim === 'conn');
      if (ms) s[MISSING] = metric === 'calls' ? ms : ms / 1e6;
      return s;
    });
    const keys = [...topM, ...(restM.size ? [OTHER] : []), MISSING];
    const max = Math.max(1e-9, ...series.map(s => Object.values(s).reduce((a, b) => a + b, 0)));
    const step = Math.pow(10, Math.floor(Math.log10(max))), nice = [1, 2, 2.5, 5, 10].map(x => x * step).find(x => x >= max) || max;
    const W = 720, H = 230, L = 44, B = 24, T = 8, pw = W - L - 6, ph = H - B - T, bw = pw / dates.length;
    const fy = v => metric === 'calls' ? (v >= 1000 ? (v / 1000).toLocaleString(LOC()) + t('rt.kilo') : String(Math.round(v))) : '$' + (v >= 10 ? Math.round(v).toLocaleString(LOC()) : dec(v.toFixed(1)));
    let svg = `<svg class="rt-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(t('rt.chartAria'))}">`;
    for (let i = 0; i <= 4; i++) { const y = T + ph - ph * i / 4; svg += `<line class="gl" x1="${L}" x2="${W - 6}" y1="${y}" y2="${y}"/><text x="${L - 5}" y="${y + 3}" text-anchor="end">${fy(nice * i / 4)}</text>`; }
    series.forEach((s, i) => {
      let y = T + ph; const x = L + i * bw + bw * 0.14;
      keys.forEach(k => {
        if (!s[k]) return;
        const h = ph * s[k] / nice; y -= h;
        const tip = metric === 'calls' ? t('rt.callsN', {n: num(s[k])}) : usd(s[k] * 1e6);
        svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${Math.max(h, 0.5).toFixed(1)}" fill="${col(k, true)}"><title>${fmtD(dates[i])} · ${e(slabel(k))}: ${tip}</title></rect>`;
      });
      if (dates.length <= 16 || i % Math.ceil(dates.length / 15) === 0) svg += `<text x="${(x + bw * 0.36).toFixed(1)}" y="${H - 8}" text-anchor="middle">${fmtD(dates[i])}</text>`;
    });
    svg += '</svg>';
    const legend = `<div class="rt-leg">${keys.filter(k => k === MISSING ? series.some(s => s[MISSING]) : k === OTHER ? true : tot[k]).map(k => `<span><i class="sw" style="background:${col(k, true)}"></i>${dim === 'model' && k !== MISSING && k !== OTHER && alias(k) ? e(alias(k)) + ' · ' : ''}${e(slabel(k))}</span>`).join('')}</div>`;
    return svg + legend;
  }
  function timeline(ids) {
    const items = [];
    if (evFilter !== 'subs') (R.events || []).forEach(ev => { if (ev.agentId === null || !ids || ids.includes(ev.agentId)) items.push({at: ev.at, ev}); });
    if (evFilter !== 'changes') Object.values(R.subruns || {}).forEach(r => { if (!ids || ids.includes(r.parent)) items.push({at: r.firstSeen, run: r}); });
    items.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
    const shown = showAllEv ? items : items.slice(0, 25);
    const html = shown.map(it => {
      if (it.run) {
        const r = it.run;
        return `<div class="rt-ev"><time>${fmtDT(r.firstSeen)}</time><div>${t('rt.evSub', {name: e(r.name), parent: e(agentName(r.parent))})} ${chipH(r.harness)}${chipP(r.provider, r.alias)}${chipM(r.model)} <span class="rt-mut">${e(r.gone ? t('rt.evRan', {dur: dur(r.firstSeen, r.lastSeen)}) : t('rt.evRunning'))}</span></div></div>`;
      }
      const ev = it.ev;
      if (ev.kind === 'baseline') return `<div class="rt-ev"><time>${fmtDT(ev.at)}</time><div><b>${e(t('rt.evBaseline'))}</b> <span class="rt-mut">(${e(srv(ev.to))}) ${e(t('rt.evBaselineD'))}</span></div></div>`;
      if (ev.kind === 'added' || ev.kind === 'removed') return `<div class="rt-ev"><time>${fmtDT(ev.at)}</time><div>${ev.kind === 'added' ? '➕' : '➖'} <b>${e(ev.agent)}</b> – ${e(srv(ev.field).toLowerCase())}${ev.to ? ` <span class="rt-mut">${e(srv(ev.to))}</span>` : ''}</div></div>`;
      return `<div class="rt-ev"><time>${fmtDT(ev.at)}</time><div><b>${e(ev.agent)}</b> · ${e(srv(ev.field))}: <span class="rt-mut">${e(srv(ev.from) ?? '–')}</span><span class="rt-arrow">→</span><b>${e(srv(ev.to) ?? '–')}</b></div></div>`;
    }).join('');
    const seg = `<div class="toolbar"><span class="seg">${[['all', 'rt.tl.all'], ['changes', 'rt.tl.changes'], ['subs', 'rt.tl.subs']].map(([v, k]) => `<button class="${evFilter === v ? 'on' : ''}" data-ra="evf" data-v="${v}">${e(t(k))}</button>`).join('')}</span></div>`;
    return seg + (html || `<div class="rt-mut">${e(t('rt.noChanges'))}</div>`) + (items.length > 25 ? `<button class="link" data-ra="evall">${e(showAllEv ? t('rt.showLess') : t('rt.showAll', {n: items.length}))}</button>` : '');
  }
  function connTable(dates, ids) {
    const by = {}, tops = top().filter(a => !ids || ids.includes(a.id));
    const addTo = (key, v, aid, c) => {
      const b = by[key] = by[key] || {conn: c || {id: key, alias: (provs()[key] || {}).alias || ''}, calls: 0, usd: 0, list: 0, agents: new Set()};
      b.calls += v[0]; b.usd += v[1]; b.list += v[2]; b.agents.add(agentName(aid));
    };
    dates.forEach(d => {
      Object.entries((R.connDays || {})[d] || {}).forEach(([aid, cd]) => { if (!ids || ids.includes(aid)) Object.entries(cd.c).forEach(([cid, v]) => addTo(cid, v, aid)); });
      Object.entries((R.days || {})[d] || {}).forEach(([aid, ms]) => {
        if ((ids && !ids.includes(aid)) || cdOf(aid, d)) return;
        Object.entries(ms).forEach(([m, v]) => { const c = connOf(aid, m, d); addTo(ckey(c), v, aid, c); });
      });
    });
    Object.entries(provs()).forEach(([id, p]) => { if (!by[id] && !p.gone) by[id] = {conn: {id, alias: p.alias}, calls: 0, usd: 0, list: 0, agents: new Set()}; });
    const list = Object.values(by).sort((a, b) => b.calls - a.calls || clabel(a.conn).localeCompare(clabel(b.conn), LANG));
    const tot = list.reduce((s, b) => s + b.calls, 0);
    const miss = missing(dates, ids, 0, true);
    const row = b => {
      const id = b.conn.id, sh = id ? sharedWith(id) : [];
      const held = id ? tops.filter(a => (a.granted || []).some(g => g.id === id)).length : 0, def = id ? tops.filter(a => a.chat && a.chat.providerId === id).length : 0;
      const nm = `<b>${e(clabel(b.conn))}</b> ${id && b.conn.alias ? `<span class="rt-mut">${e(b.conn.alias)}</span>` : ''}${sh.length ? ` <span class="rt-chip s" title="${e(t('rt.connShared', {alias: b.conn.alias, others: sh.join(', ')}))}">${e(t('rt.connSharedS', {n: sh.length + 1}))}</span>` : ''}`;
      const ag = [...b.agents].sort();
      return `<tr><td title="${e(cTitle(b.conn))}">${nm}</td><td class="r" title="${e(t('rt.connHeldT'))}">${held}</td><td class="r" title="${e(t('rt.connDefT'))}">${def}</td>
        <td title="${e(ag.join(', '))}">${b.calls ? e(tn('rt.nAgents', ag.length)) : `<span class="rt-mut">${e(t('rt.connUnused'))}</span>`}</td>
        <td class="r">${num(b.calls)}</td><td class="r">${tot && b.calls ? Math.round(100 * b.calls / tot) + ' %' : '–'}</td>
        <td class="r">${b.usd ? usd(b.usd) : b.list ? `<span class="rt-mut" title="${e(t('rt.listPrice'))}">≈ ${usd(b.list)}</span>` : '–'}</td></tr>`;
    };
    return `<div class="section"><h3>${e(t('rt.byConn'))}<span class="info-i" title="${e(t('rt.connNote'))}">ⓘ</span></h3><table class="tbl"><tr><th>${e(t('rt.th.conn'))}</th><th class="r">${e(t('rt.th.held'))}</th><th class="r">${e(t('rt.th.defFor'))}</th><th>${e(t('rt.th.usedBy'))}</th><th class="r">${e(t('rt.th.calls'))}</th><th class="r">${e(t('rt.th.share'))}</th><th class="r">${e(t('rt.th.cost'))}</th></tr>${list.map(row).join('')}</table>
      ${miss ? `<div class="note rt-warn">${e(t('rt.connMissing', {n: num(miss)}))}</div>` : ''}</div>`;
  }
  function history() {
    const tops = top().sort((a, b) => a.name.localeCompare(b.name, LANG));
    const ids = scope === 'all' ? null : [scope];
    const dates = lastDays(days);
    let h = `<div class="toolbar">${e(t('rt.agent'))} <select data-ra="scope"><option value="all">${e(t('rt.everyone', {n: tops.length}))}</option>${tops.map(a => `<option value="${a.id}" ${scope === a.id ? 'selected' : ''}>${e(a.name)}</option>`).join('')}</select>
      <span class="seg">${[7, 14, 30].map(n => `<button class="${days === n ? 'on' : ''}" data-ra="days" data-v="${n}">${e(t('rt.nDays', {n}))}</button>`).join('')}</span>
      <span class="seg">${[['calls', t('rt.calls')], ['cost', t('rt.cost')]].map(([v, l]) => `<button class="${metric === v ? 'on' : ''}" data-ra="metric" data-v="${v}">${l}</button>`).join('')}</span>
      <span style="display:inline-flex;gap:8px;align-items:center">${e(t('rt.dim'))} <span class="seg">${[['model', t('rt.dim.model')], ['conn', t('rt.dim.conn')], ['both', t('rt.dim.both')]].map(([v, l]) => `<button class="${dim === v ? 'on' : ''}" data-ra="dim" data-v="${v}">${l}</button>`).join('')}</span></span></div>`;
    h += `<div class="section"><h3>${e(t(dim === 'model' ? 'rt.chartTitle' : dim === 'conn' ? 'rt.chartTitle.conn' : 'rt.chartTitle.both'))}<span class="info-i" title="${e(t('rt.chartNote', {d: (R.measuredSince || '').slice(0, 10) || '?'}))}">ⓘ</span></h3>${chart(dates, ids)}</div>`;
    h += connTable(dates, ids);
    let rs = rows(dates, ids).sort((a, b) => b.calls - a.calls);
    const lim = showAllRows ? rs.length : 15;
    h += `<div class="section"><h3>${e(t('rt.whoUsed'))}</h3><table class="tbl"><tr><th>${e(t('rt.th.agent'))}</th><th>${e(t('rt.th.conn'))}</th><th>${e(t('rt.th.model'))}</th><th>${e(t('rt.th.first'))}</th><th>${e(t('rt.th.last'))}</th><th class="r">${e(t('rt.th.calls'))}</th><th class="r">${e(t('rt.th.cost'))}</th></tr>${rs.slice(0, lim).map(r => `<tr><td>${e(agentName(r.agent))}</td><td title="${e(cTitle(r.conn))}" style="white-space:nowrap">${e(clabel(r.conn))}</td><td>${e(mlabel(r.model))}</td><td>${fmtD(r.first)}</td><td>${fmtD(r.last)}</td><td class="r">${num(r.calls)}</td><td class="r">${r.usd ? usd(r.usd) : r.list ? `<span class="rt-mut" title="${e(t('rt.listPrice'))}">≈ ${usd(r.list)}</span>` : '–'}</td></tr>`).join('') || `<tr><td colspan="7" class="rt-mut">${e(t('rt.noCallsPeriod'))}</td></tr>`}</table>${rs.length > 15 ? `<button class="link" data-ra="rowsall">${e(showAllRows ? t('rt.showLess') : t('rt.showAllRows', {n: rs.length}))}</button>` : ''}</div>`;
    h += `<div class="section"><h3>${e(t('rt.changes'))}</h3>${timeline(ids)}</div>`;
    return h;
  }

  function render() {
    const el = document.getElementById('rtapp'); if (!el) return;
    const keepFocus = document.activeElement && document.activeElement.tagName === 'SELECT';
    if (keepFocus) return;
    if (!R) { el.innerHTML = `<div class="empty">${e(loading ? t('loading') : err === 'down' ? t('rt.down') : t('rt.noData'))}</div>`; return; }
    if (!R.generatedAt && !(R.agents || []).length) {
      const fail = R.collect && R.collect.status === 'failed' ? `<div class="banner err"><span>${e(t('rt.banner.err', {e: srv(R.collect.error || '')}))}</span></div>` : '';
      el.innerHTML = fail + `<div class="empty">${e(R.collect && R.collect.status === 'running' ? t('loading') : t('rt.notYet'))}</div>`;
      return;
    }
    colors();
    const asleep = top().filter(a => a.state !== 'running').length;
    let h = '';
    if (loadErrShown()) h += `<div class="banner">${loadErrShown()}</div>`;
    if (msg) h += `<div class="banner">${e(msg)}</div>`;
    h += `<div class="toolbar"><span class="seg"><button class="${view === 'overview' ? 'on' : ''}" data-ra="view" data-v="overview">${e(t('rt.view.over'))}</button><button class="${view === 'history' ? 'on' : ''}" data-ra="view" data-v="history">${e(t('rt.view.hist'))}</button></span><span class="grow"></span>
      ${asleep ? `<button class="${confirmWake ? 'conf' : ''}" data-ra="wake" ${busy() ? 'disabled' : ''} title="${e(t('rt.wakeT'))}">${e(confirmWake ? t('rt.wakeConfirm', {n: asleep}) : t('rt.wake', {n: asleep}))}</button>` : ''}</div>`;
    h += view === 'overview' ? overview() : history();
    el.innerHTML = h;
  }
  function loadErrShown() {
    if (!err) return '';
    return e(err === 'down' ? t('rt.banner.down') : err === 'offline' ? t('rt.banner.offline') : t('rt.banner.err', {e: err}));
  }

  const paint = () => { if (typeof tab !== 'undefined' && tab === 'runtime' && window.render) window.render(); else if (window.renderTabs) window.renderTabs(); };

  async function api(method, path, body) {
    const r = await platform.request({method, path, body: body === undefined ? undefined : JSON.stringify(body)});
    let json = null; try { json = JSON.parse(r.body); } catch (x) {}
    return {status: r.status, json};
  }
  async function load() {
    if (typeof platform === 'undefined') { loading = false; err = 'offline'; paint(); return; }
    try {
      const {status, json} = await api('GET', '/rt/state');
      if (status === 200) { R = json; live = true; err = null; } else { err = 'HTTP ' + status; live = false; }
    } catch (x) { live = false; err = x.reason === 'app-not-listening' ? 'down' : (x.reason || x.message || 'error'); }
    loading = false; paint();
    clearTimeout(poll);
    if (live && busy()) poll = setTimeout(load, 2000);
    else if (live && !autoDone && (!R.generatedAt || Date.now() - new Date(R.generatedAt) > 20 * 60000)) { autoDone = true; refresh(false); }
    autoDone = true;
  }
  async function refresh(wake) {
    msg = null;
    try {
      const r = await api('POST', '/rt/refresh', {wake: !!wake});
      if (r.status >= 400) msg = (r.json && r.json.error) ? srv(r.json.error) : t('err.http', {n: r.status});
    } catch (x) { msg = t('err.noServer'); }
    if (R && R.collect) R.collect.status = 'running';
    paint(); setTimeout(load, 800);
  }

  document.addEventListener('click', ev => {
    const main = ev.target.closest('[data-a="rrefresh"]');
    if (main) { refresh(false); return; }
    const el = ev.target.closest('[data-ra]'); if (!el) return;
    const a = el.dataset.ra, v = el.dataset.v;
    if (a === 'view') view = v;
    else if (a === 'group') group = v;
    else if (a === 'filter') filter = filter === v ? 'all' : v;
    else if (a === 'cfilter') cfilter = cfilter === v ? 'all' : v;
    else if (a === 'dim') dim = v;
    else if (a === 'days') days = +v;
    else if (a === 'metric') metric = v;
    else if (a === 'rowsall') showAllRows = !showAllRows;
    else if (a === 'evall') showAllEv = !showAllEv;
    else if (a === 'evf') { evFilter = v; showAllEv = false; }
    else if (a === 'wake') {
      if (!confirmWake) { confirmWake = true; clearTimeout(confirmTimer); confirmTimer = setTimeout(() => { confirmWake = false; render(); }, 6000); }
      else { confirmWake = false; clearTimeout(confirmTimer); refresh(true); return; }
    }
    render();
  });
  document.addEventListener('change', ev => { const el = ev.target.closest('[data-ra="scope"]'); if (el) { scope = el.value; document.activeElement.blur(); render(); } });
  document.addEventListener('toggle', ev => { const d = ev.target; if (d.tagName === 'DETAILS' && d.dataset.k && d.closest('#rtapp')) d.open ? openSet.add(d.dataset.k) : openSet.delete(d.dataset.k); }, true);
  window.addEventListener('focus', () => { if (document.getElementById('rtapp') && !document.getElementById('rtapp').hidden) load(); });

  const sub = () => !R ? '' : busy() ? `<span class="spin">↻</span> ${e(t('rt.busy'))}` : e(t('upd', {ago: ago(R.generatedAt)})) + (live ? '' : e(t('rt.snapOnly')));
  return {render, load, busy, sub, label: () => t('rt.refresh'), count: () => (R ? top().filter(a => a.state === 'running').length : null)};
})();
