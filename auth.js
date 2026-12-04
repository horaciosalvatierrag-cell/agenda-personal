(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const WORKER_URL = 'https://agenda-r2-gateway.horaciosalvatierrag.workers.dev';
  const SUPABASE_API = `${WORKER_URL}/v1/supabase`;
  const SESSION_KEY = 'agenda-supabase-session-v1';
  let session = null, ready = false;

  function say(message) { $('#authStatus').textContent = message; }
  function visible(selector, value) { $(selector)?.classList.toggle('hidden', !value); }
  function render() {
    const signedIn = Boolean(session?.access_token);
    visible('#authEmailWrap', ready && !signedIn);
    visible('#authPasswordWrap', ready && !signedIn);
    visible('#authRegisterBtn', ready && !signedIn);
    visible('#authLoginBtn', ready && !signedIn);
    visible('#authSyncBtn', ready && signedIn);
    visible('#authLogoutBtn', ready && signedIn);
    if (signedIn) {
      say(`Conectada a Supabase · ${session.user?.email || 'cuenta activa'}`);
      $('#storageMessage').textContent = 'Tus datos siguen guardándose en este dispositivo. La sincronización solo inicia cuando pulsas “Sincronizar ahora”.';
    }
    window.dispatchEvent(new CustomEvent('agenda-auth-state', { detail: { account: signedIn ? { userId: session.user.id, email: session.user.email } : null } }));
  }
  function saveSession(value) {
    session = value?.access_token && value?.user?.id ? value : null;
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
    render();
  }
  async function request(path, options = {}, { authenticated = false, retry = true } = {}) {
    if (authenticated) await accessToken();
    const headers = { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(authenticated ? { authorization: `Bearer ${session.access_token}` } : {}), ...options.headers };
    const response = await fetch(`${SUPABASE_API}${path}`, { ...options, headers, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && authenticated && retry && session?.refresh_token) {
      await refreshSession();
      return request(path, options, { authenticated, retry: false });
    }
    if (!response.ok) throw new Error(data.msg || data.message || data.error_description || data.error || data.hint || `Supabase respondió ${response.status}.`);
    return data;
  }
  async function refreshSession() {
    if (!session?.refresh_token) throw new Error('La sesión expiró. Inicia sesión de nuevo.');
    const refreshed = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }) });
    saveSession(refreshed);
    return session.access_token;
  }
  async function accessToken() {
    if (!session?.access_token) throw new Error('Inicia sesión antes de sincronizar.');
    if (Number(session.expires_at || 0) * 1000 < Date.now() + 30000) await refreshSession();
    return session.access_token;
  }
  async function loadSession() {
    try {
      const stored = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!stored?.access_token || !stored?.user?.id) return;
      session = stored;
      await accessToken();
      const user = await request('/auth/v1/user', {}, { authenticated: true });
      saveSession({ ...session, user });
    } catch (error) {
      saveSession(null);
      say(error.message || 'Inicia sesión para conectar tus dispositivos.');
    }
  }
  function credentials() {
    const email = $('#authEmail').value.trim(), password = $('#authPassword').value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Escribe un correo electrónico válido.');
    if (password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
    return { email, password };
  }
  async function signUp() {
    const result = await request('/auth/v1/signup', { method: 'POST', body: JSON.stringify(credentials()) });
    if (result.access_token) { saveSession(result); say('Cuenta creada y sesión iniciada.'); }
    else say('Cuenta creada. Revisa tu correo para confirmar la dirección y después inicia sesión.');
  }
  async function signIn() {
    const result = await request('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify(credentials()) });
    if (!result.access_token || !result.user?.id) throw new Error('Supabase no devolvió una sesión válida.');
    saveSession(result);
    $('#authPassword').value = '';
    say(`Sesión iniciada · ${session.user.email}`);
  }
  async function workerFetch(path, options = {}) {
    const token = await accessToken();
    const response = await fetch(`${WORKER_URL}${path}`, { ...options, headers: { ...(options.body ? { 'content-type': options.body.type || 'application/octet-stream' } : {}), authorization: `Bearer ${token}`, ...options.headers }, cache: 'no-store' });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `El gateway de fotografías respondió ${response.status}.`);
    }
    return response;
  }
  async function workerHead(path) {
    const token = await accessToken();
    const response = await fetch(`${WORKER_URL}${path}`, { method: 'HEAD', headers: { authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`El gateway de Agenda respondió ${response.status}.`);
    return response;
  }
  async function run(button, message, action) {
    button.disabled = true; say(message);
    try { await action(); }
    catch (error) { const message = error.message || 'No se pudo completar la operación.'; say(message); const status = $('#dbStatus'); if (status) status.textContent = `Sincronización detenida · ${message}`; }
    finally { button.disabled = false; }
  }
  $('#authRegisterBtn').onclick = event => run(event.currentTarget, 'Creando cuenta de Supabase…', signUp);
  $('#authLoginBtn').onclick = event => run(event.currentTarget, 'Iniciando sesión…', signIn);
  $('#authSyncBtn').onclick = event => run(event.currentTarget, 'Sincronización manual…', async () => {
    await window.AgendaSync?.reconcile?.();
    const modules = await window.AgendaModulesSync?.reconcile?.(message => { say(message); const status = $('#dbStatus'); if (status) status.textContent = `Sincronizando · ${message}`; }) || { synced: 0, errors: [] };
    if (window.AgendaPhotoLibrary?.syncCloud) {
      const result = await window.AgendaPhotoLibrary.syncCloud(progress => { const message = `Imágenes · ${progress.uploaded} enviadas · ${progress.downloaded} recuperadas · ${progress.failures} con error…`; say(message); const status = $('#dbStatus'); if (status) status.textContent = message; });
      const summary = `Sincronización terminada · ${modules.synced} módulos actualizados · Imágenes: ${result.uploaded} enviadas y ${result.downloaded} recuperadas · ${modules.errors.length + result.failures} errores.`;
      say(summary); const status = $('#dbStatus'); if (status) status.textContent = summary;
      if (modules.errors.length) console.warn('Módulos con errores de sincronización:', modules.errors);
    } else {
      const summary = `Sincronización terminada · ${modules.synced} módulos actualizados · ${modules.errors.length} errores.`;
      say(summary); const status = $('#dbStatus'); if (status) status.textContent = summary;
      if (modules.errors.length) console.warn('Módulos con errores de sincronización:', modules.errors);
    }
  });
  $('#authLogoutBtn').onclick = event => run(event.currentTarget, 'Cerrando sesión…', async () => {
    if (session?.access_token) await request('/auth/v1/logout', { method: 'POST' }, { authenticated: true });
    saveSession(null); say('Sesión cerrada. Los datos locales permanecen en este dispositivo.');
  });
  window.AgendaAuth = {
    refresh: async () => { await loadSession(); return session; },
    api: (path, options = {}) => request(path, options, { authenticated: true }),
    workerFetch, workerHead,
    get account() { return session?.user?.id ? { userId: session.user.id, email: session.user.email } : null; }
  };
  (async () => {
    try {
      const health = await fetch(`${SUPABASE_API}/auth/v1/health`, { cache: 'no-store' });
      if (!health.ok) throw new Error('No se pudo contactar Supabase.');
      ready = true;
      await loadSession();
      if (!session) say('Supabase disponible. Inicia sesión o crea una cuenta para sincronizar manualmente.');
      render();
    } catch (error) {
      ready = false; say(`${error.message || 'Servicio no disponible'} · los datos locales siguen funcionando.`); render();
    }
  })();
})();
