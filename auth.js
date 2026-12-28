(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const WORKER_URL = 'https://agenda-r2-gateway.horaciosalvatierrag.workers.dev';
  const SUPABASE_API = `${WORKER_URL}/v1/supabase`;
  const SESSION_KEY = 'agenda-supabase-session-v1';
  let session = null, ready = false, recoveryPending = false, refreshPromise = null;

  function say(message) { $('#authStatus').textContent = message; }
  function visible(selector, value) { $(selector)?.classList.toggle('hidden', !value); }
  function render() {
    const signedIn = Boolean(session?.access_token && session?.user?.id && !recoveryPending);
    visible('#authEmailWrap', ready && !signedIn);
    visible('#authPasswordWrap', ready && !signedIn);
    visible('#authRegisterBtn', ready && !signedIn);
    visible('#authGithubBtn', ready && !signedIn && !recoveryPending);
    visible('#authLoginBtn', ready && !signedIn);
    visible('#authRecoverBtn', ready && !signedIn && !recoveryPending);
    visible('#authNewPasswordWrap', ready && recoveryPending);
    visible('#authSaveNewPasswordBtn', ready && recoveryPending);
    visible('#authCancelRecoveryBtn', ready && recoveryPending);
    visible('#authSyncBtn', ready && signedIn);
    visible('#settingsSyncBtn', ready && signedIn);
    visible('#settingsFinanceSyncBtn', ready && signedIn);
    visible('#authLogoutBtn', ready && signedIn);
    if (signedIn) {
      say(`Conectada a Supabase · ${session.user?.email || 'cuenta activa'}`);
      $('#storageMessage').textContent = 'Tus datos siguen guardándose en este dispositivo. La sincronización solo inicia cuando pulsas “Sincronizar ahora”.';
    }
    window.dispatchEvent(new CustomEvent('agenda-auth-state', { detail: { account: signedIn ? { userId: session.user.id, email: session.user.email } : null } }));
  }
  function normalizeSession(value) {
    if (!value?.access_token || !value?.user?.id) return null;
    const expiresAt = Number(value.expires_at) || Math.floor(Date.now() / 1000) + Number(value.expires_in || 3600);
    return { ...value, expires_at: expiresAt };
  }
  function saveSession(value) {
    session = normalizeSession(value);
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
    if (refreshPromise) return refreshPromise;
    if (!session?.refresh_token) throw new Error('La sesión expiró. Inicia sesión de nuevo.');
    refreshPromise = (async () => {
      const refreshed = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }) });
      if (!refreshed?.access_token || !refreshed?.refresh_token) throw new Error('Supabase no pudo renovar la sesión. Inicia sesión de nuevo.');
      saveSession(refreshed);
      return session.access_token;
    })();
    try { return await refreshPromise; }
    finally { refreshPromise = null; }
  }
  async function accessToken() {
    if (!session?.access_token) throw new Error('Inicia sesión antes de sincronizar.');
    if (Number(session.expires_at || 0) * 1000 < Date.now() + 30000) await refreshSession();
    return session.access_token;
  }
  async function loadSession() {
    let stored;
    try { stored = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); }
    catch { localStorage.removeItem(SESSION_KEY); return { expired: true, message: 'La sesión guardada estaba dañada. Inicia sesión una vez para restaurar el acceso automático.' }; }
    if (!stored?.access_token || !stored?.user?.id) return null;
    try {
      session = normalizeSession(stored);
      await accessToken();
      const user = await request('/auth/v1/user', {}, { authenticated: true });
      saveSession({ ...session, user });
      return session;
    } catch (error) {
      saveSession(null);
      return { expired: true, message: error.message || 'La sesión guardada ya no es válida.' };
    }
  }
  async function refreshAccessWhenNeeded() {
    if (!session?.access_token || recoveryPending || !navigator.onLine) return;
    try { await accessToken(); }
    catch (error) { saveSession(null); say(`${error.message || 'La sesión ya no está vigente.'} Inicia sesión para volver a sincronizar.`); }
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
  async function signInWithGitHub() {
    const redirect = `${location.origin}${location.pathname}`;
    const query = new URLSearchParams({ provider: 'github', redirect_to: redirect });
    location.assign(`${SUPABASE_API}/auth/v1/authorize?${query.toString()}`);
  }
  async function signIn() {
    try {
      const result = await request('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify(credentials()) });
      if (!result.access_token || !result.user?.id) throw new Error('Supabase no devolvió una sesión válida.');
      recoveryPending = false;
      saveSession(result);
      $('#authPassword').value = '';
      say(`Sesión iniciada y guardada en este dispositivo · ${session.user.email}`);
    } catch (error) {
      $('#authPassword').value = '';
      if (/invalid login credentials/i.test(error.message || '')) throw new Error('Correo o contraseña incorrectos. Usa “Recuperar acceso por correo” para restablecer la contraseña.');
      throw error;
    }
  }
  async function recoverAccess() {
    const email = $('#authEmail').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Escribe el correo de tu cuenta.');
    const redirect = `${location.origin}${location.pathname}`;
    const query = new URLSearchParams({ redirect_to: redirect });
    await request(`/auth/v1/recover?${query}`, { method: 'POST', body: JSON.stringify({ email }) });
    say('Si la cuenta existe, Supabase enviará un enlace para recuperar el acceso. Revisa tu correo.');
  }
  async function consumeRecoveryLink() {
    if (!location.hash) return false;
    const params = new URLSearchParams(location.hash.slice(1));
    const type = params.get('type');
    const accessTokenValue = params.get('access_token');
    if (params.get('error') || params.get('error_description')) {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      say('El enlace de recuperación venció o no es válido. Solicita uno nuevo.');
      return true;
    }
    if (!location.hash.includes('access_token=')) return false;
    if (!accessTokenValue || !params.get('refresh_token')) return false;
    if (type !== 'recovery') {
      const temporary = { access_token: accessTokenValue, refresh_token: params.get('refresh_token'), expires_in: Number(params.get('expires_in')) || 3600, token_type: params.get('token_type') || 'bearer' };
      temporary.expires_at = Math.floor(Date.now() / 1000) + temporary.expires_in;
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      session = temporary;
      try {
        const user = await request('/auth/v1/user', {}, { authenticated: true });
        recoveryPending = false;
        saveSession({ ...temporary, user });
        say(`Sesión iniciada con GitHub · ${user.email || 'cuenta conectada'}`);
        return true;
      } catch {
        saveSession(null);
        throw new Error('GitHub autorizó el acceso, pero Supabase no pudo validar la sesión. Intenta de nuevo.');
      }
    }
    const temporary = {
      access_token: accessTokenValue,
      refresh_token: params.get('refresh_token'),
      expires_in: Number(params.get('expires_in')) || 3600,
      token_type: params.get('token_type') || 'bearer'
    };
    temporary.expires_at = Math.floor(Date.now() / 1000) + temporary.expires_in;
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    session = temporary;
    try {
      const user = await request('/auth/v1/user', {}, { authenticated: true });
      session = { ...temporary, user };
      recoveryPending = true;
      render();
      say('Enlace verificado. Escribe una contraseña nueva para completar la recuperación.');
      return true;
    } catch {
      session = null;
      throw new Error('El enlace de recuperación venció o no pudo verificarse. Solicita uno nuevo.');
    }
  }
  async function saveRecoveredPassword() {
    const password = $('#authNewPassword').value;
    if (password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
    const user = await request('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password }) }, { authenticated: true });
    recoveryPending = false;
    saveSession({ ...session, user: user?.id ? user : (user?.user || session.user) });
    $('#authNewPassword').value = '';
    say('Acceso recuperado. La sesión quedó guardada en este dispositivo.');
  }
  function cancelRecovery() {
    recoveryPending = false;
    $('#authNewPassword').value = '';
    saveSession(null);
    say('Supabase disponible. Inicia sesión o recupera el acceso por correo.');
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
  $('#authGithubBtn').onclick = event => run(event.currentTarget, 'Conectando con GitHub…', signInWithGitHub);
  $('#authRegisterBtn').onclick = event => run(event.currentTarget, 'Creando cuenta de Supabase…', signUp);
  $('#authLoginBtn').onclick = event => run(event.currentTarget, 'Iniciando sesión…', signIn);
  $('#authRecoverBtn').onclick = event => run(event.currentTarget, 'Solicitando enlace de recuperación…', recoverAccess);
  $('#authSaveNewPasswordBtn').onclick = event => run(event.currentTarget, 'Guardando nueva contraseña…', saveRecoveredPassword);
  $('#authCancelRecoveryBtn').onclick = cancelRecovery;
  async function syncNow() {
    if (typeof window.AgendaSync?.reconcile !== 'function') throw new Error('El calendario todavía está cargando. Espera unos segundos y vuelve a sincronizar.');
    if (typeof window.AgendaModulesSync?.reconcile !== 'function') throw new Error('Los módulos de sincronización todavía están cargando. Vuelve a intentarlo en unos segundos.');
    await window.AgendaSync.reconcile();
    const modules = await window.AgendaModulesSync?.reconcile?.(message => { say(message); const status = $('#dbStatus'); if (status) status.textContent = `Sincronizando · ${message}`; }) || { synced: 0, errors: [] };
    if (window.AgendaPhotoLibrary?.syncCloud) {
      const result = await window.AgendaPhotoLibrary.syncCloud(progress => { const message = `Imágenes · ${progress.uploaded} enviadas · ${progress.downloaded} recuperadas · ${progress.failures} con error…`; say(message); const status = $('#dbStatus'); if (status) status.textContent = message; });
      const totalErrors = modules.errors.length + result.failures;
      const orphanCount = window.AgendaFinance?.listOrphanDebtPayments?.().length || 0;
      const orphanNote = orphanCount ? ` · REVISIÓN PENDIENTE: ${orphanCount} abono(s) sin deuda asociada; revisa Finanzas → Deudas` : '';
      const moduleDetails = modules.modules?.length ? ` · ${modules.modules.join(' · ')}` : '';
      const imageErrorNote = result.failureDetails?.length ? ` · Detalle de imágenes: ${result.failureDetails.slice(0, 3).join(' | ')}` : '';
      const moduleCountLabel = `${modules.synced} módulo${modules.synced===1?'':'s'} actualizado${modules.synced===1?'':'s'}`;
      const summary = totalErrors ? `Sincronización parcial · ${moduleCountLabel} · Imágenes: ${result.uploaded} enviadas y ${result.downloaded} recuperadas · ${totalErrors} errores. ${modules.errors.join(' | ')}${imageErrorNote}${moduleDetails}${orphanNote}` : orphanCount ? `Sincronización requiere revisión · ${moduleCountLabel} · Imágenes: ${result.uploaded} enviadas y ${result.downloaded} recuperadas · sin errores técnicos${moduleDetails}.${orphanNote}` : `Sincronización concluida · ${moduleCountLabel} · Imágenes: ${result.uploaded} enviadas y ${result.downloaded} recuperadas · sin errores${moduleDetails}.`;
      say(totalErrors ? 'Sincronización parcial: revisa los errores' : orphanCount ? 'Sincronización requiere revisión: hay abonos sin deuda' : 'Sincronización concluida'); if (!totalErrors && !orphanCount) window.AgendaDeviceStatus?.markSynced?.(); const status = $('#dbStatus'); if (status) status.textContent = summary;
      if (modules.errors.length) console.error('Módulos con errores de sincronización:', modules.errors);
    } else {
      const orphanCount = window.AgendaFinance?.listOrphanDebtPayments?.().length || 0;
      const orphanNote = orphanCount ? ` · REVISIÓN PENDIENTE: ${orphanCount} abono(s) sin deuda asociada; revisa Finanzas → Deudas` : '';
      const moduleDetails = modules.modules?.length ? ` · ${modules.modules.join(' · ')}` : '';
      const moduleCountLabel = `${modules.synced} módulo${modules.synced===1?'':'s'} actualizado${modules.synced===1?'':'s'}`;
      const summary = modules.errors.length ? `Sincronización parcial · ${moduleCountLabel} · ${modules.errors.length} errores. ${modules.errors.join(' | ')}${moduleDetails}${orphanNote}` : orphanCount ? `Sincronización requiere revisión · ${moduleCountLabel} · sin errores técnicos${moduleDetails}.${orphanNote}` : `Sincronización concluida · ${moduleCountLabel} · sin errores${moduleDetails}.`;
      say(modules.errors.length ? 'Sincronización parcial: revisa los errores' : orphanCount ? 'Sincronización requiere revisión: hay abonos sin deuda' : 'Sincronización concluida'); if (!modules.errors.length && !orphanCount) window.AgendaDeviceStatus?.markSynced?.(); const status = $('#dbStatus'); if (status) status.textContent = summary;
      if (modules.errors.length) console.error('Módulos con errores de sincronización:', modules.errors);
    } }
  ['#authSyncBtn', '#settingsSyncBtn'].forEach(selector => {
    const button = $(selector);
    if (button) button.onclick = event => run(event.currentTarget, 'Sincronización manual…', syncNow);
  });
  const financeSyncButton = $('#settingsFinanceSyncBtn');
  if (financeSyncButton) financeSyncButton.onclick = event => run(event.currentTarget, 'Sincronizando Finanzas…', async () => {
    if (typeof window.AgendaModulesSync?.reconcileFinance !== 'function') throw new Error('El módulo financiero todavía está cargando. Vuelve a intentarlo en unos segundos.');
    const result = await window.AgendaModulesSync.reconcileFinance(message => { say(message); const status = $('#dbStatus'); if (status) status.textContent = `Sincronizando · ${message}`; });
    const orphanCount = window.AgendaFinance?.listOrphanDebtPayments?.().length || 0;
    const orphanNote = orphanCount ? ` Quedaron ${orphanCount} abono(s) sin deuda asociada; revisa Finanzas → Deudas.` : '';
    const summary = `Finanzas sincronizadas · ${result.note || (result.synced ? 'copia local y remota combinadas' : 'ya estaban actualizadas')}.${orphanNote}`;
    say(summary); window.AgendaDeviceStatus?.markSynced?.(); const status = $('#dbStatus'); if (status) status.textContent = summary;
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
      const restored = await loadSession();
      const hasRecoveryLink = await consumeRecoveryLink();
      if (!session && !hasRecoveryLink) say(restored?.expired ? 'La sesión guardada venció. Recupera el acceso por correo o inicia sesión otra vez.' : 'Supabase disponible. Inicia sesión una vez para mantener el acceso automático en este dispositivo.');
      render();
      window.addEventListener('focus', refreshAccessWhenNeeded);
      window.addEventListener('online', refreshAccessWhenNeeded);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAccessWhenNeeded(); });
    } catch (error) {
      ready = false; say(`${error.message || 'Servicio no disponible'} · los datos locales siguen funcionando.`); render();
    }
  })();
})();
