# AGENTS.md

Self-contained operating guide for coding sessions and remote agents working on `pntr`.

## Project Context

- Read root [SPEC.md](SPEC.md) for overall architecture, `.pntr` v1 binary format, model parity rules, and explicit non-goals.
- When editing UI, CSS, layout, or accessibility in `web/`, read [web/SPEC.md](web/SPEC.md) first.
- Read [ROADMAP.md](ROADMAP.md) for the active queue of remaining tasks toward `v1.0.0`.
- Read [CHANGELOG.md](CHANGELOG.md) for the record of completed changes under `## [Unreleased]` and past releases.

## Repo Rules

- Never print, echo, or log secrets/tokens, and never embed credentials in git remote URLs or `.git/config`.
- Keep changes tightly scoped to the requested task — no unrequested refactors, new dependencies, or layout drift.
- Never bump package versions during regular feature or fix tasks; version bumps happen only in **Release Mode**.
- Keep `shared/models.json` and `indexer/src/pntr/models.json` byte-equal (verified by `pytest`).

---

## Mode 1: Task Mode

Use when asked to complete a specific task from [ROADMAP.md](ROADMAP.md) (e.g., *"Read `AGENTS.md` and complete task `1.2`"*).

1. **Locate the task** in `ROADMAP.md` and read its **Files**, **Scope**, and **Done when** criteria.
2. **Branching:**
   - If working on a new branch, use `feat/<id>-<short-slug>` (or `fix/<id>-<short-slug>` for bug fixes).
   - If explicitly instructed to commit directly to `main`, stay on `main`.
3. **Implement** the task and add or update unit/E2E tests covering its **Done when** criteria.
4. **Verify** the touched subsystem(s) before committing (see **Verification Commands** below).
5. **Update the 3-file loop** in the same commit:
   - **Remove** the completed task block from `ROADMAP.md` (if a milestone becomes empty, leave its heading with `_All tasks completed — ready to cut release._`).
   - **Append** a concise 1-line bullet under `## [Unreleased]` in `CHANGELOG.md` (under `Added`, `Changed`, or `Fixed`).
6. **Commit** with a clear Conventional Commit message (e.g., `feat(indexer): skip rewriting .pntr on no-op runs (task 1.2)`).

---

## Mode 2: Release Mode

Use only when explicitly asked to cut a release (e.g., *"Cut release `v0.3.0`"*).

1. **Check milestone readiness:** Confirm the target milestone section in `ROADMAP.md` is empty (if tasks remain, stop and confirm before proceeding).
2. **Bump versions** to `X.Y.Z`:
   - `indexer/pyproject.toml` (`version`)
   - `web/package.json` (`version`)
   - `indexer/src/pntr/container.py` (`INDEXER_VERSION`, if still hardcoded)
   - Run `uv lock --directory indexer` if lockfile metadata updates.
3. **Update `CHANGELOG.md`:**
   - Rename `## [Unreleased]` items into `## [X.Y.Z] - YYYY-MM-DD`.
   - Open a fresh empty `## [Unreleased]` section at the top.
4. **Clean up `ROADMAP.md`:** Remove the completed milestone heading once released.
5. **Run the full verification suite** (`indexer` + `web`).
6. **Commit & tag:**
   - Commit: `chore(release): vX.Y.Z`
   - Annotated tag: `git tag -a vX.Y.Z -m "Release vX.Y.Z"`

---

## Verification Commands

Run the commands matching the subsystem(s) you modified (and all of them in Release Mode):

```bash
# Python indexer (requires uv / Python 3.12-3.14)
uv run --directory indexer -- python -m pytest

# Web reader (requires Node 26+ / pnpm 12+)
pnpm --dir web check
pnpm --dir web lint
pnpm --dir web test:unit --run --project server
pnpm --dir web build

# Web E2E (when Playwright Chromium is installed)
pnpm --dir web exec playwright test

# Python-vs-JS ONNX parity (only when touching embedder, models.json, or worker)
uv run fixtures/parity_py.py && node fixtures/parity_js.mjs
```
