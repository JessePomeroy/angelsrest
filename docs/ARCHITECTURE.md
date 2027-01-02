# Architecture

This is the current system map for Angels Rest. `AGENTS.md` is the canonical
repository rule file. Stable safety rules live in
[`contracts/architecture-invariants.md`](contracts/architecture-invariants.md),
and operating procedures live under [`runbooks/`](runbooks/).

## Dependency direction

```text
SvelteKit routes and UI
  ├── Convex generated API (published content and operations)
  ├── @jessepomeroy/admin (shared Admin UI and host adapters)
  ├── @jessepomeroy/print-catalog (pure print domain)
  └── server integrations (Stripe, LumaPrints, Resend, R2 Workers)

packages/crm-api
  └── Convex schema, functions, and generated public API
```

Packages do not import the SvelteKit host. Browser code does not import server
modules or private environment variables.

## Ownership

| Domain | Owner |
|---|---|
| Published editorial content, Shop catalog, Editor drafts, and media registry | Convex |
| Orders, inquiries, CRM, documents, platform tenants, and delivery-gallery metadata | Convex |
| Editor sources and public WebP derivatives | Cloudflare R2 through the CMS media Worker |
| Private catalog and delivery-gallery bytes | Cloudflare R2 through purpose-scoped Worker boundaries |
| Print catalog data and pricing rules | `@jessepomeroy/print-catalog` |
| HTTP composition, authentication, webhooks, and provider orchestration | SvelteKit hub |

Portfolio galleries are public content. Delivery galleries are private client
records and R2 objects. Use the full names when the distinction matters.

Sanity is not application infrastructure. Executable clients, preview/provider
routes, migration entry points, dependencies, and historical purchase readers
are retired. `sanityImport` and `provider: "sanity"` values on migrated Convex
rows do not create provider access; they retain lineage and, where documented,
bounded legacy validation compatibility. The external archive is historical
evidence only.
The former provider project and hosted Studio are deleted. The read-only
inventory and completed external retirement are recorded in
[`migrations/sanity-external-inventory-2026-09-03.md`](migrations/sanity-external-inventory-2026-09-03.md)
and
[`migrations/sanity-external-retirement-2026-09-03.md`](migrations/sanity-external-retirement-2026-09-03.md).

The remaining historical private-catalog batch receipt routes and their internal
mutation wrappers are retired. Only the dedicated schema-2 editor journal and
receipt ingress can register new editor assets; its independent byte inspection
remains required. The Worker keeps generic private uploads for non-frozen print
orders; frozen print jobs use a dedicated artifact PUT. Accepted provenance,
receipt identity, target verification and bounded operator recovery projections remain readable without
contacting Sanity. See [the retirement disposition](migrations/catalog-migration-ingress-retirement-2026-09-05.md).

## Host boundary

- Server routes compose integrations and validate transport inputs.
- `.server.ts` modules own private-only integration logic.
- Browser modules consume serialized data or browser-safe clients.
- `src/hooks.server.ts` owns security headers and server error capture.
- `src/lib/server/runtimeConfig.ts` validates each integration only when used;
  unrelated routes do not require unrelated provider configuration.

`src/lib/server/current/` contains Convex-only public content, Shop, and checkout
authority. It cannot import recovery, migration, compatibility, or Sanity code.
`src/lib/server/recovery/` contains authenticated reconciliation orchestration
and is never a public-read or browser dependency.

## Admin

Better Auth establishes identity; stored Convex tenant membership authorizes
Admin access. `src/routes/admin/+layout.server.ts` checks both before child
loaders return sensitive data. Convex functions independently enforce site or
creator membership.

Before those checks the layout asks Better Auth for a new Convex login token
(`src/lib/server/adminLoginConfirmation.ts`), which it gives only for a stored
session. If both checks then pass with that same token, the private, no-store data
response carries it and the browser signs in to Convex without asking again. In
every other case the browser asks for its own token.

Browser queries use the authenticated Convex WebSocket. Mutations use
`/api/admin/mutation`, which validates the cookie and creates a fresh
authenticated HTTP client. `createAdminBrowserCapabilities` forbids server-only
document-email functions; the `.server.ts` capability extension supplies them
only to authenticated handler factories.

Shared Admin handlers must call the host's per-request site-admin verifier
before Worker, R2, email, or other effects. Request-specific auth must never be
set on the cached public Convex client.

## Tenant identity

