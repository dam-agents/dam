/* UNIT_BOUNDARY_DESCRIPTION: The expanded card of the Waiting for you tab: the agent's last answer, its forms, one-click replies and a free reply. */
const SD = {};
const sOpen = new Set();
const sDraft = {};
const sModel = {};
const sdErr = {};
let sConfirm = null, sConfirmT = null, sdPoll = null;

const sdBusy = () => [...sOpen].some(k => SD[k] && SD[k].status === 'loading');
const sSending = () => ((SS && SS.sessions) || []).some(e => e.reply && e.reply.status === 'sending');
const sAnswered = e => !!e.reply && ['sending', 'sent'].includes(e.reply.status);

async function sdLoad(key, retry) {
  try {
    const {status, json} = await api('GET', '/sessions/detail?key=' + encodeURIComponent(key) + (retry ? '&retry=1' : ''));
    SD[key] = status === 200 ? json : {status: 'failed', error: (json && json.error) || 'HTTP ' + status};
  } catch (e) { SD[key] = {status: 'failed', error: e.reason || e.message || 'error'}; }
  render();
  sdSchedule();
}
function sdSchedule() {
  clearTimeout(sdPoll);
  if (!sdBusy() && !sSending()) return;
  sdPoll = setTimeout(() => {
    [...sOpen].filter(k => SD[k] && SD[k].status === 'loading').forEach(k => sdLoad(k));
    if (sSending()) loadSessions();
  }, 2500);
}

function mdInline(s) {
  return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,:;!?]|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}
