# catchwire design

catchwire is hand-written mutation testing. Each mutant names a behavior, breaks it with a
find/replace edit, and names the test that must catch the break. Tools such as Stryker generate
anonymous mutants; a catchwire mutant has an id that states a behavior, so a list of mutant ids is
a list of what a repo promises, and a diff of two lists is what a change did to those promises.

catchwire grew out of pico's `scripts/mutate*.ts` (pico commit `b0ca32a`). Pico keeps its own copy
until catchwire can replace it: on one commit, pico's tool and catchwire must reach the same verdict
for every one of pico's mutants before pico deletes its scripts.

Sections marked **sketch** describe planned work that does not exist yet. The PR that builds a
sketch replaces it with links to the code.

## Packages

The repo is a bun workspace. Dependencies point one way: the core and every harness depend on the
protocol package, and never on each other.

| Package                    | npm name                              | State                                                                                                                      |
| -------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `packages/catchwire`       | `@usepico/catchwire`, bin `catchwire` | the CLI and core; `check` exists                                                                                           |
| `packages/protocol`        | `@usepico/catchwire-protocol`         | sketch (PR 2): message schemas and the protocol version                                                                    |
| `packages/harness-command` | `@usepico/catchwire-command`          | sketch (PR 2): a command template plus a JUnit report reader, for nextest, pytest, go test, and vitest run once per mutant |
| `packages/harness-vitest`  | `@usepico/catchwire-vitest`           | sketch (PR 5): a persistent vitest process, with vitest as a peerDependency                                                |

The core never imports a harness. A lint will forbid `packages/catchwire` from importing any
harness package once one exists. JUnit parsing and each framework's quirks live in the harness
packages, not in the core: for example, vitest exits 0 when `-t` matches no test, and only the
vitest harness should know that.

The whole project is Effect code. The CLI uses `effect/cli`; file and process I/O go through
Effect services (`FileSystem`, `ChildProcessSpawner`, `Console`), and
[`packages/catchwire/src/main.ts`](../packages/catchwire/src/main.ts) provides their Bun
implementations once through `@effect/platform-bun`. The `nodeBuiltinImport` and `globalConsole`
diagnostics are errors everywhere, `scripts/` included.

## `catchwire.toml`

Each repo has one `catchwire.toml` at its root. catchwire reads it from the current directory, and
every path in it and in the catalogs is relative to that directory.

A path in a catalog (`file`, `also.file`, `catcher.test`) must stay inside the repo: an absolute
path, or one whose `..` segments climb above the root, is a problem. catchwire reads the rest in
normal form, so `./src/add.ts` and `src/../src/add.ts` name the same file as `src/add.ts`. `RepoPath`
in [`packages/catchwire/src/repo-path.ts`](../packages/catchwire/src/repo-path.ts) holds the rule.
Later commands copy the repo once per worker, and a path outside the root would not exist in the
copy. The rule holds for the file the path reaches too: catchwire resolves symbolic links, and a
path whose real location is outside the repo, through a linked file or a linked parent directory,
is a problem. An edit and an `also` edit that reach one file through different links edit that one
file in order. A glob in `catchwire.toml` must be a pattern `FileSystem.glob` accepts relative to
the repo root: not absolute, and without a `..` segment or an escaped `/` in any brace expansion
(`RepoGlob`). `catchwire.toml` itself must be UTF-8 text.

```toml
catalogs = ["mutants/*.toml"] # globs that find the catalogs

[harness.vitest]
tests = ["**/*.test.ts"] # the catcher test paths this harness runs
command = ["bunx", "catchwire-vitest"] # the executable that speaks the harness protocol
```

The schema is `RepoConfig` in
[`packages/catchwire/src/repo-config.ts`](../packages/catchwire/src/repo-config.ts). `catalogs`,
`tests` and `command` are non-empty lists of non-empty strings. An unknown key is an error, so a
typo fails instead of being ignored. `check` validates `command` only as such a list; `run` will
spawn it.

Globs follow `effect/Glob`: `*` stays within one path segment, `**` matches any number of
segments, `{a,b}` picks alternatives, and wildcards skip names that start with `.`. A catalog glob
counts only the files it matches; a directory whose name matches is skipped.

## Catalogs

A catalog is a TOML file with one `[[mutant]]` table per mutant. TOML literal strings (`'...'` and
`'''...'''`) hold source text without escapes, which matters because finds often contain quotes,
backslashes, and newlines. Pico's 76 TS catalogs, 1747 mutants, convert to TOML and parse back
equal to the TS values.

```toml
[[mutant]]
id = "add returns the sum"
file = "src/add.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "src/add.test.ts", title = "adds" } # optional: harness = "vitest"

[[mutant.also]] # optional extra edits, applied together with the first
file = "src/sum.ts" # optional; defaults to the mutant's file
find = "..."
replace = "..."
```

The schema is `CatalogMutant` in [`packages/catchwire/src/mutant.ts`](../packages/catchwire/src/mutant.ts),
read by `parseCatalog` in [`packages/catchwire/src/catalog.ts`](../packages/catchwire/src/catalog.ts).
Unknown keys are errors here too.