`platformClients.tenantId` is the immutable opaque routing identity for a
tenant. Verified domains and origins live in `tenantAliases` and resolve through
the single `resolveTenantContext` module; a tenant ID identifies the tenant but
does not authorize a caller. Better Auth membership, signed provider context,
or a purpose-specific server secret remains the authorization boundary.

The widening is mixed-version safe. Existing `siteUrl` fields and indexes remain
operational, and the shared schema keeps the tenant ID optional while explicitly
unclaimed tenants remain. New platform clients receive their ID and initial
aliases in the same transaction. Angels Rest has adopted the ID at Stripe,
checkout, order, and print-provider command boundaries; other contracts remain
separately staged. See
[`contracts/tenant-identity.md`](contracts/tenant-identity.md).

## Public content and media

Published content modules resolve accepted Convex revisions and immutable
public derivatives. Editor uploads use a short-lived tenant-bound Worker
capability, then an authenticated process route registers the derivative set in
Convex. Browser requests never receive R2 or Worker credentials.

Portfolio-gallery deletion records a permanent slug tombstone. Media deletion
uses a tenant-bound Convex manifest, deletes exact Worker objects, and completes
the retained Convex tombstone. Private delivery-gallery media uses its separate
Worker/R2 protocol.

### Blog author identity

Blog Posts may explicitly select `authorSource: "siteSettings"` instead of an
author-document reference. Their public byline follows the same tenant's
published `artistName`; settings drafts never leak into it. Existing posts keep
their explicit authors, and marker-free revision checksums and public response
shapes are unchanged. The additive shared backend must be deployed before a host
enables compact blog authoring. No author records are created implicitly.

The optional `summarySource: "body"` marker preserves automatic-excerpt ownership
through saved revisions, including failed publication and reload. Editors refresh
marked excerpts from current body text on publication; explicitly edited summaries
clear the marker. Both optional markers participate in revision integrity only
when present, preserving existing unmarked revision checksums.

## Private capabilities

`/portal/*` and `/delivery/*` URLs are bearer capabilities. Responses are
private/no-store, noindex, nofollow, noarchive, and no-referrer. Analytics omits
these paths; browser and server telemetry scrub current and retained capability
URLs.

Delivery-gallery uploads have a server-owned policy. `galleries.getUploadPolicy`
requires stored site membership and grants `all-files` only to the
`angelsrest.online` creator row. The Admin picker consumes that query while the
host separately resolves it for signed upload sessions. The gallery Worker
restricts expanded capabilities to that tenant, binds policy to each original,
and keeps arbitrary files behind attachment downloads. Website clients retain
photo/video uploads. The existing `galleryImages` metadata and R2 namespaces
remain in use; no schema or customer permission migration is needed. See
[owner file upload rollout](runbooks/owner-delivery-files.md) for release order.

Document portal hosts read `portal.getPublicByToken`, which returns explicit
client-safe projections. Raw invoice, quote, contract, provider, signature, and
internal fields do not cross the public boundary. Used links remain readable
only for the same marker-backed quote acceptance/decline or contract signature;
used invoice, legacy, rotated, and revoked links fail closed. Delivery-gallery
query shape remains separate.

Invoice unit prices are nonnegative safe integer cents; quantities may be any
finite positive fraction. Round each line (`Math.round(quantity * unitPrice)`)
before summing, then round percentage tax once on the subtotal. Tax is finite
and between 0 and 100; line, subtotal, tax and total cents must remain safe
integers. `packages/crm-api/src/invoiceAmounts.ts` owns this calculation for
Convex numeric writes, the portal and invoice Checkout. The independently
released Admin package applies the same policy to dollar-entry forms (convert
unit prices to cents first), previews and both email renderers. Release/adoption
must be checked separately; this source change does not migrate stored invoices
or rewrite already-sent email. Numeric edits validate the combined updated
document; metadata-only edits remain available for existing records.

Invoice Checkout preserves integer line quantities and their retry fingerprints.
A fractional line is sent to Stripe as quantity one at its rounded line amount,
with the original quantity in its label and fingerprint. The online payment
minimum still applies; a valid draft can have a zero total without being payable
online. Portal capability authorization and tenant resolution remain unchanged.

## Commerce and fulfillment

Client Stripe onboarding creates full-dashboard accounts with Stripe responsible
for connected-account payment losses and the client paying Stripe fees. The
host verifies these controller properties and tenant/attempt metadata before
binding an account. Convex freezes one creation request per client, and an atomic
binding prevents replacement or sharing an account across clients. The attempt
also pins the Stripe platform account and test/live mode; automatic creation
retries stop after 23 hours to stay inside Stripe's idempotency retention window.
See [the source/adoption contract](contracts/client-stripe-onboarding.md). This
foundation does not establish client self-service or production readiness.

