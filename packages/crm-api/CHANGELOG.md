# @jessepomeroy/crm-api

## 8.0.0

### Major Changes

- b3f33bd: Remove the first-generation single-print catalogue API. No current host, shared admin release or client site calls it, and on 2026-12-25 production and staging held no V1 product or revision rows.
  
  Removed functions, all replaced by the function of the same name in `catalogProductGraphs`:
  
  - `catalogProducts.createDraft`, `saveDraft`, `discardDraft`, `getEditorState`, `listForEditor` and `remove`.
  
  Admin 7 dropped its V1 editor. Admin 3.41.6 (archived Reflecting Pool) still contains it, but always picks `catalogProductGraphs` first.
  
  There is no schema change. The `catalogProducts` tables are still the V2 store, and V2 functions still refuse any row without `graphVersion: 2`.

### Minor Changes

- e10d834: Add `catalogProductGraphs.listShopCards`: the products on sale now, with only what a shop index shows (title, address, picture, starting price, shop order and, for a print set, its description and first two pictures). At 40 products it returns about 11 KB instead of about 165 KB. The order matches `listPublished`.
  
  A site can now publish 100 products instead of 40. `listPublished` keeps its arguments, its result and all its checks, and also accepts 100. Because it reads every photo and private file in one query, publishing past 40 products is refused with the existing "Catalog public product limit exceeded" error if the shop would become too big for that query.
  
  Deploy this backend only after the Angels Rest site that no longer stops at 40 products is live. There is no schema change.

### Patch Changes

- ec26cfb: Move the shared login server to Better Auth 1.7 and refresh the linked Google account
  by its own id, which 1.7 requires. The generated API is unchanged; deploying the shared
  Convex backend remains a separate step.
- a285f44: Save only what changed when a blog post draft is edited. An unpublished draft is updated in
  place instead of being copied on every save, so a much-edited post can still be permanently
  deleted. Published versions are still never modified, and each save still returns a new
  revision id. Adds the optional `latestSaveId` field to `contentRevisions`.
- 7ac5998: A client search or tag filter looks through up to 500 clients in its first request instead of 50. Older clients appear at once and "continue search" is rarely needed. Installed admin versions need no change; deploying the shared Convex backend remains a separate step.
- d7480f7: Stop counting wrong tries at an earlier gallery password once the photographer sets a new
  one, so the new password works at once instead of after the 15-minute lockout. The generated
  API is unchanged; deploying the shared Convex backend remains a separate step.
- 26fef53: Save only what changed when a portfolio gallery draft is edited. An unpublished draft is
  updated in place instead of being copied on every autosave; published versions are still
  never modified, and each save still returns a new revision id. Adds the optional
  `latestSaveId` field to `portfolioGalleryRevisions`.
- fb839df: Build and check the package with TypeScript 6. The published API is unchanged.

## 7.0.1

### Patch Changes

- 2e80f38: Platform functions no longer load Better Auth on every call. Creating a client login, the one operator step that needs it, moves to its own internal mutation in the same transaction, so a failure still leaves no tenant or login behind. The published `api` surface is unchanged; the generated `internal` types gain that mutation.
- af680f6: `galleries.reorderImages` now writes only the images whose order changes. The
  admin grid sends every image on each drag, so moving one image 10 places in a
  2,000-image delivery gallery wrote 2,000 rows and now writes 11. Every image is
  still checked against the first image's site before any write, and the arguments
  and result are unchanged.
- 2e4db66: Resolve small favorites and selected delivery-gallery downloads in one call instead of scanning the gallery 48 rows at a time, and page larger download selections 500 rows at a time. Arguments, return shape, file order and recipient checks are unchanged, and a scan already in progress continues from its cursor.
- 02f3546: The minute Gmail catch-up now checks a quiet mailbox every five minutes instead of every minute, but only while its push notices are proven to arrive: a notice has come in since the watch was last renewed, and the last run succeeded. A mailbox with an unproven or expiring watch, a failed run, unfinished work, or a notice or send in the last five minutes keeps its one-minute checks. A change found before any notice announced it, or a notice whose run could not cover it, clears `lastNoticeAt` and brings back one-minute checks until a notice is covered. One lost notice can delay mail by up to five minutes plus the run. While push is proven, `policy.staleAfterMs` in the Gmail queries and the matching limit in `queueSend` are seven minutes; otherwise they stay at two. Sends still sync before they submit. No schema or public argument changes; `policy` gains `quietSyncMs`, `quietStaleAfterMs` and `activeMs`.
- 7328cc3: A Gmail sync that finds no new mail now finishes in one mutation instead of six further calls. The mailbox no longer looks like it is recovering during those runs, so an open conversation does not pause sending. Runs with new mail, recovery and the schedule are unchanged. The published `api` surface is unchanged; the generated `internal` types gain `gmailState.finishEmptySync`.
- b9c3f66: The minute retention run reads only Gmail conversations that have expired or whose erasure was interrupted, instead of every stored conversation. A run with nothing due is one call and no documents. The 30-day deadline, unresolved-send holds and erasure stages are unchanged. Adds the `gmailConversations.by_deletingAt` index, which Convex fills during deploy; existing rows need no migration. The published `api` surface is unchanged; the generated `internal` and `dataModel` types gain the run's arguments and the index.

## 7.0.0

### Major Changes