catchwire reads each TOML file twice, behind `parseToml` in
[`packages/catchwire/src/toml-document.ts`](../packages/catchwire/src/toml-document.ts).
`effect/encoding/Toml` decides whether the file is valid TOML and what its values are; its error is
the whole-file "not valid TOML" problem. `toml-eslint-parser` supplies only line numbers: from its
syntax tree `parseToml` maps each key path to the line of its key, and only when a problem needs a
line. Of the parsers tried, `toml-eslint-parser` is the only one that keeps a position for every
key; `effect/encoding/Toml`, `Bun.TOML.parse` and `smol-toml` return values without positions.
Its values are not used, because they differ from `effect/encoding/Toml`'s in ways that break
catalogs: it turns CRLF inside a multiline string into LF, so a find copied from a CRLF file matches
nothing; it accepts a lone carriage return and integers beyond 64 bits; it returns local dates and
times as `Date` objects instead of the text written; and its `getStaticTOMLValue` writes the keys of
a table named `__proto__` into `Object.prototype`. If `toml-eslint-parser` rejects a file that
`effect/encoding/Toml` accepts, the file's problems print without a line number.

Catalogs are data rather than code, so `catchwire diff` can read an old catalog with
`git show base:path`, and repos in any language can write them.

catchwire has no "area" concept. Later commands select mutants by source path, and keep
`--shard i/n` to split a run across machines.

### Edits

A mutant's edits apply in order: the first edit from `file`, `find` and `replace`, then each `also`
edit. `editProblems` in [`packages/catchwire/src/edit-plan.ts`](../packages/catchwire/src/edit-plan.ts)
holds the rules, ported from pico's `plan` in `scripts/mutate-runner.ts`:

- The file must exist, be a file catchwire can read, and hold UTF-8 text. catchwire decodes it
  strictly, so a find cannot match bytes that a lenient decoder would have replaced.
- The find must match exactly once in the file as committed, and exactly once in the text the
  mutant's earlier edits left. An `also` edit on the same file applies to the already-mutated
  text, but it cannot target text that only an earlier edit wrote.
- A replace equal to its find is a problem, because the edit would change nothing.

### Harness choice

`harnessProblems` in [`packages/catchwire/src/harness-choice.ts`](../packages/catchwire/src/harness-choice.ts)
picks the harness that runs a catcher:

| Catcher                                                                    | Result                                                |
| -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `harness = "vitest"`, and `[harness.vitest]` exists                        | vitest, whatever the tests globs say                  |
| `harness = "nope"`, and no `[harness.nope]`                                | problem: the harness is not defined                   |
| no `harness`, the test path matches the tests globs of exactly one harness | that harness                                          |
| no `harness`, no harness matches                                           | problem: matches no harness                           |
| no `harness`, two or more harnesses match                                  | problem: names every match; set `harness` to pick one |

A catcher's choice never depends on the order of the `[harness.*]` tables.

## `catchwire check`

`check` validates `catchwire.toml` and every catalog it names without running a test. It is the
data model in executable form; later commands read the same formats. The command is in
[`packages/catchwire/src/check-command.ts`](../packages/catchwire/src/check-command.ts); the checks
are pure functions over a snapshot of the files the mutants name.

It reports every problem in one run, one per line, starting with the file, the line, and the
mutant id, then a summary line. A problem in a catalog's top-level keys does not hide the problems
of its mutants. A path that holds a control character, a `"` or a `\` prints as a JSON string, as
git quotes such paths, so each problem stays on one line.

```text
$ catchwire check
mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts
mutants/add.toml:13: "add doubles": the catcher's test src/missing.test.ts does not exist
mutants/add.toml:16: "add returns the sum": duplicate id: another mutant at mutants/add.toml:2 has it
catchwire.toml:1: catalog glob "other/*.toml" matches no file
4 problems in catchwire.toml and 1 catalog
$ echo $?
1
```

| Exit code | Meaning                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | every catalog checks out: `1 mutant in 1 catalog checks out`                                                                                                                                       |
| 1         | the check ran and found problems: in a catalog, in a catcher's test or harness, or a catalog glob that matches no file                                                                             |
| 2         | no catalog was checked: `catchwire.toml` is missing, is not UTF-8 text or valid TOML, or fails its schema (a glob that leaves the repo included); also a usage error or a failure inside catchwire |

The split follows ESLint and Ruff, which both exit 1 for findings and 2 for a configuration problem
or an internal error.

The line is that of the key the problem is about: the `find`, `replace` or `file` of the edit at
fault (an `also` edit's own keys for an `also` edit), the catcher's `test` or `harness`, the second
`id` of a duplicate, or the unknown key itself. A problem with no key of its own, such as a missing
key, names the line of the table that lacks it, which for a mutant is its `[[mutant]]` header. A
duplicate id also names the file and line of its first use. A problem about a whole file (it cannot
be read, is not UTF-8 text, or is not valid TOML) names no line before the message; the TOML parse
error names its line and column in the message. `catchwire.toml` problems follow the same rule.
The `file:line:` prefix is the one `grep -n` prints; compilers such as clang print
`file:line:column:`, and editors and terminals open either form at the line.

Problems found:

- a catalog that is not valid TOML, or has an unknown or missing key;
- two mutants with the same id, in one catalog or across catalogs;
- an edit that breaks a rule in [Edits](#edits);
- a catcher whose test file does not exist, or whose harness cannot be chosen per
  [Harness choice](#harness-choice). `check` only looks up the test file; it does not read it;
- a catalog catchwire cannot read, or that is not UTF-8 text. A catalog glob counts the files it
  matches and skips directories; a match that is a dangling symbolic link is reported as a catalog
  that does not exist;
- a path that leaves the repo, per [`catchwire.toml`](#catchwiretoml).

## Harness protocol (sketch, PR 2)

A harness is an executable. The core spawns one per worker copy of the source and talks to it in
JSON lines on stdin and stdout, the way go-plugin and LSP servers work. The core knows only the
protocol, so a harness can be written in any language.

```text
harness → core  {"catchwire": 1}                       # handshake; on a version mismatch the core stops with a clear error
core → harness  {"id": 7, "run": {"test": "src/add.test.ts", "title": "adds",
                 "changed": ["src/add.ts"], "timeoutMs": 4000}}
