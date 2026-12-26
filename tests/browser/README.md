# Isolated component browser checks

Run from the repository root:

```sh
pnpm test:browser --project=desktop --project=mobile
```

The suite mounts the production Svelte components in a standalone Vite fixture,
bundled at the start of each run and served on `127.0.0.1:5196`. Playwright owns
the server process and stops it after the run;
port conflicts fail instead of reusing an unrelated server. Install Chromium
with `pnpm exec playwright install chromium` if it is not already available.
The default `pnpm test:browser` also selects mobile WebKit and the focused
Firefox desktop project; those require their matching browser installs.
Phone-sized Chromium (`mobile`) runs only tests tagged `@phone-chrome`; phone size
itself is covered by mobile WebKit, which runs all but the `@desktop-only` tests.
See [the verification guide](../../docs/VERIFICATION.md) for the full matrix and
the existing offline container option.

Fixtures use the production global stylesheet, native scoped CSS, and the
installed Admin stylesheet. The cart uses its actual reactive stores. The delivery
page receives four local SVG previews and static gallery data. Only framework
navigation/environment and the Convex transport are substituted. Unexpected
Convex mutations throw, and browser requests to external origins fail the test.
No provider credentials, hosted content, or live writes are required.

The S01 checks cover empty/populated cart focus entry and keyboard containment,
Escape/button/backdrop dismissal with focus restoration and reopening, plus
delivery lightbox single-step arrows, both boundaries, focus retention when an
edge navigation control disappears, keyboard containment,
and Escape focus restoration.
These fixtures verify the actual components, but do not replace full-site
routing, authenticated integration, or visual checks.

S02 also mounts the actual theme switcher, checkout cancellation page, and print
set configurator with typed local data. Checks cover light/dark muted copy,
filled action and native-option contrast, select focus and value changes,
disabled controls, selection with and without a time period, and readable
afternoon cart labels. Color checks use the browser canvas to resolve CSS
colors to sRGB; translucent selection is composited over the fixture body.

S03 exercises the production bottom navigation with a minimal reactive route
state stub, checking destinations, active routes, near-prefix exclusions,
mobile target sizes, and desktop hiding. Theme checks run the primary actions,
selection, and cart labels across all six time periods in both modes, and
verify that switching modes no longer sets a Skeleton theme attribute.


S04 mounts the installed Admin layout alongside the public theme switcher and
checks shared state across Admin mount/unmount cycles and page reloads, with
both available and denied local storage. Its static unauthorized session only
supplies layout capabilities; this is not an authentication test. The first-paint
script is taken from the production app shell. The actual contact form also
checks field/button colors in both modes without document style mutation; a
ready Turnstile API stub prevents loading the external verification provider.
Component CSS is injected by the Svelte compiler in this fixture to avoid
virtual-CSS metadata cache misses when testing a locally packed Admin package.
Production bundling is verified separately with the host build.

S05 uses deterministic Cal and Turnstile provider scripts with the production
booking and verification components. Checks cover disabled booking, delayed
loads, unmount/reentry, failures and retries, modal cleanup, independent
verification instances, and actual contact/order request tokens and readiness.
These checks exercise the provider command boundary without live bookings or
Cloudflare verification; server verification remains covered separately.

S06 mounts the actual product/set pages with live fixture data and the actual
shared print controls. Delivery tests retain the real download protocol package
and substitute file pickers, file streams, and Worker responses. They cover
selected/favorite targets, failure/retry, cancellation, unmount during a pending
picker or stream, ZIP capability fields, prepared-ZIP cancellation, and cleanup
of generated download forms. No files are written outside the browser fixture.

S07 verifies the successful public order projection without invented date or
address fields. Motion fixtures exercise the real grain, gradient, and ASCII
components with controlled animation frames and observed WebGL calls, including
initial/live reduced-motion preference, setup failure cleanup, and late image
callbacks after unmount. These checks establish scheduling/resource ownership;
they do not measure frame rate or GPU power on physical mobile devices.
The controlled grain tests cover the page's own renderer, which browsers without
WebGL in workers use; add `&worker` to exercise the worker. `navigation-idle.spec.ts`
pins the idle budget: a resting mobile page schedules no animation frames, also
while a lazy image is pending, when Chromium runs a page frame for every change of
an animated transform. Both files also break the workers in the ways a browser can.
Playwright keeps every page visible and disables the back/forward cache, so these
tests send the hidden and cache events themselves.

S08 adds an actual root-layout fixture with analytics transport disabled. It checks responsive content spacing, skip-link focus, desktop/mobile cart access and the centered wide-screen content limit. The native CSS foundation test injects raw reset/token files without Tailwind compilation.