- cfc8cf2: Remove Convex functions that no current host, shared admin release, client site or Worker calls. Each was checked against the hub, Admin 7, Queen Worm, Reflecting Pool and the gallery Worker before removal.
  
  Deploying this backend requires only that no deployed consumer calls a removed function, which held on 2026-11-11. Installed admin builds 6.16.2 (Queen Worm) and 3.41.6 (archived Reflecting Pool) call none of them. 6.16.2 only binds the `emailLog.create` reference without calling it, so it keeps working at runtime. A host must be on `@jessepomeroy/admin` 7.0.0 or later before it adopts these crm-api 7 types, because admin 6.x's standard API type still names `emailLog.create`.
  
  Removed functions:
  
  - `orders.claimPrintFulfillment`, `claimPrintFulfillmentV2`, `claimPrintFulfillmentV3`, `claimPrintFulfillmentV4`: replaced by `claimPrintFulfillmentV5`. V5 still resumes rows admitted under version 4.
  - `orders.completePrintFulfillmentSubmission`: the result path for unversioned claims. Versioned work completes through `reconcilePrintFulfillmentSubmission`.
  - `orders.claimAutomatedFulfillmentRefund`: replaced by `claimAutomatedFulfillmentRefundV2`.
  - `orders.completeAutomatedFulfillmentRefund`: always threw. Use `recordAutomatedFulfillmentRefund`.
  - `orders.claimFulfillmentFailureNotification`: always returned `false`. Replaced by the V2/V3 leased claims.
  - `orders.claimShipmentEmailNotification`, `orders.recordShipmentEmailDelivery`, `orders.getByLumaprintsOrderNumber`: deprecated site-admin shipment exports. Shipment intake uses the connection-scoped V2 lease.
  - `orders.classifyRefundTarget`: never had a caller after the read-only slice that introduced it.
  - `orders.catalogCommerce` (internal): replaced by `catalogCommerceHttp`, which the HTTP route uses.
  - `orders.getNextOrderNumber`: order numbers are assigned inside `orders.create`.
  - `platform.updateStripeConnectedAccount`, `platform.setStripeConnectedAccount` (internal): always threw. Accounts are bound only through verified onboarding.
  - `catalogPrivateAssets.resolveEditorUpload`: no caller. The editor reads verified uploads through the journal status route.
  - `catalogProductGraphs.getRetirementEligibility`: no caller. Product deletion uses `remove` and the cleanup listings.
  - `commerceClosure.getProtocolCutoffForInventory`: its only callers, the inventory route and script, were retired in #436.
  - `crm.listClientsPaginated`: replaced by `listClientsWithTags` and `scanClientsWithTags`.
  - `galleries.getBySlug`, `galleries.listByClient`: no caller. Delivery galleries are read by ID, through the site list, or by portal token.
  - `galleries.logDownload`, `galleries.getDownloadStats`: no caller, and the `galleryDownloads` table was empty.
  - `kanban.getBoardConfig`, `kanban.reorderColumns`: no caller. The board uses `listBoardConfigs` and the other column mutations.
  - `mediaAssets.get`, `mediaAssets.listBySite`: replaced by `getManyForEditor` and `listForEditor`.
  - `mediaAssets.verifyImportTargets` (internal): a gate for the retired media import. No runner remains.
  - `portal.listTokens`: no caller.
  - `blogContent.getPublishedBySlug`, `blogContent.resolvePublishedSlug`, `blogContent.listPublished`: no host has author or category pages. Published posts still embed author data.
  - `postContent.listPublished`: replaced by `listPublishedPage`.
  - `portfolioGalleries.listPublished`: replaced by `listPublishedSummaries`, `listPublishedNavigation` and `listPublishedWithPlacements`.
  - `emailLog.list`, `emailLog.create`: Admin 7 no longer binds them. `documentEmailAttempts` still writes the `emailLog` table.
  
  Schema changes:
  
  - Removed the empty `galleryDownloads` table and its two indexes. The `galleryImages.downloadCount` field remains.
  - Removed the `orders.by_lumaprintsOrderNumber` index, which only the deprecated shipment exports used.

### Patch Changes

- 8e61ecf: Drop 42 unused database indexes and retire two finished migrations. The hourly
  business-record search backfill cron, its internal mutations and the
  `businessSearchMigrations` table are removed; every record writer already
  maintains `searchText`. Dashboard statistics now require maintained revenue
  totals and no longer fall back to scanning historical orders: a site without
  `ready` totals gets an explicit error. New sites without orders start `ready`,
  and the internal `orders.seedEmptyDashboardTotals` migration seeds existing
  empty sites. The public `api` surface and the `getStats`/`getStatsForDay`
  return types are unchanged; the generated `internal` and `dataModel` types drop
  the removed internal mutations and the `businessSearchMigrations` table.

## 6.15.2

### Patch Changes

- Updated dependencies [78652e3]
  - @jessepomeroy/print-catalog@0.4.0

## 6.15.1

### Patch Changes

- 4df96ca: Share private-catalog fact projections without changing receipt identities, validation or transaction boundaries.

## 6.15.0

### Minor Changes

- 903fbf6: Add bounded, authorized client-workspace summary reads for invoices, quotes,
  contracts and delivery galleries. Existing client/site relationships and area
  permissions remain authoritative; no mutations or schema changes are introduced.
- 3467ab6: Add optional, allowlisted `clearFields` to `crm.updateClient`, preserving omitted-field updates and stored-site authorization. Deploy this receiver before adopting Admin consumers that emit explicit clears.
- 2af5adc: Add the partial-payment invoice count to the bounded dashboard summary so outstanding counts cover the same draft, sent, overdue and partial statuses as pending balances. Existing fields, amount validation, tenant authorization, 200-document limit and truncation metadata remain unchanged.
- 5876a64: Add an authorized, bounded client-filter scan preserving name/email substring
  matching and selected-tag membership across continuation batches. Existing list
  reads are unchanged; deploy the new reader before opting in Admin consumers.

### Patch Changes

- 3fd9b73: Reject delivery gallery portal capabilities when their gallery is unpublished, archived or expired, keeping image authorization consistent with gallery metadata access.
- 7a7c1b9: Clarify the established-session JWT issuance used with the compatible Convex auth
  component security patch. The generated API and component schema are unchanged;
  auth-runtime deployment remains a separate rollout step.

## 6.14.0

### Minor Changes

