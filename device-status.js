(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const DEVICE_KEY = 'agenda-device-id';
  const getDeviceId = () => {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2); localStorage.setItem(DEVICE_KEY, id); }
    return id;
  };
  const deviceId = getDeviceId();
  const browserInfo = () => {
    const ua = navigator.userAgent || '';
    const browser = /Edg\//.test(ua) ? 'Microsoft Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Google Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador no identificado';
    const os = /Windows NT/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS/iPadOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Sistema no identificado';
    const kind = /Android|iPhone|iPad|iPod/.test(ua) ? 'Teléfono' : /Windows|Macintosh|Linux/.test(ua) ? 'PC' : 'Dispositivo';
    const model = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Equipo Android (modelo no expuesto por el navegador)' : /Windows NT/.test(ua) ? 'PC con Windows' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'PC con Linux' : 'Modelo no identificado';
    return { browser, os, kind, model };
  };
  const line = (label,value) => { const row=document.createElement('div');row.className='device-info-line';const a=document.createElement('span'),b=document.createElement('span');a.textContent=label;b.textContent=value||'No disponible';row.append(a,b);return row; };
  const setDot = mode => { const dot=$('deviceStatusDot');dot.className='device-status-dot'+(mode==='offline'?' offline':mode==='error'?' error':''); };
  async function refresh() {
    const title=$('deviceStatusTitle'),summary=$('deviceStatusSummary'),details=$('deviceStatusDetails');
    if (!title || !summary || !details) return;
    const info=browserInfo(),account=window.AgendaAuth?.account;
    const online=navigator.onLine;
    title.textContent=online?'AGENDA · dispositivo conectado':'AGENDA · sin conexión';
    summary.textContent=account ? 'Sesión iniciada · verificando dispositivos sincronizados' : 'Este dispositivo · inicia sesión para consultar otros dispositivos';
    setDot(online?'online':'offline');
    details.replaceChildren();
    details.append(line('Tipo de dispositivo',info.kind),line('Modelo o familia',info.model),line('Sistema operativo',info.os),line('Navegador',info.browser),line('Pantalla física',screen.width+' × '+screen.height),line('Área visible',window.innerWidth+' × '+window.innerHeight),line('Orientación',screen.orientation?.type||'No disponible'),line('Zona horaria',Intl.DateTimeFormat().resolvedOptions().timeZone),line('Idioma',navigator.language),line('Conexión',navigator.connection?.effectiveType||'No informada por el navegador'),line('Memoria aproximada',navigator.deviceMemory?navigator.deviceMemory+' GB':'No informada'),line('Núcleos disponibles',navigator.hardwareConcurrency||'No informados'),line('Identificador local',deviceId),line('Cuenta',account?.email||'Sin sesión iniciada'));
    const localSeen=localStorage.getItem('agenda-device-last-sync');
    details.append(line('Última sincronización en este dispositivo',localSeen?new Date(localSeen).toLocaleString():'Aún no registrada'));
    if (!account || !online) {
      const note=document.createElement('p');note.className='device-empty';note.textContent=account?'Conéctate a Internet para consultar los dispositivos vinculados a esta cuenta.':'Los demás dispositivos aparecen después de iniciar sesión y sincronizar desde cada uno.';details.append(note);return;
    }
    try {
      const records=await window.AgendaAuth.api('/rest/v1/agenda_sync_records?select=device_id,updated_at,module&order=updated_at.desc&limit=200');
      const byDevice=new Map();
      for(const record of records||[]) {
        if(!record.device_id) continue;
        const parts=String(record.device_id).split('::'), id=parts[0], kind=parts[1]||'No identificado', osName=parts[2]||'No identificado';
        const current=byDevice.get(id)||{id,last:record.updated_at,kind,os:osName,modules:new Set()};
        if(record.updated_at && (!current.last || record.updated_at>current.last)) current.last=record.updated_at;
        if(record.module) current.modules.add(record.module);
        if(parts[1]) current.kind=kind; if(parts[2]) current.os=osName; byDevice.set(id,current);
      }
      const list=document.createElement('div');list.className='device-list';
      const devices=[...byDevice.entries()].sort((a,b)=>(b[1].last||'').localeCompare(a[1].last||''));
      if(!devices.some(([id])=>id===deviceId)) {
        const item=document.createElement('div');item.className='device-item';const strong=document.createElement('strong');strong.textContent='Este dispositivo · pendiente de sincronización';const small=document.createElement('small');small.textContent=info.kind+' · '+info.model+' · '+info.os+' · '+info.browser+' · ID '+deviceId.slice(0,12);item.append(strong,small);list.append(item);
      }
      for(const [id,data] of devices) {
        const item=document.createElement('div');item.className='device-item';
        const strong=document.createElement('strong');strong.textContent=(id===deviceId?'Este dispositivo':'Dispositivo registrado')+' · '+id.slice(0,12);
        const small=document.createElement('small');small.textContent=(data.kind==='No identificado'?'Tipo no identificado':data.kind)+' · '+data.os+' · Última actividad: '+(data.last?new Date(data.last).toLocaleString():'Sin fecha')+' · Módulos: '+(data.modules.size?[...data.modules].join(', '):'No identificados');
        item.append(strong,small);list.append(item);
      }
      const heading=document.createElement('div');heading.className='device-info-line';const label=document.createElement('span');label.textContent='Dispositivos registrados';const value=document.createElement('strong');value.textContent=String(devices.length+(devices.some(([id])=>id===deviceId)?0:1));heading.append(label,value);details.append(heading,list);
      if(!devices.length){const note=document.createElement('p');note.className='device-empty';note.textContent='Aún no hay dispositivos registrados en la nube. Pulsa Sincronizar en este dispositivo y repite el proceso en los demás.';details.append(note);}
    } catch(error) {
      setDot('error');const note=document.createElement('p');note.className='device-empty';note.textContent='No fue posible consultar el registro remoto. Los datos locales siguen disponibles. Detalle: '+(error.message||'error de conexión');details.append(note);
    }
  }
  document.addEventListener('DOMContentLoaded',()=>{ $('deviceStatusRefresh')?.addEventListener('click',refresh);refresh(); });
  window.addEventListener('agenda-auth-state',refresh);
  window.addEventListener('online',refresh);window.addEventListener('offline',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  window.AgendaDeviceStatus={refresh,markSynced:()=>{localStorage.setItem('agenda-device-last-sync',new Date().toISOString());refresh();}};
})();