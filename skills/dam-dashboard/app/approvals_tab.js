/* UNIT_BOUNDARY_DESCRIPTION: The Approvals tab.
 * Own state (A*), own click handler (data-aa / data-a="arefresh"), talks to /ap/* only. Texts come from i18n.js.
 * index.html calls AP.render() when the tab is shown, AP.load() on start, AP.count() for the tab badge. */
const AP = (() => {
  let A = "@@SNAPSHOT_AP@@";
  let live = false, loading = true, err = null, poll = null, msg = null, confirm = null, confirmTimer = null;
  let histAll = false, histFilter = 'all', busyIds = new Set(), openSet = new Set();

  const css = `
  .ap-host { font:600 14px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace; word-break:break-all; }
  .ap-sec { margin-top:6px; font-size:13px; } .ap-sec b { font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--mut); margin-right:6px; }
  .ap-btns { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
  .ap-ctx pre { max-height:180px; } .ap-ctx .hit { border-left:3px solid var(--acc); }
  .tbl .ap-res.allow, .tbl .ap-res.allow_once, .tbl .ap-res.allow_host { color:var(--ok); } .tbl .ap-res.deny, .tbl .ap-res.deny_once, .tbl .ap-res.reject_once { color:var(--err); } .tbl .ap-res.expired { color:var(--mut); }
  .tbl td:nth-child(3), .tbl td:nth-child(4) { white-space:nowrap; }`;
  if (!document.getElementById('ap-css')) { const st = document.createElement('style'); st.id = 'ap-css'; st.textContent = css; document.head.appendChild(st); }

  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtDT = iso => iso ? new Date(iso).toLocaleString(LOC(), {day:'numeric', month:'numeric', hour:'2-digit', minute:'2-digit'}) : '';
  function ago(iso) {
    if (!iso) return t('ago.never');
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (m < 1) return t('ago.now');
    if (m < 60) return t('ago.min', {n: m});
    const h = Math.round(m / 60);
    return h < 24 ? t('ago.hour', {n: h}) : fmtDT(iso);
  }
  const items = () => Object.values((A && A.items) || {});
  const isPending = x => x.status === 'pending' && (!x.expiresAt || new Date(x.expiresAt) > Date.now());
  const pendingWeb = () => items().filter(isPending).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const pendingOther = () => ((A && A.other) || []).filter(isPending);
  const busy = () => !!(A && A.collect && A.collect.status === 'running');
  const pick = (an, f) => ((LANG !== 'en' && an.translations && an.translations[LANG] && an.translations[LANG][f]) || an[f] || '');
  const resKey = x => x.status === 'expired' ? 'expired' : x.status === 'pending' ? 'pending' : (x.verdict || 'allow');
  const sessLink = (aid, sid) => { try { const b = webBase(); return b && aid && sid ? `${b}/chat/${encodeURIComponent(aid)}/${encodeURIComponent(sid)}` : null; } catch (x) { return null; } };

  function signals(x) {
    const s = x.signals || {}, out = [];
    out.push(`<span class="chip ${s.category === 'risky' || /^ip/.test(s.category) ? 'warn' : ''}">${e(t('ap.cat.' + (s.category || 'unknown')))}</span>`);
    if (s.trusted) out.push(`<span class="chip ok">✓ ${e(t('ap.sig.trusted'))}</span>`);
    if ((s.otherAgents || []).length) out.push(`<span class="chip ok" title="${e(s.otherAgents.join(', '))}">${e(t('ap.sig.others', {a: s.otherAgents.length > 3 ? s.otherAgents.slice(0, 3).join(', ') + ' +' + (s.otherAgents.length - 3) : s.otherAgents.join(', ')}))}</span>`);
    if ((s.deniedBy || []).length) out.push(`<span class="chip warn">${e(t('ap.sig.denied', {a: s.deniedBy.join(', ')}))}</span>`);
    const p = s.past || {}, pk = Object.keys(p);
    if (pk.length) out.push(`<span class="chip">${e(t('ap.sig.past', {p: pk.map(k => `${t('ap.v.' + k)} ${p[k]}×`).join(', ')}))}</span>`);
    for (const f of s.flags || []) out.push(`<span class="chip warn">${e(t('ap.flag.' + f))}</span>`);
    if (s.selfAgent) out.push(`<span class="chip">${e(t('ap.sig.self'))}</span>`);
    return `<div class="chips">${out.join('')}</div>`;
  }

  function context(x) {
    const c = x.context;
    if (!c || !c.sessionId) return `<div class="note">${e(c && c.note ? srv(c.note) : t('ap.ctx.none'))}</div>`;
    const link = sessLink(x.agentId, c.sessionId);
    let h = `<div class="note">${e(t('ap.ctx.session', {t: c.title || c.sessionId}))}${link ? ` · <a href="${e(link)}" target="_blank" rel="noopener">${e(t('ap.ctx.open'))}</a>` : ''}</div>`;
    if (c.task) h += `<div class="ap-sec"><b>${e(t('ap.ctx.task'))}</b><pre>${e(c.task)}</pre></div>`;
    if ((c.snippets || []).length) h += `<div class="ap-sec"><b>${e(t('ap.ctx.steps'))}</b>${c.snippets.map(s => `<pre class="${s.hit ? 'hit' : ''}">${e((s.tool ? s.tool + ': ' : '') + s.text)}</pre>`).join('')}</div>`;
    else if ((c.tail || []).length) h += `<div class="ap-sec"><b>${e(t('ap.ctx.tail'))}</b>${c.tail.map(s => `<pre>${e((s.tool ? s.tool + ': ' : '') + s.text)}</pre>`).join('')}</div>`;
    return h;
  }

  function actionsFor(x) {
    const acts = x.type === 'egress_proposal' ? ['allow', 'allow_host', 'deny']
      : x.type === 'web_search' ? ['allow_once', 'allow', 'deny_once', 'deny']
      : ['allow_once', 'allow', 'allow_host', 'deny_once', 'deny'];
    const rec = x.analysis && x.analysis.recommend;
    const dis = !live || busyIds.has(x.id) ? 'disabled' : '';
    return `<div class="ap-btns">${acts.map(a => {
      const c = confirm && confirm.id === x.id && confirm.a === a;
      const cls = [a === rec ? 'primary' : '', a.startsWith('deny') ? 'danger' : '', c ? 'conf' : ''].join(' ');
      return `<button class="${cls}" ${a === rec ? `title="${e(t('ap.rec', {r: t('ap.act.' + a)}))}"` : ''} data-aa="decide" data-id="${e(x.id)}" data-v="${a}" ${dis}>${a === rec && !c ? '★ ' : ''}${e(c ? t('ap.confirm', {a: t('ap.act.' + a)}) : t('ap.act.' + a))}</button>`;
    }).join('')}</div>`;
  }

  function card(x) {
    const an = x.analysis, risk = an && an.risk;
    const mins = x.expiresAt ? Math.max(0, Math.round((new Date(x.expiresAt) - Date.now()) / 60000)) : null;
    const scope = x.type === 'web_search' ? (x.query || '') : `${x.method && x.method !== '*' ? x.method + ' ' : ''}${x.path && x.path !== '*' ? x.path : ''}${x.port ? ' :' + x.port : ''}`;
    const rc = {low: 'ok', medium: 'warn', high: 'err'}[risk];
    let h = `<div class="card ${risk ? 'r-' + risk : 'act'}"><div class="card-h">
      <span class="ap-host">${e(x.type === 'web_search' ? (x.query || t('ap.type.web_search')) : x.host)}</span>${scope && x.type !== 'web_search' ? `<span class="chip">${e(scope)}</span>` : ''}
      ${risk ? `<span class="chip solid ${rc}" title="${e(t('ap.hist.risk'))}">${e(t('ap.risk.' + risk))}</span>` : ''}<span class="grow"></span>
      <span class="meta">${e(x.agentName || x.agentId)} · ${e(ago(x.createdAt))}${mins !== null ? ' · ' + e(t('ap.expires', {m: mins})) : ''}</span></div>`;
    if (x.type !== 'ext_authz') h += `<div class="chips"><span class="chip">${e(t('ap.type.' + x.type))}</span></div>`;
    if (x.reason) h += `<div class="ap-sec"><b>${e(t('ap.reason'))}</b>${e(x.reason)}</div>`;
    if (an) {
      h += `<div class="ap-sec"><b>${e(t('ap.why'))}</b>${e(pick(an, 'why'))}</div>`;
      h += `<div class="ap-sec"><b>${e(t('ap.safety'))}</b>${e(pick(an, 'safety'))}</div>`;
    } else h += `<div class="ap-sec meta"><span class="spin">↻</span> ${e(t('ap.analysing'))} ${live ? `<button class="link" data-aa="eval">${e(t('ap.evalNow'))}</button>` : ''}</div>`;
    h += signals(x);
    const k = 'ctx:' + x.id;
    h += `<details class="ap-ctx" data-k="${e(k)}" ${openSet.has(k) ? 'open' : ''}><summary>${e(t('ap.ctx'))}</summary>${context(x)}</details>`;
    if (x.action && !x.action.ok && x.action.message) h += `<div class="meta warn">${e(x.action.message)}</div>`;
    h += actionsFor(x) + `</div>`;
    return h;
  }

  function otherRow(x) {
    let what = '';
    if (x.type === 'spend_limit' && x.spend) what = t('ap.spend', {usd: '$' + ((x.spend.amountMicros || 0) / 1e6).toFixed(2)});
    else if (x.tool) what = x.tool;
    return `<div class="card dim"><div class="card-h"><span class="chip">${e(t('ap.type.' + x.type) || x.type)}</span><b>${e(x.agentName || x.agentId)}</b>${what ? `<span class="meta">${e(what)}</span>` : ''}<span class="grow"></span><span class="meta">${e(ago(x.createdAt))}</span></div></div>`;
  }

  function history() {
    const all = items().filter(x => !isPending(x)).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    const rows = all.filter(x => histFilter === 'all' || (histFilter === 'expired' ? resKey(x) === 'expired' : resKey(x) !== 'expired'));
    const exp = all.filter(x => resKey(x) === 'expired').length;
    const cnt = {};
    for (const x of all) { const k = x.host || x.query || '?'; cnt[k] = (cnt[k] || 0) + 1; }
    const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 5);
    let h = `<div class="section"><h3>${e(t('ap.histH', {n: (A && A.windowDays) || 14}))}</h3>`;
    if (top.length) h += `<div class="chips" style="margin:0 0 10px"><span class="meta">${e(t('ap.topH'))}</span>${top.map(([k, n]) => `<span class="chip">${e(k)} · ${e(t('ap.times', {n}))}</span>`).join('')}</div>`;
    h += `<div class="toolbar"><span class="seg">${['all', 'decided', 'expired'].map(f => `<button class="${histFilter === f ? 'on' : ''}" data-aa="hf" data-v="${f}">${e(t('ap.hist.filter.' + f))}</button>`).join('')}</span></div>`;
    const shown = histAll ? rows : rows.slice(0, 25);
    h += `<table class="tbl"><tr><th>${e(t('ap.hist.host'))}</th><th>${e(t('ap.hist.agent'))}</th><th class="hide-s">${e(t('ap.hist.when'))}</th><th>${e(t('ap.hist.res'))}</th><th class="hide-s">${e(t('ap.hist.risk'))}</th></tr>`;
    h += shown.map(x => `<tr><td class="h">${e(x.type === 'web_search' ? (x.query || '🔎') : x.host)}${x.type !== 'ext_authz' ? ` <span class="chip">${e(t('ap.type.' + x.type))}</span>` : ''}</td><td>${e(x.agentName || '')}</td><td class="hide-s">${e(fmtDT(x.createdAt))}</td>
      <td class="ap-res ${resKey(x)}">${e(t('ap.v.' + resKey(x)))}</td><td class="hide-s">${x.analysis ? e(t('ap.risk.' + x.analysis.risk)) : ''}</td></tr>`).join('');
    h += `</table>`;
    if (rows.length > 25) h += `<button class="link" data-aa="hall">${e(histAll ? t('ap.hist.less') : t('ap.hist.more', {n: rows.length}))}</button>`;
    return {h: h + '</div>', exp, total: all.length};
  }

  function render() {
    const el = document.getElementById('apapp'); if (!el) return;
    if (!A) { el.innerHTML = `<div class="empty">${e(loading ? t('loading') : err ? errText() : t('ap.noData'))}</div>`; return; }
    const pw = pendingWeb(), po = pendingOther(), hist = history();
    let h = '';
    if (err) h += `<div class="banner">${e(errText())}</div>`;
    if (msg) h += `<div class="banner">${e(msg)}</div>`;
    h += `<div class="stats">
      <div class="stat ${pw.length ? 'hot' : ''}"><b>${pw.length}</b><span>${e(t('ap.stat.web'))}</span></div>
      <div class="stat ${po.length ? 'hot' : ''}"><b>${po.length}</b><span>${e(t('ap.stat.other'))}</span></div>
      <div class="stat"><b>${hist.total}</b><span>${e(t('ap.stat.hist', {n: A.windowDays || 14}))}</span></div>
      <div class="stat ${hist.exp ? 'warn' : ''}"><b>${hist.exp}</b><span>${e(t('ap.stat.exp'))}</span></div></div>`;
    h += pw.length ? pw.map(card).join('') : (po.length ? '' : `<div class="empty">${e(t('ap.none'))}</div>`);
    if (po.length) h += `<div class="section"><h3>${e(t('ap.otherH'))}<span class="info-i" title="${e(t('ap.otherNote'))}">ⓘ</span></h3>${po.map(otherRow).join('')}</div>`;
    h += hist.h;
    el.innerHTML = h;
  }
  function errText() { return err === 'down' ? t('ap.banner.down') : err === 'offline' ? t('ap.banner.offline') : t('ap.banner.err', {e: err}); }

  const paint = () => { if (typeof tab !== 'undefined' && tab === 'approvals' && window.render) window.render(); else if (window.renderTabs) window.renderTabs(); };

  async function api(method, path, body) {
    const r = await platform.request({method, path, body: body === undefined ? undefined : JSON.stringify(body)});
    let json = null; try { json = JSON.parse(r.body); } catch (x) {}
    return {status: r.status, json};
  }
  async function load() {
    if (typeof platform === 'undefined') { loading = false; err = 'offline'; paint(); return; }
    try {
      const {status, json} = await api('GET', '/ap/state');
      if (status === 200) { A = json; live = true; err = null; } else { err = (json && json.error) ? srv(json.error) : 'HTTP ' + status; live = false; }
    } catch (x) { live = false; err = x.reason === 'app-not-listening' ? 'down' : (x.reason || x.message || 'error'); }
    loading = false; paint();
    clearTimeout(poll);
    const fast = busy() || pendingWeb().some(x => !x.analysis);
    if (live && typeof tab !== 'undefined' && tab === 'approvals') poll = setTimeout(load, fast ? 5000 : 30000);
  }
  async function refresh() {
    msg = null;
    try { const r = await api('POST', '/ap/refresh'); if (r.status >= 400) msg = (r.json && r.json.error) ? srv(r.json.error) : t('err.http', {n: r.status}); }
    catch (x) { msg = t('err.noServer'); }
    if (A && A.collect) A.collect.status = 'running';
    paint(); setTimeout(load, 1500);
  }
  async function decide(id, a) {
    busyIds.add(id); msg = null; render();
    try {
      const r = await api('POST', '/ap/decide', {id, action: a});
      msg = r.status >= 400 ? ((r.json && r.json.error) ? srv(r.json.error) : t('err.http', {n: r.status})) : t('ap.sent', {a: t('ap.act.' + a)});
    } catch (x) { msg = t('err.noServer'); }
    busyIds.delete(id); await load();
  }

  document.addEventListener('click', ev => {
    if (ev.target.closest('[data-a="arefresh"]')) { refresh(); return; }
    const el = ev.target.closest('[data-aa]'); if (!el) return;
    const a = el.dataset.aa, v = el.dataset.v;
    if (a === 'decide') {
      const id = el.dataset.id;
      if (!confirm || confirm.id !== id || confirm.a !== v) {
        confirm = {id, a: v}; clearTimeout(confirmTimer); confirmTimer = setTimeout(() => { confirm = null; render(); }, 6000);
      } else { confirm = null; clearTimeout(confirmTimer); decide(id, v); return; }
    } else if (a === 'eval') {
      try { platform.sendPrompt(t('ap.evalPrompt'), {newSession: true}); msg = t('ap.evalSent'); } catch (x) { msg = t('ap.evalFail'); }
    } else if (a === 'hf') { histFilter = v; histAll = false; }
    else if (a === 'hall') histAll = !histAll;
    render();
  });
  document.addEventListener('toggle', ev => { const d = ev.target; if (d.tagName === 'DETAILS' && d.dataset.k && d.closest('#apapp')) d.open ? openSet.add(d.dataset.k) : openSet.delete(d.dataset.k); }, true);
  window.addEventListener('focus', () => { const el = document.getElementById('apapp'); if (el && !el.hidden) load(); });

  const sub = () => !A ? '' : busy() ? `<span class="spin">↻</span> ${e(t('ap.busy'))}` : e(t('upd', {ago: ago(A.generatedAt)})) + (live ? '' : e(t('rt.snapOnly')));
  return {render, load, busy, sub, label: () => t('ap.refresh'), count: () => (A ? pendingWeb().length + pendingOther().length : null)};
})();