harness → core  {"id": 7, "status": "failed", "reason": "assertion", "ms": 12}
```

A harness reports only what the test did: `status` is one of `passed`, `failed`, `skipped`, or
`not-found`. It reports no verdict.

## Verdicts (sketch, PR 2)

The core decides every verdict, so a third-party harness cannot change the rules. A run starts with
a baseline: every catcher runs on the unmutated source and must pass, and a catcher that does not
stops the run before any mutant is applied. Then each mutant is applied, its catcher runs, and the
source is restored:

| Harness report with the mutant applied                           | Verdict                        |
| ---------------------------------------------------------------- | ------------------------------ |
| `failed`                                                         | caught                         |
| `passed`                                                         | survived                       |
| `not-found`, or `skipped`                                        | empty: the catcher ran no test |
| no report: the harness crashed, broke the protocol, or timed out | broken                         |

PR 2 settles the exact mapping with the protocol.

## Compile-diagnostic catchers (sketch, PR 3)

Some behaviors are pinned by the type checker rather than by a test: pico has about 100 such
mutants. PR 3 adds a catcher kind whose harness runs a compiler (tsc, `cargo check
--message-format=json`) and reports diagnostics with file and line. The core counts such a mutant
as caught only when an error lands on the line the catcher pins. The schema in this design has no
such catcher yet; pico's typecheck catchers wait for PR 3.

## Parallel workers and `--json` (sketch, PR 4)

Each worker gets its own copy of the source and its own harness process, so harnesses never see
parallelism. `catchwire run --json` prints one result per mutant with `outcome`, `reason`
(assertion, thrown, timeout, typecheck), and `ms`.

## Mechanism and policy

catchwire provides mechanism: `check`, `run`, `changed`, `diff`, the harnesses, and JSON output.
Repo policy stays in the repo that adopts it. In pico, "every changed source file needs a mutant",
the base and head output a PR body shows, and running in 4 shards stay in pico's `AGENTS.md` and
shipyard config.

## Plan

| PR  | Lands                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | the toolchain, lints, `AGENTS.md`, this design, and `catchwire check`                                                                                                                                                                             |
| 2   | `catchwire run`, the protocol package, `harness-command` with vitest through JUnit, `catchwire changed <base>`, and catchwire's own catalog: pico's 110 mutants of `scripts/mutants/mutate*.ts`, ported to TOML; from here catchwire tests itself |
| 3   | a nextest preset and compile-diagnostic catchers                                                                                                                                                                                                  |
| 4   | one source copy per worker in parallel, and `--json` results                                                                                                                                                                                      |
| 5   | the persistent vitest harness                                                                                                                                                                                                                     |
| 6   | `catchwire diff <base> <head>`: added, removed, and renamed mutant ids                                                                                                                                                                            |

## Toolchain

- `bun run fmt:check`: oxfmt.
- `bun run lint`: oxlint with the rules in [`.oxlintrc.json`](../.oxlintrc.json) (correctness, no
  `any`, no non-null assertion, kebab-case file names, no import cycles, no `effect` barrel imports,
  and no `vi.mock`, `vi.spyOn` or `toHaveBeenCalled*` in tests), then
  [`scripts/check-line-caps.ts`](../scripts/check-line-caps.ts): 300 lines per source file and 600
  per test file, blank lines not counted.
- `bun run typecheck`: `effect-tsgo tsc` with the Effect diagnostics in
  [`tsconfig.json`](../tsconfig.json).
- `bun run test:all`: vitest with `@effect/vitest`.

[`.shipyard/tests.toml`](../.shipyard/tests.toml) declares these four commands for shipyard.