- fcb4667: Add tenant-authorized Gmail conversations with durable sync, drafts, private attachments, and uncertainty-safe sending. Add reviewed existing-thread association, correspondence workflow queries, recovery evidence, authorized export and bounded erasure, record-deletion guards, and the approved 30-day pilot retention policy with unresolved-send holds. Pilot mailbox/recipient allowlists fail closed. Google sign-in remains independent; production and live-pilot activation require the runbook gates.

## 6.13.1

### Patch Changes

- e95d3aa: Admit the reviewed Sharp 0.35.5/libvips 8.18.7 decoder pair before the image-inspector security rollout while preserving the previous exact pair for retained receipts and overlapping deployments. Reject mixed and unknown pairs. Update the compatible authentication, Convex, image-processing, and verification dependencies.

## 6.13.0

### Minor Changes

- bf955bf: Add cursor-based business record access, durable inquiry notification jobs, delivery upload checkpoints, and explicitly activated recurring invoice draft schedules. Deploy the additive schema, search backfill, runner configuration, and matching Worker before enabling new Admin capabilities.

## 6.12.0

### Minor Changes

- 7fd1934: Use Basic/Full tiers for shared client permissions, including commerce and proofing,
  with backend enforcement that preserves issued recipient links. Export shared
  policy and invoice amounts. Add complete gallery manifest pagination helpers
  shared by hub and spokes.

## 6.11.0

### Minor Changes

- 4036220: Add private, revision-bound draft projections for real-site previews; inquiry-to-client links and follow-up tracking; immutable delivery-gallery selections with editing notes and owner notification flags; collection navigation summaries; and merchant-fulfilled zines throughout the catalog and checkout contracts.

## 6.10.0

### Minor Changes

- d5ca0b3: Add filtered delivery-gallery pagination and replay-safe file registration. File removal can supply the authorized site to retry an already-completed deletion without losing its cleanup target.

## 6.9.0

### Minor Changes

- 5ded736: Add public numbered Blog pages with total counts and next-page availability. Each response retains the twelve-summary joined-read limit, and the existing first-page query remains compatible.

### Patch Changes

- 3abb251: Allow operator-configured catalog upload origins to use a custom domain while retaining the stable tenant identity and storage paths. Reject duplicate origins and malformed registries, and verify custom-domain authentication through the existing trusted-origin configuration.

## 6.8.1

### Patch Changes

- 3cc5517: Bind scheduled hub callbacks to their production or isolated staging backend, and add guarded operator setup for the permanent staging deployment.

## 6.8.0

### Minor Changes

- 4d5e4b7: Add a disabled-by-default durable commerce inbox with transactional deduplication, leased dispatch, persisted completion checks and creator-audited recovery.

## 6.7.1

### Patch Changes

- 1fd8336: Extract transaction-local checkout routing and order tenant checks for background intake while preserving existing orders API names, authority checks and replay behavior.

## 6.7.0

### Minor Changes

- f47f643: Store bounded operator-imported release evidence and expose creator-only release status for the platform view. Imports reuse the release-record validators, preserve earlier observations, and atomically reject concurrent or conflicting changes.

## 6.6.0

### Minor Changes

- 0baec3a: Add a creator-only client setup status query for reconciling interrupted provisioning against the exact tenant and stored administrator identity without changing credentials or creating a replacement client.

## 6.5.1

### Patch Changes

- 87fbeea: Return portal action tokens with their validated document identifier without a double type assertion, preserving token ownership and replay checks.
- a645d54: Check subscription update fields against the platform-client document contract instead of an unrestricted dictionary. Runtime behavior and the public API are unchanged.

## 6.5.0

### Minor Changes

- a9f2391: Add site-authorized inquiry pagination with indexed status filtering and bounded reads, allowing admin consumers to reach older inquiries without increasing the legacy list limit.

## 6.4.0

### Minor Changes

- 501ce7f: Add bounded portfolio index projections, atomic authorized board reordering, and compact invoice/quote dashboard summaries.
- 501ce7f: Add authorized delivery metadata pages and resumable preview-index preparation;
  preserve RAW companions across pages. Maintain per-currency order totals with a
  resumable, independently reconciled historical backfill and day-sensitive query.
  The host must prepare existing gallery indexes before adopting pagination.

## 6.3.1

### Patch Changes

- 4b7db93: Make publishing a portfolio gallery restore its public visibility atomically,
  including when republishing the same saved revision after hiding it. Existing
  authorization, draft checks, and public asset validation remain in place.

## 6.3.0

### Minor Changes

- a198818: Add tenant-scoped catalog file cleanup, expired-upload cleanup, unused product deletion, and inquiry removal. Fence deleted asset reuse and delayed checkout requests; retain assets referenced by immutable catalog history or production snapshots. Keep storage cleanup manifests and completion behind the existing per-tenant server deletion authority.
  
  Add reference-protected content history cleanup, orphan web-media cleanup support, and creator-controlled offboarding with 90-day retention and an explicit early-erasure choice for eligible CRM records. Preserve accepted quotes, signed contracts and payment/linked invoice history. Provider shutdown and complete tenant/account erasure remain separate operator work.
  
  Withhold published tenant content and new catalog checkout resolution immediately on offboarding, while preserving historical records and paid-service processing. Availability resolves retained tenant aliases.
  
  Add authenticated, paginated website-content export projections for current published/draft revisions and registered web/private media. Preserve portable relationships and exclude actor credentials, customer records and storage keys. The companion operator exporter and CMS media Worker byte transport require coordinated rollout.

## 6.2.0

### Minor Changes

- 0299ae1: Admit explicitly registered client origins for private catalog editor uploads while freezing each operation's tenant, origin, and declaration across retries. Requires the matching CMS Worker tenant-origin registry before activation.
- ea1f589: Retain immutable invoice checkout snapshots across amount and tax edits. Credit
  verified payments exactly once against the current balance, preserve partial
  payments and overpayments, and reject cross-tenant or conflicting payment
  evidence. Add checkout preparation and return the authoritative invoice from
  updates. Invoices with checkout/payment history must be retained instead of
  deleted.
  
  Deploy the additive Convex changes before the matching hub checkout/webhook
  handlers. Legacy handlers remain compatible when their saved fingerprint proves
  the issued amount; ambiguous historical sessions need verified payment evidence.
  See `docs/runbooks/invoice-payment-revisions.md` for rollout and recovery limits.

