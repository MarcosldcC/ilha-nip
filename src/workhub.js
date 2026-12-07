// Integração com o WorkHub: envia demandas como tasks e sincroniza o status (ida e volta).
// Só aparece para quem conectar (Config > WorkHub). Tudo pessoal fica neste PC:
//  - token pessoal (whk_…) criptografado pelo Windows (safeStorage) em ilha-workhub.bin
//  - endereço, usuário e cache de projetos em DATA.workhub
//  - vínculo demanda -> task em demand.workhub = { taskId, url, status, localStatus, ... }
// O token age com as permissões da pessoa no WorkHub; o WorkHub decide o que ela pode ver e criar.
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'https://workhub-khaki.vercel.app';
const TOKEN_RE = /^whk_[A-Za-z0-9_-]{40,64}$/;
const SYNC_EVERY = 5 * 60 * 1000;
const CTX_TTL = 10 * 60 * 1000;
const TIMEOUT = 15000;

// Bit -> WorkHub
const PRIO_MAP = { agora: 'urgent', hoje: 'high', semana: 'medium', espera: 'low', devolver: 'low' };

// Lê o que a pessoa colou: tira aspas, espaços e texto em volta; aceita o token colado no campo do endereço.
function cleanConnect(url, token) {
  const find = (x) => { const m = String(x || '').match(/whk_[A-Za-z0-9_-]*/); return m ? m[0] : ''; };
  const rawTok = String(token || '').trim(), rawUrl = String(url || '').trim();
  let t = find(rawTok), urlIn = rawUrl;
  if (!t && find(rawUrl)) { t = find(rawUrl); urlIn = ''; } // colou o token no campo do endereço
  if (rawTok && !t) return { error: /^https?:|.(app|com|br)/i.test(rawTok) ? 'Isso é um endereço, não o token. O token começa com whk_ e fica no campo "Token pessoal".' : 'Esse não parece um token do WorkHub: ele começa com whk_. Gere um no WorkHub e use o botão de copiar.' };
  if (t && !TOKEN_RE.test(t)) return { error: t.length < 44 ? 'O token parece cortado (está curto demais). Volte ao WorkHub, use o botão de copiar ao lado do token e cole de novo.' : 'O token está comprido demais. Cole só o token (começa com whk_), sem mais nada junto.' };
  const u = normalizeUrl(urlIn);
  if (!u) return { error: 'Endereço inválido. Deixe o campo do endereço vazio para usar o padrão.' };
  return { url: u, token: t };
}
function normalizeUrl(input) {
  let s = String(input || '').trim();
  if (!s) return DEFAULT_URL;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
  return u.origin;
}

// ---------- respostas simuladas (ILHA_MOCK=1) ----------
const MOCK_CTX = {
  user: { id: 'u-1', name: 'Pessoa Teste', email: 'pessoa@exemplo.com' },
  workspaces: [
    { id: 'w-0', name: 'Pessoal', slug: 'pessoal', role: 'owner', isPersonal: true, projects: [
      { id: 'p-0', name: 'Minhas coisas', slug: 'minhas-coisas', color: '#64748B', canCreateTasks: true, subprojects: [], members: [{ id: 'u-1', name: 'Pessoa Teste' }], customFields: [] },
    ] },
    { id: 'w-1', name: 'Equipe A', slug: 'equipe-a', role: 'member', projects: [
      { id: 'p-1', name: 'Projeto Alfa', slug: 'alfa', color: '#2563EB', canCreateTasks: true,
        subprojects: [{ id: 's-1', name: 'Site', canCreateTasks: true }, { id: 's-2', name: 'Evento', canCreateTasks: true }],
        members: [{ id: 'u-1', name: 'Pessoa Teste' }, { id: 'u-2', name: 'Ana' }, { id: 'u-3', name: 'Bruno' }],
        customFields: [{ id: 'cf-1', name: 'Cliente', type: 'text', options: [], required: true }, { id: 'cf-2', name: 'Canal', type: 'single_select', options: ['E-mail', 'WhatsApp'], required: false }] },
      { id: 'p-2', name: 'Projeto Beta (só leitura)', slug: 'beta', color: '#7C3AED', canCreateTasks: false, subprojects: [], members: [], customFields: [] },
    ] },
    { id: 'w-2', name: 'Equipe B', slug: 'equipe-b', role: 'admin', projects: [
      { id: 'p-3', name: 'Operação', slug: 'operacao', color: '#16A34A', canCreateTasks: true, subprojects: [], members: [{ id: 'u-1', name: 'Pessoa Teste' }], customFields: [] },
    ] },
  ],
};