`current/convexShop.server.ts` owns bounded published-product reads and
normalized 404/503 behavior. Shop loaders do not inspect preview or provider
flags. `current/currentCheckoutCommerce.server.ts` resolves every new purchase
from Convex and reserves a Convex handle-v2 snapshot before Stripe. Checkout,
fulfillment, and downloads accept only that current snapshot contract.

Angels Rest's own order checkout enables Stripe Tax (`automatic_tax`) with tax
added on top of the listed price. Stripe collects only where the platform
account holds a tax registration, so adding or removing a registration in
Stripe changes collection without a deploy. Digital downloads carry Stripe's
electronically-supplied tax code; shipped goods use the account default.
Order items and receipt lines stay pre-tax and the order total includes tax.
The charged amount is stored on the order as optional `tax` (minor units) and
shown as its own row in confirmation emails, the checkout success page and the
customer order-status page. The host sends `tax` only when tax was charged, so
the Convex release that adds the field must be deployed before a tax
registration is added in Stripe. Dashboard revenue remains paid gross and
includes tax; Stripe's tax reports are the liability record. Connected-account
checkouts and invoice payments are excluded. Client tax responsibility remains
an open decision, and invoices keep their own percentage tax line.

The Angels Rest hub is the sole order-intake and shipment-intake runtime:

- `/api/webhooks/stripe` owns payment-mode commerce events for the hub and
  connected tenants.
- `/api/platform/webhooks/stripe` owns platform subscription state only.
- `/api/webhooks/lumaprints` owns LumaPrints shipment updates and notification.
- Client spokes may use the signed checkout bridge but do not run duplicate
  commerce or shipment webhooks.

Tenant identity is derived from verified connected-account scope or
server-stamped checkout metadata, never browser input. Provider work and
notifications use durable claims, bounded leases, stable idempotency keys, and
explicit completion or uncertainty states. The stable cross-runtime contract is
documented in [`contracts/commerce-intake.md`](contracts/commerce-intake.md).

`convex/helpers/orderRouting.ts` owns transaction-local checkout routing and
order tenant checks. The existing `api.orders.resolveCheckoutRouting` and
`resolveCheckoutAdmissionRouting` queries keep their webhook authentication and
separate versioned result shapes. Internal callers must establish trusted event
authority before calling the readers directly; the helpers neither authorize a
caller nor create a separate query/mutation transaction. Reservations, order
creation, receipt claims, refunds and print jobs retain their existing boundaries.

New Angels Rest handle-v2 checkouts opt into frozen print input with
`PRINT_INPUT_PROTOCOL=frozen-v1`. It is off by default but explicitly enabled in
Angels Rest production since September 6, 2026. Convex captures the
resolved print specification and original artwork identity at reservation,
then transfers them into the paid order with the verified shipping recipient.
Frozen jobs finish from that saved input without re-entering checkout intake.
They retain original and rendered artifact descriptors separately and upload
the JPEG through the Worker's dedicated print-only PUT. Existing orders keep
their old protocol; provider submission and notification fences are shared.
See [LumaPrints ownership and constraints](../LUMAPRINTS.md) and the
[activation/retirement runbook](runbooks/frozen-print-rollout.md). Source merge
does not enable capture or establish provider acceptance. The dated runtime
checkpoint records the September 14–15 short-filename and real-R2 replay repairs,
and the one paid order subsequently confirmed by the provider.

Stripe checkout session IDs remain the internal order/job identity. New Angels
Rest print jobs created by the compatible host additionally freeze a readable
LumaPrints reference (`AR-ORD-015`, for example) in the same Convex transaction.
Provider POST and reconciliation use that saved reference; existing orders and
other tenants keep their original references. Claim acknowledgement prevents an
older runner from substituting the Stripe ID. Deploy this additive backend before
the host; never backfill provider references or clear submission fences.

Manual refunds are reconciled from signed Stripe events and exact provider
evidence. Partial, ambiguous, or conflicting evidence fails closed; absence is
never proof that a provider action did not happen. Operator procedure and
rollback order live in
[`runbooks/manual-refund-reconciliation.md`](runbooks/manual-refund-reconciliation.md).

## Email and inquiries

