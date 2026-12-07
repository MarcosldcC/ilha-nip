// Bit — WorkHub: Config > WorkHub, botão "Enviar ao WorkHub" nas demandas e a janela de envio.
// Só aparece para quem conectou. O WorkHub decide o que a pessoa pode ver e criar (token pessoal).
(() => {
  const WH = { status: null, ctx: null, demand: null, favs: [], last: null, busy: false, opener: null };
  const PRIO_MAP = { agora: 'urgent', hoje: 'high', semana: 'medium', espera: 'low', devolver: 'low' };
  const ST_LABEL = { idea: 'ideia', todo: 'a fazer', in_progress: 'em andamento', blocked: 'bloqueada', done: 'concluída' };
  const ICON = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12.5l2.3 2.3 4.7-5"/></svg>';
  const LOCK = '<svg class="wh-lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  const connected = () => !!(WH.status && WH.status.connected);

  // ---------- selo e botão no card da demanda ----------
  window.whTagHTML = (d) => {
    const w = d.workhub;
    if ((!w || !w.taskId) && d.whErr && connected()) return `<span class="tag wh-tag gone" title="${esc(d.whErr)}">WorkHub: não enviada</span>`;
    if (!w || !w.taskId) return '';
    if (w.gone) return `<span class="tag wh-tag gone" title="A task foi apagada no WorkHub ou você perdeu o acesso">WorkHub: removida</span>`;
    const where = [w.projectName, ST_LABEL[w.status] || w.status].filter(Boolean).join(' · ');
    return `<button type="button" class="tag wh-tag" data-wh="open" title="Abrir a task no WorkHub">${w.isPrivate ? LOCK : ''}WorkHub${where ? ' · ' + esc(where) : ''}</button>`;
  };
  window.whButtonHTML = (d) => {
    if (!connected() || (d.workhub && d.workhub.taskId && !d.workhub.gone)) return '';
    return `<button class="mini" data-a="wh" title="Enviar ao WorkHub como task" aria-label="Enviar ao WorkHub como task">${ICON}</button>`;
  };
  window.whBindItem = (el, d) => {
    const b = el.querySelector('[data-a="wh"]');
    if (b) b.addEventListener('click', (e) => { e.stopPropagation(); openSend(d, b); });
    const t = el.querySelector('[data-wh="open"]');
    if (t) t.addEventListener('click', (e) => { e.stopPropagation(); if (d.workhub && d.workhub.url) api.openExternal(d.workhub.url); });
  };

  // ---------- Config > WorkHub ----------
  function renderConn() {
    const tOn = !!(WH.status && WH.status.connected && WH.status.sendTime);
    if (tOn !== !!window.WH_TIME) { window.WH_TIME = tOn; window.renderFocusSelect && window.renderFocusSelect(); }
    window.WH_AUTO = !!(WH.status && WH.status.connected && WH.status.autoSend);
    const s = WH.status || {};
    const box = $('#whConn'); if (!box) return;
    if (s.connected) {
      const when = s.lastSync ? new Date(s.lastSync).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
      box.innerHTML = `<div class="wh-ok"><b>Conectado como ${esc(s.user && s.user.name || '')}</b><span class="muted">${esc(s.user && s.user.email || '')} · ${s.linked} demanda${s.linked === 1 ? '' : 's'} ligada${s.linked === 1 ? '' : 's'} a tasks${when ? ` · sincronizado às ${when}` : ''}</span>${s.syncErr ? `<span class="bad">${esc(s.syncErr)}</span>` : ''}</div>`;
    } else {
      box.innerHTML = s.syncErr ? `<div class="wh-ok"><span class="bad">${esc(s.syncErr)}</span></div>` : '';
    }
    $('#whConnectBtn').textContent = s.connected ? 'Trocar token' : 'Conectar';
    $('#whSyncBtn').hidden = !s.connected;
    $('#whDisconnectBtn').hidden = !s.connected;
    $('#whOpts').hidden = !s.connected; $('#whLocked').hidden = !!s.connected; $('#whSteps').hidden = !!s.connected;
  }
  window.whFillCfg = async () => {
    WH.status = await api.whStatus();
    $('#whUrl').value = WH.status.url || WH.status.defaultUrl || '';
    $('#whPull').checked = WH.status.pullDone; $('#whPush').checked = WH.status.pushDone;
    $('#whCaptureChk').checked = !!WH.status.captureNotes; $('#whNotesChk').checked = !!WH.status.sendNotes; $('#whAgendaChk').checked = !!WH.status.sendAgenda; $('#whTimeChk').checked = !!WH.status.sendTime; $('#whNotifyChk').checked = WH.status.notify !== false;
    renderConn();
    fillAuto();
  };

  // Config > WorkHub: envio automático e destino
  async function fillAuto() {
    const s = WH.status || {};
    $('#whAutoChk').checked = s.autoSend !== false;
    $('#whAutoBox').hidden = !s.connected || s.autoSend === false;
    $('#whAutoPriv').checked = !!(s.autoDest && s.autoDest.isPrivate);
    if (!s.connected) return;
    const r = await api.whContext({});
    const sel = $('#whAutoDest');
    if (r.error) { sel.innerHTML = opt('', 'Não consegui carregar os projetos', true); return; }
    const cur = s.autoDest ? [s.autoDest.workspaceId, s.autoDest.projectId, s.autoDest.subprojectId || ''].join('|') : '';
    const rows = [];
    for (const ws of r.context.workspaces || []) for (const p of ws.projects || []) {
      if (p.canCreateTasks) rows.push([[ws.id, p.id, ''].join('|'), `${ws.name} › ${p.name}`]);
      for (const sp of p.subprojects || []) if (sp.canCreateTasks) rows.push([[ws.id, p.id, sp.id].join('|'), `${ws.name} › ${p.name} › ${sp.name}`]);
    }
    sel.innerHTML = opt('', 'Automático (último destino que usei; senão meu Pessoal)', !cur) + rows.map(([v, l]) => opt(v, l, v === cur)).join('');
  }
  async function saveAuto() {
    const v = $('#whAutoDest').value;
    const [workspaceId, projectId, subprojectId] = v.split('|');
    WH.status = await api.whPrefs({ autoDest: v ? { workspaceId, projectId, subprojectId: subprojectId || null, isPrivate: $('#whAutoPriv').checked } : null });
    renderConn();
  }
  $('#whAutoChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ autoSend: e.target.checked }); renderConn(); $('#whAutoBox').hidden = !e.target.checked; msg(e.target.checked ? 'Demandas aprovadas e as que você adicionar viram task no WorkHub.' : 'Envio automático desligado: use "Enviar ao WorkHub" em cada demanda.'); });
  $('#whAutoDest').addEventListener('change', saveAuto);
  $('#whAutoPriv').addEventListener('change', saveAuto);
  const msg = (t) => { $('#whMsg').textContent = t; if (t) setTimeout(() => { if ($('#whMsg').textContent === t) $('#whMsg').textContent = ''; }, 5000); };

  $('#whGetToken').addEventListener('click', () => {
    let base = ($('#whUrl').value || '').trim() || (WH.status && WH.status.defaultUrl) || '';
    if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
    try { api.openExternal(new URL('/app/configuracoes?aba=integracoes', base).toString()); } catch { msg('Confira o endereço do WorkHub.'); }
  });
  // erros ficam na tela até a pessoa mexer de novo (não somem em 5 s)
  const stick = (t) => { $('#whMsg').textContent = t; };
  async function connect() {
    const b = $('#whConnectBtn'); b.disabled = true; stick('Conectando…');
    const r = await api.whConnect({ url: $('#whUrl').value, token: $('#whToken').value });
    b.disabled = false;
    if (r.error) { stick(r.error); return { error: r.error }; }
    WH.status = r.status; WH.ctx = r.context; $('#whToken').value = '';
    const n = (r.context.workspaces || []).reduce((a, w) => a + (w.projects || []).filter(p => p.canCreateTasks).length, 0);
    const t = `Conectado! ${n} projeto${n === 1 ? '' : 's'} ${n === 1 ? 'disponível' : 'disponíveis'} para criar tasks. Escolha abaixo para onde vão.`;
    msg(t); renderConn(); fillAuto(); window.refreshDemands && window.refreshDemands();
    return { ok: true, text: t };
  }
  $('#whConnectBtn').addEventListener('click', connect);
  $('#whToken').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); connect(); } });
  // "Salvar configurações" com token colado também conecta (antes apagava o campo)
  window.whConnectPending = () => (($('#whToken').value || '').trim() ? connect() : null);
  $('#whDisconnectBtn').addEventListener('click', async () => {
    WH.status = await api.whDisconnect(); WH.ctx = null; renderConn(); msg('Desconectado. As demandas continuam com o link das tasks.');
    window.refreshDemands && window.refreshDemands();
  });
  $('#whSyncBtn').addEventListener('click', async () => {
    msg('Sincronizando…');
    const r = await api.whSync(); WH.status = r.status; S.demands = r.demands; renderConn(); window.refreshDemands && window.refreshDemands();
    msg(r.status.syncErr ? r.status.syncErr : 'Sincronizado.');
  });
  $('#whPull').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ pullDone: e.target.checked }); });
  $('#whPush').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ pushDone: e.target.checked }); });
  $('#whNotesChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ sendNotes: e.target.checked }); });
  $('#whCaptureChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ captureNotes: e.target.checked }); });
  $('#whTimeChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ sendTime: e.target.checked }); renderConn(); });
  $('#whNotifyChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ notify: e.target.checked }); });
  $('#whAgendaChk').addEventListener('change', async (e) => { WH.status = await api.whPrefs({ sendAgenda: e.target.checked }); msg(e.target.checked ? 'Sua agenda vai para o Pessoal do WorkHub na próxima sincronização.' : 'Agenda não será mais copiada.'); });

  // Minhas tasks do WorkHub (para o "Seu dia")
  window.WH_MINE = { tasks: [], meetings: [], at: 0 };
  api.onWhMine((m) => { window.WH_MINE = m || window.WH_MINE; window.renderToday && window.renderToday(); window.renderFocusSelect && window.renderFocusSelect(); });
  api.whMine().then((m) => { if (m) { window.WH_MINE = m; window.renderToday && window.renderToday(); window.renderFocusSelect && window.renderFocusSelect(); } }).catch(() => {});

  api.onWhStatus((s) => { WH.status = s; renderConn(); });
  api.onWhDemands((demands) => { S.demands = demands; window.refreshDemands && window.refreshDemands(); });

  // ---------- janela "Enviar ao WorkHub" ----------
  const dlg = $('#whDlg');
  const workspaces = () => (WH.ctx && WH.ctx.workspaces) || [];
  const wsById = (id) => workspaces().find(w => w.id === id);
  const projById = (ws, id) => ((ws && ws.projects) || []).find(p => p.id === id);
  const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;

  function pad(n) { return String(n).padStart(2, '0'); }
  function dateFromPrazo(prazo) {
    if (!prazo) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(prazo)) return prazo;
    try {
      const r = window.parseWhen ? window.parseWhen(String(prazo)) : null;
      if (!r) return '';
      const d = new Date(r.at);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    } catch { return ''; }
  }
  // fim do dia no fuso deste PC, com offset explícito (o WorkHub exige ISO com fuso)
  function dueIso(date) {
    if (!date) return null;
    const [y, m, d] = date.split('-').map(Number);
    const local = new Date(y, m - 1, d, 23, 59, 59);
    const off = -local.getTimezoneOffset(), sign = off >= 0 ? '+' : '-', a = Math.abs(off);
    return `${date}T23:59:59${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }
  function describe(d) {
    const parts = [];
    if (d.descricao) parts.push(d.descricao);
    if (d.proximo_passo) parts.push(`Próximo passo: ${d.proximo_passo}`);
    if (d.quem && !['—', 'eu', 'Eu'].includes(d.quem)) parts.push(`Quem pediu: ${d.quem}`);
    if (d.obs) parts.push(`Observações: ${d.obs}`);
    if (d.origem) parts.push(`Pedido original:\n> ${d.origem.replace(/\n/g, '\n> ')}`);
    return parts.join('\n\n');
  }

  function fillWs(sel) {
    const list = workspaces().filter(w => (w.projects || []).some(p => p.canCreateTasks));
    $('#whWs').innerHTML = list.map(w => opt(w.id, w.name, w.id === sel)).join('') || opt('', 'Nenhuma equipe com projeto liberado', true);
  }
  function fillProj(sel) {
    const ws = wsById($('#whWs').value);
    const list = ((ws && ws.projects) || []).filter(p => p.canCreateTasks);
    $('#whProj').innerHTML = list.map(p => opt(p.id, p.name + (p.visibility === 'restricted' ? ' (restrito)' : ''), p.id === sel)).join('') || opt('', 'Sem projetos em que você pode criar tasks', true);
  }
  function fillSubAndPeople(sub, who) {
    const p = projById(wsById($('#whWs').value), $('#whProj').value);
    const subs = ((p && p.subprojects) || []).filter(s => s.canCreateTasks);
    $('#whSub').innerHTML = opt('', 'Sem subprojeto', !sub) + subs.map(s => opt(s.id, s.name, s.id === sub)).join('');
    const me = WH.status && WH.status.user && WH.status.user.id;
    const people = (p && p.members) || [];
    const chosen = who === undefined ? me : who;
    $('#whWho').innerHTML = opt('', 'Sem responsável', !chosen) + people.map(m => opt(m.id, m.id === me ? `${m.name} (eu)` : m.name, m.id === chosen)).join('');
    renderFields(p);
  }
  function renderFields(p) {
    const fields = (p && p.customFields) || [];
    const box = $('#whFields');
    if (!fields.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="wh-fields-h">Campos do projeto</div><div class="fgrid">${fields.map(f => {
      const id = `whcf-${esc(f.id)}`, req = f.required ? ' <b class="req">*</b>' : '';
      const opts = Array.isArray(f.options) ? f.options.map(String) : [];
      let input;
      if (f.type === 'checkbox') input = `<label class="wh-cb"><input type="checkbox" id="${id}" data-cf="${esc(f.id)}" data-t="checkbox"> ${esc(f.name)}${req}</label>`;
      else if (f.type === 'single_select') input = `<select id="${id}" data-cf="${esc(f.id)}" data-t="single_select">${opt('', '—', true)}${opts.map(o => opt(o, o)).join('')}</select>`;
      else if (f.type === 'multi_select') input = `<select id="${id}" data-cf="${esc(f.id)}" data-t="multi_select" multiple size="${Math.min(4, Math.max(2, opts.length))}">${opts.map(o => opt(o, o)).join('')}</select>`;
      else input = `<input id="${id}" data-cf="${esc(f.id)}" data-t="${esc(f.type)}" type="${f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'url' ? 'url' : 'text'}">`;
      return f.type === 'checkbox' ? `<div class="f">${input}</div>` : `<div class="f"><label for="${id}">${esc(f.name)}${req}</label>${input}</div>`;
    }).join('')}</div>`;
  }
  function readFields() {
    const p = projById(wsById($('#whWs').value), $('#whProj').value);
    const values = {}; let missing = null;
    for (const f of (p && p.customFields) || []) {
      const el = $(`[data-cf="${CSS.escape(f.id)}"]`); if (!el) continue;
      let v;
      if (f.type === 'checkbox') v = el.checked;
      else if (f.type === 'multi_select') v = [...el.selectedOptions].map(o => o.value);
      else v = el.value.trim();
      const empty = f.type === 'checkbox' ? v !== true : f.type === 'multi_select' ? !v.length : v === '';
      if (f.required && empty) { missing = missing || f.name; continue; }
      if (f.type === 'checkbox') values[f.id] = v;
      else if (!empty) values[f.id] = f.type === 'number' ? Number(v) : v;
    }
    return { values, missing };
  }

  function renderFavs() {
    const box = $('#whFavs');
    const favs = WH.favs.filter(f => projById(wsById(f.workspaceId), f.projectId));
    box.innerHTML = favs.length ? `<span class="muted">Atalhos:</span>${favs.map((f, i) => `<span class="wh-fav"><button type="button" class="chip-btn" data-fav="${i}">${esc(f.label)}</button><button type="button" class="wh-fav-x" data-favx="${i}" aria-label="Remover atalho ${esc(f.label)}">×</button></span>`).join('')}` : '';
    $$('[data-fav]', box).forEach(b => b.addEventListener('click', () => applyDest(favs[+b.dataset.fav])));
    $$('[data-favx]', box).forEach(b => b.addEventListener('click', async () => {
      const f = favs[+b.dataset.favx]; WH.favs = await api.whFavs(WH.favs.filter(x => x !== f)); renderFavs();
    }));
  }
  function applyDest(dest) {
    if (!dest) return;
    fillWs(dest.workspaceId); fillProj(dest.projectId); fillSubAndPeople(dest.subprojectId || '', dest.assigneeId === undefined ? undefined : (dest.assigneeId || ''));
    if (typeof dest.isPrivate === 'boolean') $('#whPrivate').checked = dest.isPrivate;
  }

  async function openSend(d, opener) {
    WH.demand = d; WH.opener = opener || null;
    $('#whFormMsg').textContent = 'Carregando seus projetos…';
    $('#whSubmit').disabled = true;
    dlg.hidden = false;
    $('#whTitle').value = d.titulo || '';
    $('#whDesc').value = describe(d);
    $('#whPrio').value = PRIO_MAP[d.prioridade] || 'medium';
    $('#whDue').value = dateFromPrazo(d.prazo);
    $('#whStatus').value = 'todo';
    $('#whPrivate').checked = false; $('#whFav').checked = false;
    setTimeout(() => $('#whTitle').focus(), 30);
    const [r, last, favs] = await Promise.all([api.whContext({}), api.whLast(), api.whFavs()]);
    if (r.error) { $('#whFormMsg').textContent = r.error; if (r.status) { WH.status = r.status; renderConn(); } return; }
    WH.ctx = r.context; WH.last = last; WH.favs = favs || [];
    const valid = last && projById(wsById(last.workspaceId), last.projectId) && projById(wsById(last.workspaceId), last.projectId).canCreateTasks;
    if (valid) applyDest(last);
    else { fillWs(); fillProj(); fillSubAndPeople(''); }
    renderFavs();
    const ok = !!$('#whProj').value;
    $('#whSubmit').disabled = !ok;
    $('#whFormMsg').textContent = ok ? (valid ? 'Usando o último destino.' : '') : 'Você ainda não pode criar tasks em nenhum projeto.';
  }
  window.whOpenSend = openSend;
  function closeSend() {
    dlg.hidden = true; WH.demand = null;
    if (WH.opener && document.body.contains(WH.opener)) WH.opener.focus();
  }

  $('#whWs').addEventListener('change', () => { fillProj(); fillSubAndPeople(''); $('#whSubmit').disabled = !$('#whProj').value; });
  $('#whProj').addEventListener('change', () => { fillSubAndPeople(''); $('#whSubmit').disabled = !$('#whProj').value; });
  $('#whClose').addEventListener('click', closeSend);
  $('#whCancel').addEventListener('click', closeSend);
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSend(); return; }
    if (e.key !== 'Tab') return;
    const f = $$('button, input, select, textarea', dlg).filter(x => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  dlg.addEventListener('mousedown', (e) => { if (e.target === dlg && !WH.busy) closeSend(); });

  $('#whForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (WH.busy || !WH.demand) return;
    const title = $('#whTitle').value.trim();
    if (!title) { $('#whFormMsg').textContent = 'Preencha o título.'; return; }
    const { values, missing } = readFields();
    if (missing) { $('#whFormMsg').textContent = `Preencha o campo “${missing}”.`; return; }
    const ws = wsById($('#whWs').value), p = projById(ws, $('#whProj').value);
    const task = {
      workspaceId: $('#whWs').value, projectId: $('#whProj').value, subprojectId: $('#whSub').value || null,
      assigneeId: $('#whWho').value || null, title, description: $('#whDesc').value,
      priority: $('#whPrio').value, status: $('#whStatus').value, dueAt: dueIso($('#whDue').value), dueHasTime: false,
      isPrivate: $('#whPrivate').checked, customValues: values,
    };
    WH.busy = true; $('#whSubmit').disabled = true; $('#whFormMsg').textContent = 'Criando a task…';
    const r = await api.whSend({ demandId: WH.demand.id, task });
    WH.busy = false; $('#whSubmit').disabled = false;
    if (r.error) { $('#whFormMsg').textContent = r.error; return; }
    if ($('#whFav').checked && p) {
      const sub = ((p.subprojects || []).find(s => s.id === task.subprojectId) || {}).name;
      const label = [ws.name, p.name, sub].filter(Boolean).join(' › ').slice(0, 60);
      const fav = { label, workspaceId: task.workspaceId, projectId: task.projectId, subprojectId: task.subprojectId, assigneeId: task.assigneeId, isPrivate: task.isPrivate };
      WH.favs = await api.whFavs([fav, ...WH.favs.filter(f => !(f.projectId === fav.projectId && (f.subprojectId || null) === (fav.subprojectId || null)))]);
    }
    S.demands = r.demands;
    closeSend();
    window.refreshDemands && window.refreshDemands();
    WH.status = await api.whStatus(); renderConn();
    api.notify(r.existed ? 'Já estava no WorkHub' : 'Task criada no WorkHub', `${title} · ${p ? p.name : ''}`);
  });

  // estado inicial: descobre se está conectado para mostrar os botões nas demandas
  api.whStatus().then((s) => { WH.status = s; renderConn(); if (s.connected) window.refreshDemands && window.refreshDemands(); }).catch(() => {});
})();