function md(src) {
  const L = String(src || '').replace(/\r/g, '').split('\n');
  let h = '', i = 0;
  while (i < L.length) {
    const l = L[i];
    if (/^\s*```/.test(l)) { const c = []; i++; while (i < L.length && !/^\s*```/.test(L[i])) c.push(L[i++]); i++; h += `<pre>${esc(c.join('\n'))}</pre>`; continue; }
    if (/^\s*\|/.test(l)) {
      const rows = []; while (i < L.length && /^\s*\|/.test(L[i])) rows.push(L[i++]);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      h += '<table class="tbl md-t">' + rows.filter(r => !/^\s*\|[\s:|-]+\|?\s*$/.test(r)).map((r, n) =>
        `<tr>${cells(r).map(c => n ? `<td>${mdInline(c)}</td>` : `<th>${mdInline(c)}</th>`).join('')}</tr>`).join('') + '</table>';
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ol = /^\s*\d/.test(l), it = [];
      while (i < L.length && (/^\s*([-*+]|\d+[.)])\s+/.test(L[i]) || (/^\s{2,}\S/.test(L[i]) && it.length))) {
        if (/^\s*([-*+]|\d+[.)])\s+/.test(L[i])) it.push(L[i].replace(/^\s*([-*+]|\d+[.)])\s+/, '')); else it[it.length - 1] += ' ' + L[i].trim();
        i++;
      }
      h += `<${ol ? 'ol' : 'ul'}>${it.map(x => `<li>${mdInline(x)}</li>`).join('')}</${ol ? 'ol' : 'ul'}>`;
      continue;
    }
    const hm = l.match(/^\s*#{1,6}\s+(.*)$/);
    if (hm) { h += `<div class="md-h">${mdInline(hm[1])}</div>`; i++; continue; }
    if (/^\s*>/.test(l)) { h += `<div class="md-q">${mdInline(l.replace(/^\s*>\s?/, ''))}</div>`; i++; continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) { h += '<hr>'; i++; continue; }
    if (!l.trim()) { i++; continue; }
    const p = []; while (i < L.length && L[i].trim() && !/^\s*(```|\||[-*+]\s|\d+[.)]\s|#{1,6}\s|>)/.test(L[i])) p.push(L[i++]);
    if (!p.length) p.push(L[i++]);
    h += `<p>${p.map(mdInline).join('<br>')}</p>`;
  }
  return h;
}

const segs = p => String(p || '').split('/').filter(Boolean);
const absP = (p, scope) => String(p).startsWith('/') ? String(p) : (scope || '') + '/' + p;
const getAt = (m, p) => segs(p).reduce((o, k) => (o == null ? undefined : o[k]), m);
function setAt(m, p, v) {
  const ks = segs(p); if (!ks.length) return v;
  const root = Array.isArray(m) ? [...m] : {...(m || {})}; let o = root;
  ks.slice(0, -1).forEach(k => { o[k] = Array.isArray(o[k]) ? [...o[k]] : {...(o[k] || {})}; o = o[k]; });
  o[ks[ks.length - 1]] = v; return root;
}
const isBind = v => v && typeof v === 'object' && !Array.isArray(v) && ('@path' in v || '@call' in v);
function val(v, m, scope) {
  if (!isBind(v)) return v;
  if ('@path' in v) return getAt(m, absP(v['@path'], scope));
  const a = v.args || {}, x = k => val(a[k], m, scope);
  switch (v['@call']) {
    case 'required': { const z = x('value'); return !(z == null || z === '' || (Array.isArray(z) && !z.length)); }
    case 'and': return (a.values || []).every(y => !!val(y, m, scope));
    case 'or': return (a.values || []).some(y => !!val(y, m, scope));
    case 'not': return !x('value');
    case 'length': { const n = String(x('value') ?? '').length; return (a.min == null || n >= a.min) && (a.max == null || n <= a.max); }
    case 'regex': try { return new RegExp(a.pattern).test(String(x('value') ?? '')); } catch (e) { return true; }
    case 'email': return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(x('value') ?? ''));
    case 'numeric': { const n = Number(x('value')); return !isNaN(n) && (a.min == null || n >= a.min) && (a.max == null || n <= a.max); }
    case 'formatString': return String(x('value') ?? '').replace(/\$\{([^}]+)\}/g, (q, p) => String(getAt(m, absP(p.trim(), scope)) ?? ''));
    default: return undefined;
  }
}
const txt = (v, m, scope) => { const r = val(v, m, scope); return r == null ? '' : typeof r === 'object' ? JSON.stringify(r) : String(r); };
const resolveCtx = (c, m, scope) => Object.fromEntries(Object.entries(c || {}).map(([k, v]) => [k, isBind(v) ? val(v, m, scope) : v]));
const recLabel = l => { const s = String(l || ''); const r = /\s*\(recommended\)\s*$/i; return r.test(s) ? `${mdInline(s.replace(r, ''))} <span class="chip ok">★</span>` : mdInline(s); };

function sfModel(key, sf) { const k = key + '|' + sf.surfaceId; return k in sModel ? sModel[k] : sf.dataModel || {}; }
function failedChecks(c, m, scope) {
  return (c['@checks'] || c.checks || []).filter(r => val(r.condition, m, scope) === false).map(r => r.message || t('s.checkFail'));
}

function sfNode(ctx, id, scope, depth) {
  const c = ctx.sf.components[id]; if (!c || depth > 40) return '';
  const m = ctx.m, k = ctx.key, sfid = ctx.sf.surfaceId, dis = ctx.dis ? ' disabled' : '';
  const kids = ch => Array.isArray(ch) ? ch.map(x => sfNode(ctx, x, scope, depth + 1)).join('')
    : ch && ch.componentId ? (val({'@path': ch.path}, m, scope) || []).map((_, i) => sfNode(ctx, ch.componentId, absP(ch.path, scope) + '/' + i, depth + 1)).join('') : '';
  const bindPath = v => v && typeof v === 'object' && '@path' in v ? absP(v['@path'], scope) : null;
  const da = (p, kind) => `data-sk="${esc(k)}" data-sf="${esc(sfid)}" data-p="${esc(p || '')}" data-kind="${kind}"`;
  const lab = l => l ? `<div class="sf-l">${mdInline(txt(l, m, scope))}</div>` : '';
  switch (c.component) {
    case 'Text': return c.variant === 'caption' ? `<div class="meta">${mdInline(txt(c.text, m, scope))}</div>` : `<div class="sf-t">${md(txt(c.text, m, scope))}</div>`;
    case 'Card': return `<div class="sf-card">${sfNode(ctx, c.child, scope, depth + 1)}</div>`;
    case 'Column': case 'List': return `<div class="sf-col${c.direction === 'horizontal' ? ' sf-row' : ''}">${kids(c.children)}</div>`;
    case 'Row': return `<div class="sf-row" style="justify-content:${{end: 'flex-end', center: 'center', spaceBetween: 'space-between'}[c.justify] || 'flex-start'}">${kids(c.children)}</div>`;
    case 'Tabs': return (c.tabs || []).map(tb => `<div class="lbl" style="margin-top:8px">${esc(txt(tb.title, m, scope))}</div>${sfNode(ctx, tb.child, scope, depth + 1)}`).join('');
    case 'Modal': return sfNode(ctx, c.content, scope, depth + 1);
    case 'Divider': return '<hr>';
    case 'Callout': { const tone = {success: 'ok', warning: 'warn', danger: 'err'}[txt(c.tone, m, scope)] || '';
      return `<div class="sf-call ${tone}">${c.title ? `<b>${mdInline(txt(c.title, m, scope))}</b> ` : ''}${mdInline(txt(c.text, m, scope))}</div>`; }
    case 'Badge': { const tone = {success: 'ok', warning: 'warn', danger: 'err'}[txt(c.tone, m, scope)] || ''; return `<span class="chip ${tone}">${esc(txt(c.text, m, scope))}</span>`; }
    case 'CodeBlock': return `<pre>${esc(txt(c.code, m, scope))}</pre>`;
    case 'Diff': return `${c.title ? `<div class="sf-l">${esc(txt(c.title, m, scope))}</div>` : ''}<pre>${esc(txt(c.diff, m, scope))}</pre>`;
    case 'Image': { const u = txt(c.url, m, scope); return /^https:\/\//.test(u) ? `<img src="${esc(u)}" alt="" style="max-width:100%;border-radius:8px">` : ''; }
    case 'TextField': { const p = bindPath(c.value), v = txt(c.value, m, scope);
      return `<label class="sf-f">${lab(c.label)}${c.variant === 'longText' ? `<textarea rows="3" ${da(p, 'text')}${dis}>${esc(v)}</textarea>`
        : `<input type="${c.variant === 'number' ? 'number' : c.variant === 'obscured' ? 'password' : 'text'}" value="${esc(v)}" ${da(p, c.variant === 'number' ? 'num' : 'text')}${dis}>`}</label>`; }
    case 'CheckBox': case 'Switch': { const p = bindPath(c.value);
      return `<label class="sf-cb"><input type="checkbox" ${val(c.value, m, scope) ? 'checked' : ''} ${da(p, 'bool')}${dis}> <span>${mdInline(txt(c.label, m, scope))}${c.description ? `<br><span class="meta">${mdInline(txt(c.description, m, scope))}</span>` : ''}</span></label>`; }
    case 'Slider': { const p = bindPath(c.value), v = Number(val(c.value, m, scope)) || 0;
      return `<label class="sf-f">${lab(c.label)}<span class="sf-row"><input type="range" min="${Number(c.min) || 0}" max="${Number(c.max) || 100}" step="${c.steps ? ((c.max - (c.min || 0)) / c.steps) : 1}" value="${v}" ${da(p, 'num')}${dis}> <b>${v}</b></span></label>`; }
    case 'DateTimeInput': { const p = bindPath(c.value), ty = c.enableDate === false ? 'time' : c.enableTime ? 'datetime-local' : 'date';
      return `<label class="sf-f">${lab(c.label)}<input type="${ty}" value="${esc(txt(c.value, m, scope))}" ${da(p, 'text')}${dis}></label>`; }
    case 'ChoicePicker': { const p = bindPath(c.value), cur = val(c.value, m, scope), sel = Array.isArray(cur) ? cur.map(String) : cur == null ? [] : [String(cur)];
      const multi = c.variant === 'multipleSelection';
      return `<div class="sf-f">${lab(c.label)}<div class="sf-opts">${(c.options || []).map(o => `<button type="button" class="sf-opt ${sel.includes(String(o.value)) ? 'on' : ''}" data-a="sfchoice" ${da(p, multi ? 'multi' : 'one')} data-v="${esc(o.value)}"${dis}>${multi ? (sel.includes(String(o.value)) ? '☑ ' : '☐ ') : ''}${recLabel(txt(o.label, m, scope))}</button>`).join('')}</div></div>`; }
    case 'Button': {
      const label = c.child ? (ctx.sf.components[c.child] || {}).component === 'Text' ? mdInline(txt(ctx.sf.components[c.child].text, m, scope)) : sfNode(ctx, c.child, scope, depth + 1) : 'OK';
      const fn = c.action && c.action.functionCall;
      if (fn && fn['@call'] === 'openUrl') { const u = txt((fn.args || {}).url, m, scope);
        return /^https?:\/\//.test(u) ? `<a class="btn ghost" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${label}</a>` : ''; }
      if (!c.action || !c.action.event) return '';
      return `<button type="button" class="${c.variant === 'primary' ? 'primary' : c.variant === 'borderless' ? 'link' : ''}" data-a="sfbtn" data-sk="${esc(k)}" data-sf="${esc(sfid)}" data-c="${esc(id)}" data-scope="${esc(scope || '')}"${dis}>${label}</button>`;
    }
    default: return '';
  }
}

function sfHtml(key, sf, dis) {
  return `<div class="sf">${sfNode({key, sf, m: sfModel(key, sf), dis}, 'root', '', 0)}</div>`;
}

function actionShown(ev, ctxVals) {
  const vals = Object.entries(ctxVals).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v ? JSON.stringify(v) : v}`).join(' · ');
  return [ev.userMessage || ev.name, vals].filter(Boolean).join(' — ');
}

function sDetailHtml(e, on = sLive) {
  const d = SD[e.key], url = sessUrl(e);
  if (!d || d.status === 'loading') return `<div class="sdet"><div class="meta"><span class="spin">↻</span> ${esc(t('s.dLoading'))}</div></div>`;
  if (d.status === 'failed') return `<div class="sdet"><div class="banner err"><span>${esc(t('s.dFail', {e: srv(d.error || '')}))}</span><button data-a="sdretry" data-key="${esc(e.key)}">${esc(t('btn.retry'))}</button></div></div>`;
  const ans = sAnswered(e), err = sdErr[e.key];
  let h = `<div class="sdet"><div class="sd-text" data-k="${esc(e.key)}">${d.truncated ? `<div class="meta">${esc(t('s.dTrunc'))}</div>` : ''}${md(d.text) || `<span class="meta">${esc(t('s.dEmpty'))}</span>`}</div>`;
  if (d.surfaces && d.surfaces.length) h += d.surfaces.map(sf => sfHtml(e.key, sf, ans || !on)).join('');
  if (d.foreign) h += `<div class="note">${esc(t('s.dForeign'))}${url ? ` <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(t('s.open'))}</a>` : ''}</div>`;
  if (err) h += `<div class="banner err"><span>${esc(srv(err))}</span></div>`;
  if (e.reply) {
    const st = e.reply.status;
    h += `<div class="sd-sent ${st}">${st === 'sending' ? `<span class="spin">↻</span> ${esc(t('s.sending'))}` : st === 'sent' ? esc(t('s.sent')) : esc(t('s.sendFail', {e: srv(e.reply.error || '')}))}<div class="meta">${esc(e.reply.text || '')}</div></div>`;
  }
  if (!ans && on) {
    const qr = d.replies || [];
    if (qr.length) h += `<div class="sd-qr">${qr.map((r, i) => { const c = sConfirm === e.key + '|' + i;
      return `<button class="${c ? 'conf' : ''}" data-a="sdquick" data-key="${esc(e.key)}" data-i="${i}" title="${esc(c ? t('s.qConfirm') : t('s.qHint'))}">${c ? '➤ ' + esc(t('s.qSend')) + ': ' : ''}${esc(r)}</button>`; }).join('')}</div>`;
    h += `<div class="sd-reply"><textarea id="sdta-${esc(e.key)}" data-draft="${esc(e.key)}" rows="2" placeholder="${esc(t('s.replyPh'))}">${esc(sDraft[e.key] || '')}</textarea>
      <button class="primary" data-a="sdsend" data-key="${esc(e.key)}" title="Ctrl+Enter">${esc(t('s.send'))}</button></div>`;
  }
  return h + '</div>';
}