## 6.1.0

### Minor Changes

- 9d3a112: Add creator-authorized client login provisioning that atomically creates the tenant, hashed Better Auth credential and scoped stable membership. Preserve existing users and passwords.

## 6.0.0

### Major Changes

- dd4b7e3: Replace unverified Stripe account assignment with a durable creation attempt and
  atomic, unique account binding. The new onboarding protocol requires creator
  membership and hub server authority, freezes tenant/provider request identity,
  and refuses changes to the Stripe platform or test/live environment.
  
  Direct account assignment through createClient, updateClient, seedClient,
  updateStripeConnectedAccount, and setStripeConnectedAccount is no longer
  supported (an unchanged value on updateClient remains a no-op). Coordinate the
  hub adoption while onboarding is disabled; old onboarding hosts are incompatible.

### Minor Changes

- 4c6f40f: Capture immutable expected financial amounts before new client Checkout creation. Validate quantities, unit prices and the print-only application fee against the original catalog reservation; retain tenant, platform, connected-account and environment identity. Transfer the record to the matching paid order and require host acknowledgement before Stripe creation. Preserve hub/invoice protocols and historical recovery without inventing original fee evidence. Backend-first adoption and client acceptance are required; no actual fee reconciliation or refund execution is enabled.
- 8114d7d: Add explicit version-2 commerce registries pinned to stable tenant identities.
  Retain version-1 controls and original admitted-work recovery while validating
  new reservations, Checkout admission and first provider submission against the
  activated tenant.
- f4c98fa: Add immutable tenant-bound LumaPrints connection identity with hub-authorized reads and creator-plus-hub verified registration. Preserve historical supplier identity independently of current selection; do not store credentials or activate fulfillment.
- 7a791b0: Add optional saved LumaPrints connection context to reservations and paid orders.
  Transfer only the bound, verified identity; preserve it on replay; require workers
  to acknowledge it before provider work. Scope supplier-number ownership by
  connection while keeping legacy shipment intake limited to central orders.
  No checkout producer captures client supplier context yet.
- 941135b: Add creator-authorized supplier setup target resolution and an optional observed
  tenant acknowledgment on verified connection registration. The host can verify
  the intended store before binding while rejecting tenant changes during that read.
- 25e77ac: Scope shipment claims, notification leases and receipt reconciliation to the saved
  LumaPrints connection. Optional context preserves legacy central callers while
  requiring complete immutable ownership for client supplier work.
- abf44df: Require current full-dashboard Stripe bindings and fresh payment readiness for new client checkout creation. Pin captured fulfillment before payment, verify supplier ownership and admission, and resolve payment ownership through verified tenant aliases while preserving original recovery and refund identities.
- e8b6bec: Authorize verified client site administrators alongside creators for Stripe setup target reads and hub-mediated attempt/binding writes. Retained tenant aliases resolve to the same authorized client, including verified invitation identity claims after a domain rename; the hub secret and immutable binding protocol remain required. Adopt with the gated client setup host; deployment and activation are separate steps.
- 29a346c: Add opt-in tenant supplier capture to authenticated checkout reservations. Freeze
  the current immutable supplier with the print input, retain protocol and supplier
  identity on replay, and return the saved non-secret context for host pre-payment
  configuration checks. Existing reservation callers keep their exact response.
- bff383c: Add tenant-authorized guided client refund operations with original-order allocations, exact print-only fee returns, durable provider recovery and supplier/automatic-refund coordination. The host flow remains disabled until the additive backend and rollout gates are approved.
- 73e3cd0: Preserve individually verified full and partial client refunds against their original checkout identity, including pre-order observations, late status changes, leased recovery and tenant-authorized bounded reads.
  
  Authorize refund and application-fee projections through the original financial tenant, retaining access after verified domain changes without changing legacy site authorization.
- bb9d041: Add verified, hub-owned Stripe connection status storage with tenant-authorized reads, fresh refresh claims, stale/expired-response rejection, and terminal disconnection. Preserve immutable payment-account ownership and refuse implicit reconnection. This is the storage contract; status producers and activation follow separately.
- 74653b9: Retain verified Stripe account ownership independently of the active checkout
  account. Binding records the immutable client, tenant, attempt, platform, and
  mode atomically. Old accounts cannot be reassigned across tenants after their
  active selection is removed.
  
  Historical event routing, accepted Checkout retries, and refund reconciliation
  retain the original provider account. New Checkout admission still requires the
  current selection. Deploy the reader/writer together before any future account
  replacement or offboarding; retain history records on rollback. No account
  replacement endpoint, live mutation, or provider-access grant is introduced.
- b27b450: Verify original client application fees with bounded, account-scoped provider reads, durable reconciliation state, and an authorized per-order projection. Preserve expected fee amounts separately from provider observations.

### Patch Changes

- f924b77: Validate and normalize operator-created platform client names, domains and admin email addresses before assigning tenant identity.
  
  Return duplicate website conflicts as application errors so the operator can recover in production.
- acc63a7: Share the 5% print-subtotal policy across direct, cart and signed client checkout. Use validated print/print-set catalog kinds and trusted integer amounts/quantities; exclude other products, shipping and tax. Preserve fee-free hub checkout and service invoices. No historical fee rewrite, refund execution or client activation is included.

## 5.3.0

### Minor Changes

- 08b1da2: Expose the authenticated delivery-gallery upload policy. Only stored Angels Rest creator membership receives all-file uploads; website clients retain the media policy.

## 5.2.0

### Minor Changes

- ee8d283: Expose an authenticated, read-only query for the existing prepared artwork of
  an unresolved Angels Rest print submission. The query enforces stored site
  membership and bounded frozen-order, completed-job, and JPEG-artifact checks;
  it does not mutate order, job, or source state or authorize a fulfillment retry.
