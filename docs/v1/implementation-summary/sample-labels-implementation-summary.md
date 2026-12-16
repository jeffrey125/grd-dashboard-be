# Dashboard sample labels

## Summary

An unrestricted Admin can open Tools → Sample Labels, find an exact GRD sample, prepare a mixed batch and download or print an Avery 5163 PDF. The browser holds the editable batch while the page is open.

## Changes Made

- The shared Airtable module owns SDK configuration, request pacing and safe error mapping. The sample source reads Sample Requests and resolves linked ingredient names in groups, retaining their original order.
- The backend validates quantities, positions, page counts and printable text. The dashboard owns a copy of the Windows creator’s calibrated renderer and assets. Repeated labels reuse a single logo image in the PDF.
- The workspace supports merge confirmation, label-only name edits, Restore original, automatic starting slots, and custom click placement. Reducing a quantity removes the latest assignments first. Increasing it preserves prior assignments. Custom placement supports undo, reassignment, reset, additional sheets and thumbnails.
- PDF preview offers zoom, page navigation, print settings, download and printing. The empty-sheet decision applies to the generated PDF. Returning to placement retains the editable batch. Navigation, refresh and voluntary sign-out warn before discarding it.
- Admin Help includes workspace and print-preview guides with three numbered markers per screenshot.

## Files Changed

| Repository and files                                                                                                                                                                                        | Purpose                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Backend `src/modules/airtable/airtable.module.ts`                                                                                                                                                           | Shared server-side Airtable SDK service.                                                              |
| Backend `src/config/configuration.ts`, `src/config/env.schema.spec.ts`, `src/modules/upcoming-shipments/upcoming.module.ts`, `src/infrastructure/logging/{nest-logger.adapter,pino-logger.service}.spec.ts` | Expose the existing token through shared runtime configuration and align injection and test fixtures. |
| Backend `src/modules/sample-labels/airtable-samples.source.ts` and its spec                                                                                                                                 | Exact lookup, ordered linked ingredients and incomplete-data handling.                                |
| Backend `src/modules/sample-labels/{batch,pdf,sample-labels.module}.ts`, `pdf.spec.ts`, `src/app.module.ts`, `test/e2e/auth.spec.ts`                                                                        | Batch and PDF rules, Admin-only endpoints, API composition, authentication and PDF checks.            |
| Backend `src/modules/sample-labels/assets/{LICENSE,LiberationSans-Regular.ttf,codepoints.json,grd-logo.jpg}`, `nest-cli.json`                                                                               | Licensed font, glyph coverage, logo and build-time asset copying.                                     |
| Both `package.json` and `pnpm-lock.yaml` files                                                                                                                                                              | Backend Airtable, PDFKit and types. Frontend React-PDF and its exact PDF.js worker version.           |
| Frontend `src/routes/admin.sample-labels.tsx`, `src/app/route-tree.gen.ts`, `src/components/layout/app-shell.tsx`                                                                                           | Protected route, Tools navigation and voluntary sign-out confirmation.                                |
| Frontend `src/features/sample-labels/{api,batch}.ts` and `{lookup,workspace,sheet,preview}.tsx`                                                                                                             | Typed API, in-memory batch, lookup, editing, placement grid and lazy-loaded PDF preview.              |
| Frontend `src/features/sample-labels/batch.test.ts`, `e2e/sample-labels.spec.ts`                                                                                                                            | Quantity and placement preservation, desktop/mobile workflows and optional Help capture.              |
| Frontend `src/features/help/{content.ts,captures.json}`, `public/help/screenshots/{sample-labels,sample-labels-print}.png`                                                                                  | Admin instructions and numbered screenshots.                                                          |
| Backend `docs/v1/frontend-handoff.md` and this summary                                                                                                                                                      | API contract and acceptance evidence.                                                                 |

## Verification

- Backend `pnpm check` passed formatting, lint, TypeScript, 409 unit tests and build. `pnpm test:e2e` passed 85 tests. The final targeted `pnpm exec vitest run --project e2e test/e2e/auth.spec.ts` also passed, including Staff denial and Admin PDF generation.
- Backend `pnpm test:integration` passed 279 of 281 cases. The migration CLI could not find the compiled data source during the full run. All six TLS cases passed in isolation. The UPS worker suite also failed in isolation, and an original-HEAD checkout reproduced a worker-readiness failure.
- Frontend `pnpm check` passed formatting, lint, route generation, TypeScript, Knip and 269 unit tests. `pnpm build` passed. The viewer and PDF.js worker load separately.
- Final frontend feature check: `pnpm exec playwright test e2e/sample-labels.spec.ts e2e/help.spec.ts --workers=2` passed all 10 desktop and mobile cases.
- The local API and the dashboard route both returned HTTP 200. A signed-in Chromium session looked up a real sample, added a linked ingredient, rendered the API-generated PDF and downloaded it. The local Admin Help view displayed both screenshots and markers 1, 2 and 3 in each.
- Frontend `pnpm exec playwright test --workers=4` passed 192 cases and skipped two opt-in screenshot captures. The Shipment Files fixture-date test was corrected for the existing November 16 fixture data. Sample Labels cases passed, including merge cancellation, empty-sheet removal, and discard confirmation.
- At the 1,000-label limit, the renderer produced 100 pages in 226,404 bytes with one embedded image.
- A 50-label five-page PDF used one embedded JPEG and occupied 158,041 bytes. `pdftoppm -r 100 -png` produced five images byte-identical to those from the original label creator using the same inputs.
- `git diff --check` passed for both repositories. Container lifecycle and combined coverage checks were outside the application change verification.

## Review Notes

The Windows program and dashboard maintain separate copies of label layout rules. Re-run the rendered-page comparison when changing coordinates, fonts or PDFKit. The PDF.js worker version is pinned to the one required by React-PDF. Quantity edits commit on blur or Enter to preserve assigned positions while typing. Empty positions remain blank without marking used stock. Pre-existing EchoShip, Upcoming Shipments and tracking review changes were present before implementation.

## Remaining Issues

Physical Avery 5163 printing requires a hardware check. The broader backend suite has an unresolved UPS worker failure.

## Suggested Review Order

1. Read the API contract, shared Airtable service, sample source and PDF renderer.
2. Review workspace state, placement behavior, browser tests and full-screen preview.
3. Review the two Admin Help guides, screenshots and numbered markers.

### Proposed commits

| Commit subject                                                     | Files and behavior                                                                                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feat(airtable): add shared read-only SDK access`                  | Backend Airtable module, runtime configuration, Upcoming Shipments injection, matching configuration/logging fixtures and Airtable dependency hunks.             |
| `feat(sample-labels): generate calibrated Avery sheets for admins` | Backend Sample Labels module, sample source, renderer, assets, registration, build configuration, PDF dependencies, backend tests and API/handoff documentation. |
| `feat(sample-labels): add the admin label workspace`               | Frontend Sample Labels route, generated route tree, shell navigation, feature modules and tests, React-PDF and PDF.js dependencies.                              |
| `docs(help): illustrate sample label placement and printing`       | Frontend Help content, capture metadata, workspace and print-preview screenshots.                                                                                |
| `test(upcoming-shipments): align Shipment Files fixture date`      | Frontend Shipment Files browser-test expectation aligned with the existing November 16 fixture data.                                                             |