async function sdPost(e, prompt, shown) {
  sdErr[e.key] = null;
  try {
    const r = await api('POST', '/sessions/reply', {key: e.key, updatedAt: e.updatedAt, prompt, shown});
    if (r.status >= 400) { sdErr[e.key] = errMsg(r); render(); return false; }
  } catch (x) { sdErr[e.key] = t('err.noServer'); render(); return false; }
  e.reply = {status: 'sending', text: shown || prompt, at: new Date().toISOString()};
  render(); loadSessions(); if (Object.values(KI).some(x => x.key === e.key)) kSchedule(true);
  return true;
}
const sEntry = key => ((SS && SS.sessions) || []).find(x => x.key === key) || Object.values(KI).find(x => x.key === key);

document.addEventListener('click', async ev => {
  const card = ev.target.closest('[data-sopen]');
  const el = ev.target.closest('[data-a]');
  if (card && !el && !ev.target.closest('a, .sdet, input, textarea, label')) {
    const k = card.dataset.sopen;
    if (sOpen.has(k)) sOpen.delete(k); else { sOpen.add(k); if (!SD[k] || SD[k].status !== 'ready') { SD[k] = {status: 'loading'}; sdLoad(k); } }
    render(); return;
  }
  if (!el) return;
  const a = el.dataset.a;
  if (a === 'ktoggle') { const id = el.dataset.id; ev.preventDefault();
    if (kOpen.has(id)) kOpen.delete(id); else { kOpen.add(id); kcLoad(id, true); }
    render(); return; }
  if (a === 'kretry') { delete KI[el.dataset.id]; render(); kcLoad(el.dataset.id, true); return; }
  if (a === 'stoggle') { const k = el.dataset.key; ev.preventDefault();
    if (sOpen.has(k)) sOpen.delete(k); else { sOpen.add(k); if (!SD[k] || SD[k].status !== 'ready') { SD[k] = {status: 'loading'}; sdLoad(k); } }
    render(); }
  else if (a === 'sdretry') { SD[el.dataset.key] = {status: 'loading'}; render(); sdLoad(el.dataset.key, true); }
  else if (a === 'sdquick') {
    const k = el.dataset.key, id = k + '|' + el.dataset.i, e = sEntry(k), d = SD[k];
    if (sConfirm !== id) { sConfirm = id; clearTimeout(sConfirmT); sConfirmT = setTimeout(() => { sConfirm = null; render(); }, 5000); render(); return; }
    sConfirm = null; clearTimeout(sConfirmT);
    const text = d.replies[+el.dataset.i];
    if (e && text) sdPost(e, text, text);
  } else if (a === 'sdsend') {
    const k = el.dataset.key, e = sEntry(k), text = (sDraft[k] || '').trim();
    if (!e || !text) return;
    if (await sdPost(e, text, text)) delete sDraft[k];
  } else if (a === 'sfchoice') {
    const k = el.dataset.sk, d = SD[k], sf = d && (d.surfaces || []).find(x => x.surfaceId === el.dataset.sf); if (!sf || !el.dataset.p) return;
    const m = sfModel(k, sf), cur = getAt(m, el.dataset.p), arr = Array.isArray(cur) ? cur.map(String) : cur == null || cur === '' ? [] : [String(cur)], v = el.dataset.v;
    const next = el.dataset.kind === 'multi' ? (arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]) : [v];
    sModel[k + '|' + sf.surfaceId] = setAt(m, el.dataset.p, next); render();
  } else if (a === 'sfbtn') {
    const k = el.dataset.sk, e = sEntry(k), d = SD[k], sf = d && (d.surfaces || []).find(x => x.surfaceId === el.dataset.sf);
    if (!e || !sf) return;
    const c = sf.components[el.dataset.c], m = sfModel(k, sf), scope = el.dataset.scope || '';
    const bad = failedChecks(c, m, scope);
    if (bad.length) { sdErr[k] = bad.join(' · '); render(); return; }
    const evn = c.action.event, ctxVals = resolveCtx(evn.context, m, scope), um = evn.userMessage == null ? undefined : txt(evn.userMessage, m, scope);
    const msg = {version: '1.0', action: {name: evn.name, ...(um ? {userMessage: um} : {}), surfaceId: sf.surfaceId, sourceComponentId: el.dataset.c,
      timestamp: new Date().toISOString(), context: ctxVals}};
    let prompt = `<a2ui-message>\n${JSON.stringify(msg)}\n</a2ui-message>`;
    const models = Object.fromEntries((d.surfaces || []).filter(x => x.sendDataModel).map(x => [x.surfaceId, sfModel(k, x)]));
    if (Object.keys(models).length) prompt += `\n\n<a2ui-data-model>\n${JSON.stringify({version: '1.0', surfaces: models})}\n</a2ui-data-model>`;
    sdPost(e, prompt, actionShown({...evn, userMessage: um}, ctxVals));
  }
});
const sfInput = ev => {
  const x = ev.target;
  if (x.dataset && x.dataset.draft !== undefined) { sDraft[x.dataset.draft] = x.value; return; }
  if (!x.dataset || !x.dataset.sk || !x.dataset.p || x.dataset.kind === 'one' || x.dataset.kind === 'multi') return;
  const k = x.dataset.sk, d = SD[k], sf = d && (d.surfaces || []).find(s => s.surfaceId === x.dataset.sf); if (!sf) return;
  const v = x.dataset.kind === 'bool' ? x.checked : x.dataset.kind === 'num' ? (x.value === '' ? null : Number(x.value)) : x.value;
  sModel[k + '|' + sf.surfaceId] = setAt(sfModel(k, sf), x.dataset.p, v);
  if (x.type === 'range' && x.nextElementSibling) x.nextElementSibling.textContent = x.value;
};
document.addEventListener('input', sfInput);
document.addEventListener('change', sfInput);
document.addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && ev.target.dataset && ev.target.dataset.draft !== undefined) {
    ev.preventDefault(); const b = document.querySelector(`[data-a="sdsend"][data-key="${CSS.escape(ev.target.dataset.draft)}"]`); if (b) b.click();
  }
});

