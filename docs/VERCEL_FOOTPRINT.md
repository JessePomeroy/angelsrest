# Vercel footprint controls

Implemented September 7, 2026. The SvelteKit frontend remains on Vercel; the
existing `media.angelsrest.online` domain serves the existing Cloudflare R2
`cms-media-public` bucket. No hosting cutover, new subscription, or dependency
is part of this change.

## Deployment frequency

`vercel.json` runs `scripts/vercel-ignore-build.mjs`. A nonempty diff from
`VERCEL_GIT_PREVIOUS_SHA` to HEAD skips a deployment only when every changed
file is under `docs/` or `tests/`, is root README.md/AGENTS.md, or is a Markdown
changeset. Runtime changes, unknown paths, missing/shallow history, and empty
diffs build. This compares with the last successful deployment, so a later
docs commit cannot conceal earlier runtime changes. `VERCEL_FORCE_BUILD=1`
forces a build. Tests and CI still run on pull requests.

Vercel's [Ignored Build Step](https://vercel.com/kb/guide/how-do-i-use-the-ignored-build-step-field-on-vercel)
uses exit 0 to skip and exit 1 to continue. This conservative rule does not
eliminate all preview deployments. Retention remains a separate project setting.

September 16 follow-up: skip the exact
`changesets-ghcommit-temp/changeset-release/main` ref only in the preview
environment. The newest 100 deployment records contained five pairs where this
temporary ref and the actual `changeset-release/main` PR ref shared a SHA.
The temporary ref had no PR. The real release PR, all other refs, production,
and `VERCEL_FORCE_BUILD=1` remain eligible to build. Repeated historical
production SHAs also include explicit CLI redeploys; do not suppress empty-diff
redeploys, which can be needed after environment or configuration changes.

December 26 follow-up: `git.deploymentEnabled` in `vercel.json` limits automatic
deployments to `main` and `automation/adopt-admin-*`. Other pull requests no
longer get a preview. Previews had used 79 of 98 deployments in 24 hours, and the
free plan's limit of 100 a day then refused production builds.

Admin adoption branches keep theirs because `scripts/observe-release.mjs` accepts
only a deployment that Vercel built from GitHub; one made with `vercel deploy` is
refused. An adoption branch must keep that name prefix. A branch keeps building
previews until it contains this setting. To look at any other branch, run
`vercel deploy` from it.

## Public HTML caching

`src/lib/server/publicPageCache.ts` permits Vercel CDN caching for 60 seconds on
successful HTML responses from `/`, `/gallery`, `/gallery/[slug]`, `/blog`, and
`/blog/[slug]`. Published content changes may take up to one minute to appear in
cached HTML. Browser caches must revalidate; no stale window is added.

The origin does not mark HTML cacheable for cookies, authorization headers,
queries, non-GET/HEAD methods, errors, Set-Cookie,
restrictive cache headers, or Vary other than Accept-Encoding. An existing public
CDN entry can still serve public content without reaching the origin; these
routes must remain strictly public and unpersonalized. Review their loaders and
layout before adding personalization or expanding the allowlist.

For the same routes and requests, the visitor's own browser may reuse SvelteKit's
page data (`__data.json`) for 60 seconds (`private, max-age=60`), so going back to
a page just seen needs no request. The CDN never stores it. Redirects and failed
loaders, which SvelteKit also sends with status 200, stay `no-store`, as do
requests for the root layout data, which is how `invalidateAll()` reaches the
server. `invalidate(key)` looks like a normal navigation: do not use `depends()`
in these loaders. When a release renames or removes a field these loaders return,
a browser that fetched the old data less than a minute earlier can show that page
broken until the minute ends or the visitor reloads.

Shop prices, checkout, APIs, admin, customer lookup, and private delivery pages
are excluded. Private media authorization stays intact. CDN hits can reduce
function invocations and origin transfer; visitor-facing transfer still exists.
See [Vercel CDN usage](https://vercel.com/docs/manage-cdn-usage).

## Public images

`src/lib/config/publicAssets.ts` points the homepage GIF and fallback social
image to immutable, content-hashed URLs under
`https://media.angelsrest.online/sites/angelsrest.online/site/`.
Original files remain in `src/lib/assets/` for recovery and future publishing.
The old `/og-image.png` URL redirects with an empty 307 response rather than
proxying the image. Custom content-managed social images remain supported.

| Asset | Bytes | SHA-256 prefix |
| --- | ---: | --- |
| clouds2.gif | 672,091 | 4e50727fe4b79453 |
| clouds2-400.gif | 258,328 | c3ae2cd7270ab0a7 |
| og-image.png | 935,956 | 3189eae23f5f64e7 |

These objects use `public, max-age=31536000, immutable`. Publish a new hashed key
and update the reference when replacing an image; do not overwrite these keys.
The original 1,608,047-byte hero/social-image pair moved static asset delivery off Vercel, not private media
or the application. Public downloads matched source hashes and returned HTTP
200 without Referer for browser and social crawler user agents.

The 400px hero derivative is for low-density small viewports. Responsive image
selection retains the original 800px animation on higher-density screens;
the default Lighthouse mobile profile still selects the original. Both retain
18 frames, 30ms per frame and infinite looping. The homepage reserves the
800:420 aspect ratio and prioritizes the selected image without lazy loading.
No extra preload or media security-policy change is needed.

The derivative is reproducible with the repository's existing Sharp dependency:

```zsh
pnpm exec node --input-type=module -e '
import sharp from "sharp";
await sharp("src/lib/assets/clouds2.gif", { animated: true })
  .resize({ width: 400 })
  .gif({ effort: 7, interFrameMaxError: 0, interPaletteMaxError: 0, keepDuplicateFrames: true })
  .toFile("src/lib/assets/clouds2-400.gif");
'
```

Hash and inspect the generated output before publishing a new immutable key.
The original GIF remains the fidelity/rollback source. Same-resolution WebP and
APNG experiments were larger for this dithered artwork, so they were not adopted.

## Function artifacts

Vite now minifies SSR output while preserving server function names. Sentry,
authentication, native image processing, function durations, and dependencies
remain intact. An attempted SDK-bundling optimization was discarded after
adapter tracing failed; it is not part of this configuration.

A clean baseline build of `a0a3defd` measured 150,521,298 logical bytes across
four actual function directories. The final build measured 149,102,202 bytes:
1,419,096 bytes (0.94%) less. This sums files within each function, following
its dependency symlinks; shared dependencies count per function. It is neither
unique disk usage nor Vercel's billed Function Storage measurement. The static
asset reduction above is separate. Recheck artifact size after major SDK changes.

October 2: the current released baseline has six function bundles. The measured
limits, CI check, and recurring usage-review procedure are maintained in
[Build budgets and usage review](BUILD_BUDGETS.md). The four-bundle measurements
above remain historical evidence, not current CI thresholds.

## Operating constraint

These controls reduce footprint; they do not guarantee staying under quotas.
Compare equivalent periods in Vercel usage, particularly Function Storage,
origin transfer, and invocations. Retained build counts and cumulative billing
period usage are different measures.

Vercel [Hobby is for personal, non-commercial use](https://vercel.com/docs/plans/hobby).
The shop and paid booking business cannot be made Hobby-eligible merely by
reducing usage. Cloudflare already serves media, but a full frontend migration
still needs separate compatibility work and a hosting decision.