- 21056bc: Freeze readable LumaPrints references for newly enrolled Angels Rest print orders and require compatible runners to acknowledge the saved provider identity. Existing orders retain their original references. Deploy the additive Convex backend before the opting-in host; retain compatible consumers for already-written references.

## 5.1.0

### Minor Changes

- 025ede2: Retain optional body-managed excerpt metadata across draft revisions so compact editors can refresh generated summaries after failed publication or reload without changing custom summaries. Preserve marker-free v1 checksums and public response shapes.
- eae224d: Apply CRM category/status filters through indexes before bounded selection and
  support the same status filter in the paginated list. Report a truncation flag
  when CRM statistics reach their bounded scan limit so consumers can label partial
  totals explicitly.
- 38579d8: Add bounded paginated CRM client rows with tenant-scoped tags for the shared Admin.
- be7812e: Add webhook-only receipt checkpoints independent of print fulfillment, with separate customer and owner acceptance and bounded idempotent retries.
- 6e457be: Select unread CRM document transitions using indexed action timestamps, and record declined/overdue transitions.
- 6dd19c4: Allow explicitly owner-authored blog posts to resolve their byline from the same site's published Site Settings. Preserve existing author references, public response shapes, and legacy revision checksums. Deploy the additive backend before enabling compact blog authoring in a host.

### Patch Changes

- 7cea0cd: Retain original descriptors and versioned artifact checkpoints for frozen print jobs. Deploy before enabling the host frozen-v1 protocol.
- d539d36: Allow verified manual refunds after a blocked print job without weakening refund ownership or provider submission safeguards. Preserve refund state when a late job failure arrives.
- 566f396: Finish deleting tag assignments in bounded scheduled batches when a tag has more
  than 500 assignments. Remove the tag immediately to prevent new assignments while
  cleanup completes, preserving site authorization and unrelated tags.
- 314551c: Replace the unused generic tenant-query dispatcher with concrete invoice, quote and contract list reads, preserving authorization, indexed status filtering and the 200-row cap.
- b42b1a7: Write client activity through a schema-typed internal helper instead of dispatching a nested mutation. Preserve callers' authorization, activity payloads and transaction behavior.
- 483c29b: Allow frozen provider options in print-job source checkpoints. Deploy the additive backend before opting new checkout reservations into frozen input.
- 56dee23: Checkpoint paid print preparation outside the webhook time limit with leased, scheduled jobs and source-level progress. Preserve provider submission fences and allow new-job reconciliation through its existing 24-hour window.
- 4766aa3: Support positive fractional invoice quantities with per-line cent rounding, rounded tax, and finite safe-cent validation on invoice creation, numeric edits, and quote conversion. The host portal and invoice checkout use the same arithmetic; no stored invoice migration is performed.
- 4629f44: Add opt-in reservation-time print instructions with immutable artwork/finish identity and a distinct paid shipping recipient. Preserve existing reservation and order behavior until a host explicitly adopts the new input. Share the existing provider product-option mapping without changing its output.
- 40f88e0: Consolidate Post revision preparation while preserving v1 checksums, stored headers and retry behavior.
- 06de47b: Retire historical private-catalog migration receipt ingress and internal wrappers while preserving current editor admission and accepted-asset identity.
- d2aa4f9: Share document advancement after accepted email delivery while preserving completion and operator-resolution policies, terminal statuses, and original sent timestamps.
- 0e07bb9: Share active singleton revision traversal in the content store for About, Modeling and Site Settings media deletion checks. Preserve revision ownership, active draft/published pins, retained-history behavior and completion rechecks.
- Updated dependencies [4629f44]
- Updated dependencies [3779f04]
  - @jessepomeroy/print-catalog@0.3.1

## 5.0.1

### Patch Changes

- 22ca9d4: Support terminal local cancellation of unresolved print fulfillment.
- 97e7eac: Honor published product fulfillment modes when creating and replaying checkout orders.
- 89ba937: Keep LumaPrints queue receipts provisional until the provider confirms the order.

## 5.0.0

### Major Changes

- 0105b88: Retire the executable Sanity migration and compatibility API surface now that
  Angels Rest content, checkout, fulfillment, and downloads are Convex-only.
  Remove the unused platform-client Sanity project field while preserving inert
  provenance accepted on already-migrated Convex records.

### Minor Changes

- 1c08b3a: Add stable opaque tenant IDs, verified domain/origin aliases, and a mixed-version
  tenant routing resolver while retaining existing `siteUrl` contracts.

### Patch Changes

- 1c29dc6: Persist verified tenant identity on new orders and accept optional tenant fences
  for checkout routing and print-provider commands.
- 9a0028b: Expose stable tenant identity to new Stripe checkout and webhook routing while preserving site URL compatibility for unclaimed tenants.
- 09f4225: Remove empty historical migration modules and regenerate the Convex API binding
  without their stale module entries.
- 7ad4831: Regenerate the published Convex API binding after adding the tenant-context
  module during AR-08 Stage A.
- dd289b0: Allow durable checkout reservations and admissions to retain an optional verified tenant ID alongside the compatibility domain.

## 4.1.2

### Patch Changes

- 1cd1fb2: Retire completed incident, shipment-observer, and development-only operator interfaces; reserve deleted portfolio gallery identities; and allow media cleanup once only immutable history references an asset.

## 4.1.1

### Patch Changes

- a5a4873: Accept Better Auth's signed custom email-verification claim when binding stable admin identities.

## 4.1.0

### Minor Changes

- e82625b: Add verified stable-identity claims for tenant administrators while retaining a bounded legacy membership read for the staged R12 migration.

## 4.0.1

### Patch Changes

- 774b1dd: Index and bound the published Catalog Graph V2 read path, enforce the public
  catalog capacity on first publication, and keep disabled product kinds visible
  to tenant administrators so they can be safely unpublished. Bound catalog
  commerce envelopes to fulfillment-required media without presentation copy so
  maximum print-set checkout and paid-fulfillment responses remain within the
  authenticated resolver contract.