function register(ctx) {
  const { ipcMain, net, safeStorage, getWin, getData, saveData, dataDir, MOCK, onMeetings, Notification, openExternal, isMine } = ctx;
  const D = () => getData();
  const tokenFile = () => path.join(dataDir(), 'ilha-workhub.bin');
  const send = (ch, p) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, p); };
  const mockState = new Map(); // taskId -> status (só no MOCK)
  if (MOCK) global.__whMock = mockState; // testes simulam mudanças feitas no WorkHub

  D().workhub ||= {};
  const W = () => D().workhub;

  function getToken() {
    if (MOCK && W().mockToken) return W().mockToken;
    try {
      const buf = fs.readFileSync(tokenFile());
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
    } catch { return ''; }
  }
  function setToken(t) {
    if (MOCK) { W().mockToken = t || ''; return; }
    fs.mkdirSync(dataDir(), { recursive: true });
    if (!t) { try { fs.unlinkSync(tokenFile()); } catch {} return; }
    fs.writeFileSync(tokenFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t, 'utf8'));
  }
  const baseUrl = () => W().url || DEFAULT_URL;

  function friendly(e) {
    if (e.status === 401) return 'O token do WorkHub é inválido, expirou ou foi revogado (trocar a senha do WorkHub também revoga). Gere outro em Configurações > Integrações.';
    if (e.status === 403) return e.message || 'Sem permissão no WorkHub para isso.';
    if (e.name === 'AbortError') return 'O WorkHub não respondeu (sem internet?).';
    if (e.status) return e.message || `WorkHub respondeu com erro ${e.status}.`;
    return 'Não consegui falar com o WorkHub (sem internet ou endereço errado?).';
  }

  async function api(method, route, body, { token = getToken(), url = baseUrl() } = {}) {
    if (MOCK) return mockApi(method, route, body);
    if (!token) { const e = new Error('Conecte o WorkHub em Config > WorkHub.'); e.status = 401; throw e; }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await net.fetch(url + route, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Bit' },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
        cache: 'no-store',
      });
      let j = null;
      try { j = await r.json(); } catch {}
      if (!r.ok) { const e = new Error((j && j.error) || ''); e.status = r.status; throw e; }
      return j;
    } finally { clearTimeout(timer); }
  }

  async function mockApi(method, route, body) {
    await new Promise(r => setTimeout(r, 250));
    if (route === '/api/integrations/v1/context') return MOCK_CTX;
    if (route === '/api/integrations/v1/tasks' && method === 'POST') {
      const p = MOCK_CTX.workspaces.flatMap(w => w.projects).find(x => x.id === body.projectId);
      if (!p || !p.canCreateTasks) { const e = new Error('Sem permissão para esse projeto, subprojeto, responsável ou task.'); e.status = 403; throw e; }
      (global.__whMockTasks ||= []).push(body);
      const id = 't-' + Math.random().toString(36).slice(2, 10);
      mockState.set(id, body.status || 'todo');
      return { id, created: true, workspaceId: body.workspaceId, projectId: p.id, projectSlug: p.slug, status: body.status || 'todo', isPrivate: !!body.isPrivate, url: `${DEFAULT_URL}/app/projetos/${p.slug}/tasks?task=${id}&workspace=${body.workspaceId}` };
    }
    if (route === '/api/integrations/v1/tasks/states') return { tasks: body.ids.filter(id => mockState.has(id)).map(id => ({ id, status: mockState.get(id) })) };
    const m = route.match(/^\/api\/integrations\/v1\/tasks\/([^/]+)$/);
    if (m && method === 'PATCH') { mockState.set(m[1], body.status); return { id: m[1], status: body.status }; }
    if (route === '/api/integrations/v1/me/tasks') {
      const day = 86400000, t0 = new Date(); t0.setHours(18, 0, 0, 0);
      return { tasks: [
        { id: 'mt-1', title: 'Revisar proposta do cliente', status: 'in_progress', priority: 'high', dueAt: new Date(t0.getTime()).toISOString(), dueHasTime: false, workspaceName: 'Equipe A', projectName: 'Projeto Alfa', isPersonal: false, url: DEFAULT_URL + '/app/projetos/alfa/tasks?task=mt-1' },
        { id: 'mt-2', title: 'Pagar conta de luz', status: 'todo', priority: 'medium', dueAt: new Date(t0.getTime() - day).toISOString(), dueHasTime: false, workspaceName: 'Pessoal', projectName: 'Casa', isPersonal: true, url: DEFAULT_URL + '/app/projetos/casa/tasks?task=mt-2' },
        { id: 'mt-3', title: 'Planejar evento de março', status: 'todo', priority: 'low', dueAt: null, workspaceName: 'Equipe B', projectName: 'Operação', isPersonal: false, url: DEFAULT_URL + '/app/projetos/operacao/tasks?task=mt-3' },
      ] };
    }
    if (route.startsWith('/api/integrations/v1/meetings?') && method === 'GET') {
      const at = new Date(); at.setHours(at.getHours() + 2, 0, 0, 0);
      return { meetings: [{ id: 'mm-1', title: 'Alinhamento do Projeto Alfa', startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 30 * 60000).toISOString(), location: null, meetingUrl: 'https://teams.microsoft.com/l/meetup-join/exemplo', workspaceName: 'Equipe A', projectName: 'Projeto Alfa', fromCalendar: false, url: DEFAULT_URL + '/app/projetos/alfa/reunioes/mm-1' }] };
    }
    if (route === '/api/integrations/v1/capture' && method === 'POST') { (global.__whMockCaptures ||= []).push(body); return { id: 'cap-' + (body.clientId || '').slice(0, 8) }; }
    if (/^\/api\/integrations\/v1\/tasks\/[^/]+\/notes$/.test(route) && method === 'POST') { (global.__whMockNotes ||= []).push({ route, body }); return { id: 'n-1' }; }
    if (/^\/api\/integrations\/v1\/tasks\/[^/]+\/time$/.test(route) && method === 'POST') { (global.__whMockTime ||= []).push({ route, body }); return { id: 'te-1', created: true }; }
    if (route.startsWith('/api/integrations/v1/notifications')) { const since = new URL('http://x' + route).searchParams.get('since') || ''; return { notifications: (global.__whMockNotifs || []).filter(n => n.createdAt > since) }; }
    if (/^\/api\/integrations\/v1\/meetings\/[^/]+\/notes$/.test(route) && method === 'POST') { (global.__whMockMeetingNotes ||= []).push({ route, body }); return { id: 'mm-1', minutesVersion: 2 }; }
    if (route === '/api/integrations/v1/calendar' && method === 'PUT') { global.__whMockCalendar = body; return { upserted: body.events.length, cancelled: 0 }; }
    throw Object.assign(new Error('rota simulada desconhecida'), { status: 404 });
  }

  const status = () => ({
    connected: !!getToken() && !!W().user,
    url: baseUrl(),
    defaultUrl: DEFAULT_URL,
    user: W().user || null,
    lastSync: W().lastSync || 0,
    syncErr: W().syncErr || '',
    linked: D().demands.filter(d => d.workhub && d.workhub.taskId && !d.workhub.gone).length,
    pullDone: D().settings.whPullDone !== false,
    pushDone: D().settings.whPushDone !== false,
    sendAgenda: D().settings.whAgenda === true,
    captureNotes: D().settings.whCapture === true,
    sendNotes: D().settings.whNotes === true,
    pendingCaptures: (W().captureQueue || []).length,
    sendTime: D().settings.whTime === true,
    notify: D().settings.whNotify !== false,
    pendingTime: (W().timeQueue || []).length,
    autoSend: D().settings.whAuto !== false,
    autoDest: W().autoDest || null,
    pendingAuto: (W().autoQueue || []).length,
    sideErr: W().sideErr || '',
  });

  async function loadContext(force = false) {
    if (!force && W().ctx && Date.now() - (W().ctxAt || 0) < CTX_TTL) return W().ctx;
    const c = await api('GET', '/api/integrations/v1/context');
    W().ctx = c; W().ctxAt = Date.now(); W().user = c.user || null; saveData();
    return c;
  }

  // ---------- sincronização (ida e volta) ----------
  let syncing = null, syncTimer = null;
  const linked = () => D().demands.filter(d => d.workhub && d.workhub.taskId && !d.workhub.gone);
  const wantRemote = (d) => (d.status === 'feito' ? 'done' : 'todo');

  // ---------- parte 2: captura, observações, minhas tasks/reuniões e agenda ----------
  const pub = () => ({ tasks: W().mine || [], meetings: W().meetings || [], at: W().mineAt || 0 });

  // Observação nova da demanda vira nota na linha do tempo da task (só as linhas novas).
  // Opcional (Config > WorkHub): a nota fica visível para quem vê a task no WorkHub.
  async function pushObservations() {
    const on = D().settings.whNotes === true;
    for (const d of linked()) {
      const w = d.workhub, obs = String(d.obs || '').trim();
      if (w.obsSent === undefined || !on) { w.obsSent = obs; continue; } // desligado ou ligada antes: só marca a base, nunca reenvia o antigo
      if (!obs || obs === w.obsSent) continue;
      const old = new Set(String(w.obsSent || '').split('\n').map(l => l.trim()).filter(Boolean));
      const fresh = obs.split('\n').map(l => l.trim()).filter(l => l && !old.has(l)).join('\n');
      if (!fresh) { w.obsSent = obs; continue; }
      try { await api('POST', `/api/integrations/v1/tasks/${encodeURIComponent(w.taskId)}/notes`, { body: ('Observação do Bit:\n' + fresh).slice(0, 4000) }); }
      catch (e) { if (e.status !== 403 && e.status !== 404 && e.status !== 400) throw e; }
      w.obsSent = obs;
    }
  }

  // Agenda do Outlook/Google (ICS lido pelo Bit) -> reuniões no Pessoal. Opcional.
  async function pushAgenda() {
    if (D().settings.whAgenda !== true || !(D().calendars || []).length) return;
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const from = d0.getTime() - 86400000, to = d0.getTime() + 22 * 86400000;
    const inWindow = ((D().agenda && D().agenda.events) || [])
      .filter(e => !e.allDay && e.cal !== 'workhub' && e.start >= from && e.start <= to)
      .sort((a, b) => a.start - b.start);
    // Mais de 300: envia os 300 primeiros e encurta a janela até o último (o servidor cancela o que falta DENTRO da janela).
    const cut = inWindow.length > 300 ? inWindow.slice(0, 300) : inWindow;
    const end = inWindow.length > 300 ? cut[cut.length - 1].start : to;
    const events = cut
      .map(e => ({
        uid: String(e.id).slice(0, 512),
        title: String(e.title || '').slice(0, 1000),
        startsAt: new Date(e.start).toISOString(),
        endsAt: e.end > e.start ? new Date(e.end).toISOString() : null,
        location: e.location ? String(e.location).slice(0, 1000) : null,
        url: /^https:\/\//i.test(e.link || '') ? String(e.link).slice(0, 2048) : null,
      }));
    const sig = JSON.stringify(events);
    if (sig === W().agendaSig && Date.now() - (W().agendaAt || 0) < 6 * 3600000) return;
    await api('PUT', '/api/integrations/v1/calendar', { windowStart: new Date(from).toISOString(), windowEnd: new Date(Math.max(end, from + 60000)).toISOString(), events });
    W().agendaSig = sig; W().agendaAt = Date.now();
  }

  // Fila genérica: envia em ordem. Inválido (400/403/404) descarta; erro do servidor (5xx) descarta só depois de 5 tentativas;
  // sem internet, token recusado (401) ou limite (429) nunca descarta: para e tenta na próxima sincronização.
  async function drain(key, post) {
    const q = (W()[key] ||= []);
    while (q.length) {
      const c = q[0];
      try { await post(c); }
      catch (e) {
        c.tries = (c.tries || 0) + 1;
        if (![400, 403, 404].includes(e.status) && !(e.status >= 500 && c.tries >= 5)) { saveData(); throw e; }
      }
      q.shift(); saveData();
    }
  }

  // Notificações do WorkHub viram notificação do Windows. Na 1ª vez só marca a base (não despeja o histórico).
  let notifying = false;
  async function pullNotifications() {
    if (notifying || D().settings.whNotify === false || !getToken() || !W().user) return;
    notifying = true;
    try {
      if (!W().notifSince) { W().notifSince = new Date().toISOString(); saveData(); return; }
      const r = await api('GET', '/api/integrations/v1/notifications?since=' + encodeURIComponent(W().notifSince));
      const seen = new Set(W().notifSeen || []);
      const fresh = (r.notifications || []).filter(n => n && n.id && !seen.has(n.id)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      if (!fresh.length) return;
      W().notifSeen = [...seen, ...fresh.map(n => n.id)].slice(-300);
      W().notifSince = fresh[fresh.length - 1].createdAt || W().notifSince;
      saveData();
      if (!Notification || !Notification.isSupported()) return;
      const open = () => { if (openExternal) openExternal(baseUrl() + '/app/notificacoes'); };
      const show = (title, body) => { const n = new Notification({ title, body, silent: false }); n.on('click', open); n.show(); };
      fresh.slice(-3).forEach(n => show('WorkHub · ' + String(n.title || 'Novidade').slice(0, 120), String(n.body || '').slice(0, 200)));
      if (fresh.length > 3) show('WorkHub', `Mais ${fresh.length - 3} notificações. Clique para ver todas.`);
    } finally { notifying = false; }
  }

  async function sideSync() {
    // Cada fila isolada: uma travada não segura a outra. 401 interrompe tudo (conexão é limpa em sync()).
    let first = null;
    const step = async (fn) => { try { await fn(); } catch (e) { if (e.status === 401) throw e; first = first || e; } };
    await step(() => drain('timeQueue', (c) => api('POST', `/api/integrations/v1/tasks/${encodeURIComponent(c.taskId)}/time`, { startedAt: c.startedAt, endedAt: c.endedAt, notes: c.notes || undefined })));
    await step(() => drain('autoQueue', sendQueued));
    await step(() => drain('captureQueue', (c) => api('POST', '/api/integrations/v1/capture', { title: c.title, description: c.description ? String(c.description).slice(0, 10000) : null, clientId: c.clientId })));
    await step(() => pullNotifications());
    if (first && !first.status) throw first; // sem internet: não adianta seguir
    await pushObservations();
    const [t, m] = await Promise.all([api('GET', '/api/integrations/v1/me/tasks'), api('GET', '/api/integrations/v1/meetings?days=7')]);
    W().mine = (t.tasks || []).slice(0, 200);
    W().meetings = (m.meetings || []).filter(x => !x.fromCalendar).slice(0, 100);
    W().mineAt = Date.now();
    send('wh:mine', pub());
    if (onMeetings) onMeetings();
    await pushAgenda();
    if (first) throw first; // mostra o erro da fila (limite, servidor) depois de sincronizar o resto
  }

  async function sync() {
    if (syncing) return syncing;
    syncing = (async () => {
      if (!getToken() || !W().user) return status();
      try { await sideSync(); W().sideErr = ''; }
      catch (e) {
        if (e.status === 401) { W().syncErr = friendly(e); W().user = null; saveData(); send('wh:status', status()); return status(); }
        W().sideErr = friendly(e);
      }
      const list = linked();
      if (!list.length) { W().lastSync = Date.now(); W().syncErr = ''; saveData(); return status(); }
      let changed = false;
      try {
        for (let i = 0; i < list.length; i += 200) {
          const chunk = list.slice(i, i + 200);
          const r = await api('POST', '/api/integrations/v1/tasks/states', { ids: chunk.map(d => d.workhub.taskId) });
          const byId = new Map((r.tasks || []).map(t => [t.id, t]));
          for (const d of chunk) {
            const w = d.workhub, t = byId.get(w.taskId);
            if (!t) { w.gone = true; changed = true; continue; } // apagada no WorkHub ou sem acesso
            const remoteChanged = t.status !== w.status;
            const localChanged = d.status !== w.localStatus;
            if (localChanged && !remoteChanged && status().pushDone) {
              const target = wantRemote(d);
              const isDone = t.status === 'done';
              if ((target === 'done') !== isDone) {
                try { const p = await api('PATCH', `/api/integrations/v1/tasks/${encodeURIComponent(w.taskId)}`, { status: target }); t.status = p.status; }
                catch (e) { if (e.status !== 403) throw e; w.pushErr = friendly(e); }
              }
            } else if (remoteChanged && status().pullDone) {
              if (t.status === 'done' && d.status !== 'feito') { d.status = 'feito'; d.feitaEm = Date.now(); changed = true; }
              else if (t.status !== 'done' && w.status === 'done' && d.status === 'feito') { d.status = 'aberta'; delete d.feitaEm; changed = true; }
            }
            if (t.url) w.url = t.url;
            if (w.status !== t.status || w.localStatus !== d.status) changed = true;
            w.status = t.status; w.localStatus = d.status; w.syncedAt = Date.now();
          }
        }
        W().syncErr = '';
      } catch (e) {
        W().syncErr = friendly(e);
        if (e.status === 401) W().user = null;
      }
      W().lastSync = Date.now();
      saveData();
      if (changed) send('wh:demands', D().demands);
      send('wh:status', status());
      return status();
    })();
    try { return await syncing; } finally { syncing = null; }
  }
  function scheduleSync(ms = 2500) { clearTimeout(syncTimer); syncTimer = setTimeout(() => { sync().catch(() => {}); }, ms); }
  const loop = setInterval(() => { sync().catch(() => {}); }, SYNC_EVERY);
  const notifyLoop = setInterval(() => { pullNotifications().catch(() => {}); }, 2 * 60 * 1000);
  setTimeout(() => { sync().catch(() => {}); }, 20000);

  // ---------- IPC ----------
  ipcMain.handle('wh:status', () => status());

  ipcMain.handle('wh:connect', async (_e, { url, token } = {}) => {
    const r = cleanConnect(url, token);
    if (r.error) return { error: r.error };
    const u = r.url, t = r.token;
    const useToken = t || getToken();
    if (!useToken) return { error: 'Cole o token gerado no WorkHub.' };
    try {
      const c = MOCK ? MOCK_CTX : await api('GET', '/api/integrations/v1/context', null, { token: useToken, url: u });
      W().url = u; if (t) setToken(t);
      W().ctx = c; W().ctxAt = Date.now(); W().user = c.user || null; W().syncErr = '';
      saveData();
      scheduleSync(500);
      return { status: status(), context: c };
    } catch (e) { return { error: friendly(e) }; }
  });

  ipcMain.handle('wh:disconnect', () => {
    setToken(''); W().user = null; W().ctx = null; W().ctxAt = 0; W().syncErr = '';
    saveData();
    return status();
  });

  ipcMain.handle('wh:context', async (_e, { force } = {}) => {
    try { return { context: await loadContext(!!force) }; }
    catch (e) { if (e.status === 401) { W().user = null; saveData(); } return { error: friendly(e), status: status() }; }
  });

  ipcMain.handle('wh:prefs', (_e, p = {}) => {
    const s = D().settings;
    if (typeof p.pullDone === 'boolean') s.whPullDone = p.pullDone;
    if (typeof p.pushDone === 'boolean') s.whPushDone = p.pushDone;
    if (typeof p.sendAgenda === 'boolean') { s.whAgenda = p.sendAgenda; W().agendaSig = ''; if (p.sendAgenda) scheduleSync(800); }
    if (typeof p.captureNotes === 'boolean') s.whCapture = p.captureNotes;
    if (typeof p.sendNotes === 'boolean') s.whNotes = p.sendNotes;
    if (typeof p.sendTime === 'boolean') s.whTime = p.sendTime;
    if (typeof p.autoSend === 'boolean') s.whAuto = p.autoSend;
    if (p.autoDest === null) W().autoDest = null;
    else if (p.autoDest && typeof p.autoDest === 'object') {
      const ids = ['workspaceId', 'projectId', 'subprojectId'].map(k => String(p.autoDest[k] || ''));
      if (ids.every(x => !x || /^[A-Za-z0-9-]{1,64}$/.test(x)) && ids[0] && ids[1]) W().autoDest = { workspaceId: ids[0], projectId: ids[1], subprojectId: ids[2] || null, isPrivate: !!p.autoDest.isPrivate };
    }
    if (typeof p.notify === 'boolean') { s.whNotify = p.notify; if (p.notify) W().notifSince = ''; }
    saveData();
    return status();
  });

  // Envia uma demanda como task. A pessoa revisa tudo no formulário antes (aprovação humana).
  ipcMain.handle('wh:send', async (_e, { demandId, task, remember } = {}) => {
    const d = D().demands.find(x => x.id === demandId);
    if (!d) return { error: 'Demanda não encontrada.' };
    if (!task || !task.workspaceId || !task.projectId || !String(task.title || '').trim()) return { error: 'Escolha o projeto e preencha o título.' };
    const body = {
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      subprojectId: task.subprojectId || null,
      title: String(task.title).trim().slice(0, 300),
      description: String(task.description || '').slice(0, 20000),
      status: task.status === 'in_progress' ? 'in_progress' : 'todo',
      priority: ['low', 'medium', 'high', 'urgent'].includes(task.priority) ? task.priority : (PRIO_MAP[d.prioridade] || 'medium'),
      assigneeId: task.assigneeId || null,
      dueAt: task.dueAt || null,
      dueHasTime: !!task.dueHasTime,
      isPrivate: !!task.isPrivate,
      customValues: task.customValues || {},
      externalId: `bit:${d.id}`,
    };
    try {
      const r = await api('POST', '/api/integrations/v1/tasks', body);
      linkDemand(d, body, r);
      if (remember !== false) {
        W().last = { workspaceId: body.workspaceId, projectId: body.projectId, subprojectId: body.subprojectId, assigneeId: body.assigneeId, isPrivate: body.isPrivate };
      }
      saveData();
      return { demands: D().demands, task: r, existed: r.created === false };
    } catch (e) { return { error: friendly(e) }; }
  });

  // Guarda o vínculo demanda -> task (envio manual ou automático).
  function linkDemand(d, body, r) {
    const c = W().ctx || {};
    const ws = (c.workspaces || []).find(w => w.id === body.workspaceId) || {};
    const pr = (ws.projects || []).find(p => p.id === body.projectId) || {};
    d.workhub = {
      taskId: r.id, url: r.url, status: r.status, localStatus: d.status,
      workspaceId: body.workspaceId, workspaceName: ws.name || '', projectId: body.projectId, projectName: pr.name || '',
      isPrivate: !!r.isPrivate, sentAt: Date.now(), obsSent: String(d.obs || '').trim(),
    };
    delete d.whErr;
    // se a demanda já estava feita, a sincronização conclui a task também
    if (d.status === 'feito') { d.workhub.localStatus = 'aberta'; scheduleSync(800); }
  }

  // ---------- envio automático (demanda aprovada ou criada à mão) ----------
  // Destino: o escolhido em Config > WorkHub; senão o último usado no "Enviar ao WorkHub";
  // senão o 1º projeto do Pessoal onde a pessoa pode criar tasks.
  function autoDest(ctx) {
    const wss = (ctx && ctx.workspaces) || [];
    const ok = (dst) => {
      if (!dst) return null;
      const ws = wss.find(w => w.id === dst.workspaceId), p = ws && (ws.projects || []).find(x => x.id === dst.projectId);
      if (!p || !p.canCreateTasks) return null;
      const sub = dst.subprojectId && (p.subprojects || []).find(x => x.id === dst.subprojectId);
      return { ws, p, subprojectId: sub ? sub.id : null, isPrivate: !!dst.isPrivate };
    };
    const personal = wss.find(w => w.isPersonal), first = personal && (personal.projects || []).find(p => p.canCreateTasks);
    return ok(W().autoDest) || ok(W().last) || (first ? { ws: personal, p: first, subprojectId: null, isPrivate: false } : null);
  }
  function dueFromPrazo(prazo) {
    const t = String(prazo || '').trim();
    let y, m, d;
    const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/), br = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
    else if (br) {
      const now = new Date(); [d, m] = [+br[1], +br[2]];
      y = br[3] ? (br[3].length === 2 ? 2000 + +br[3] : +br[3]) : now.getFullYear();
      if (!br[3] && new Date(y, m - 1, d) < new Date(now.getFullYear(), now.getMonth(), now.getDate())) y++;
    } else return null;
    const local = new Date(y, m - 1, d, 23, 59, 59);
    if (isNaN(local) || local.getMonth() !== m - 1) return null;
    const p2 = (n) => String(n).padStart(2, '0'), off = -local.getTimezoneOffset(), a = Math.abs(off);
    return `${y}-${p2(m)}-${p2(d)}T23:59:59${off >= 0 ? '+' : '-'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
  }
  function autoSend(d) {
    if (!d || d.aprovar || (d.workhub && d.workhub.taskId) || D().settings.whAuto === false || !getToken() || !W().user) return false;
    if (d.responsavel && isMine && !isMine(d.responsavel)) return false; // de outra pessoa: fica só aqui
    const q = (W().autoQueue ||= []);
    if (!q.some(x => x.id === d.id)) q.push({ id: d.id });
    saveData(); scheduleSync(800);
    return true;
  }
  async function sendQueued(c) {
    const d = D().demands.find(x => x.id === c.id);
    if (!d || d.aprovar || (d.workhub && d.workhub.taskId)) return; // apagada, voltou a pendente ou já enviada
    const ctx = await loadContext();
    const dst = autoDest(ctx);
    if (!dst) { d.whErr = 'Escolha em Config > WorkHub para qual projeto vão as demandas novas.'; send('wh:demands', D().demands); return; }
    const me = W().user && W().user.id;
    const desc = [d.descricao, d.proximo_passo ? `Próximo passo: ${d.proximo_passo}` : '', d.origem ? `Pedido original:\n${d.origem}` : '', d.obs ? `Observações:\n${d.obs}` : ''].filter(Boolean).join('\n\n');
    const body = {
      workspaceId: dst.ws.id, projectId: dst.p.id, subprojectId: dst.subprojectId,
      title: String(d.titulo || 'Demanda do Bit').trim().slice(0, 300), description: desc.slice(0, 20000),
      status: 'todo', priority: PRIO_MAP[d.prioridade] || 'medium',
      assigneeId: me && (dst.p.members || []).some(x => x.id === me) ? me : null,
      dueAt: dueFromPrazo(d.prazo), dueHasTime: false, isPrivate: dst.isPrivate, customValues: {},
      externalId: `bit:${d.id}`,
    };
    try {
      const r = await api('POST', '/api/integrations/v1/tasks', body);
      linkDemand(d, body, r);
      send('wh:demands', D().demands);
    } catch (e) {
      // sem permissão ou campo obrigatório no projeto: fica o botão "Enviar ao WorkHub" com o aviso
      if (e.status === 400 || e.status === 403 || e.status === 404) { d.whErr = `Não criei a task automaticamente: ${friendly(e)} Use "Enviar ao WorkHub".`; send('wh:demands', D().demands); }
      throw e;
    }
  }

  ipcMain.handle('wh:unlink', (_e, demandId) => {
    const d = D().demands.find(x => x.id === demandId);
    if (d) { delete d.workhub; saveData(); }
    return D().demands;
  });

  ipcMain.handle('wh:sync', async () => ({ status: await sync(), demands: D().demands }));

  ipcMain.handle('wh:mine', () => pub());
  ipcMain.handle('wh:capture', (_e, { title, description } = {}) => capture(title, description));

  // Bloco de foco concluído -> apontamento de horas na task (fila; idempotente pelo início no servidor).
  ipcMain.handle('wh:logTime', (_e, { taskId, startedAt, endedAt, notes } = {}) => {
    const s0 = Date.parse(startedAt), e0 = Date.parse(endedAt);
    if (D().settings.whTime !== true || !getToken() || !W().user) return { queued: false };
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(taskId || '')) || !isFinite(s0) || !isFinite(e0) || e0 - s0 < 60000 || e0 - s0 > 12 * 3600000) return { queued: false };
    (W().timeQueue ||= []).push({ taskId: String(taskId), startedAt: new Date(s0).toISOString(), endedAt: new Date(e0).toISOString(), notes: String(notes || '').slice(0, 500) });
    W().timeQueue = W().timeQueue.slice(-200);
    saveData(); scheduleSync(800);
    return { queued: true };
  });

  // Nota da reunião (agenda do Bit) -> fim das anotações da ata no WorkHub. Direto, com resposta na hora.
  ipcMain.handle('wh:meetingNote', async (_e, { meetingId, text } = {}) => {
    const id = String(meetingId || '').replace(/^wh:/, ''), t = String(text || '').trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return { error: 'Reunião inválida.' };
    if (!t) return { error: 'Escreva a nota.' };
    if (t.length > 4000) return { error: 'Nota grande demais (até 4000 caracteres).' };
    try { await api('POST', `/api/integrations/v1/meetings/${encodeURIComponent(id)}/notes`, { text: t }); return { ok: true }; }
    catch (e) { if (e.status === 401) { W().user = null; saveData(); } return { error: e.status === 403 ? 'Sem permissão para escrever na ata dessa reunião.' : friendly(e) }; }
  });

  ipcMain.handle('wh:last', () => W().last || null);
  ipcMain.handle('wh:favs', (_e, favs) => {
    if (Array.isArray(favs)) { W().favs = favs.slice(0, 12); saveData(); }
    return W().favs || [];
  });

  // "anota:" -> fila -> Caixa de entrada do WorkHub (idempotente por clientId; funciona offline).
  function capture(title, description) {
    const t = String(title || '').trim();
    if (!t || D().settings.whCapture !== true || !getToken() || !W().user) return { queued: false };
    const first = t.split('\n')[0].slice(0, 300), rest = t.length > first.length ? t : '';
    (W().captureQueue ||= []).push({ clientId: require('crypto').randomUUID(), title: first, description: String(description || rest || '').slice(0, 10000) || null, at: Date.now() });
    W().captureQueue = W().captureQueue.slice(-200);
    saveData(); scheduleSync(800);
    return { queued: true };
  }

  return {
    capture,
    autoSend,
    // reuniões do WorkHub no formato da agenda do Bit (extras.js mescla com o ICS)
    agendaEvents() {
      if (!getToken() || !W().user) return [];
      return (W().meetings || []).map(m => {
        const s = Date.parse(m.startsAt), e = m.endsAt ? Date.parse(m.endsAt) : s + 30 * 60000;
        const link = /^https:\/\//i.test(m.meetingUrl || '') ? m.meetingUrl : '';
        return { id: 'wh:' + m.id, cal: 'workhub', title: String(m.title || ''), start: s, end: e, allDay: false, location: m.location || (m.projectName ? 'WorkHub · ' + m.projectName : 'WorkHub'), link, whUrl: m.url || '', org: '', desc: '' };
      }).filter(e => isFinite(e.start));
    },
    // main.js avisa quando o status de uma demanda muda na Ilha
    onDemandChanged(d, patch) {
      if (patch && 'status' in patch && d && d.workhub && d.workhub.taskId && !d.workhub.gone) scheduleSync(1500);
    },
    cleanup() { clearInterval(loop); clearInterval(notifyLoop); clearTimeout(syncTimer); },
    status,
  };
}

module.exports = { register, normalizeUrl, cleanConnect, PRIO_MAP, DEFAULT_URL };
