/* UNIT_BOUNDARY_DESCRIPTION: The Search tab.
 * Agentic search over old sessions: the server indexes sessions (no model), the model plans the search, prefilters through a
 * script and ranks by relevance (search_board.py, routes /sr/*). Own state, own click handler (data-qa / data-a="qrefresh"). */
const SR = (() => {
  let Q = "@@SNAPSHOT_SR@@";
  let live = false, loading = true, err = null, poll = null, msg = null, cur = null, draft = '', agentSel = '', sending = false;

  const css = `
  .sr-form { display:flex; gap:8px; flex-wrap:wrap; margin:0 0 12px; }
  .sr-form input { flex:1; min-width:240px; height:40px; font-size:14px; padding:0 12px; }
  .sr-form select { height:40px; max-width:260px; } .sr-form button.primary { height:40px; }
  .sr-ans { font-size:14px; border-left:3px solid var(--acc); }
  .sr-steps { margin:6px 0 0; padding:0; list-style:none; font-size:12px; color:var(--mut); } .sr-steps li { margin:2px 0; }
  .sr-rel { font-variant-numeric:tabular-nums; }
  .sr-hist { display:flex; gap:6px; flex-wrap:wrap; } .sr-hist .chip { cursor:pointer; padding:3px 10px; font-size:12px; }
  .sr-hist .chip.on { background:var(--acc); color:var(--accfg); } .sr-hist .chip .x { opacity:.6; margin-left:2px; } .sr-hist .chip .x:hover { opacity:1; }`;
  if (!document.getElementById('sr-css')) { const st = document.createElement('style'); st.id = 'sr-css'; st.textContent = css; document.head.appendChild(st); }

  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtDT = iso => iso ? new Date(iso).toLocaleString(LOC(), {day:'numeric', month:'numeric', year:'2-digit', hour:'2-digit', minute:'2-digit'}) : '';
  function ago(iso) {
    if (!iso) return t('ago.never');
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (m < 1) return t('ago.now');
    if (m < 60) return t('ago.min', {n: m});
    const h = Math.round(m / 60);
    return h < 24 ? t('ago.hour', {n: h}) : fmtDT(iso);
  }
  const searches = () => (Q && Q.searches) || [];
  const running = () => searches().some(x => x.status === 'running');
  const idxBusy = () => !!(Q && Q.index && Q.index.status && Q.index.status.status === 'running');
  const busy = () => idxBusy();
  const link = r => { try { const b = webBase(); return b ? `${b}/chat/${encodeURIComponent(r.agentId)}/${encodeURIComponent(r.sessionId)}` : null; } catch (x) { return null; } };
  const current = () => searches().find(x => x.id === cur) || searches()[0] || null;

  function stepHtml(s) {
    if (s.kind === 'read') return `<li>📖 ${e(s.title || '')} <span>· ${e(s.agent || '')}</span></li>`;
    const f = [s.agents && s.agents.length ? s.agents.join(', ') : '', s.from || s.to ? (s.from === s.to ? s.from : `${s.from || '…'} – ${s.to || '…'}`) : ''].filter(Boolean).join(' · ');
    return `<li>🔎 ${e((s.terms || []).join(', ') || t('sr.byDate'))}${f ? ` <span>· ${e(f)}</span>` : ''} <span>→ ${e(s.found)}</span></li>`;
  }

  function resultCard(r) {
    const u = link(r), match = r.kind === 'match';
    return `<div class="card ${match ? 'act' : ''}"><div class="card-h"><div class="grow">
      <span class="title">${e(r.title || t('sr.untitled'))}</span>
      <div class="chips" style="margin-top:3px"><span class="chip ${match ? 'solid ok' : ''}">${e(match ? t('sr.match') : t('sr.related'))}</span>
        <span class="chip sr-rel" title="${e(t('sr.relTip'))}">${e(r.relevance)} %</span><span class="chip">${e(r.agentName)}</span>
        <span class="meta" title="${e(t('sr.created') + ' ' + fmtDT(r.createdAt))}">${e(fmtDT(r.updatedAt))}</span></div>
      <div class="meta" style="margin-top:4px">${e(r.reason)}</div></div>
      <div class="acts">${u ? `<a class="btn ${match ? '' : 'ghost'}" href="${e(u)}" target="_blank" rel="noopener noreferrer">${e(t('s.open'))}</a>` : ''}</div></div></div>`;
  }

  function currentHtml(x) {
    if (!x) return `<div class="empty">${e(t('sr.hint'))}</div>`;
    let h = '';
    const ag = (x.agents || []).map(a => (((Q.index || {}).agents || []).find(y => y.id === a) || {}).name || a).join(', ');
    h += `<div class="note" style="margin:0 0 8px">„${e(x.query)}“${ag ? ' · ' + e(ag) : ''} · ${e(ago(x.startedAt))}</div>`;
    if (x.status === 'running') {
      h += `<div class="banner run"><span><span class="spin">↻</span> ${e(x.phase === 'index' ? t('sr.phIndex') : t('sr.phAgent'))}</span></div>`;
      if ((x.steps || []).length) h += `<ul class="sr-steps">${x.steps.map(stepHtml).join('')}</ul>`;
      return h;
    }
    if (x.status === 'failed') return h + `<div class="banner err"><span>${e(t('sr.failed', {e: srv(x.error || '')}))}</span><button data-qa="again" data-id="${e(x.id)}">${e(t('btn.retry'))}</button></div>`;
    if (x.answer) h += `<div class="card sr-ans">${e(x.answer)}</div>`;
    const rs = x.results || [];
    h += rs.length ? rs.map(resultCard).join('') : `<div class="empty">${e(t('sr.none'))}</div>`;
    if ((x.steps || []).length) h += `<details><summary>${e(t('sr.steps', {n: x.steps.length}))}</summary><ul class="sr-steps">${x.steps.map(stepHtml).join('')}</ul></details>`;
    return h;
  }

  function render() {
    const el = document.getElementById('srapp'); if (!el) return;
    if (!Q) { el.innerHTML = `<div class="empty">${e(loading ? t('loading') : errText())}</div>`; return; }
    const agents = (Q.index && Q.index.agents) || [];
    const focused = document.activeElement && document.activeElement.id === 'srq';
    let h = '';
    if (err) h += `<div class="banner err"><span>${e(errText())}</span></div>`;
    if (msg) h += `<div class="banner err"><span>${e(msg)}</span></div>`;
    const off = Q.model === null;
    if (off) h += `<div class="banner"><span>${e(t('sr.noModel'))}</span></div>`;
    h += `<div class="sr-form"><input id="srq" placeholder="${e(t('sr.ph'))}" value="${e(draft)}" ${live && !off ? '' : 'disabled'}>
      <select id="sra" title="${e(t('sr.agentTip'))}"><option value="">${e(t('sr.allAgents'))}</option>${agents.map(a => `<option value="${e(a.id)}" ${a.id === agentSel ? 'selected' : ''}>${e(a.name)} (${a.sessions})</option>`).join('')}</select>
      <button class="primary" data-qa="go" ${live && !sending && !off ? '' : 'disabled'}>${e(t('sr.go'))}</button></div>`;
    const ss = searches();
    if (ss.length > 1) h += `<div class="sr-hist" style="margin:0 0 14px">${ss.slice(0, 12).map(x => `<span class="chip ${current() && x.id === current().id ? 'on' : ''}" data-qa="show" data-id="${e(x.id)}" title="${e(fmtDT(x.startedAt))}">${x.status === 'running' ? '<span class="spin">↻</span> ' : ''}${e(x.query.length > 40 ? x.query.slice(0, 39) + '…' : x.query)}${x.status === 'running' ? '' : `<span class="x" data-qa="del" data-id="${e(x.id)}" title="${e(t('sr.del'))}">✕</span>`}</span>`).join('')}</div>`;
    h += currentHtml(current());
    const st = (Q.index && Q.index.status) || {};
    if (st.warnings && st.warnings.length) h += `<div class="note" style="margin-top:16px" title="${e(st.warnings.join('\n'))}">⚠ ${e(t('sr.idxWarn', {n: st.warnings.length}))}</div>`;
    h += `<div class="note" style="margin-top:20px">${e(t('sr.idxNote'))}<span class="info-i" title="${e(t('sr.idxTip'))}">ⓘ</span>${live && !idxBusy() ? ` · <button class="link" data-qa="wake">${e(t('sr.wake'))}</button>` : ''}</div>`;
    el.innerHTML = h;
    if (focused) { const i = document.getElementById('srq'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  }
  function errText() { return err === 'down' ? t('ap.banner.down') : err === 'offline' ? t('ap.banner.offline') : t('ap.banner.err', {e: err}); }

  const paint = () => { if (typeof tab !== 'undefined' && tab === 'search' && window.render) window.render(); else if (window.renderTabs) window.renderTabs(); };

  async function api(method, path, body) {
    const r = await platform.request({method, path, body: body === undefined ? undefined : JSON.stringify(body)});
    let json = null; try { json = JSON.parse(r.body); } catch (x) {}
    return {status: r.status, json};
  }
  async function load() {
    if (typeof platform === 'undefined') { loading = false; err = 'offline'; paint(); return; }
    try {
      const {status, json} = await api('GET', '/sr/state');
      if (status === 200) { Q = json; live = true; err = null; } else { err = (json && json.error) ? srv(json.error) : 'HTTP ' + status; live = false; }
    } catch (x) { live = false; err = x.reason === 'app-not-listening' ? 'down' : (x.reason || x.message || 'error'); }
    loading = false; paint();
    clearTimeout(poll);
    if (live && (running() || idxBusy())) poll = setTimeout(load, running() ? 1500 : 5000);
  }
  async function post(path, body) {
    msg = null;
    try { const r = await api('POST', path, body); if (r.status >= 400) msg = (r.json && r.json.error) ? srv(r.json.error) : t('err.http', {n: r.status}); return r; }
    catch (x) { msg = t('err.noServer'); return null; }
  }
  async function go(q, agents) {
    q = (q || '').trim(); if (!q || sending) return;
    sending = true; render();
    const r = await post('/sr/search', {q, agents});
    sending = false;
    if (r && r.status < 400 && r.json) { cur = r.json.id; draft = ''; }
    await load();
  }

  document.addEventListener('click', ev => {
    if (ev.target.closest('[data-a="qrefresh"]')) { post('/sr/index', {}).then(() => { if (Q) Q.index.status = {status: 'running'}; paint(); setTimeout(load, 1500); }); return; }
    const el = ev.target.closest('[data-qa]'); if (!el) return;
    const a = el.dataset.qa;
    if (a === 'go') go((document.getElementById('srq') || {}).value, agentSel ? [agentSel] : []);
    else if (a === 'show') { cur = el.dataset.id; render(); }
    else if (a === 'del') { ev.stopPropagation(); post('/sr/delete', {id: el.dataset.id}).then(load); }
    else if (a === 'again') { const x = searches().find(y => y.id === el.dataset.id); if (x) go(x.query, x.agents); }
    else if (a === 'wake') { post('/sr/index', {wake: true}).then(() => { if (Q) Q.index.status = {status: 'running'}; paint(); setTimeout(load, 1500); }); }
  });
  document.addEventListener('input', ev => { if (ev.target.id === 'srq') draft = ev.target.value; });
  document.addEventListener('change', ev => { if (ev.target.id === 'sra') agentSel = ev.target.value; });
  document.addEventListener('keydown', ev => { if (ev.target.id === 'srq' && ev.key === 'Enter') { ev.preventDefault(); go(ev.target.value, agentSel ? [agentSel] : []); } });
  window.addEventListener('focus', () => { const el = document.getElementById('srapp'); if (el && !el.hidden) load(); });

  const sub = () => {
    if (!Q) return '';
    const i = Q.index || {};
    if (idxBusy()) return `<span class="spin">↻</span> ${e(t('sr.indexing'))}`;
    return e(t('sr.sub', {n: i.sessions || 0, a: (i.agents || []).length, ago: ago(i.updatedAt)})) + (live ? '' : e(t('rt.snapOnly')));
  };
  return {render, load, busy, sub, count: () => (Q ? searches().filter(x => x.status === 'running').length || null : null)};
})();