## 4.0.0

### Major Changes

- 153155e: Add the tenant-scoped document email delivery and operator-recovery journal,
  quote-validity enforcement, and idempotent quote and contract portal actions.
  Add `portal.getPublicByToken`, which returns explicit client-safe invoice,
  quote, and contract projections that omit database IDs, provider checkout
  state, CRM fields, client email, and stored signature evidence. Current Angels
  Rest hosts use this final safe query.

  The rollout used a backend-widen, then host, then narrow sequence. Stage A kept
  deprecated `portal.getByToken` on its exact raw 3.x document shape while current
  hosts moved to `getPublicByToken`. After that host cutover, Stage C narrowed the
  invoice, quote, and contract branches of `getByToken` to the same client-safe
  projection. Gallery delivery retains its existing raw result shape.

  Terminal receipt reloads require a token-local atomic quote or contract action;
  legacy used-only and administratively revoked capabilities fail closed.
  Accepted replacement delivery revokes every prior matching portal capability,
  with a bounded per-document history that is enforced before provider work.

## 3.3.4

### Patch Changes

- 0df0390: Retire completed internal Portfolio migration writers while preserving pinned restore support.

## 3.3.3

### Patch Changes

- ed9e689: Retire completed Site Settings attestation, import, and publication entrypoints while retaining pinned restore recovery.

## 3.3.2

### Patch Changes

- be663fc: Retire completed internal About and Contact migration writers while preserving pinned restore support.

## 3.3.1

### Patch Changes

- 9ba88ef: Retire completed internal Blog migration writers while preserving pinned restore support.

## 3.3.0

### Minor Changes

- 5ade082: Add the authenticated, normalized commerce cutoff projection required by the
  R4 complete-history Checkout Session inventory.

## 3.2.0

### Minor Changes

- b8bc5ea: Add the dormant tenant-scoped commerce closure protocol, durable Checkout Session admissions, monotonic purpose controls, and provider fulfillment V4 admission fencing.

## 3.1.0

### Minor Changes

- 21d0cc7: Add the site-admin `classifyRefundTarget` query. It uses one bounded tenant scan and returns only closed target and historical-relation classes.
- 1bb509f: Harden Stripe processing-fee accounting with provider-bound provenance, application-fee isolation, explicit lifecycle state, currency-grouped statistics, safe minor-unit validation, and honest unknown-fee reporting.

### Patch Changes

- 64f5c60: Require canonical tenant-scoped order numbers and reject retained order-number collisions during order creation.
- dc50d81: Permit an explicitly authorized owner-test order reset to retire unresolved print submissions while preserving every other reset fence.
- 4f7880d: Retain checkout replay tombstones when an owner-approved bounded reset removes disposable tenant orders.
- 6a18041: Classify a stopped tenant reset with bounded normalized live-effect classes without exposing order data.
- 16f7c2d: Add a bounded read-only provider investigation for multiple unresolved print submissions.
- 2f3fbe1: Select one fixed unresolved print-submission target for a bounded provider investigation while commerce remains closed.
- 20be393: Add normalized lookup-shape eligibility classification for the exact stopped multi-target conflict.
- 2f1d73d: Add normalized classification for stopped multi-target print-provider selection.
- ed64713: Add a bounded lookup-eligible provider observer with fresh exact-target rechecks.
- efbfb9c: Classify a stopped print-provider target selection with bounded normalized conflict classes.
- a9cc680: Keep order producers closed until ORDER_PRODUCERS_STATE has the explicit open value.

## 3.0.0

### Major Changes

- 9d2839b: Add the V3 print coordinator while preserving the exact V2 contract, make the deprecated site-scoped shipment exports admin-auth-only so webhook-secret callers are rejected, converge manual and automated refund updates safely, and make recovery and hub-owned notifications lease/idempotency based.

### Patch Changes

- df17996: Fence automated refund requests when Stripe acceptance is uncertain. Preserve existing V2 claim shapes while adding pre-send lease authorization and durable email-delivery uncertainty before the provider idempotency window expires.

## 2.36.2

### Patch Changes

- 28a5dfa: Remove the completed historical reservation closeout mutation and its incident-only evidence while retaining the audit tombstone schema.

## 2.36.1

### Patch Changes

- 9ee6c26: Pin the accepted historical order-confirmation claim in reservation closeout evidence while continuing to reject shipment-email state.

## 2.36.0

### Minor Changes

- c4434f7: Add an exact, auditable closeout for the accepted historical checkout snapshot reservation.

## 2.35.0

### Minor Changes

- ffd7741: Add durable one-use claims and immutable outcomes for provider-verified manual refund recovery.

## 2.34.0

### Minor Changes

- b91c6ac: Claim Stripe payment-failure customer email attempts atomically across webhook retries and overlapping destinations.

## 2.33.3

### Patch Changes

- c9010c4: Pin Stripe API clients and generated types to the live Snapshot webhook contract.

## 2.33.2

### Patch Changes

- 6fdc471: Add durable webhook-only reconciliation for full manual Stripe refunds and additive V2 fulfillment race fences.

## 2.33.1

### Patch Changes

- 5d43c88: Reduce public catalog list latency by loading each bounded product projection in parallel.

## 2.33.0

### Minor Changes

- f40d3c2: Add paid-download authority plus durable, replay-safe print fulfillment claims.

## 2.32.0

### Minor Changes

- 7018ad4: Add the authenticated exact-revision catalog commerce resolver contract.

## 2.31.0

### Minor Changes

- 1086df1: Add the default-off durable checkout snapshot reservation, paid-safe reconciliation, and session-first webhook routing foundation.

## 2.30.0

### Minor Changes

- 93e0d07: Add the optional immutable provider-neutral checkout snapshot contract to orders, preserving the first stored snapshot across session retries without changing legacy order or customer lookup shapes.

## 2.29.0

### Minor Changes

