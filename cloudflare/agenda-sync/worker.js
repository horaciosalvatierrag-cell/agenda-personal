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
  if (origin !== env.APP_ORIGIN) return null;
  return {
    'access-control-allow-origin': env.APP_ORIGIN,
    'access-control-allow-methods': 'GET, PUT, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-content-sha256',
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
    const cors = corsHeaders(origin, env);
    if (!cors) return new Response('Origin not allowed', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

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