function sKeepFocus(fn) {
  const a = document.activeElement, id = a && a.id && a.id.startsWith('sdta-') ? a.id : null;
  const s = id ? [a.selectionStart, a.selectionEnd] : null;
  const top = {}; document.querySelectorAll('.sd-text').forEach(x => { top[x.dataset.k] = x.scrollTop; });
  fn();
  document.querySelectorAll('.sd-text').forEach(x => { x.scrollTop = x.dataset.k in top ? top[x.dataset.k] : x.scrollHeight; });
  if (id) { const n = document.getElementById(id); if (n) { n.focus(); try { n.setSelectionRange(s[0], s[1]); } catch (e) {} } }
}

const KI = {};
const kOpen = new Set();
const kAuto = new Set();
let kPollT = null;

const kSid = it => ((S && S.results || {})[it.id] || {}).sessionId || (it.state === 'pending' ? it.sessionId : null);
async function kcLoad(id, refresh) {
  try {
    const {status, json} = await api('GET', '/kit/conv?id=' + encodeURIComponent(id) + (refresh ? '&refresh=1' : ''));
    if (status === 200) {
      const prev = KI[id];
      if (prev && prev.updatedAt && prev.updatedAt !== json.updatedAt) {
        Object.keys(sModel).filter(k => k.startsWith(json.key + '|')).forEach(k => delete sModel[k]);
      }
      KI[id] = json;
      if (json.status === 'ready') SD[json.key] = json;
    } else KI[id] = {status: 'failed', error: (json && json.error) || 'HTTP ' + status};
  } catch (e) { KI[id] = {status: 'failed', error: e.reason || e.message || 'error'}; }
  render();
  kSchedule();
}
function kSchedule(soon) {
  clearTimeout(kPollT);
  const ids = [...kOpen].filter(id => KI[id]);
  const fast = ids.filter(id => KI[id].status === 'loading' || KI[id].refreshing);
  const slow = ids.filter(id => !fast.includes(id) && (KI[id].status === 'running' || (KI[id].reply && ['sending', 'sent'].includes(KI[id].reply.status))));
  if (!fast.length && !slow.length && !soon) return;
  kPollT = setTimeout(() => {
    fast.forEach(id => kcLoad(id, false));
    slow.forEach(id => kcLoad(id, true));
    if (soon) [...kOpen].filter(id => !fast.includes(id) && !slow.includes(id)).forEach(id => kcLoad(id, true));
  }, fast.length ? 2500 : soon ? 4000 : 8000);
}
function kConvHtml(it) {
  const sid = kSid(it); if (!sid) return '';
  const r = (S.results || {})[it.id] || {};
  if (r.status === 'waiting' && r.sessionId && !kAuto.has(it.id)) { kAuto.add(it.id); kOpen.add(it.id); kcLoad(it.id, true); }
  const id = it.id, open = kOpen.has(id), d = KI[id], key = it.agentId + ':' + sid;
  const se = ((SS && SS.sessions) || []).find(x => x.key === key);
  let chip = '';
  if (d && d.status === 'running') chip = `<span class="chip">${esc(t('u.kWorking'))}</span>`;
  else if (d && d.reply && ['sending', 'sent'].includes(d.reply.status)) chip = `<span class="chip ok">${esc(t('s.chipSent'))}</span>`;
  else if (d && d.status === 'ready') chip = `<span class="chip warn">${esc(t('u.kWaits'))}</span>`;
  else if (!d && se && se.verdict === 'question' && !sAnswered(se)) chip = `<span class="chip warn">${esc(t('u.kWaits'))}</span>`;
  const what = !open && se && se.verdict === 'question' && !sAnswered(se) ? esc(summaryOf(se)) : '';
  let h = `<div class="kconv"><button class="link" data-a="ktoggle" data-id="${esc(id)}" aria-expanded="${open}">${open ? '▾' : '▸'} 💬 ${esc(t('u.kConv'))}</button> ${chip}${d && d.refreshing && open ? ' <span class="spin">↻</span>' : ''}`;
  if (what) h += `<div class="meta">${what}</div>`;
  if (open) h += kPanelHtml(id, d);
  return h + '</div>';
}
function kPanelHtml(id, d) {
  if (!d || d.status === 'loading') return `<div class="sdet"><div class="meta"><span class="spin">↻</span> ${esc(t('u.kLoading'))}</div></div>`;
  if (d.status === 'failed') return `<div class="sdet"><div class="banner err"><span>${esc(t('s.dFail', {e: srv(d.error || '')}))}</span><button data-a="kretry" data-id="${esc(id)}">${esc(t('btn.retry'))}</button></div></div>`;
  if (d.status === 'running') {
    const rp = d.reply ? `<div class="sd-sent sent">${esc(t('s.sent'))}<div class="meta">${esc(d.reply.text || '')}</div></div>` : '';
    return `<div class="sdet">${rp}<div class="meta" style="margin-top:8px"><span class="spin">↻</span> ${esc(t('u.kRunning'))}</div></div>`;
  }
  return sDetailHtml(d, live);
}
