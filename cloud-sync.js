(() => {
  'use strict';

  const MODULES = [
    { key: 'finance', label: 'Finanzas', export: () => window.AgendaFinance.backupExport(), restore: value => window.AgendaFinance.backupRestore(value, 'merge'), empty: value => !value.length },
    { key: 'contacts', label: 'Contactos', export: () => window.AgendaContacts.backupExport(), restore: value => window.AgendaContacts.backupRestore(value, 'merge'), empty: value => !value.contacts?.length && !value.files?.length },
    { key: 'health', label: 'Expediente médico', export: () => window.AgendaHealth.backupExport(), restore: value => window.AgendaHealth.backupRestore(value, 'merge'), empty: value => !value.records?.length && !value.tombstones?.length },
    { key: 'vault', label: 'Bóveda cifrada', export: () => window.AgendaVault.backupExport(), restore: value => window.AgendaVault.backupRestore(value, 'merge'), empty: value => !value.records?.length && !value.meta },
    { key: 'settings', label: 'Configuración', export: async () => window.AgendaI18n?.preferences?.() || { theme: 'light', language: 'es' }, restore: async value => window.AgendaI18n?.setPreferences?.(value), empty: value => value?.theme === 'light' && value?.language === 'es' }
  ];
  const encoder = new TextEncoder();
  const MAX_PAYLOAD_BYTES = 7 * 1024 * 1024;
  let running = false;
  let stagedBlobs = new Map();

  function bytesToBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return btoa(binary);
  }
  function base64ToBytes(value) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
  async function encode(value) {
    if (value instanceof Blob) {
      const hash = await hashBlob(value);
      stagedBlobs.set(hash, value);
      return { __agendaType: 'CloudBlob', sha256: hash, type: value.type || 'application/octet-stream', size: value.size };
    }
    if (value instanceof ArrayBuffer) return { __agendaType: 'Uint8Array', data: bytesToBase64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) return { __agendaType: 'Uint8Array', data: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    if (Array.isArray(value)) return Promise.all(value.map(encode));
    if (value && typeof value === 'object') {
      const result = {};
      for (const [key, child] of Object.entries(value)) result[key] = await encode(child);
      return result;
    }
    return value;
  }
  async function decode(value) {
    if (Array.isArray(value)) return Promise.all(value.map(decode));
    if (!value || typeof value !== 'object') return value;
    if (value.__agendaType === 'Blob') return new Blob([base64ToBytes(value.data)], { type: value.type || '' });
    if (value.__agendaType === 'CloudBlob') {
      const response = await window.AgendaAuth.workerFetch(`/v1/files/${value.sha256}`);
      const blob = await response.blob();
      if (blob.size !== Number(value.size) || await hashBlob(blob) !== value.sha256) throw new Error('Un archivo privado no pasó la verificación SHA-256.');
      return new Blob([blob], { type: value.type || blob.type || '' });
    }
    if (value.__agendaType === 'Uint8Array') return base64ToBytes(value.data);
    const result = {};
    for (const [key, child] of Object.entries(value)) result[key] = await decode(child);
    return result;
  }
  async function digest(value) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(value)));
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function hashBlob(blob) {
    const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function uploadStagedBlobs() {
    for (const [hash, blob] of stagedBlobs) {
      const stored = await window.AgendaAuth.workerHead(`/v1/files/${hash}`);
      if (stored?.headers.get('x-content-sha256') === hash && Number(stored.headers.get('content-length')) === blob.size) continue;
      await window.AgendaAuth.workerFetch(`/v1/files/${hash}`, { method: 'PUT', headers: { 'content-type': blob.type || 'application/octet-stream', 'x-content-sha256': hash }, body: blob });
    }
  }
  async function readCloud(module) {
    const query = new URLSearchParams({ select: 'version,payload,deleted_at', module: `eq.${module}`, record_id: 'eq.snapshot-v1', limit: '1' });
    const rows = await window.AgendaAuth.api(`/rest/v1/agenda_sync_records?${query}`);
    return rows[0] || null;
  }
  const moduleBaselineKey=(userId,module)=>`agenda-sync-module-baseline-v1:${userId}:${module}`;
  const saveModuleBaseline=(userId,module,hash)=>localStorage.setItem(moduleBaselineKey(userId,module),hash);
  async function writeCloud(module, wireData, version) {
    await uploadStagedBlobs();
    const hash = await digest(wireData);
    const payload = { format: 'agenda-module-v1', sha256: hash, data: wireData };
    const body = JSON.stringify({ p_module: module, p_record_id: 'snapshot-v1', p_payload: payload, p_expected_version: version, p_deleted: false, p_device_id: `${localStorage.getItem('agenda-device-id') || 'browser'}::${/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'TELEFONO' : 'PC'}::${/Windows NT/i.test(navigator.userAgent) ? 'Windows' : /Android/i.test(navigator.userAgent) ? 'Android' : /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'iOS' : /Mac OS/i.test(navigator.userAgent) ? 'macOS' : /Linux/i.test(navigator.userAgent) ? 'Linux' : 'Otro'}::${(/;\s*([^;()]+?)\s+Build\//i.exec(navigator.userAgent)?.[1] || (/iPhone/.test(navigator.userAgent) ? 'APPLE IPHONE' : /iPad/.test(navigator.userAgent) ? 'APPLE IPAD' : /Windows NT/.test(navigator.userAgent) ? 'COMPUTADORA WINDOWS' : /Macintosh/.test(navigator.userAgent) ? 'APPLE MAC' : 'DISPOSITIVO ANDROID')).trim().toUpperCase()}::${navigator.userAgentData?.model || ''}` });
    if (encoder.encode(body).byteLength > MAX_PAYLOAD_BYTES) throw new Error('El contenido supera 7 MB; no se transfirió. Tus datos locales siguen intactos.');
    const result = await window.AgendaAuth.api('/rest/v1/rpc/agenda_apply_sync_record', { method: 'POST', body });
    const outcome = Array.isArray(result) ? result[0] : result;
    if (!outcome?.applied) throw new Error('La versión remota cambió durante la sincronización; no se sobrescribió.');
    return outcome.current_version;
  }
  async function syncModule(module, progress) {
    stagedBlobs = new Map();
    const localValue = await module.export();
    const localWire = await encode(localValue);
    const localHash = await digest(localWire);
    const localEmpty = module.empty(localValue);
    let remote = await readCloud(module.key);
    if (!remote) {
      const version = await writeCloud(module.key, localWire, 0);
      saveModuleBaseline(window.AgendaAuth.account.userId,module.key,localHash);
      return { synced: 1, skipped: 0, note: `${module.label}: enviado (v${version})` };
    }
    if (remote.deleted_at || remote.payload?.format !== 'agenda-module-v1') throw new Error('El formato remoto no es compatible; los datos locales se conservaron.');
    const remoteHash=remote.payload.sha256,userId=window.AgendaAuth.account.userId,baseline=localStorage.getItem(moduleBaselineKey(userId,module.key));
    if (remoteHash === localHash) { saveModuleBaseline(userId,module.key,localHash); return { synced: 0, skipped: 1, note: `${module.label}: actualizado` }; }
    const remoteValue = await decode(remote.payload.data);
    const remoteEmpty = module.empty(remoteValue);
    if (localEmpty && !remoteEmpty) {
      if (module.key === 'settings') await module.restore(remoteValue);
      else await module.restore(remoteValue);
      saveModuleBaseline(userId,module.key,remoteHash);
      progress(`${module.label}: recuperado`);
      return { synced: 1, skipped: 0, note: `${module.label}: recuperado` };
    }
    if (remoteEmpty && !localEmpty) {
      const version = await writeCloud(module.key, localWire, Number(remote.version));
      saveModuleBaseline(userId,module.key,localHash);
      return { synced: 1, skipped: 0, note: `${module.label}: enviado (v${version})` };
    }
    if (module.key === 'finance' && baseline && localHash === baseline && remoteHash !== baseline) {
      await module.restore(remoteValue,'merge');
      const pulled = await module.export(), pulledWire = await encode(pulled), pulledHash = await digest(pulledWire);
      if (pulledHash !== remoteHash) await writeCloud(module.key,pulledWire,Number(remote.version));
      saveModuleBaseline(userId,module.key,pulledHash);
      progress(`${module.label}: cambios remotos aplicados`);
      return { synced: 1, skipped: 0, note: `${module.label}: cambios remotos aplicados` };
    }
    if (module.key === 'finance' && baseline && remoteHash === baseline && localHash !== baseline) {
      const version = await writeCloud(module.key,localWire,Number(remote.version));
      saveModuleBaseline(userId,module.key,localHash);
      return { synced: 1, skipped: 0, note: `${module.label}: cambios locales enviados (v${version})` };
    }
    const mergeMessage = module.key === 'finance' ? 'Hay cambios locales y remotos en Finanzas. Aceptar combina los registros: la copia de la nube prevalece cuando un identificador ya existe y se agregan los registros que solo están en este dispositivo. Cancelar permite mantener la nube sin modificar Finanzas.' : `Hay cambios locales y remotos en ${module.label}. Aceptar combina ambos. Cancelar permite mantener la nube sin modificar este módulo.`;
    const merge = confirm(mergeMessage);
    if (merge) {
      if (module.key === 'settings') {
        const useRemote = confirm('Configuración: Aceptar aplica tema/idioma remoto; Cancelar conserva la configuración local y la envía.');
        if (useRemote) await module.restore(remoteValue);
      } else {
        await module.restore(remoteValue);
      }
      const merged = await module.export();
      const mergedWire = await encode(merged);
      const version = await writeCloud(module.key, mergedWire, Number(remote.version));
      saveModuleBaseline(userId,module.key,await digest(mergedWire));
      progress(`${module.label}: combinado`);
      return { synced: 1, skipped: 0, note: `${module.label}: combinado (v${version})` };
    }
    return { synced: 0, skipped: 1, note: `${module.label}: conflicto conservado sin sobrescribir` };
  }
  async function reconcile(onProgress = () => {}) {
    if (!window.AgendaAuth?.account) throw new Error('Inicia sesión para sincronizar.');
    if (running) throw new Error('Ya hay una sincronización en curso.');
    running = true;
    const result = { synced: 0, skipped: 0, errors: [], modules: [] };
    try {
      for (const module of MODULES) {
        onProgress(`${module.label}: comprobando…`);
        try {
          const item = await syncModule(module, onProgress);
          result.synced += item.synced; result.skipped += item.skipped; result.modules.push(item.note);
        } catch (error) {
          result.errors.push(`${module.label}: ${error.message || error}`);
          onProgress(`${module.label}: error`);
        }
      }
      return result;
    } finally { running = false; }
  }
  async function reconcileFinance(onProgress = () => {}) {
    if (!window.AgendaAuth?.account) throw new Error('Inicia sesión para sincronizar.');
    if (running) throw new Error('Ya hay una sincronización en curso.');
    running = true;
    try {
      const module = MODULES.find(item => item.key === 'finance');
      onProgress(`${module.label}: comprobando…`);
      const result = await syncModule(module, onProgress);
      onProgress(`${module.label}: ${result.note}`);
      return { synced: result.synced, skipped: result.skipped, note: result.note };
    } finally { running = false; }
  }
  window.AgendaModulesSync = { reconcile, reconcileFinance };
})();
