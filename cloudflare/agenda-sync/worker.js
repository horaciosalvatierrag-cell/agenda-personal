const PHOTO_ID = /^[a-f0-9]{64}$/i;
const MAX_OBJECT_BYTES = 100 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'image/heic', 'image/heif', 'image/avif'
]);

function responseJson(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function corsHeaders(origin, env) {
  const allowedOrigins = [env.APP_ORIGIN, ...(env.DEV_ORIGINS || '').split(',')]
    .map(value => value.trim()).filter(Boolean);
  if (!allowedOrigins.includes(origin)) return null;
  return {
    // Echo only an origin already present in the explicit allowlist. Returning
    // APP_ORIGIN unconditionally makes permitted local development origins fail
    // browser CORS checks even though they pass the allowlist above.
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, HEAD, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-content-sha256, prefer',
    'access-control-max-age': '600',
    'vary': 'Origin'
  };
}

async function authenticate(request, env) {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return null;
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, authorization },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) return null;
  const user = await response.json();
  return typeof user?.id === 'string' && /^[0-9a-f-]{36}$/i.test(user.id) ? user : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // A small public health document makes the Worker URL usable when opened
    // directly, while photo endpoints remain origin-restricted and authenticated.
    if ((url.pathname === '/' || url.pathname === '/health') && ['GET', 'HEAD'].includes(request.method)) {
      const health = JSON.stringify({
        service: 'agenda-r2-gateway',
        status: 'ok',
        syncApi: '/v1/supabase/{auth|rest}',
        photosApi: '/v1/photos/{sha256}/{original|thumbnail}',
        authentication: 'required'
      });
      const headers = new Headers({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      });
      const healthCors = corsHeaders(request.headers.get('origin') || '', env);
      if (healthCors) for (const [name, value] of Object.entries(healthCors)) headers.set(name, value);
      return new Response(request.method === 'HEAD' ? null : health, { status: 200, headers });
    }

    const origin = request.headers.get('origin') || '';
    const isOAuthNavigation = url.pathname === '/v1/supabase/auth/v1/authorize'
      && request.method === 'GET' && !origin;
    const cors = corsHeaders(origin, env);
    // OAuth authorization is a top-level browser navigation, so browsers do
    // not attach an Origin header. Permit only this exact GET endpoint without
    // CORS; all API, REST, file and photo routes remain origin-restricted.
    if (!cors && !isOAuthNavigation) return new Response('Origin not allowed', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const supabasePath = url.pathname.startsWith('/v1/supabase/')
      ? url.pathname.slice('/v1/supabase/'.length)
      : '';
    if (supabasePath) {
      const allowed = (supabasePath === 'auth/v1/health' && request.method === 'GET')
        || (['auth/v1/signup', 'auth/v1/token', 'auth/v1/logout', 'auth/v1/recover'].includes(supabasePath) && request.method === 'POST')
        || (supabasePath === 'auth/v1/authorize' && request.method === 'GET')
        || (supabasePath === 'auth/v1/user' && ['GET', 'PUT'].includes(request.method))
        || (supabasePath === 'rest/v1/agenda_sync_records' && request.method === 'GET')
        || (supabasePath === 'rest/v1/agenda_photo_objects' && request.method === 'POST')
        || (supabasePath === 'rest/v1/rpc/agenda_apply_sync_record' && request.method === 'POST');
      if (!allowed) return responseJson({ error: 'Not found' }, 404, cors);
      if (request.method === 'POST') {
        const length = Number(request.headers.get('content-length') || 0);
        if (length > 8 * 1024 * 1024) return responseJson({ error: 'Request body too large' }, 413, cors);
      }
      const upstreamUrl = new URL(`/${supabasePath}${url.search}`, env.SUPABASE_URL);
      const headers = new Headers({ apikey: env.SUPABASE_PUBLISHABLE_KEY });
      for (const header of ['authorization', 'content-type', 'prefer']) {
        const value = request.headers.get(header);
        if (value) headers.set(header, value);
      }
      try {
        const upstream = await fetch(upstreamUrl, {
          method: request.method,
          headers,
          redirect: supabasePath === 'auth/v1/authorize' ? 'manual' : 'follow',
          body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
          signal: AbortSignal.timeout(20000)
        });
        const responseHeaders = new Headers(upstream.headers);
        if (cors) for (const [name, value] of Object.entries(cors)) responseHeaders.set(name, value);
        responseHeaders.set('cache-control', 'no-store');
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch {
        return responseJson({ error: 'Supabase connection unavailable' }, 503, cors);
      }
    }

    const fileMatch = url.pathname.match(/^\/v1\/files\/([a-f0-9]{64})$/i);
    if (fileMatch && ['GET', 'HEAD', 'PUT'].includes(request.method)) {
      let user;
      try { user = await authenticate(request, env); }
      catch { return responseJson({ error: 'Authentication unavailable' }, 503, cors); }
      if (!user) return responseJson({ error: 'Unauthorized' }, 401, cors);
      const fileId = fileMatch[1].toLowerCase();
      const key = `users/${user.id}/files/${fileId}`;
      if (request.method === 'PUT') {
        const size = Number(request.headers.get('content-length'));
        const mime = (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        const sha256 = request.headers.get('x-content-sha256') || '';
        if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_OBJECT_BYTES) return responseJson({ error: 'Invalid file size' }, 413, cors);
        if (!/^[a-f0-9]{64}$/i.test(sha256)) return responseJson({ error: 'Invalid file hash' }, 400, cors);
        try {
          await env.AGENDA_FILES.put(key, request.body, {
            httpMetadata: { contentType: mime || 'application/octet-stream', cacheControl: 'private, no-store' },
            customMetadata: { ownerId: user.id, sha256: sha256.toLowerCase() }
          });
          return responseJson({ id: fileId, size, sha256: sha256.toLowerCase() }, 201, cors);
        } catch { return responseJson({ error: 'Storage write failed' }, 503, cors); }
      }
      try {
        const object = request.method === 'HEAD' ? await env.AGENDA_FILES.head(key) : await env.AGENDA_FILES.get(key);
        if (!object || object.customMetadata?.ownerId !== user.id) return responseJson({ error: 'Not found' }, 404, cors);
        const headers = new Headers(cors);
        headers.set('content-type', object.httpMetadata?.contentType || 'application/octet-stream');
        headers.set('content-length', String(object.size));
        headers.set('x-content-sha256', object.customMetadata.sha256 || '');
        headers.set('cache-control', 'private, no-store');
        return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
      } catch { return responseJson({ error: 'Storage read failed' }, 503, cors); }
    }

    const match = url.pathname.match(/^\/v1\/photos\/([a-f0-9]{64})\/(original|thumbnail)$/i);
    if (!match || !['GET', 'PUT'].includes(request.method)) return responseJson({ error: 'Not found' }, 404, cors);

    let user;
    try { user = await authenticate(request, env); }
    catch { return responseJson({ error: 'Authentication unavailable' }, 503, cors); }
    if (!user) return responseJson({ error: 'Unauthorized' }, 401, cors);

    const photoId = match[1].toLowerCase();
    const variant = match[2].toLowerCase();
    const key = `users/${user.id}/photos/${photoId}/${variant}`;

    if (request.method === 'PUT') {
      const size = Number(request.headers.get('content-length'));
      const mime = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const sha256 = request.headers.get('x-content-sha256') || '';
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_OBJECT_BYTES) {
        return responseJson({ error: 'Invalid object size' }, 413, cors);
      }
      if (!IMAGE_TYPES.has(mime) || !/^[a-f0-9]{64}$/i.test(sha256)) {
        return responseJson({ error: 'Invalid image metadata' }, 415, cors);
      }
      try {
        const object = await env.AGENDA_FILES.put(key, request.body, {
          httpMetadata: { contentType: mime, cacheControl: 'private, no-store' },
          customMetadata: { ownerId: user.id, photoId, variant, sha256: sha256.toLowerCase() }
        });
        return responseJson({ id: photoId, variant, size, etag: object.etag }, 201, cors);
      } catch {
        return responseJson({ error: 'Storage write failed' }, 503, cors);
      }
    }

    try {
      const object = await env.AGENDA_FILES.get(key);
      if (!object || object.customMetadata?.ownerId !== user.id) return responseJson({ error: 'Not found' }, 404, cors);
      const headers = new Headers(cors);
      headers.set('content-type', object.httpMetadata?.contentType || 'application/octet-stream');
      headers.set('content-length', String(object.size));
      headers.set('etag', object.httpEtag);
      headers.set('cache-control', 'private, no-store');
      headers.set('x-content-sha256', object.customMetadata.sha256 || '');
      return new Response(object.body, { status: 200, headers });
    } catch {
      return responseJson({ error: 'Storage read failed' }, 503, cors);
    }
  }
};
