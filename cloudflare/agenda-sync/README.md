# AGENDA Supabase and R2 gateway

Cloudflare Worker that provides authenticated access to the private R2 photo bucket.

## Deployment

Cloudflare Workers Builds is connected to the `github-pages-deploy` branch of the
`horaciosalvatierrag-cell/agenda-personal` repository. Its deploy command is:

```sh
npx wrangler deploy --config cloudflare/agenda-sync/wrangler.toml
```

The Worker uses the `AGENDA_FILES` R2 binding and these production variables:

- `APP_ORIGIN`: the GitHub Pages origin allowed by CORS.
- `DEV_ORIGINS`: optional comma-separated local development origins.
- `SUPABASE_URL`: the Supabase project URL used to validate access tokens.
- `SUPABASE_PUBLISHABLE_KEY`: the public Supabase publishable key.

Do not add Supabase secret keys, service-role keys, or user tokens to this
repository. The R2 bucket must remain private.

## APIs

The Worker provides a fixed-path proxy at `/v1/supabase/` for Supabase Auth,
the Agenda sync tables, and the sync-record RPC. It adds only the Supabase
publishable key configured for this project; it never accepts a service-role
key from the browser. User data remains protected by Supabase RLS.

The Worker exposes `GET` and `PUT` for `/v1/photos/{sha256}/{original|thumbnail}`.
Requests require a valid Supabase bearer token. R2 keys are scoped to the
authenticated user, and the bucket remains private. CORS permits only the
configured application and optional local development origins.

The Agenda starts synchronization only when the user presses “Sincronizar”.
