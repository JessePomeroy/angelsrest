/**
 * Server startup hook for error reporting (audit #50a).
 *
 * Runs once at server startup and installs the process-level error handlers.
 * The Sentry SDK itself loads on the first error; see
 * `$lib/server/errorReporting`, which also holds the init options. Do not
 * import `@sentry/node` here: every cold function would pay for it.
 *
 * Safe no-op when PUBLIC_SENTRY_DSN is empty, so unconfigured environments
 * (local dev without a Sentry project, CI, fresh forks) keep working.
 *
 * The DSN is read from PUBLIC_SENTRY_DSN so the same env var works on the
 * client side too. It's not actually a secret — DSNs are designed to ship
 * to browsers — and using PUBLIC_ keeps both runtimes in sync.
 *
 * Per-deployment DSNs are the migration path for the multi-tenant SaaS
 * shape: each Vercel project sets its own PUBLIC_SENTRY_DSN, so when
 * client #1 deploys their template fork they just point at a new Sentry
 * project. No code change needed.
 */

import { startErrorReporting } from "$lib/server/errorReporting";

startErrorReporting();