Paid-order receipts are attempted immediately after the order is recorded, before
print fulfillment. Customer and owner acceptance are recorded separately; email
failure leaves fulfillment running and requests a webhook retry. Stable Resend
keys bound automatic retries to 23 hours; expired uncertainty needs operator
review. Legacy confirmation claims remain fenced to avoid duplicate receipts.

`/api/contact` validates Turnstile through the managed Worker, then creates the
Convex inquiry before attempting the owner notification. Notification failure
cannot erase the saved inquiry. Direct public writes to `inquiries.create` are
rejected.

Invoice, quote, and contract emails freeze their recipient, subject, HTML,
plain text, portal capability, provider key, and tags in a durable Convex
attempt. A per-document open-attempt fence converges tabs and retries. Provider
acceptance, definite failure, uncertainty, and operator resolution are distinct
states. Browser recovery receives a sanitized, private/no-store projection.

## Convex and package release

Convex public functions validate arguments, derive authenticated identity, and
check stored tenant membership. Webhook functions require their purpose secret.
Queries use indexes and bounded reads. Node-only SDK work belongs in `"use
node"` actions; database changes remain in queries or mutations.

Generated Convex files are never edited by hand. Read
`packages/crm-api/convex/_generated/ai/guidelines.md` before Convex work and use
the sanctioned code-generation flow. Public schema or function changes require
a Changeset and a mixed-version-safe rollout.

Package publication, exact-version host adoption, and runtime deployment are
separate approval gates. The ordered procedure and per-runtime rollback paths
are in [`runbooks/package-release-and-adoption.md`](runbooks/package-release-and-adoption.md).

## Documentation

- `AGENTS.md` — canonical repository rules and checks.
- `docs/ARCHITECTURE.md` — concise current ownership and dependency map.
- `docs/contracts/` — stable cross-boundary behavior and invariant evidence.
- `docs/runbooks/` — current operator procedures and incident response.
- `docs/migrations/` — completed migration narratives and source-bound records.
- `docs/archive/` — superseded historical context only.
- Package READMEs — package-specific consumption and release instructions.

Update the smallest authoritative document when a boundary changes and link to
it instead of copying the workflow into multiple files.

The latest production verification and explicit deferred outcomes are recorded
in
[`migrations/architecture-retrofit-verification-2026-09-03.md`](migrations/architecture-retrofit-verification-2026-09-03.md).

### Durable completed-commerce intake

The additive `commerceIntakeInbox` owns accepted checkout replay independently of
Stripe redelivery. Receipt insertion and the initial mutation wakeup share one
transaction; that mutation claims a lease and schedules both watchdog and private
hub callback atomically. The callback reuses existing order/receipt/print fences
and checkpoints against persisted evidence. New acceptance is disabled by default;
accepted IDs are always guarded before synchronous fallback. Creator-only status
and audited recovery live at `/admin/platform/intake`. See
[`commerce-event-inbox.md`](contracts/commerce-event-inbox.md) and the
[operating runbook](runbooks/commerce-intake.md) for release order, exclusions,
retention and rollback requirements. Shipping these paths is not activation.

## Repositories

| Repository | Responsibility |
|---|---|
| `angelsrest` | Public site, platform hub, Convex/package owner, composition root |
| `admin-dashboard` | Source for the shared `@jessepomeroy/admin` package |
| `gallery-worker` | Independent delivery-gallery and CMS-media Worker runtimes |
| `reflecting-pool` | Archived for now; retained tenant compatibility context, outside active work unless explicitly requested |

Cross-repository contracts land in the owning upstream first, then flow to each
affected consumer with repository-specific checks.

### Optional Gmail correspondence

Inquiry and CRM client correspondence can opt into the shared Gmail UI. Convex
owns record-bound conversations, mailbox history cursors, drafts, private file
metadata and durable send attempts. Node actions own Google transport and
encrypted refresh credentials; SvelteKit owns site-authorized OAuth/private-file
adapters and authenticated Pub/Sub push verification. The shared admin does not
own provider secrets. Google sign-in and optional Gmail permission are separate;
connecting a business mailbox never grants admin identity or site membership.
Existing-thread association requires a reviewed, identity/record/mailbox-bound
snapshot; the correspondence queue never infers record ownership from mail.
Pilot imports expire after 30 days with unresolved-send holds. Export, erasure,
stopping synchronization, Google sign-in unlinking and provider revocation are
separate operations. Pilot provider access and recipients require explicit
server-side allowlists. These controls do not establish production launch approval.
See [Gmail synchronization](runbooks/gmail-synchronization.md) for boundaries,
recovery behavior, local verification and the remaining production gates.
