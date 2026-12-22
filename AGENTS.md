# Repository Guidelines (`partsandpatterns`)

`partsandpatterns` is a data-oriented, ECS-first TypeScript game engine backed by an embedded `quickjs-ng` runtime and an SDL3 native host. Architecture specs live in [README.md](README.md) and `.docs/`.

## Workspace Layout

- `packages/core` (`partsandpatterns`): core TypeScript engine (`math`, `ecs`, `time`, `platform`, `native`, `cli`, `app`, `transform`, `assets`, `input`, `render`, `audio`, `ui`, `animation`, `diagnostics`).
- `packages/native` (`@partsandpatterns/native`): C/C++ native host, SDL3 GPU renderer, WGSL shaders, and ABI codegen.
- `packages/physics-2d`, `packages/physics-3d`, `packages/physics-shared`, `packages/upscaling`: optional native/TS addon packages.
- `examples/*`: demo projects showcasing engine features.
- `scripts/`: build, packaging, release, benchmark, and repo-lint scripts.

## Common Commands

- `bun test` — run all test suites (`packages/core/test`, `packages/native/test`, `packages/physics-2d/test`, `packages/physics-3d/test`, `packages/upscaling/test`, `examples/test`, `scripts`).
- `bun run lint` — run `oxlint` and `scripts/check-boundaries.ts`.
- `bun run typecheck` — run `tsc --noEmit`.
- `bun run build` — build workspace packages.
- `bun run build:native` / `bun run build:physics` — build native host and physics addons.

## Module Boundaries

`packages/core/src/*` enforces a strict one-way internal dependency DAG in `scripts/check-boundaries.ts` (`ALLOWED_DEPS`). Keep imports within allowed boundaries and run `bun run lint` after structural changes.

## Testing Guidelines

Follow these rules when adding or updating tests:

1. **Test at explicit public seams.** Place every test in the package or integration layer whose public boundary it exercises:
   - `packages/core/test/` — tests for `partsandpatterns` (`packages/core`) only. Do not import from `examples/`, sibling `packages/*` (such as `packages/physics-*`), or run `packages/native` C/WGSL test harnesses here.
   - `packages/native/test/` — native C tests and WGSL shader compilation/sync checks.
   - `packages/physics-2d/test/`, `packages/physics-3d/test/`, `packages/upscaling/test/` — package-scoped tests.
   - `examples/test/` — lightweight CLI smoke tests verifying each example boots, runs frames without error, and renders output. Avoid deep gameplay tests coupled to example internals; test engine features directly in the owning package instead.
   - `scripts/` — unit tests for build/release/check script logic.
2. **Name tests by module or behavior, never by issue or PR.** Do not create issue-numbered or PR-numbered grab-bag files (e.g., `issues-14-22.test.ts`), and describe the behavior under test rather than referencing issue numbers in `describe`/`it` titles.
3. **Assert observable behavior, not implementation internals.**
   - Do not use `as unknown as` casts to inspect or mutate private fields, internal maps, or object pools.
   - Do not grep source or shader files as raw text to assert implementation details.
   - Avoid brittle exact entity/draw-call/triangle counts in smoke tests when an invariant (`> 0`, `>= N`, no errors) expresses the real contract.
4. **Use an independent source of truth for expected values.** Prefer worked literals, mathematical identities, and spec invariants over tautological assertions that recompute expected outputs with the implementation's own logic.
5. **Mock only at system boundaries.** Use explicit boundary doubles (`createGame({ mode: "test" })`, `PlatformResource`, fake render/audio backends, injected `fetch`), not internal module mocks or global monkey-patches (e.g., spying on `Math.random`) where a seam can be injected.
6. **Keep static repo hygiene out of unit tests.** Checks for workspace `package.json` metadata/scripts, `LICENSE` headers, import boundaries, and repo layout belong in `scripts/check-boundaries.ts` (run via `bun run lint`), not in `*.test.ts` files.
7. **Keep tests focused and isolated.** Prefer small, independent `it(...)` cases with fresh state over long stateful mega-tests sharing a module-level singleton.

Good reference suites in this repo: `packages/core/test/math.test.ts` and `packages/core/test/shaders.test.ts`.
