(() => {
  'use strict';
  const DATABASE = 'AgendaDiaryVoiceLocal';
  let remoteCleanupAttempted = false;
  function deleteLocalVoiceDatabase() {
    if (!('indexedDB' in window)) return;
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => console.info('AGENDA: almacenamiento local de Diario de voz eliminado.');
    request.onerror = () => console.warn('AGENDA: no se pudo eliminar el almacenamiento local de Diario de voz.', request.error);
    request.onblocked = () => console.warn('AGENDA: cierra otras pestañas de Agenda para completar la eliminación de grabaciones.');
  }
  async function deleteRemoteVoiceSnapshot() {
    const auth = window.AgendaAuth;
    if (remoteCleanupAttempted || !auth?.account || !navigator.onLine) return;
    remoteCleanupAttempted = true;
    try {
      const query = new URLSearchParams({select:'version,deleted_at',module:'eq.voice_diary',record_id:'eq.snapshot-v1',limit:'1'});
      const rows = await auth.api('/rest/v1/agenda_sync_records?' + query);
      const remote = rows?.[0];
      if (!remote || remote.deleted_at) return;
      const body = JSON.stringify({p_module:'voice_diary',p_record_id:'snapshot-v1',p_payload:null,p_expected_version:Number(remote.version),p_deleted:true,p_device_id:localStorage.getItem('agenda-device-id')||'browser'});
      const result = await auth.api('/rest/v1/rpc/agenda_apply_sync_record',{method:'POST',body});
      const outcome = Array.isArray(result) ? result[0] : result;
      if (!outcome?.applied) throw new Error('El registro remoto cambió; no se confirmó su eliminación.');
      console.info('AGENDA: registro remoto de Diario de voz eliminado.');
    } catch(error) {
      remoteCleanupAttempted = false;
      console.warn('AGENDA: no se pudo completar la eliminación remota de Diario de voz.',error);
    }
  }
  deleteLocalVoiceDatabase();
  document.addEventListener('DOMContentLoaded',deleteRemoteVoiceSnapshot);
  window.addEventListener('agenda-auth-state',deleteRemoteVoiceSnapshot);
  window.addEventListener('online',deleteRemoteVoiceSnapshot);
})();
