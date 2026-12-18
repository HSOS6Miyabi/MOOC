# Public website startup verification

Scope: anonymous web navigation, not starting a grading VM, Docker or the database.
Baseline: release 0.1.4 (`def3f6137e398a7dfc230b641bec49085db952e9`).

- Login no longer loads artwork/styles for the public homepage or the authenticated class directory. Direct navigation to the public homepage starts its route chunk in parallel with the application after the AVIF gate has passed.
- Production embeds the capability probe without an extra blocking HTTP fetch. A self-hosted script remains the fallback when a deployment disallows inline scripts. Unsupported browsers still stop before application API requests.
- The login providers query runs while the session is anonymous or not yet known. Resolving the initial session as anonymous no longer schedules another request; transitioning from signed-in to signed-out still re-enables the query. The server remains authoritative for session and allowed login methods.

## Measurements

Both sides used production Vite bundles, the same local gzip HTTP server and synthetic anonymous API data. Microsoft Edge, 7 independent new browser contexts, 90 ms CDP latency, 512 KiB/s download; cold navigation then repeat navigation with HTTP cache enabled. Measured from navigation until the first visible, enabled password field or visible public homepage heading (not the splash). Times below are medians, not production user telemetry.

| Route | Cold before | Cold after | Warm before | Warm after |
|---|---:|---:|---:|---:|
| /login | 1014 ms | 905 ms | 352 ms | 246 ms |
| / | 1083 ms | 1102 ms | 374 ms | 265 ms |

Login's recorded initial JS/CSS transferSize (gzip and estimated response headers) fell from 245,668 to 195,495 bytes. Decoded JS/CSS fell from 846,020 to 653,138 bytes. The homepage cold result was 19 ms slower in this test; no homepage cold-start acceleration is claimed. Login probe, favicon and HTML are not included in this asset-size subtotal.

## Reproducing

Build each revision with the pinned dependencies and the project's vendored media runtime. Point the following to each built frontend, using a Playwright installation with its Chromium browser or supplying `SMARTCOURSE_PLAYWRIGHT_PACKAGE` and `SMARTCOURSE_CHROMIUM_EXECUTABLE`:

```text
node frontend/tests/startup_latency.cjs <dist> 7 /login
node frontend/tests/startup_latency.cjs <dist> 7 /
```

Set `SMARTCOURSE_ASSERT_STARTUP=1` only for the new build. The harness checks strict CSP fallback, rejection of unsupported AVIF before the first API request, no unrelated route chunks on login, and no duplicate initial auth-options request. Additional suites: `browser_startup_flow_e2e.cjs` (60 splash/mobile/desktop/error assertions), `browser_startup_retry_e2e.cjs` (recover stale assets, never reload indefinitely), and `startup_auth_recovery_e2e.cjs` (network and body errors, 401 and protected URL recovery). No production deployment or service restart is part of these measurements.
