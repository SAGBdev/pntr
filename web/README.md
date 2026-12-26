# punteria (Static Web Reader)

100% client-side Svelte 5 static web reader for `.punteria` PDF indexes. Runs offline after first visit with instant BM25 lexical search, raw regex search, and local ONNX semantic/hybrid search in a Web Worker.

See [SPEC.md](SPEC.md) for the UI architecture, design tokens, and keyboard navigation contract.

## Commands

```bash
pnpm install
pnpm dev                                   # Local dev server
pnpm check && pnpm lint                    # Type-check + Prettier/ESLint
pnpm test:unit --run --project server      # Vitest unit tests
pnpm build                                 # Production static build (web/build/)
BASE_PATH=/punteria pnpm build             # Subpath build (GitHub Pages)
pnpm exec playwright test                  # E2E tests (requires playwright install)
```
