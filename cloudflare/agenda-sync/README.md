# AGENDA R2 gateway

Cloudflare Worker that provides authenticated access to the private R2 photo bucket.

## Deployment

Cloudflare Workers Builds is connected to the `github-pages-deploy` branch of the
`horaciosalvatierrag-cell/agenda-personal` repository. Its deploy command is:

```sh
npx wrangler deploy --config cloudflare/agenda-sync/wrangler.toml
```

The Worker uses the `AGENDA_FILES` R2 binding and these production variables:

- `APP_ORIGIN`: the GitHub Pages origin allowed by CORS.
- `SUPABASE_URL`: the Supabase project URL used to validate access tokens.
- `SUPABASE_PUBLISHABLE_KEY`: the public Supabase publishable key.

Do not add Supabase secret keys, service-role keys, or user tokens to this
repository. The R2 bucket must remain private.

## Current API

The Worker exposes `GET` and `PUT` for `/v1/photos/{sha256}/{original|thumbnail}`.
Requests require a valid Supabase bearer token. Object keys are scoped to the
authenticated user. CORS permits only the configured application origin.

This gateway deployment does not by itself migrate the AGENDA front end from
its existing local storage or connect the UI to Supabase. Complete and validate
that integration separately before relying on cross-device synchronization.
