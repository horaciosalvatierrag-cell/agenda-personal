# Security hardening notes — Agenda Personal

Date: 2026-12-12

## Scope and safety
This branch contains security-only changes. It does not change the local SQLite schema, user data, sync format, storage path, or deployment workflow. The backup branch `backup/pre-security-audit-20261212` preserves the pre-change commit.

## Change: close public account registration after first account
- The backend permits initial registration while the users table is empty.
- After the first account exists, unauthenticated account creation is rejected at both registration-options and registration-verification endpoints.
- An authenticated user can still add another passkey to their own account.
- The client hides the initial registration button when the server reports registration closed.
- Emergency/intentional public registration can be re-enabled only by setting `ALLOW_PUBLIC_REGISTRATION=true` in the backend environment. Keep it unset/false for a single-owner deployment.

## Important operational note
If the first account has no usable passkey, do not enable public registration on an internet-facing service as a casual workaround. Use a controlled maintenance window and restrict access at the hosting layer while performing account recovery.

## Validation
- Static patch checks: registration policy is checked on both registration endpoints; client visibility follows server configuration.
- Runtime integration tests and a live Railway deployment test remain pending. This branch must not be merged until the backend has been tested against a staging database copy and the existing passkey login/add-passkey/sync flows have been verified.
- No production deployment or live database operation was performed.