- 7cef75c: Add reversible catalog publication mutations with exact pointer/updatedAt CAS and monotonic server timestamps, plus bounded public reads governed by each tenant's enabled product kinds. Independently resubmitted stale or duplicate application mutations conflict without writing; Convex transport retries are the only exactly-once retry boundary, and clients reconcile ambiguous responses through current Editor query state.

## 2.28.2

### Patch Changes

- 8545d76: Add dormant pure catalog publication completeness validation and a public-safe V2 projection.

## 2.28.1

### Patch Changes

- 69a21f6: Remove the temporary internal catalog acceptance observer after finalized evidence capture.

## 2.28.0

### Minor Changes

- 5758d24: Add a temporary, CLI-only internal CMS acceptance observer with a hard-pinned bounded aggregate and an identifier-free completed-asset proof.

## 2.27.1

### Patch Changes

- 8494a71: Enforce a global single-flight lease for CMS editor inspection dispatch claims while preserving fenced retries, tenant-scoped stale reconciliation and one-shot terminal outcomes. Legacy leases without expiry now fail closed across tenants until their owner repairs or terminalizes them.

## 2.27.0

### Minor Changes

- 805fb92: Add the tenant-scoped durable private catalog editor upload journal, capability vault, and fenced storage/inspection outbox APIs. Require exact Gallery Worker prepare-response attestation, globally separate Convex authority credentials and raw capabilities, preserve post-upload recovery across upload-token expiry, and durably retry scheduled Stripe fee capture while authority configuration is invalid.

## 2.26.0

### Minor Changes

- d1b31f4: Add canonical exact-one editor upload operation binding across dedicated and retained historical
  receipt ingress, policy-derived private asset resolution, corrected paid ZIP inspection limits, and
  rollback-safe HTTP error classification.

## 2.25.1

### Patch Changes

- edc09db: Add the bounded internal snapshot and pre-mutation identity/decoder-policy guards used to verify the three-object private catalog schema-2 acceptance canary.

## 2.25.0

### Minor Changes

- 32d07c6: Add immutable target authority indexing and stable-ID V2 private catalog re-attestation over verified V1 targets.

## 2.24.0

### Minor Changes

- 5d22037: Add an opt-in V2 private catalog receipt contract for complete Sharp/libvips raster evidence while preserving V1 receipt identities and safe ZIP inspection compatibility.

## 2.23.0

### Minor Changes

- e414c13: Add an authenticated, revision-aware query for bounded, editor-safe private catalog asset candidates without exposing storage identity or capabilities.

## 2.22.0

### Minor Changes

- dc4ca2a: Add an authenticated, optimistic-concurrency mutation that replaces one existing private catalog draft relation with an already verified tenant asset while retaining immutable revision history.

## 2.21.2

### Patch Changes

- d22c4a8: Expose a read-only catalog graph retirement eligibility query that proves retained rows and cleanup candidates without deleting catalog assets.

## 2.21.1

### Patch Changes

- ecead9c: Fail closed when V1 catalog list rows no longer own their tenant-wide product key or slug indexes.

## 2.21.0

### Minor Changes

- 81a9a38: Enforce tenant catalog product-kind capabilities across V1 and V2 editor catalog reads, writes, imports, and draft operations.

## 2.20.0

### Minor Changes

- b6ef441: Add a validated server-owned catalog product-kind capability policy and an idempotent operator backfill path for platform tenants.

## 2.19.5

### Patch Changes

- 0bc655d: Bind private catalog receipt identities to the tenant and complete canonical asset set.

## 2.19.4

### Patch Changes

- acf17f1: Add purpose-separated, tenant-authenticated receipt coordination for atomic private catalog asset registration.

## 2.19.3

### Patch Changes

- 282c402: Preserve and validate each Sanity catalog asset's own identity and revision in migration manifests.

## 2.19.2

### Patch Changes

- 7a33649: Add a pure deterministic Sanity-to-V2 catalog graph candidate planner with exact target mapping, provenance, completeness, and tamper validation. The planner has no transfer, database, import, publication, or provider-switch execution path.

## 2.19.1

### Patch Changes

- 1d8a1c8: Flatten the catalog revision table's V1/V2 document union so Convex can evaluate and deploy the dormant V2 schema, with a regression check for unsupported nested top-level table unions.

## 2.19.0

### Minor Changes

- 626cc13: Add a dormant tenant-scoped V2 catalog graph with typed web media, private print-source, paid-file, print-set, and shop-placement boundaries while preserving the V1 single-print API.

## 2.18.1

### Patch Changes

- 613d0ba: Add a deterministic, read-only adapter and readiness contract for the complete
  Angels Rest Sanity catalog migration.

## 2.18.0

### Minor Changes

- e1717d3: Add a bounded tenant catalog summary query for private single-print authoring.

## 2.17.0

### Minor Changes

- 5e87061: Add a provider-neutral, tenant-scoped single-print catalog foundation with
  authenticated immutable drafts, integer-cent variants, and conflict protection.

## 2.16.0

### Minor Changes

- aaa09d7: Add the operator-only, fixed-batch Sanity Blog draft import with pinned source
  digest, atomic graph creation, explicit migration provenance, and zero-write
  identical replay verification.

## 2.15.0

### Minor Changes

- 5186e63: Add tenant-bound CMS media deletion completion with per-site server credentials,
  idempotent durable tombstones, and delayed-registration protection.

## 2.14.0

### Minor Changes

- aec4a29: Add recoverable Blog and Post content lifecycle mutations for unpublish, archive, and restore, hide archived documents from editor/public lists, and block supporting-content lifecycle changes while active Post revisions reference them.

## 2.13.0

### Minor Changes

- e9fad60: Retain published Author, Category, and Post slug history, require explicit old/new acknowledgement when publishing a URL change, and expose public-safe current-or-redirect slug resolvers for host-owned routing.

## 2.12.0

### Minor Changes

