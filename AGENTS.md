# catchwire

catchwire is hand-written mutation testing: each mutant names a behavior and the test that must
catch it. A repo lists its mutants in TOML catalogs; catchwire applies each mutant to the source,
runs its catcher test through a harness, and reports whether the test caught it.

## Design

`docs/design.md` is the target design the user approved. Read it before you change a format, the
harness protocol, the verdict rules, or how the packages depend on each other.

When the work needs something the design leaves out or decides differently, stop and ask the user
before you build it. Lay out the options with their costs and benefits, and recommend one. A PR
that changes behavior the design states updates `docs/design.md` in the same PR.

The design links to code that already exists, by file path and symbol name, and never copies it. A
sketch of something not built yet stays in the design until the PR that builds it replaces the
sketch with a link.

## Protected files

Change `AGENTS.md` and `README.md` only when the user asks for that change.
Otherwise, propose the wording in your reply.

## Principles

- **Deletion test.** A layer stays only when deleting it would push complexity onto its callers.
- **Clean break.** catchwire keeps no compatibility with its own past before its first release. A
  replacement migrates every caller and deletes the old path in the same PR.
- **Only what is needed.** Add a command, option, or format key when a real repo needs it. Code,
  exports, and design sketches written ahead for planned work stay until that work lands; do not
  delete them as unused.

## Boundaries

- **The core knows no test framework.** `packages/catchwire` reads catalogs, applies mutants, and
  decides verdicts. It runs tests only by spawning the harness command a repo's `catchwire.toml`
  names, and it never imports a harness package.
- **Framework knowledge lives only in harness packages.** How to run one vitest test, how to read
  a JUnit report, and each framework's quirks belong to the harness that speaks for that framework.
- **catchwire carries no repo policy.** Rules such as "every changed source file needs a mutant",
  the evidence a PR body shows, or how many shards CI runs belong to the repo that uses catchwire.
  catchwire provides the commands such a policy calls.

## Code layout

Each file holds one concept and is named for it; a definition lives with the concept it describes.
`bun run lint` caps a source file at 300 lines and a test file at 600, blank lines not counted.

## Effect

catchwire is written in Effect v4, CLI included (`effect/cli`). Read the source under
`node_modules/effect/src` for the v4 API; it outranks Effect v3 documentation and model memory.
Import one namespace per module (`effect/Effect`, `effect/encoding/Toml`). `bun run lint` rejects
the `effect` barrel and area barrels such as `effect/cli`.

`bun run typecheck` runs `effect-tsgo tsc`, the Effect-patched TypeScript 7 compiler. It fails on
the Effect diagnostics set to `error` in `tsconfig.json`, among them `globalConsole`,
`nodeBuiltinImport`, `globalDate`, `globalTimers` and `globalJsonInEffect`: use the Effect services
(`Console`, `FileSystem`, `ChildProcessSpawner`) and `Schema` instead. The rules hold in every
directory, `scripts/` and tests included. A program provides the Bun implementations once, at its
entry point, through `@effect/platform-bun`.

## Comments

- Default to none. Names, types, and tests carry the meaning.
- Before writing a comment, try to encode the fact instead: a type, an assertion, a test, or a lint
  rule. If one of those can hold it, write no comment.
- A comment survives only for a fact about something we cannot change, such as a third-party type
  that lies or a runtime quirk. State it concretely in one line.
- No doc comments on exports. Find callers with LSP references, not prose.
- Every `TODO` names the condition that makes it actionable.

## Messages

Before writing a message a person or a model reads, such as an error, a status line, help text or a
refusal, look up how established tools word the same situation, by running them or reading their
source. Follow the convention most of them share, and cite the precedents in the PR body.

## Terms

Use these names in code, help text, docs, and PRs.

- **Mutant**: one named behavior, written as one or more find/replace edits that break it, and the
  catcher that must notice. Its id is a sentence that states the behavior.
- **Catalog**: a TOML file of mutants. `catchwire.toml` lists the catalogs by glob.
- **Catcher**: the test that must fail when its mutant is applied, named by test file path and
  title.
- **Harness**: an executable that runs catchers for one test framework and reports each test's
  status to catchwire over the harness protocol. `catchwire.toml` names each harness and the test
  paths it runs.
- **Verdict**: what catchwire concludes for one mutant from the catcher's baseline run and its run
  with the mutant applied: caught, survived, broken, or empty.
- **Copy**: the copy of the repo a run mutates; catchwire never writes the working tree.

## Tests

Tests drive the `catchwire` CLI as a process against example repos they write to temporary
directories, and assert its output and exit code. No mocks: `bun run lint` rejects `vi.mock`,
`vi.spyOn`, and `toHaveBeenCalled*` in tests. Shared example repos and the process helper live in
each package's `test/` directory.

GitHub Actions runs three jobs on every PR to `main`: `checks`, `tests` and `mutants`. Wait for them
with `gh pr checks --watch`, and read a failure with `gh run view <run-id> --log-failed`. Reproduce
the `mutants` job with `bun run catchwire changed --direct --force origin/main`. A daily run covers
every test and mutant on Linux and macOS, and opens an issue when it fails.

A PR that adds or changes a behavior adds a mutant for it to catchwire's own catalog
(`mutants/*.toml`), and the test that pins the behavior catches it. `bun run catchwire changed
origin/main` fails when a source file gained code and no added or changed mutant points at that
file, and it runs every added or changed mutant and every mutant the changed files select.
GitHub Actions runs it with `--direct` on every PR head, so the PR body does not paste its output.
Reviewers check that each new behavior has its own mutant.

## Pull requests

- Use conventional commit titles in plain language: `fix(check): a glob that matches no catalog
  is a problem`.
- State the problem in a sentence or two, then how it was fixed.
- A PR that ports code from `usepico/pico` names the source paths and the commit it ports from.
- A PR lands in `main` as one squashed commit, and only after the user approves it.

## Private data

Strip anything private before it goes anywhere public: commits, PRs, issues, review comments,
docs, fixtures, and screenshots. Use invented names, paths, and messages; numbers may stay.

## Network

catchwire makes no network requests.
