(() => {
  'use strict';
  const DB_NAME = 'AgendaSelectedPhotoLibrary';
  const DB_VERSION = 4;
  const PAGE_SIZE = 60;
  const PHOTO_EXTENSIONS = new Set(['jpg','jpeg','png','webp','gif','heic','heif','avif','bmp','tif','tiff','apng','jfif']);
  let dbPromise;
  let backfillPromise;

  function normalizePhotoName(value) {
    let name = String(value || '').trim();
    const extension = name.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    if (extension && PHOTO_EXTENSIONS.has(extension)) name = name.slice(0, -(extension.length + 1));
    return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  }

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('photos')) {
          const photos = database.createObjectStore('photos', { keyPath: 'id' });
          photos.createIndex('by-modified', ['lastModified', 'id'], { unique: false });
        }
        const photos = request.transaction.objectStore('photos');
        if (!photos.indexNames.contains('by-name')) photos.createIndex('by-name', 'searchName', { unique: false });
        if (!photos.indexNames.contains('by-favorite-modified')) photos.createIndex('by-favorite-modified', ['favoriteSort', 'lastModified', 'id'], { unique: false });
        if (!database.objectStoreNames.contains('originals')) database.createObjectStore('originals', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('thumbnails')) database.createObjectStore('thumbnails', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('pending')) database.createObjectStore('pending', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('tombstones')) database.createObjectStore('tombstones', { keyPath: 'id' });
        if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta');
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => database.close();
        resolve(database);
        setTimeout(() => backfillSearchNames().catch(error => console.warn('No se pudo actualizar el índice de nombres de fotos:', error)), 0);
      };
      request.onerror = () => { dbPromise = null; reject(request.error); };
      request.onblocked = () => reject(new Error('Cierra otras pestañas de Agenda para abrir la galería.'));
    });
    return dbPromise;
  }

  async function backfillSearchNames(batchSize = 400) {
    if (backfillPromise) return backfillPromise;
    backfillPromise = (async () => {
      const database = await open();
      let complete = false;
      while (!complete) {
        await new Promise((resolve, reject) => {
          const transaction = database.transaction(['photos', 'meta'], 'readwrite');
          const photos = transaction.objectStore('photos'), meta = transaction.objectStore('meta');
          let processed = 0, cursorRequest;
          const stateRequest = meta.get('photo-name-index-v1');
          stateRequest.onsuccess = () => {
            const state = stateRequest.result || {};
            if (state.complete) { complete = true; return; }
            const range = state.lastId == null ? null : IDBKeyRange.lowerBound(state.lastId, true);
            cursorRequest = photos.openCursor(range);
            cursorRequest.onsuccess = () => {
              const cursor = cursorRequest.result;
              if (!cursor) {
                complete = true;
                meta.put({ complete: true, lastId: state.lastId ?? null, updatedAt: Date.now() }, 'photo-name-index-v1');
                return;
              }
              const photo = cursor.value;
              if (!photo.searchName) cursor.update({ ...photo, searchName: normalizePhotoName(photo.name) });
              processed++;
              if (processed >= batchSize) {
                meta.put({ complete: false, lastId: cursor.primaryKey, updatedAt: Date.now() }, 'photo-name-index-v1');
                return;
              }
              cursor.continue();
            };
            cursorRequest.onerror = () => transaction.abort();
          };
          stateRequest.onerror = () => transaction.abort();
          transaction.oncomplete = resolve;
          transaction.onerror = () => reject(transaction.error || new Error('No se pudo preparar el índice local de nombres.'));
          transaction.onabort = () => reject(transaction.error || new Error('No se pudo preparar el índice local de nombres.'));
        });
        if (!complete) await new Promise(resolve => setTimeout(resolve, 0));
      }
    })().finally(() => { backfillPromise = null; });
    return backfillPromise;
  }

  function normalizeQuery(value) {
    return normalizePhotoName(value);
  }

  function editDistanceWithin(left, right, limit) {
    if (Math.abs(left.length - right.length) > limit) return limit + 1;
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i++) {
      const current = [i]; let rowMin = i;
      for (let j = 1; j <= right.length; j++) {
        current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
        rowMin = Math.min(rowMin, current[j]);
      }
      if (rowMin > limit) return limit + 1;
      previous = current;
    }
    return previous[right.length];
  }

  function photoMatchRank(searchName, query, queryWords) {
    if (searchName === query) return 0;
    if (searchName.includes(query)) return 1;
    const words = searchName.split(' ');
    if (queryWords.every(term => words.some(word => word.includes(term)))) return 2;
    if (queryWords.length && queryWords.every(term => {
      if (term.length < 4) return false;
      const limit = term.length > 12 ? 2 : 1;
      return words.some(word => editDistanceWithin(term, word, limit) <= limit);
    })) return 3;
    return -1;
  }

  async function searchPage(queryText, page = 1, pageSize = PAGE_SIZE, signal = null, favoritesOnly = false) {
    const query = normalizeQuery(queryText);
    if (!query) return getPage(page, pageSize, favoritesOnly);
    if (signal?.aborted) throw new DOMException('Búsqueda cancelada.', 'AbortError');
    const database = await open();
    if (signal?.aborted) throw new DOMException('Búsqueda cancelada.', 'AbortError');
    const queryWords = [...new Set(query.split(' ').filter(Boolean))];
    const matches = [];
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['photos', 'meta'], 'readonly');
      let cancelled = false;
      const onAbort = () => { cancelled = true; try { transaction.abort(); } catch {} reject(new DOMException('Búsqueda cancelada.', 'AbortError')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      transaction.oncomplete = () => signal?.removeEventListener('abort', onAbort);
      transaction.onerror = () => { signal?.removeEventListener('abort', onAbort); if (!cancelled) reject(transaction.error || new Error('No se pudo consultar el índice de fotografías.')); };
      transaction.onabort = () => { signal?.removeEventListener('abort', onAbort); if (!cancelled) reject(transaction.error || new Error('No se pudo consultar el índice de fotografías.')); };
      const stateRequest = transaction.objectStore('meta').get('photo-name-index-v1');
      stateRequest.onsuccess = () => {
        if (cancelled) return;
        const complete = stateRequest.result?.complete === true;
        const source = complete ? transaction.objectStore('photos').index('by-name') : transaction.objectStore('photos');
        const cursorRequest = source.openCursor(null, complete ? 'next' : 'next');
        cursorRequest.onsuccess = () => {
          if (cancelled) return;
          const cursor = cursorRequest.result;
          if (!cursor) {
            matches.sort((a, b) => a.rank - b.rank || (Number(b.row.lastModified) || 0) - (Number(a.row.lastModified) || 0) || String(a.row.name).localeCompare(String(b.row.name)) || String(a.row.id).localeCompare(String(b.row.id)));
            const total = matches.length, pageCount = Math.ceil(total / pageSize), safePage = Math.min(Math.max(1, Number(page) || 1), Math.max(1, pageCount));
            const levels = ['Exacta', 'Parcial', 'Por palabras', 'Aproximada'];
            return resolve({ rows: matches.slice((safePage - 1) * pageSize, safePage * pageSize).map(item => ({ ...item.row, matchLevel: levels[item.rank] })), total, page: safePage, pageCount });
          }
          const row = cursor.value, name = row.searchName || normalizePhotoName(row.name), rank = photoMatchRank(name, query, queryWords);
          if (rank >= 0 && (!favoritesOnly || row.favorite === true)) matches.push({ row, rank });
          cursor.continue();
        };
        cursorRequest.onerror = () => { if (!cancelled) reject(cursorRequest.error || new Error('No se pudo recorrer el índice de nombres.')); };
      };
      stateRequest.onerror = () => { if (!cancelled) reject(stateRequest.error || new Error('No se pudo leer el estado del índice de nombres.')); };
    });
  }

  function requestValue(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function count() {
    const database = await open();
    return requestValue(database.transaction('photos', 'readonly').objectStore('photos').count());
  }

  async function getPage(page = 1, pageSize = PAGE_SIZE, favoritesOnly = false) {
    const database = await open();
    const transaction = database.transaction('photos', 'readonly');
    const store = transaction.objectStore('photos');
    const favoriteRange = IDBKeyRange.bound([1, 0, ''], [1, Number.MAX_SAFE_INTEGER, '\uffff']);
    return new Promise((resolve, reject) => {
      const countRequest = favoritesOnly ? store.index('by-favorite-modified').count(favoriteRange) : store.count();
      countRequest.onsuccess = () => {
        const total = countRequest.result, pageCount = Math.ceil(total / pageSize);
        const safePage = Math.min(Math.max(1, Number(page) || 1), Math.max(1, pageCount)), rows = [], index = store.index(favoritesOnly ? 'by-favorite-modified' : 'by-modified');
        const request = index.openCursor(favoritesOnly ? favoriteRange : null, 'prev');
        let skipped = 0;
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || rows.length >= pageSize) return resolve({ rows, total, page: safePage, pageCount });
          if (skipped < (safePage - 1) * pageSize) { skipped++; cursor.continue(); return; }
          rows.push(cursor.value); cursor.continue();
        };
        request.onerror = () => reject(request.error);
      };
      countRequest.onerror = () => reject(countRequest.error);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function get(id) {
    const database = await open();
    return requestValue(database.transaction('photos', 'readonly').objectStore('photos').get(id));
  }

  async function setFavorite(id, favorite) {
    if (typeof id !== 'string' || !id) throw new TypeError('Identificador de fotografía no válido.');
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('photos', 'readwrite');
      const store = transaction.objectStore('photos');
      let updated = null;
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        updated = { ...request.result, favorite: favorite === true, favoriteSort: favorite === true ? 1 : 0 };
        store.put(updated);
      };
      request.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve(updated);
      transaction.onerror = () => reject(transaction.error || new Error('No se pudo guardar el favorito.'));
      transaction.onabort = () => reject(transaction.error || new Error('No se pudo guardar el favorito.'));
    });
  }

  async function countFavorites() {
    const database = await open();
    return requestValue(database.transaction('photos', 'readonly').objectStore('photos').index('by-favorite-modified').count(IDBKeyRange.bound([1, 0, ''], [1, Number.MAX_SAFE_INTEGER, '\uffff'])));
  }

  async function deletePhoto(id) {
    if (typeof id !== 'string' || !id) throw new TypeError('Identificador de fotografía no válido.');
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['photos', 'originals', 'thumbnails', 'pending', 'tombstones'], 'readwrite');
      const photos = transaction.objectStore('photos');
      let deleted = false;
      const request = photos.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        deleted = true;
        photos.delete(id);
        transaction.objectStore('originals').delete(id);
        transaction.objectStore('thumbnails').delete(id);
        transaction.objectStore('pending').delete(id);
        transaction.objectStore('tombstones').put({ id, deletedAt: Date.now() });
      };
      request.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve(deleted);
      transaction.onerror = () => reject(transaction.error || new Error('No se pudo eliminar la fotografía del almacenamiento local.'));
      transaction.onabort = () => reject(transaction.error || new Error('No se pudo eliminar la fotografía del almacenamiento local.'));
    });
  }

  async function getTombstones() {
    const database = await open();
    return requestValue(database.transaction('tombstones', 'readonly').objectStore('tombstones').getAll());
  }

  async function getBlob(storeName, id) {
    const database = await open();
    const row = await requestValue(database.transaction(storeName, 'readonly').objectStore(storeName).get(id));
    return row?.blob || null;
  }

  async function stagePhoto(photo) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['photos', 'originals', 'pending', 'tombstones'], 'readwrite');
      const photos = transaction.objectStore('photos'), pending = transaction.objectStore('pending');
      const check = photos.get(photo.id), queued = pending.get(photo.id);
      let duplicate = false, alreadyPending = false;
      check.onsuccess = () => {
        if (check.result) duplicate = true;
      };
      queued.onsuccess = () => {
        transaction.objectStore('tombstones').delete(photo.id);
        if (queued.result) { alreadyPending = true; return; }
        if (duplicate) return;
        transaction.objectStore('originals').put({ id: photo.id, blob: photo.original, mime: photo.mime, size: photo.size });
        pending.add({
          id: photo.id,
          name: photo.name,
          searchName: normalizePhotoName(photo.name),
          mime: photo.mime,
          size: photo.size,
          lastModified: Math.max(0, Number(photo.lastModified) || 0),
          width: photo.width || 0,
          height: photo.height || 0,
          stagedAt: Date.now()
        });
      };
      check.onerror = queued.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve({ staged: !duplicate && !alreadyPending, duplicate, alreadyPending });
      transaction.onerror = () => reject(transaction.error || new Error('No se pudo guardar la fotografía.'));
      transaction.onabort = () => reject(transaction.error || new Error('No se pudo guardar la fotografía.'));
    });
  }

  async function getFirstPending() {
    const database = await open();
    return new Promise((resolve, reject) => {
      const request = database.transaction('pending', 'readonly').objectStore('pending').openCursor();
      request.onsuccess = () => resolve(request.result?.value || null);
      request.onerror = () => reject(request.error);
    });
  }

  async function getPending(id) {
    const database = await open();
    return requestValue(database.transaction('pending', 'readonly').objectStore('pending').get(id));
  }

  async function completePending(id, thumbnail) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['photos', 'originals', 'thumbnails', 'pending'], 'readwrite');
      const photos = transaction.objectStore('photos'), originals = transaction.objectStore('originals'), pending = transaction.objectStore('pending');
      const photoRequest = photos.get(id), originalRequest = originals.get(id), pendingRequest = pending.get(id);
      let metadata, original, queued, duplicate = false;
      photoRequest.onsuccess = () => { metadata = photoRequest.result; };
      originalRequest.onsuccess = () => { original = originalRequest.result; };
      pendingRequest.onsuccess = () => {
        queued = pendingRequest.result;
        if (!queued || !original?.blob) { transaction.abort(); return; }
        if (metadata) { duplicate = true; pending.delete(id); return; }
        photos.add({ ...queued, searchName: queued.searchName || normalizePhotoName(queued.name), thumbnailMime: thumbnail.type || 'application/octet-stream', thumbnailSize: thumbnail.size, addedAt: Date.now() });
        transaction.objectStore('thumbnails').put({ id, blob: thumbnail });
        pending.delete(id);
      };
      photoRequest.onerror = originalRequest.onerror = pendingRequest.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve({ completed: !duplicate, duplicate });
      transaction.onerror = () => reject(transaction.error || new Error('No se pudo completar el registro de la fotografía.'));
      transaction.onabort = () => reject(transaction.error || new Error('No se pudo completar el registro de la fotografía.'));
    });
  }

  async function addPhoto(photo) {
    const staged = await stagePhoto(photo);
    if (staged.duplicate || staged.alreadyPending) return { added: false, duplicate: staged.duplicate, pending: staged.alreadyPending };
    const result = await completePending(photo.id, photo.thumbnail);
    return { added: result.completed, duplicate: result.duplicate };
  }

  async function verify(id) {
    const database = await open();
    const transaction = database.transaction(['photos', 'originals', 'thumbnails'], 'readonly');
    const [photo, original, thumbnail] = await Promise.all([
      requestValue(transaction.objectStore('photos').get(id)),
      requestValue(transaction.objectStore('originals').get(id)),
      requestValue(transaction.objectStore('thumbnails').get(id))
    ]);
    return Boolean(photo && original?.blob instanceof Blob && thumbnail?.blob instanceof Blob && original.blob.size > 0 && thumbnail.blob.size > 0);
  }

  async function diagnostics() {
    const database = await open();
    const [total, originals, thumbnails, pending, estimate] = await Promise.all([
      requestValue(database.transaction('photos', 'readonly').objectStore('photos').count()),
      requestValue(database.transaction('originals', 'readonly').objectStore('originals').count()),
      requestValue(database.transaction('thumbnails', 'readonly').objectStore('thumbnails').count()),
      requestValue(database.transaction('pending', 'readonly').objectStore('pending').count()),
      navigator.storage?.estimate?.().catch(() => null) || Promise.resolve(null)
    ]);
    let persistent = null;
    try { persistent = await navigator.storage?.persisted?.(); } catch {}
    return { total, originals, thumbnails, pending, usage: estimate?.usage ?? null, quota: estimate?.quota ?? null, persistent };
  }

  async function requestPersistence() {
    try { return await navigator.storage?.persist?.() ?? false; } catch { return false; }
  }

  async function makeThumbnail(file, maxDimension = 420) {
    let bitmap;
    try {
      if ('createImageBitmap' in window) bitmap = await createImageBitmap(file);
      else bitmap = await new Promise((resolve, reject) => {
        const image = new Image();
        const url = URL.createObjectURL(file);
        image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('El navegador no pudo decodificar esta imagen.')); };
        image.src = url;
      });
      const width = bitmap.width, height = bitmap.height, scale = Math.min(1, maxDimension / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('No se pudo preparar la miniatura.');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('No se pudo generar la miniatura.')), 'image/webp', 0.82));
      return { blob, width, height };
    } finally { bitmap?.close?.(); }
  }

  async function fingerprint(file) {
    if (!crypto?.subtle) throw new Error('SHA-256 requiere HTTPS o localhost en este navegador.');
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function hashBlob(blob) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function restoreCloudAssets(meta, original, thumbnail) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['photos', 'originals', 'thumbnails', 'pending'], 'readwrite');
      const photos = transaction.objectStore('photos');
      const request = photos.get(meta.id);
      request.onsuccess = () => {
        const current = request.result || {};
        const favorite = current.favorite === true || meta.favorite === true;
        photos.put({
          ...current, id: meta.id, name: meta.name || current.name || meta.id,
          searchName: current.searchName || normalizePhotoName(meta.name || current.name || meta.id),
          mime: meta.mime || original.type || current.mime || 'image/jpeg',
          size: original.size, lastModified: Number(meta.lastModified) || Number(current.lastModified) || 0,
          width: Number(meta.width) || Number(current.width) || 0,
          height: Number(meta.height) || Number(current.height) || 0,
          thumbnailMime: meta.thumbnailMime || thumbnail.type || 'image/webp',
          thumbnailSize: thumbnail.size, favorite, favoriteSort: favorite ? 1 : 0,
          addedAt: Number(current.addedAt) || Date.now()
        });
        transaction.objectStore('originals').put({ id: meta.id, blob: original, mime: original.type || meta.mime || 'image/jpeg', size: original.size });
        transaction.objectStore('thumbnails').put({ id: meta.id, blob: thumbnail, mime: thumbnail.type || meta.thumbnailMime || 'image/webp', size: thumbnail.size });
        transaction.objectStore('pending').delete(meta.id);
      };
      request.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error || new Error('No se pudieron reparar los archivos locales de la fotografía.'));
      transaction.onabort = () => reject(transaction.error || new Error('Se canceló la reparación de los archivos locales de la fotografía.'));
    });
  }

  async function syncCloud(onProgress = () => {}) {
    if (!window.AgendaAuth?.account || !window.AgendaAuth.workerFetch) throw new Error('Inicia sesión para conectar la galería con el almacenamiento privado.');
    const account = window.AgendaAuth.account;
    const pageSize = 500;
    const remote = new Map();
    for (let offset = 0; ; offset += pageSize) {
      const query = new URLSearchParams({ select: 'record_id,version,payload,deleted_at', module: 'eq.photos', order: 'record_id.asc', limit: String(pageSize), offset: String(offset) });
      const rows = await window.AgendaAuth.api(`/rest/v1/agenda_sync_records?${query}`);
      for (const row of rows) remote.set(row.record_id, row);
      if (rows.length < pageSize) break;
    }
    const localCount = await count(), localIds = new Set();
    let uploaded = 0, downloaded = 0, skipped = 0, failures = 0;
    const failureDetails = [];
    const noteFailure = (label, error) => { const message = `${label}: ${error?.message || error || 'error desconocido'}`; failureDetails.push(message); console.warn('Error de sincronización de imágenes:', message); };
    const total = localCount + [...remote.values()].filter(row => !row.deleted_at).length;
    const pages = Math.ceil(localCount / PAGE_SIZE);
    for (let page = 1; page <= pages; page++) {
      const { rows } = await getPage(page, PAGE_SIZE, false);
      for (const photo of rows) {
        localIds.add(photo.id);
        try {
          let original = await getBlob('originals', photo.id), thumbnail = await getBlob('thumbnails', photo.id);
          const previous = remote.get(photo.id);
          if ((!original || !thumbnail) && previous && !previous.deleted_at && previous.payload?.id) {
            const meta = previous.payload;
            const [originalResponse, thumbnailResponse] = await Promise.all([
              window.AgendaAuth.workerFetch(`/v1/photos/${photo.id}/original`),
              window.AgendaAuth.workerFetch(`/v1/photos/${photo.id}/thumbnail`)
            ]);
            const [remoteOriginal, remoteThumbnail] = await Promise.all([originalResponse.blob(), thumbnailResponse.blob()]);
            if (await hashBlob(remoteOriginal) !== meta.originalSha256 || await hashBlob(remoteThumbnail) !== meta.thumbnailSha256) throw new Error(`La verificación SHA-256 falló al reparar ${photo.name}.`);
            await restoreCloudAssets(meta, remoteOriginal, remoteThumbnail);
            downloaded++;
            original = remoteOriginal; thumbnail = remoteThumbnail;
          }
          if (!original || !thumbnail) { skipped++; if (!previous || previous.deleted_at) { failures++; noteFailure(photo.name, new Error('Falta el original o la miniatura local y no existe una copia remota recuperable.')); } else continue; }
          const originalHash = await hashBlob(original), thumbnailHash = await hashBlob(thumbnail);
          if (originalHash !== photo.id.toLowerCase()) throw new Error(`La huella del original no coincide (${photo.name}).`);
          const payload = { id: photo.id, name: photo.name, mime: original.type || photo.mime || 'image/jpeg', size: original.size, lastModified: Number(photo.lastModified) || 0, width: Number(photo.width) || 0, height: Number(photo.height) || 0, favorite: photo.favorite === true, originalSha256: originalHash, thumbnailSha256: thumbnailHash, thumbnailMime: thumbnail.type || photo.thumbnailMime || 'image/webp' };
          if (previous?.deleted_at) { failures++; noteFailure(photo.name, new Error('La imagen fue eliminada en otro dispositivo; se conservó la copia local para evitar pérdida de datos.')); onProgress({ uploaded, downloaded, skipped, failures, total }); continue; }
          if (previous?.payload?.favorite === true && photo.favorite !== true) await setFavorite(photo.id, true);
          const same = previous && !previous.deleted_at && previous.payload?.originalSha256 === originalHash && previous.payload?.thumbnailSha256 === thumbnailHash;
          if (same && JSON.stringify(previous.payload) === JSON.stringify(payload)) { skipped++; onProgress({ uploaded, downloaded, skipped, failures, total }); continue; }
          if (!same) {
            for (const [variant, blob, sha] of [['original', original, originalHash], ['thumbnail', thumbnail, thumbnailHash]]) {
              await window.AgendaAuth.workerFetch(`/v1/photos/${photo.id}/${variant}`, { method: 'PUT', headers: { 'content-type': blob.type || payload.mime, 'x-content-sha256': sha }, body: blob });
              const metadata = { user_id: account.userId, photo_id: photo.id, variant, sha256: sha, byte_size: blob.size, mime_type: blob.type || payload.mime };
              await window.AgendaAuth.api('/rest/v1/agenda_photo_objects?on_conflict=user_id%2Cphoto_id%2Cvariant', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([metadata]) });
            }
          }
          const result = await window.AgendaAuth.api('/rest/v1/rpc/agenda_apply_sync_record', { method: 'POST', body: JSON.stringify({ p_module: 'photos', p_record_id: photo.id, p_payload: payload, p_expected_version: Number(previous?.version) || 0, p_deleted: false, p_device_id: localStorage.getItem('agenda-device-id') || 'browser' }) });
          const outcome = Array.isArray(result) ? result[0] : result;
          if (!outcome?.applied) throw new Error(`La ficha remota de ${photo.name} cambió en otro dispositivo; vuelve a sincronizar.`);
          remote.set(photo.id, { record_id: photo.id, version: outcome.current_version, payload, deleted_at: null });
          uploaded++;
        } catch (error) { failures++; noteFailure(photo.name || photo.id, error); }
        onProgress({ uploaded, downloaded, skipped, failures, total });
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const tombstone of await getTombstones()) {
      try {
        const previous = remote.get(tombstone.id);
        if (previous?.deleted_at) continue;
        const result = await window.AgendaAuth.api('/rest/v1/rpc/agenda_apply_sync_record', { method: 'POST', body: JSON.stringify({ p_module: 'photos', p_record_id: tombstone.id, p_payload: { id: tombstone.id, deletedAt: tombstone.deletedAt }, p_expected_version: Number(previous?.version) || 0, p_deleted: true, p_device_id: localStorage.getItem('agenda-device-id') || 'browser' }) });
        const outcome = Array.isArray(result) ? result[0] : result;
        if (!outcome?.applied) throw new Error('La eliminación remota cambió en otro dispositivo.');
        remote.set(tombstone.id, { record_id: tombstone.id, version: outcome.current_version, payload: { id: tombstone.id, deletedAt: tombstone.deletedAt }, deleted_at: new Date().toISOString() });
      } catch (error) { failures++; noteFailure(`eliminación ${tombstone.id}`, error); }
    }
    const toDownload = [...remote.values()].filter(row => !row.deleted_at && row.payload?.id && !localIds.has(row.record_id));
    for (const item of toDownload) {
      try {
        if (await get(item.record_id)) { skipped++; continue; }
        const meta = item.payload;
        const [originalResponse, thumbnailResponse] = await Promise.all([
          window.AgendaAuth.workerFetch(`/v1/photos/${item.record_id}/original`),
          window.AgendaAuth.workerFetch(`/v1/photos/${item.record_id}/thumbnail`)
        ]);
        const [original, thumbnail] = await Promise.all([originalResponse.blob(), thumbnailResponse.blob()]);
        if (await hashBlob(original) !== meta.originalSha256 || await hashBlob(thumbnail) !== meta.thumbnailSha256) throw new Error(`La verificación SHA-256 falló para ${meta.name}.`);
        const staged = await stagePhoto({ id: item.record_id, name: meta.name, mime: meta.mime || original.type, size: original.size, lastModified: meta.lastModified, width: meta.width, height: meta.height, original });
        if (staged.staged) {
          await completePending(item.record_id, thumbnail);
          if (meta.favorite) await setFavorite(item.record_id, true);
          if (!await verify(item.record_id)) throw new Error(`No se verificó el almacenamiento local de ${meta.name}.`);
          downloaded++;
        } else skipped++;
      } catch (error) { failures++; noteFailure(item.payload?.name || item.record_id, error); }
      onProgress({ uploaded, downloaded, skipped, failures, total });
      if ((downloaded + failures) % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { uploaded, downloaded, skipped, failures, total, failureDetails };
  }

  async function backupExport(){const database=await open(),names=['photos','originals','thumbnails','pending','tombstones','meta'],tx=database.transaction(names,'readonly'),result={};await Promise.all(names.map(name=>new Promise((resolve,reject)=>{const store=tx.objectStore(name),req=store.getAll();req.onsuccess=()=>{if(name==='meta'){const keys=store.getAllKeys();keys.onsuccess=()=>{result[name]=(req.result||[]).map((value,index)=>({key:keys.result[index],value}));resolve();};keys.onerror=()=>reject(keys.error);}else{result[name]=req.result||[];resolve();}};req.onerror=()=>reject(req.error);})));return result;}
  async function backupRestore(data,mode){const database=await open(),names=['photos','originals','thumbnails','pending','tombstones','meta'];for(const name of names)if(!Array.isArray(data?.[name]))throw new Error(`Falta el almacén de fotografías ${name}.`);for(const row of data.photos)if(!row||typeof row.id!=='string')throw new Error('El catálogo de fotografías contiene un identificador inválido.');for(const storeName of ['originals','thumbnails'])for(const row of data[storeName])if(!row||typeof row.id!=='string'||!(row.blob instanceof Blob)||row.blob.size<1)throw new Error(`Hay un archivo inválido en ${storeName}.`);if(mode==='replace')await new Promise((resolve,reject)=>{const tx=database.transaction(names,'readwrite');for(const name of names)tx.objectStore(name).clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('No se pudo preparar el catálogo local.'));});for(const name of names){const rows=data[name];for(let offset=0;offset<rows.length;offset+=500){const batch=rows.slice(offset,offset+500);await new Promise((resolve,reject)=>{const tx=database.transaction(name,'readwrite'),store=tx.objectStore(name);for(const row of batch){const key=name==='meta'?row.key:row.id,value=name==='meta'?row.value:row;if(name==='meta'&&key===undefined)throw new Error('Hay metadatos de Imágenes sin clave.');if(mode==='replace'){if(name==='meta')store.put(value,key);else store.put(value);}else{const request=store.get(key);request.onsuccess=()=>{if(request.result===undefined){if(name==='meta')store.put(value,key);else store.put(value);}};}}tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error(`No se pudo restaurar el lote de ${name}.`));});}}return {photos:data.photos.length};}
  window.AgendaPhotoLibrary = { open, count, countFavorites, getPage, searchPage, get, setFavorite, deletePhoto, getTombstones, getOriginal: id => getBlob('originals', id), getThumbnail: id => getBlob('thumbnails', id), stagePhoto, getPending, getFirstPending, completePending, addPhoto, verify, diagnostics, requestPersistence, makeThumbnail, fingerprint, pageSize: PAGE_SIZE, backupExport, backupRestore, syncCloud };
})();