- f4ee466: Add tenant-scoped Post revision graphs with ordered rich-text blocks, media and technical-item placements, dynamic supporting-content references, SEO overrides, publication validation, and integrity-checked public reads.

## 2.11.0

### Minor Changes

- 71b510c: Add tenant-scoped Author and Category documents with immutable drafts, publication, public-safe reads, and active portrait deletion protection.

## 2.10.1

### Patch Changes

- 3eda417: Remove the retired decorative-image and per-page sharing-image fields from the strict CMS contracts after production data migration.

## 2.10.0

### Minor Changes

- 50fc142: Add the tenant-scoped Modeling page revision, media, publication, and public projection contract.

## 2.9.1

### Patch Changes

- 317d2e6: Remove the retired About portrait focal-point field from draft validation, stable serialization, and public projections.

## 2.9.0

### Minor Changes

- f1badd5: Add a tenant-isolated About page revision boundary with ordered, accessible portrait references and a public-safe responsive media projection.

## 2.8.0

### Minor Changes

- 8302705: Add the tenant-scoped Contact & Booking revision and publication boundary.

## 2.7.0

### Minor Changes

- 9b7f0f3: Add the typed Homepage Quote content slot and reusable tenant-scoped editorial revision store.

## 2.6.0

### Minor Changes

- 48740fa: Add a bounded, snapshot-consistent public portfolio projection with ordered placements and public-only media derivatives.

## 2.5.0

### Minor Changes

- e5e02ef: Add bounded editor-safe media library projections and tenant-scoped batch reads
  for portfolio placements.

## 2.4.0

### Minor Changes

- b32769e: Add tenant-scoped portfolio gallery drafts, immutable ordered placements,
  accessibility-gated publication, and public-safe portfolio reads.

## 2.3.0

### Minor Changes

- bf0b8e2: Add tenant-scoped CMS media assets with canonical Worker-key validation,
  paginated library reads, and a retryable usage-aware deletion lifecycle.

## 2.2.0

### Minor Changes

- 225aeea: Expose the opaque published Site settings revision ID and publication time alongside the public-safe payload for provider telemetry and rollback diagnosis.

## 2.1.0

### Minor Changes

- 103f7f1: Add a typed, tenant-scoped Site settings CMS foundation with immutable drafts,
  atomic publication, public-safe reads, and conflict protection.

## 2.0.0

### Major Changes

- 69023db: Remove the deprecated unauthenticated `orders.lookup` query. Customer order lookup must use the hub broker and the dedicated server-authorized `orders.lookupForCustomer` query.

## 1.9.0

### Minor Changes

- c8d9446: Add a dedicated server-authorized customer order lookup query with duplicate-order fail-closed behavior.

## 1.8.0

### Minor Changes

- af836dc: Add hub-owned, provider-global LumaPrints shipment claim and delivery checkpoint functions.

## 1.7.0

### Minor Changes

- 5a46272: Add durable pending, captured, and failed checkpoints for asynchronous Stripe fee capture, including delayed connected-account routing.

## 1.6.0

### Minor Changes

- 1cb077c: Add optional gallery password protection with server-side scrypt verifiers, short-lived access grants, throttled verification, and grant enforcement across gallery reads, favorites, previews, and downloads.

## 1.5.1

### Patch Changes

- 468c2a5: Disclose truncated unread counts and drain mark-read operations in bounded batches.

## 1.5.0

### Minor Changes

- c447b31: Add cursor-paginated message history and platform conversation queries.

## 1.4.0

### Minor Changes

- 45c37f9: Expose order-stat scan limits and truncation state so consumers can distinguish partial totals from complete all-time metrics.

## 1.3.7

### Patch Changes

- 7d9c037: Allocate quote numbers authoritatively inside quote creation and share one per-site document-number boundary with invoices.

## 1.3.6

### Patch Changes

- a448d89: Allocate invoice numbers authoritatively inside invoice-creation mutations, including quote conversion, with per-site counters that bootstrap from existing invoices.

## 1.3.5

### Patch Changes

- b376759: Add a webhook-authenticated commerce notification profile lookup for platform-account tenant events.

## 1.3.4

### Patch Changes

- 7206096: Require the shared server webhook secret for inquiry creation so public clients cannot bypass the host's contact-form validation and abuse controls.

## 1.3.3

### Patch Changes

- 15a5817: Expose durable print-fulfillment recovery state so webhook hosts can resume idempotent Stripe refunds without repeating LumaPrints submission.
- a675488: Declare the Stripe runtime dependency required by the shipped Convex fee-capture action so clean downstream installations type-check and deploy without relying on a host dependency.

## 1.3.2

### Patch Changes

- 2df47b6: Add shipment email delivery-state recording for LumaPrints webhook consumers.

## 1.3.1

### Patch Changes

- c07bb54: Reject duplicate LumaPrints order numbers in the legacy order lookup query instead of returning the first match.

## 1.3.0

### Minor Changes

- 2864720: Add an atomic LumaPrints shipment email claim mutation so spoke sites can avoid duplicate customer shipment emails across concurrent webhook deliveries.

## 1.2.0

### Minor Changes

- Add `galleries.listImageStorageKeys`, a tenant-scoped paginated query for
  gallery storage cleanup flows. This lets spoke admin dashboards delete all
  R2 objects for large galleries before removing Convex metadata.

## 1.1.0

### Minor Changes

- 23eef83: Add shared-Convex tenant hardening helpers: creator-role platform authorization, trusted-origin discovery from platform clients, and platform client role metadata.

## 1.0.0

### Major Changes

- 723c2a1: First published release. Re-exports the generated Convex API surface
  (api, dataModel, server) for spoke-site consumption. Replaces the
  pre-publish `link:` workflow with a versioned package on GitHub
  Packages.

  Phase 2 reframed to ship `.ts` source via the `exports` map (see
  CLAUDE.md "Multi-tenant: schema ownership"); spokes consume directly
  through their Vite/SvelteKit pipeline. `prepublishOnly` runs a
  typecheck before each release.
