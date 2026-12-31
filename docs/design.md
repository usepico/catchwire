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

| Package                    | npm name                                              | State                                                                                                                          |
| -------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `packages/catchwire`       | `@usepico/catchwire`, bin `catchwire`                 | the CLI and core; `check`, `run`, `changed` and `diff` exist                                                                   |
| `packages/protocol`        | `@usepico/catchwire-protocol`                         | the message schemas and the protocol version, in [`protocol.ts`][protocol]                                                     |
| `packages/harness-command` | `@usepico/catchwire-command`, bin `catchwire-command` | runs one test per request through a command and reads its JUnit report or its type errors; presets: `vitest`, `nextest`, `tsc` |
| `packages/harness-vitest`  | `@usepico/catchwire-vitest`                           | sketch (PR 6): a persistent vitest process, with vitest as a peerDependency                                                    |

[protocol]: ../packages/protocol/src/protocol.ts

The core never imports a harness, and `bun run lint` holds that in two places. An override in
[`.oxlintrc.json`](../.oxlintrc.json) forbids `packages/catchwire` from importing a
`@usepico/catchwire-*` package other than the protocol package, or a relative path into
`packages/harness-*`. [`scripts/check-package-deps.ts`](../scripts/check-package-deps.ts) fails a
workspace package whose `package.json` depends on another workspace package other than the
protocol package. It also reads every import in each package: a relative import must resolve
inside its own package, and a workspace package may be imported only by a package that depends on
it. JUnit parsing and each framework's quirks live in the harness packages, not in
the core: for example, vitest exits 0 when `-t` matches no test, and only harness-command's vitest
preset knows that.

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
command = ["bunx", "catchwire-command", "vitest"] # the executable that speaks the harness protocol
timeout = 120 # optional: seconds to wait for a handshake or a reply before stopping the harness

[copy] # optional: how `run` opens and closes its copy of the repo; without it, catchwire uses cp
open = ["ovnfs", "new", "--name", "{name}"] # runs in the repo root and prints the copy's path
close = ["ovnfs", "rm", "{name}"]

[changed] # optional: what `changed` counts as source code
source = ["src/**/*.ts"] # the source files
exclude = ["src/generated/**"] # optional: files the source globs match that are not source
ignore = [
  '^\s*//',
  '''^\s*import[\s{][^;'"=(]*?['"][^'"\n]*['"]''',
] # optional: lines a match of one of these touches are not code

[select] # optional: what `changed` runs beyond the added and changed mutants
always = ["catchwire.toml"] # a changed file these globs match runs every mutant
```

The schema is `RepoConfig` in
[`packages/catchwire/src/repo-config.ts`](../packages/catchwire/src/repo-config.ts). `catalogs`,
`tests`, `command`, `open`, `close`, `source`, `exclude` and `always` are non-empty lists of
non-empty strings, and `timeout` is a number of seconds of at least 0.001, 120 when it is left out.
`ignore` is a list of JavaScript regular expressions, compiled with the `g`, `m` and `u` flags; one
that does not compile is a `catchwire.toml` problem. An unknown key is an error, so a typo fails
instead of being ignored. `check` validates `command` only as such a list; `run` spawns it, as
[Harness protocol](#harness-protocol) describes. `{name}` in `open` and `close` stands for the
copy's name; [Copies](#copies) describes both commands, and
[`catchwire changed`](#catchwire-changed) the `[changed]` and `[select]` keys.

Globs follow `effect/Glob`: `*` stays within one path segment, `**` matches any number of
segments, `{a,b}` picks alternatives, and wildcards skip names that start with `.`. A catalog glob
counts only the files it matches; a directory whose name matches is skipped.

A select glob, in `[select] always` or a catalog's `select`, is such a glob or `!` followed by one.
catchwire matches it against the changed paths with `Glob.match`, so a glob that names a directory,
such as `src`, matches no path under it; write `src/**`. `PathFilter` would read the same list in
order, so that a later glob overrides an earlier one, as GitHub Actions reads `paths`; catchwire
reads it as two sets instead: a path is in the list when it matches at least one glob without `!`
and no glob with `!`, wherever each stands. `selectRule` in
[`path-selection.ts`](../packages/catchwire/src/path-selection.ts) holds the rule.

## Catalogs

A catalog is a TOML file with one `[[mutant]]` table per mutant. TOML literal strings (`'...'` and
`'''...'''`) hold source text without escapes, which matters because finds often contain quotes,
backslashes, and newlines. Pico's 76 TS catalogs, 1747 mutants, convert to TOML and parse back
equal to the TS values.

```toml
select = ["src/**", "!src/**/*.md"] # optional: changed files that make `changed` run these mutants

[[mutant]]
id = "add returns the sum"
file = "src/add.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "src/add.test.ts", title = "adds" } # optional: harness = "vitest"
select = ["scripts/build.ts"] # optional: more select globs for this mutant alone

[[mutant.also]] # optional extra edits, applied together with the first
file = "src/sum.ts" # optional; defaults to the mutant's file
find = "..."
replace = "..."
```

The schema is `CatalogMutant` in [`packages/catchwire/src/mutant.ts`](../packages/catchwire/src/mutant.ts),
read by `parseCatalog` in [`packages/catchwire/src/catalog.ts`](../packages/catchwire/src/catalog.ts).
Unknown keys are errors here too.

`select` says which changed files make [`catchwire changed`](#catchwire-changed) run a mutant that
was neither added nor changed. Both lists are non-empty lists of select globs, read as in
[`catchwire.toml`](#catchwiretoml), and a glob that is absolute or has a `..` segment is a problem.
A mutant's `select` adds to its catalog's, and the `!` globs of either list apply to both. Most
mutants of a catalog depend on the same files, so the catalog's list is the one a repo writes, and
a mutant's own list is for the exception. `select` says when a mutant runs, not what it is: a
change to it alone neither adds nor changes the mutant, in `changed` or in `diff`. `changed
--direct` reads no `select`, while `check` still validates it.

A catcher with a `title` names a test. A catcher without one is a diagnostic catcher: its `test` is
a directory or a file, and a compiler's diagnostic must land in it (see
[Diagnostic catchers](#diagnostic-catchers)). It may pin lines of a file:

```toml
catcher = { test = "src", harness = "typecheck" } # any diagnostic under src/
catcher = { test = "src/kind.ts", harness = "typecheck", lines = ['    case "b":'] }
```

Each entry of `lines` is the whole text of one line of `test`, indentation included. A catcher with
both `title` and `lines` is a schema problem.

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

Catalogs are data rather than code, so `catchwire changed` and `catchwire diff` read a catalog at
the base with `git cat-file blob <base>:<path>` without running it, and repos in any language can write them.

catchwire has no "area" concept. `run` selects mutants by the path of their catalog, and
`--shard i/n` splits a run across machines; see [`catchwire run`](#catchwire-run).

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
catchwire.toml:12: select glob "nowhere/**" matches no file
5 problems in catchwire.toml and 1 catalog
$ echo $?
1
```

| Exit code | Meaning                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | every catalog checks out: `1 mutant in 1 catalog checks out`                                                                                                                                       |
| 1         | the check ran and found problems: in a catalog, in a catcher's test or harness, or a catalog or select glob that matches no file                                                                   |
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
- a catcher whose test does not exist, whose harness cannot be chosen per
  [Harness choice](#harness-choice), or, for a catcher with a `title`, whose test is not a file.
  `check` only looks up the test; it reads it only for pinned lines;
- a catcher with `lines` whose test is a directory, or a pinned line that matches no line of the
  test or more than one: `the pinned line "    case \"b\":" matches 2 lines in src/kind.ts`, at
  the line of that entry of `lines`;
- a catalog catchwire cannot read, or that is not UTF-8 text. A catalog glob counts the files it
  matches and skips directories; a match that is a dangling symbolic link is reported as a catalog
  that does not exist;
- a path that leaves the repo, per [`catchwire.toml`](#catchwiretoml);
- a select glob without `!`, in `[select] always`, a catalog's `select` or a mutant's, that matches
  no file in the working tree, at the line of that entry of the list, as for a catalog glob, which
  is the line of the `select` or `always` key when the list stands on one line:
  `select glob "srcx/**" matches no file`, worded like the catalog glob problem, as ESLint says
  `No files matching the pattern "x" were found`. A glob that matches only a directory counts as matching none, since no changed path
  matches it, so a moved directory cannot empty a selection unseen. A `!` glob that matches nothing
  excludes nothing, and is no problem.

A usage error in any command, such as an unknown flag or a flag value that fails its check, prints
the command's help and the error on stderr, leaves stdout empty, and exits 2, `--json` or not, as
git and cargo print theirs on stderr. `--help` prints the help on stdout. `usageOnStderr` in
[`catchwire.ts`](../packages/catchwire/src/catchwire.ts) sends it there.

## `catchwire run`

`run` runs the mutants of every catalog, or of the catalogs under the paths it is given, in a copy
of the repo. It prints one verdict per mutant in the form `check` uses for problems, then a
summary. The command is in
[`packages/catchwire/src/run-command.ts`](../packages/catchwire/src/run-command.ts).

```text
$ catchwire run
mutants/add.toml:2: "add returns the sum": caught (assertion)
mutants/add.toml:9: "add ignores the order of its arguments": survived (every test passed)
mutants/add.toml:16: "add has a test for zero": empty (no test matches the catcher's title)
mutants/add.toml:23: "add runs under the other harness": broken (on the unmutated source, the harness exited with code 3 before its handshake)
  cannot start: no runtime
4 mutants tested in 1.5s: 1 caught, 1 survived, 1 empty, 1 broken
$ echo $?
1
```

The line under a broken verdict is the end of the harness's stderr, indented by two spaces; a
verdict line itself starts with the catalog path and the line of the mutant's `id`. When `git
status` shows uncommitted changes, the summary ends with `; the working tree has uncommitted
changes, and the run included them`.

A run goes in this order:

1. It reads `catchwire.toml`. A path argument with no catalog under it, or one that leaves the
   repo, is a usage error.
2. It closes the copies that dead runs left behind, and opens the first worker's copy of the repo
   as it is, uncommitted and untracked files included (see [Copies](#copies)).
3. It applies every `check` rule to the copy. Problems print exactly as `check` prints them, and
   the run exits 1 without running a test. Then it opens a copy for each further worker, all at
   once (see [Parallel workers](#parallel-workers)).
4. Baseline: each catcher of the selected mutants runs once on the unmutated source, on whichever
   worker is free. A catcher that fails stops the run, once every baseline is done, before any
   mutant is applied:

   ```text
   src/add.test.ts: "adds two numbers": fails on the unmutated source (assertion)
     AssertionError: expected 2 to be 3 // Object.is equality

      ❯ src/add.test.ts:6:17
   1 catcher fails on the unmutated source, so catchwire applied no mutant
   ```

   The indented lines are the test's own error, as the harness sent it in `error` (see
   [Harness protocol](#harness-protocol)). The core removes ANSI escape sequences and any other
   escape character, and shows at most 40 lines. A longer error shows its first 20 lines, the line
   `[... <n> lines omitted ...]`, and its last 19, so the message at the start and the location at
   the end both stay. A catcher whose failed reply has no error text prints its line alone. The
   error of a mutant that is caught is not shown and not stored in the cache.

   A diagnostic catcher prints its test alone, then the first diagnostic the harness reported,
   wherever it landed:

   ```text
   src: fails on the unmutated source (diagnostic)
     lib/count.ts:1: error TS2322: Type 'string' is not assignable to type 'number'.
   ```

   Catchers that differ only in `lines` send the same request, so they share one baseline run.
   A catcher that runs no test, or whose harness breaks, gives its mutants that verdict without
   applying them (see [Verdicts](#verdicts)).

5. Each worker takes the next mutant in catalog order. It starts the catcher's harness in its own
   copy if none is running there, so a harness never loads mutated source. Then it writes the
   mutated files into its copy, sends the run request, and writes the original text back.
   `mutantVerdict` in [`mutant-run.ts`](../packages/catchwire/src/mutant-run.ts) holds this step.
   A verdict prints as soon as every earlier mutant has one, so the lines come in catalog order.
6. It stops every worker's harnesses and closes every copy. Ctrl-C does the same, and the run
   exits 130.

`catchwire run packages/protocol` runs the catalogs whose path is under `packages/protocol`. A path
names a directory or a catalog file, and `.` names the whole repo. `--shard <index>/<count>`, such
as `--shard 2/4`, runs one part of the selected mutants: catchwire groups the mutants by catcher,
in catalog order, and deals the groups round-robin, so a catcher's mutants share one shard and its
baseline runs once. A shard that holds no mutant exits 0. `catalogFilter`, `parseShard` and
`shardOf` in [`selection.ts`](../packages/catchwire/src/selection.ts) hold these rules, ported
from pico's `scripts/mutate-shard.ts`. `--shard` and `--jobs` combine: the workers split the
shard's mutants.

| Exit code | Meaning                                                                                                                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | every selected mutant is caught, or the shard holds no mutant                                                                                                                                                                                       |
| 1         | a mutant survived, is empty or is broken; a catcher fails on the unmutated source; a harness wrote a line that answers no request; or `check` found a problem                                                                                       |
| 2         | no mutant ran: a usage error, a `catchwire.toml` problem as in `check`, a copy that could not be opened, a harness that speaks another protocol version, or a failure inside catchwire; or every mutant was caught and the copy could not be closed |
| 130       | the run was interrupted                                                                                                                                                                                                                             |

### Copies

catchwire never writes the working tree. Each worker runs its mutants in a copy of the repo of
its own, named `catchwire-<pid>-<n>` for worker `<n>`.

Each run keeps its copies and their ledger in `$TMPDIR/catchwire-<uid>`, with the uid of the user
who runs it. The system temp directory keeps them out of the repo's test and lint globs. A later run
executes the close commands this directory holds, so like tmux's socket directory it must belong to
the user and give no one else any access. catchwire creates it with mode 0700. When it exists with
another owner, other modes, or as a symlink, the run stops with exit code 2 before any test runs:
`catchwire: bad ownership or modes for directory <dir>: it must be a directory only this user can
use`, worded like ssh's `bad ownership or modes for directory`.

- Without `[copy]`, catchwire copies the repo into `$TMPDIR/catchwire-<uid>/catchwire-<pid>-<n>`:
  first with `cp -cR`, which clones files on APFS; then with `cp -R --reflink=auto`, which clones
  them on btrfs and XFS; then with plain `cp -R`. It closes the copy with `rm -rf`.
- With `[copy]`, catchwire runs `open` in the repo root and takes the trimmed stdout as the copy's
  path, then runs `close` in the repo root to remove it. Ctrl-C stops a running `open`, and the run
  then closes whatever it opened. A path that is empty, is not a directory,
  or overlaps the working tree or another worker's copy stops the run with exit code 2 before any
  test runs. A path overlaps when, after symlinks resolve, it is that directory, lies inside it, or
  contains it: `the [copy] open command <open> printed "<path>", which is the copy of worker 1`.
  An `open` that ignores `{name}` and prints the same path each time can serve one worker only.
  `{name}` in either command stands for the copy's name. With ovnfs, `ovnfs new` copies the folder
  as it is, uncommitted and untracked files and `node_modules` included, and it forks an ovnfs
  checkout in place of copying it.

A run that is killed cannot close its copy, so each run records its copies in a ledger:
`$TMPDIR/catchwire-<uid>/<name>.json`, one file per open copy, written to a temporary file and
renamed into place. The entry is named after the copy, so it carries the run's pid. It holds the
close command with the directory to run it in, and the copy's path: the built-in copy's path from
the start, and the path `open` printed once it returns. A run of four workers has four entries, and a
later run closes each of them as below. A run closes a copy in the repo root it was
opened from, or in `$TMPDIR/catchwire-<uid>` when that root no longer exists, so a working tree
removed after a killed run does not block the cleanup. Before it opens its own copies, a run closes
the copy of every entry whose pid `ps` no longer finds; it never touches an entry of a live run. To
close a dead run's copy, a run first claims the entry by renaming it to `<name>.json.closing-<pid>`
with its own pid, so of two runs that start together only one closes it. A claim whose pid is dead
is claimed again.

The next run settles each entry of a dead run by what it finds, wherever that run stopped:

| The entry                           | The next run                                                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| has a path that no longer exists    | drops the entry without running `close`                                                                                                               |
| has a path that exists              | runs `close`; drops the entry if `close` succeeds or the path is gone after it, and otherwise prints the failure and keeps the entry for the next run |
| has no path (`open` never returned) | runs `close`; drops the entry either way, and prints the failure once                                                                                 |

A killed run can leave its `close` still running after the claim's pid has died, so a later run may
run `close` a second time. That second `close` succeeds, or it fails and the rows above settle the
entry on this run or the next. When a run cannot close its own copy, it prints why and keeps the entry,
and a run that would have exited 0 exits 2. The ledger is in
[`copy-ledger.ts`](../packages/catchwire/src/copy-ledger.ts), and the copies in
[`repo-copy.ts`](../packages/catchwire/src/repo-copy.ts).

## `catchwire changed`

`changed <base>` is the check a repo runs on each pull request: every source file that gained code
needs an added or changed mutant whose `file` is that source file, and every added or changed
mutant must be caught, along with every existing mutant the changed files select. It first applies
every `check` rule to the working tree, and a problem prints and exits as in `check`, so a broken
catalog never passes as nothing to check. Then it prints the source files that have no such
mutant, a summary, and runs the added, changed and selected mutants exactly as
[`catchwire run`](#catchwire-run) does, with the same copies, harnesses, verdict lines and run
summary; it takes `run`'s `--jobs`, `--json` and `--shard` (see
[`changed --shard`](#changed---shard)), and `--direct` narrows the selection and reuses the caught
verdicts of earlier runs (see [The cache of `changed --direct`](#the-cache-of-changed---direct)). The command is in
[`changed-command.ts`](../packages/catchwire/src/changed-command.ts), the rules are pure functions
in [`changed-rules.ts`](../packages/catchwire/src/changed-rules.ts) and
[`path-selection.ts`](../packages/catchwire/src/path-selection.ts), and the git reads are in
[`git-change.ts`](../packages/catchwire/src/git-change.ts). The source and mutant rules are ported
from pico's `scripts/mutate-changed.ts`.

```text
$ catchwire changed origin/main
src/add.ts: gained code, and no added or changed mutant names it as its file
2 source files gained code since origin/main, 1 with no added or changed mutant; 1 mutant added or changed, 1 selected by changed files
mutants/add.toml:2: "add returns the sum": caught (assertion)
mutants/sub.toml:2: "sub returns the difference": caught (assertion)
2 mutants tested in 0.4s: 2 caught
$ echo $?
1
```

- The base is the merge base of `<base>` and `HEAD`, so commits that landed on the base branch
  after the branch point do not count. catchwire compares the base's tree with the working tree,
  the tree `run` tests: uncommitted changes and untracked files that git does not ignore count,
  and the summaries then end with a note that says so. A renamed file is compared with its old
  path, and an untracked file counts as new.
- A file is source when one of the `[changed]` `source` globs matches it and no `exclude` glob, no
  catalog glob and no harness `tests` glob does. Without a `[changed]` table no file is source,
  and `changed` checks only the added, changed and selected mutants.
- A source file gained code when it ends with more code lines than it had at the merge base; a new
  file, untracked ones included, starts from 0, so any code in it counts, and so does a file that
  was a submodule at the merge base. A symlink's text is the path it holds, as git stores it, so
  pointing it elsewhere gains no code. A code line is a line that
  is not blank and that no match of an `ignore` pattern touches, and the rule is `codeRule` in
  [`changed-rules.ts`](../packages/catchwire/src/changed-rules.ts). A rewrite that leaves a file
  with as many code lines or fewer needs no new mutant. The existing mutants that name the file
  still run, and the `check` rules that `changed` applies first fail a mutant whose `find` the
  rewrite removed. Counting every added line instead demanded mutants for a pico pull request that
  only deleted code, because git shows the lines rewritten around each deletion as added.
- An `ignore` match of no characters touches the line it is on. catchwire matches each
  pattern against the file's whole text, so `^` is the start of any line and a match can span
  lines: `^\s*//` quiets a comment line, and `^\s*import[\s{][^;'"=(]*?['"][^'"\n]*['"]` every line
  of a static import, up to the line of its module name, so code after an import without a
  semicolon and a dynamic `import ("./a.ts")` still count. A match that touches part of a line quiets the whole line. catchwire knows no
  language, so a repo
  quiets its own comments and imports this way; pico's tool parses TypeScript for it instead.
  Patterns matched one line at a time missed multi-line export lists in 4 of 12 pico merges, which
  is why a match may span lines.
- A mutant is added or changed when its catalog at the base, read with `git cat-file`, holds no
  equal mutant at the same catalog path. Two mutants are equal when their decoded `id`, edits and
  catcher are, so `./src/add.ts` and `src/add.ts` are the same file, a mutant whose `replace`
  changed runs again, and one whose `select` alone changed does not. A mutant in a renamed catalog
  counts as added.
- The changed paths are every path that differs between the base's tree and the working tree:
  added, modified and deleted files, both paths of a renamed one, and untracked files that git
  does not ignore. Each is compared in normal form, as `RepoPath` reads a catalog path.
- A changed path selects an existing mutant when it is one of the files the mutant's edits name,
  its catcher's `test` or a path under that `test` when it is a directory, or a path the select
  globs of the mutant and its catalog take in. The first two hold whatever the `!` globs say, so a
  mutant always runs when its own source or test changes.
- A changed path that `[select] always` takes in selects every mutant of every catalog. catchwire
  lists no such file itself; catchwire's own `catchwire.toml` lists `catchwire.toml`, since a
  changed harness command can change every verdict. A file that no glob takes in, such as a
  lockfile, selects nothing, and the repo's full `catchwire run` is what covers it.
- With `--direct`, a changed path selects an existing mutant only when it is one of the files the
  mutant's edits name or its catcher's `test` or a path under it, and no select glob of a mutant or
  a catalog selects anything. `[select] always`, the added and changed mutants and the source files
  that gained code count as without it, and the summary keeps its words, so `selected by changed
  files` counts the direct selection. A repo whose catalogs select a whole package runs hundreds of
  mutants on each pull request without it; with it, the pull request runs the mutants of the files
  it touched, and a change that weakens the catcher of a mutant in another file shows in the repo's
  full `catchwire run`.
- The added and changed mutants and the selected ones are two disjoint sets: a mutant that is both
  counts once, as added or changed. The summary counts both, `1 mutant added or changed, 20
  selected by changed files`, and the run takes their union in catalog order.

| Exit code | Meaning                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | every source file that gained code has an added or changed mutant, and every added, changed and selected mutant is caught, or the shard holds no mutant; or there is nothing to check |
| 1         | `check` finds a problem, a source file that gained code has no added or changed mutant, or the run of the added, changed and selected mutants exits 1 as `run` would                  |
| 2         | a `catchwire.toml` problem as in `check`, a git command that fails (such as a base git cannot find), or an exit 2 of the run as in `run`                                              |
| 130       | the run was interrupted                                                                                                                                                               |

When no source file gained code, no mutant was added or changed and no changed path selects a
mutant, `changed` prints `no source file gained code since <base>, no mutant was added or changed,
and no changed file selects a mutant, so there is nothing to check` and exits 0.

### `changed --shard`

`changed --shard <index>/<count> <base>` runs one part of the mutants `changed` selected, so a pull
request can test them on several machines. The flag is `run`'s: `shardFlag` in
[`run-command.ts`](../packages/catchwire/src/run-command.ts) defines it for both commands, so the
syntax and the refusal text (exit 2) have one source, and `shardOf` in
[`selection.ts`](../packages/catchwire/src/selection.ts) deals the parts as in `run`: the mutants
group by catcher in catalog order, and the groups go round-robin. It combines with `--jobs`,
`--json`, `--direct` and `--force`.

```text
$ catchwire changed --shard 1/2 origin/main
0 source files gained code since origin/main; 0 mutants added or changed, 6 selected by changed files; shard 1/2 holds 4 of 6 mutants
...
4 mutants tested in 1.9s: 4 caught
```

- The deal covers every added, changed and selected mutant, before the cache filter of `--direct`.
  If only the mutants the cache lacks were dealt, a rerun of one failed shard that restores a
  newer cache would deal differently from the first run and hand its surviving mutant to another
  shard, which would pass. Each shard then replays the cached verdicts of its own part only.
- Every shard reports the source files that gained code with no added or changed mutant and exits
  1 on them, an empty shard included, because that check concerns the whole change and no shard
  number is special.
- The counts in the summary line describe the whole change, so with `--shard` the line ends, before
  the uncommitted-changes note, with `; shard <index>/<count> holds <part> of <all> mutants`, where
  `<all>` is the added or changed mutants plus the selected ones. Without it, `6 selected` followed
  by `2 mutants tested` would read like lost mutants. The last line is the run summary of the
  shard's mutants, as in `catchwire run --shard`. A shard that holds no mutant while others do
  prints the summary line and then `0 mutants tested in Xs`, with `, 0 from the cache` under
  `--direct`, and exits 0. When the change selects no mutant at all, the nothing-to-check line stays
  as it is and exits 0.
- `--json` adds no key. The `changed` and `selected` of the summary object describe the whole
  change, and `mutants` counts the shard's, so a reader can check that the shards add up.
- All shards must run on the same tree: the same commits, the same base, the same flags other than
  the index, and the same count. Shards that differ in any of them deal different parts, and a
  mutant can fall between two shards. cargo-mutants warns of the same in its sharding docs.
  catchwire cannot check this, so the repo that runs shards keeps them identical, and a required
  job that gathers the shards' results sees a missing shard only if the repo counts them.

### The cache of `changed --direct`

A pull request is tested about six times, and each push reran the mutants the push before had
already seen caught. `changed --direct` keeps each caught verdict in a cache and does not run the
mutant again while its direct inputs are unchanged. `runWithCache` in
[`cached-run.ts`](../packages/catchwire/src/cached-run.ts) holds the flow, `mutantKeys` in
[`cache-key.ts`](../packages/catchwire/src/cache-key.ts) the key, and
[`verdict-cache.ts`](../packages/catchwire/src/verdict-cache.ts) the files.

```text
$ catchwire changed --direct origin/main
0 source files gained code since origin/main; 0 mutants added or changed, 3 selected by changed files
mutants/math.toml:4: "add returns the sum": caught (assertion), from the cache
mutants/math.toml:11: "sub returns the difference": caught (assertion)
mutants/other.toml:4: "mul returns the product": caught (assertion), from the cache
1 mutant tested in 0.4s, 2 from the cache: 3 caught
```

- Only `changed --direct` reads and writes the cache. `run` and `changed` without `--direct` never
  touch it: a mutant that a select glob picks depends on files its key does not cover, and the
  repo's full `catchwire run` stays a check that reuses nothing.
- Only a caught verdict is stored. A mutant that survived, is empty or is broken runs again on the
  next run, and so does every mutant of a run whose baseline failed.
- A run stores its caught verdicts only when every failure in it is a mutant's own verdict. A run
  whose harness writes a line that answers no request, or that fails in any other way, such as a
  copy that does not close, stores nothing, even when a mutant of the run also survived, so the next
  run with the same inputs fails the same way instead of passing from the cache. A broken verdict
  does not count as the mutant's own: a harness that writes an extra line after one reply breaks the
  reply to the next request, so a run with a broken mutant stores nothing either.
- A run forgets what it contradicts. When a mutant that ran gets a verdict other than caught, or its
  catcher fails on the unmutated source, catchwire removes the entry stored under the mutant's key.
  A `--force` run that finds a survivor through an input the key leaves out therefore makes the next
  run test that mutant again.
- The key is the content, so restoring a catcher's test byte for byte restores its key: a mutant
  that survived its weakened test and was caught by the original before comes from the cache again
  once the original is back.
- A mutant from the cache runs neither its baseline nor its mutant, and when every selected mutant
  comes from the cache, catchwire opens no copy and starts no harness. Its verdict line ends with
  `, from the cache`, and the summary counts as tested only the mutants that ran, then how many came
  from the cache, the way Turborepo prints `Cached: 2 cached, 3 total` and Nx marks a task
  `[local cache]`. With `--json`, a mutant from the cache has `"cached": true` and `"ms": 0`, and the
  summary of `changed --direct` adds `cached`; `mutants` and the outcome counts include the mutants
  from the cache.
- `--force` runs every selected mutant whatever the cache holds, and stores the caught verdicts it
  finds, as StrykerJS's `--force` reruns every mutant in an incremental run and Turborepo's
  `--force` ignores and overwrites its cache. `--force` without `--direct` is a usage error, exit
  code 2: `catchwire: --force requires --direct`.

The key is the SHA-256 of these direct inputs, together:

| Input              | What enters the key                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| the catalog        | its path                                                                                                                                                                                                                                                                                   |
| the mutant         | its decoded entry: `id`, every edit's `file`, `find` and `replace`, the catcher's `test`, `title`, `lines` and `harness`, and its `select`                                                                                                                                                 |
| the files it edits | the content of the file of each edit, `also` edits included, whether it is executable, and the path in the repo it resolves to through symbolic links                                                                                                                                      |
| the catcher's test | the path in the repo it resolves to through symbolic links, and the content of the file and whether it is executable, or the path, content and executable bit of every file under the directory, as `treeDigests` in [`tree-digest.ts`](../packages/catchwire/src/tree-digest.ts) walks it |
| catchwire          | the version in `packages/catchwire/package.json`                                                                                                                                                                                                                                           |
| `catchwire.toml`   | its content, so a harness command, a tests glob or a timeout that changes misses every mutant                                                                                                                                                                                              |
| the lockfiles      | the content of `bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` and `Cargo.lock` at the repo root, or that each is absent, and `bun.lock` without its workspace entries, as below                                                                                           |
| `[select] always`  | the path and content of every file its globs take in, among the files git tracks and the untracked files it does not ignore, the same files whose change selects every mutant                                                                                                              |

The mutant enters the key decoded, not as TOML text, so `./src/add.ts` and `src/add.ts` give one
key, and any change to what the mutant does gives another. The lockfiles stand for the versions of
the test frameworks and harnesses a repo installs: vitest and `catchwire-command` through a
JavaScript package manager, nextest's crates through cargo. A path that cannot be read enters the
key as the reason, such as `NotFound`. A file enters with its executable bit, which git tracks, so a
catcher script that loses it misses. An edit applies to the file its path resolves to, and a test runs
where its path resolves to, so a link that points an edited path or a catcher's test at another
file with the same content misses too.

`bun.lock` also lists the repo's own workspace packages, so adding one changes the file and would
miss every mutant, though no external package changed. What enters the key is
[`bunLockDigest`](../packages/catchwire/src/bun-lock.ts): the file parsed, without its `workspaces`
object and without the `packages` entries that name a workspace, such as
`"@acme/x": ["@acme/x@workspace:plugins/x"]`, written back in the file's order. Every other
top-level field stays, unknown ones included, and so does every `packages` key and every entry that
is not a workspace, even one of an unknown shape. A version, an integrity hash, an added or removed
external package, a nested key such as `"@acme/x/effect"`, `overrides`, `patchedDependencies` and
`catalog` still miss. The digest carries a marker, so it never equals the digest of a whole file.

When unsure, the key misses. `bun.lock` enters whole when it does not parse, when its
`lockfileVersion` is other than 1 or 2, when it has no `workspaces` object, when a value in
`workspaces` is not an object, and when it is not exactly what writing its parsed value back gives,
apart from whitespace, trailing commas and a leading byte order mark. The last check covers a
comment, an unquoted or single-quoted key, `NaN`, a number that loses precision, a reordered
numeric key and a key twice, which Bun reads as the first and `JSON.parse` as the last. Bun writes
none of these, so a file with one is unusual and costs a miss.

A copy holds the whole working tree, so a catcher's directory enters the key as the copy sees it:
files that git ignores count, and every directory enters under its path, empty ones included.
catchwire follows symbolic links to files and to directories, entering each file under its path
below the catcher's directory, and each link also enters as its target, such as `link ../fixtures`,
so a dangling link that points somewhere else changes the key. A link back to a directory the walk
is already inside enters as `cycle`, and nothing is excluded by name, `node_modules` included.

catchwire reads the inputs from the working tree before it opens the copies, and reads them again
after the run. It stores a verdict only when the mutant's key is the same both times, so an edit
made while the copies open, and still there when the run ends, never files a verdict under the
content it replaced. An edit undone before the run ends goes unseen. An interrupted run stores
nothing.

The key leaves out indirect inputs, the same class that `--direct` ignores when it selects: a helper
module a test imports, a framework config such as `vitest.config.ts`, `tsconfig.json` or
`bunfig.toml`, a lockfile below the repo root, a lockfile of another package manager, such as
`uv.lock` or `go.sum`, a harness script in the repo that `[select] always` does not take in, and the
runtime, such as the Bun or rustc version. A change to one of them can make a mutant survive while
the cache still reports it caught; the repo's full `catchwire run` is what finds it. A repo whose
verdicts depend on such a file, such as another package manager's lockfile, a framework config or a
harness script in the repo, lists it in `[select] always`, which puts its content in the key and
makes its change select every mutant. The full run also finds the case of two runs at once on the
same direct inputs that get different verdicts, which only a flaky catcher or an indirect input
changing mid-run can cause: the later store or removal of the key wins.

The reduction of `bun.lock` leaves out one more indirect input: a workspace that drops or adds a
dependency on an external package the lockfile already holds, changes a range that resolves to the
same version, or is renamed or moved. The versions stay in the key, so no test can start to run
another version of a package. With the isolated linker, a workspace that drops a dependency another
workspace keeps can no longer resolve it, and the cache still reports its catchers' mutants caught
while they would now fail on the unmutated source. The repo's own test run fails on that catcher,
and its full `catchwire run` finds it.

In catchwire's own repo the harness and the core are source files of the repo, so the catchwire
version does not track them. Its pull requests run `changed --direct` on a fresh GitHub Actions
runner that restores no cache, so no stale verdict is there to read, and its daily `catchwire run`
covers the mutants that `--direct` leaves out. A local run of that command passes `--force`, because
the developer's cache may hold verdicts from an older core or harness.

The cache lives outside the repo, in `$XDG_CACHE_HOME/catchwire`, or `$HOME/.cache/catchwire` when
`XDG_CACHE_HOME` is unset, empty or relative, as the XDG Base Directory specification says. A run
never writes the working tree, and checkouts of one repo, such as the worktrees of parallel
branches, share one cache. Each key is one file, `<key>.json`, holding
`{"outcome":"caught","reason":"assertion"}`. catchwire writes it to `<key>.json.<pid>.tmp` in the
same directory and renames it into place, so two runs that store one key at once leave one whole
entry. An entry that is missing, cannot be read or does not decode is a miss. When catchwire cannot
write an entry, it prints `catchwire: cannot write the cache: <reason>` on stderr and keeps the
exit code the run would have had. When it cannot remove the entry of a verdict a run contradicts,
it prints the entry's path, the way GNU `rm` prints `cannot remove 'x': Permission denied`, and
says to delete it, since the next run would otherwise report that mutant caught from the cache:

```text
catchwire: cannot remove the cache entry "/home/dev/.cache/catchwire/3f2a….json": PermissionDenied: …
catchwire: delete it, or later runs report its mutant caught from the cache
```

catchwire never prunes the directory; deleting it empties the cache. The cache goes where
`XDG_CACHE_HOME` points, even inside a checkout, as in CI setups that set
`XDG_CACHE_HOME=$PWD/.cache`; the entries then show in `git status` unless the repo ignores that
directory.

## `catchwire diff`

`diff <base> [<head>]` lists how the mutant catalogs changed between two trees, so a reviewer reads
a change as the named behaviors it added, removed, renamed and changed. It never runs a harness,
never checks that a find matches the source, and never checks that each catalog glob matches a
file, so a head that deletes the last catalog of a glob lists its mutants as removed. The command is in
[`diff-command.ts`](../packages/catchwire/src/diff-command.ts), the rules are pure functions in
[`diff-rules.ts`](../packages/catchwire/src/diff-rules.ts), the text and JSON output is in
[`diff-report.ts`](../packages/catchwire/src/diff-report.ts), and the git reads are the ones
`changed` uses, in [`git-change.ts`](../packages/catchwire/src/git-change.ts).

```text
$ catchwire diff main feature
mutants/math.toml:23: "div divides": added
mutants/math.toml:9: "add rejects strings": removed
mutants/math.toml:9: "sub returns the difference": renamed from "sub subtracts"
mutants/math.toml:30: "mod returns the remainder": renamed from "mod mods", changed (catcher)
mutants/math.toml:16: "mul multiplies": changed (edits)
1 mutant added, 1 removed, 2 renamed, 1 changed, 1 unchanged in feature since main
```

- The base is the merge base of `<base>` and the head, as in `changed`. Without `<head>`, the head
  is the working tree: uncommitted changes and untracked files count, and the summary reads `since
  <base>` and ends with `; the working tree has uncommitted changes, and the comparison included
  them` when `git status` shows any. With `<head>`, catchwire reads that commit's tree with git and
  never reads the working tree.
- The catalog globs come from the head's `catchwire.toml`, the working tree's or the head commit's,
  and apply to both trees, as `changed` applies the working tree's globs to the base.
- Catalogs pair by path, and each catalog pairs with at most one on the other side. A catalog that
  git's rename detection (`git diff -M`) reports as moved pairs with its old path, so moving a
  catalog changes no mutant, and a new catalog at the old path pairs with none. A moved catalog
  whose old path the globs do not match pairs with none either. Every mutant of a catalog that
  exists only at the head is added, and every mutant of one that exists only at the base is
  removed. A mutant that moves to another catalog is removed from one and added to the other.
- Within a pair of catalogs, mutants match by `id`, and two mutants are equal when their decoded
  `id`, edits and catcher are, as in `changed`; a change to `select` alone changes no mutant:

| Base                         | Head                                                    | Entry                                      |
| ---------------------------- | ------------------------------------------------------- | ------------------------------------------ |
| no mutant with the id        | the id                                                  | added                                      |
| the id                       | no mutant with the id                                   | removed                                    |
| a mutant whose id is removed | a mutant whose id is added, with equal edits and `also` | renamed, naming `catcher` when it differs  |
| the id                       | the id, with edits or a catcher that differ             | changed, naming `edits`, `catcher` or both |
| the id                       | the id, equal                                           | unchanged, counted only in the summary     |

A rename matches on edits alone because a catcher's title usually changes with the id it tests.
When several removed mutants of one pair have the same edits as several added ones, they pair in
catalog order. A mutant whose id changes along with its edits is removed and added.

A catcher is its `test`, `title`, `lines` and `harness` together: a diagnostic catcher whose pinned
lines change, or a test catcher that drops its `title` and becomes a diagnostic one, is changed in
its catcher.

Each entry is one line in the form `check` uses for problems: added, renamed and changed lines name
the head's catalog and the line of the mutant's `id` there, and a removed line names the base's.
The lines come in the order added, removed, renamed, changed, then the summary. Added, renamed and
changed lines follow the head's catalogs and the order of the mutants in each; removed lines follow
the base's. The words follow git: `git status` says new file, deleted, renamed and modified, `git
diff` writes `rename from` in its header, and `git diff --shortstat` sums up in one line of counts.

`--json` prints one JSON document on one line instead, the interface a tool that lists a pull
request's changes reads. The schema is `DiffDocument` in
[`diff-report.ts`](../packages/catchwire/src/diff-report.ts); here it is spread over lines:

```json
{
  "base": "0d3f6c2e9a1b4f7c8d5e2a6b9c0f1e3d4a5b6c7d",
  "head": "8e1a2b3c4d5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b",
  "added": [
    { "catalog": "mutants/math.toml", "line": 23, "id": "div divides", "file": "src/math.ts" }
  ],
  "removed": [
    {
      "catalog": "mutants/math.toml",
      "line": 9,
      "id": "add rejects strings",
      "file": "src/math.ts"
    }
  ],
  "renamed": [
    {
      "catalog": "mutants/math.toml",
      "line": 9,
      "from": "sub subtracts",
      "to": "sub returns the difference",
      "file": "src/math.ts"
    },
    {
      "catalog": "mutants/math.toml",
      "line": 30,
      "from": "mod mods",
      "to": "mod returns the remainder",
      "file": "src/math.ts",
      "parts": ["catcher"]
    }
  ],
  "changed": [
    {
      "catalog": "mutants/math.toml",
      "line": 16,
      "id": "mul multiplies",
      "file": "src/math.ts",
      "parts": ["edits"]
    }
  ],
  "unchanged": 1
}
```

`base` is the merge base's commit, and `head` is the head's commit or `"working tree"`. `catalog`
and `line` are those the text line prints; `line` is left out when catchwire cannot find the line,
as for a problem. `file` is the mutant's `file`, the file of its first edit. A renamed entry has
`parts`, always `["catcher"]`, only when its catcher changed. The keys are single lowercase words,
like the `outcome`, `reason` and `ms` of `run --json`, and the four lists are git's A, D, R and M.

A catalog on either side that does not decode, because it is not UTF-8 text, not valid TOML or has
an unknown or missing key, prints as `check` prints it, with `check`'s summary line, and `diff`
exits 1. So do two mutants with one id on one side, since the id would match either of them. A catalog
read with git is named `<commit>:<path>`, the form `git grep` prints for a file in a commit: the base
by the merge base's commit, the head by `<head>` as given. With `--json` these lines go to stderr,
so stdout holds a JSON document or nothing.

`diff`, like `changed`, reads a catalog in a commit as the blob at its path and does not follow a
symbolic link there, so a catalog that is a link in a commit reads as its target path and does not
decode.

| Exit code | Meaning                                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------- |
| 0         | `diff` printed the diff, an empty one included                                                                       |
| 1         | a catalog on either side does not decode, or two mutants on one side have one id                                     |
| 2         | a `catchwire.toml` problem as in `check`, a usage error, or a git command that fails, such as a base git cannot find |

## Harness protocol

A harness is an executable that runs catchers for one test framework. The core spawns it in the
copy's root and talks to it in JSON lines on stdin and stdout, the way go-plugin and LSP servers
work. The core knows only the protocol, so a harness can be written in any language. The messages
are the Effect Schemas `Handshake`, `RunRequest` and `RunReply` in
[`packages/protocol/src/protocol.ts`][protocol], beside `protocolVersion`; the core's side is
[`packages/catchwire/src/harness-process.ts`](../packages/catchwire/src/harness-process.ts).

```text
harness → core  {"catchwire": 1}
core → harness  {"id": 7, "run": {"test": "src/add.test.ts", "title": "adds", "changed": ["src/add.ts"], "timeoutMs": 120000}}
harness → core  {"id": 7, "status": "failed", "reason": "assertion", "ms": 412}
```

- Each message is one JSON object on one line. A harness writes only protocol lines to stdout and
  anything else to stderr.
- The harness writes the handshake first. A handshake with another version stops the whole run
  with exit code 2. A first line that is not a handshake, an exit before it, or no handshake
  within the timeout makes the run that needed the harness broken.
- The core sends one request at a time and sends the next only after the reply, which echoes the
  request's `id`.
- `test` is the catcher's test path, relative to the harness's working directory. `changed` lists
  the files the mutant edited, and is `[]` on the unmutated source. `timeoutMs` is how long the
  core waits for the reply before it stops the harness, in whole milliseconds.
- `title` matches literally, never as a pattern: the harness runs every test of `test` whose full
  name contains `title`. For vitest the full name is the describe titles and the test title joined
  as in `describe > title`: its JUnit report prints that name, and its `--testNamePattern` matches
  against it. For a Rust test it is the test path that nextest and libtest print, such as
  `tests::adds`, without the test binary. A diagnostic catcher's request has no `title`; the
  `vitest` and `nextest` presets then run every test of `test`.
- `status` is `passed` when the matching tests ran and passed, `failed` when one failed,
  `skipped` when matching tests exist but none ran, and `not-found` when no test matches. `failed`
  carries `reason`: `assertion`, `thrown`, `timeout` when the framework's own test timeout
  fired, or `diagnostic` when a compiler reported an error. `ms` is how long the run took. A
  harness reports what the test did and never a verdict.
- A `failed` reply may carry `diagnostics`, each `{"file": "src/kind.ts", "line": 7, "message":
  "error TS2678: ..."}`: `file` relative to the harness's working directory, `line` counted from 1.
  A core that predates the field ignores it, and a harness that never sends it still works.
- A `failed` reply may carry `error`, a string: the test's own error as its framework prints it,
  with the message and the source location, lines separated by `\n`. The core shows it only for a
  catcher that fails on the unmutated source, cleaned and cut to 40 lines (see
  [`catchwire run`](#catchwire-run)). A core that predates the field ignores it, and a harness that
  never sends it still works. The `vitest` and `nextest` presets send the body of the JUnit
  `<failure>`, trimmed, or its `message` when the body is empty, and leave `error` out when both
  are empty. The `tsc` preset sends `diagnostics` only.
- Both sides ignore fields they do not know; a change of meaning bumps the version.
- `error` is for a request that ran and whose test failed. A harness that cannot run a request has
  no field to say why: it writes why to stderr and exits. The core captures the harness's stderr,
  shows its last 20 lines only under a broken verdict, and starts a fresh harness for the next run.
- The core starts each harness in its own process group. When a reply is late, or the run is
  interrupted, it sends SIGTERM to the whole group and SIGKILL one second later. A reply that is
  not a reply, or one to another `id`, breaks the harness the same way. At the end of a run the
  core closes stdin, and a harness exits at the end of its stdin. The core waits one second for
  the harness to exit, reads what it still writes for at most one second more, then kills the
  group. The core closes stdin only between requests, so a harness may stop a running test when
  its stdin closes.
- A test may start a process in a process group of its own, which the group kill misses. Each time
  the core stops a harness, it first lists the harness's descendants by parent pid, and after the
  group kill it sends SIGKILL to those still running (`closeTree` in
  [`harness-process.ts`](../packages/catchwire/src/harness-process.ts)). Ctrl-C does not cut a
  stop short. A process that left the
  harness's tree before the core stops the harness, such as a daemon that forked twice, a child a
  finished test left behind, or a process a harness starts and abandons while it shuts down, is out
  of reach.
- A line the harness writes when no request waits for a reply breaks the protocol. Before the next
  request, the core stops the harness and the run that needed it is broken. After the last reply,
  the core prints the first such line with the count of them, and the run exits 1.

### `catchwire-command`

[`packages/harness-command`](../packages/harness-command) is the harness for frameworks that run
one test per process and write a JUnit report. `catchwire-command vitest [-- <launcher>...]` is its
vitest preset, in [`vitest-preset.ts`](../packages/harness-command/src/vitest-preset.ts). For each
request it runs

```text
<launcher> <copy>/<test> --testNamePattern=<title with regex characters escaped> --reporter=junit --outputFile.junit=<temporary file>
```

A request without a title, such as a diagnostic catcher's, leaves out `--testNamePattern`, so vitest
runs every test of the file. The launcher defaults to `vitest run`, found through `node_modules/.bin` the way package scripts
find it; a repo that starts vitest another way names its launcher, such as
`-- bun --bun run vitest run`. The preset reads the status from the JUnit report, never from vitest's exit code.
`AssertionError` is an `assertion`, `TestTimeoutError` and `HookTimeoutError` are a `timeout`, and
any other error is `thrown`. A hook that fails, such as a `beforeAll` that times out, fails the
tests it runs for: vitest reports it as a failed testcase named after its suite, beside the tests it
skipped. When the test file fails to load, vitest reports one failed testcase named after the file,
timed 0, and nothing else. Then, or when vitest exits non-zero without a failed test, the preset
writes vitest's error to stderr and exits, so the run is broken; pico's tool counts both as errors
too. vitest's file filter selects every file whose path starts with `<test>`, so a request for
`src/add.test.ts` runs `src/add.test.tsx` too. The preset reads only the testcases of the requested
file, and a failure in another file does not make the run broken. It keeps the last 64 KiB
(65,536 bytes) of vitest's output for its error messages, cut at the start of a character. vitest
runs in the harness's process group, so the core's group kill reaches its workers.
When its stdin closes mid-run, the preset stops vitest the same way the core stops a harness: it
lists vitest's descendants, stops vitest, then kills those still running (`killTree` in
[`process-tree.ts`](../packages/harness-command/src/process-tree.ts)), so a test's process in a
group of its own does not outlive a core that was killed with SIGKILL.

`catchwire-command nextest [-- <launcher>...]` is its preset for Rust, in
[`nextest-preset.ts`](../packages/harness-command/src/nextest-preset.ts). For each request it runs

```text
<launcher> --target-dir <copy>/target/catchwire --manifest-path <package manifest> --package <package name> --tool-config-file catchwire:<temporary file> --profile catchwire --no-tests=pass --ignore-default-filter -E test(~<title with escapes>)
```

The launcher defaults to `cargo nextest run`; a repo that starts nextest another way names its
launcher, such as `-- cargo +nightly nextest run`. The package manifest is the nearest `Cargo.toml`
at or above the catcher's file that has a `[package]` table (`owningPackage`), and the package name
is that table's `name`. The manifest locates the workspace, and `--package` selects the package even
when it is the workspace's root package and its `default-members` name others, so only the package
that holds the file runs, and two packages with a test titled `adds` never both run. The preset runs
every test binary of that package; it does not narrow the run to the binary that holds the file,
such as one integration test in `tests/`. The temporary tool config defines the profile `catchwire`,
whose `junit.path` is a temporary file. nextest ranks a `--tool-config-file` below the repo's own
`.config/nextest.toml`, so a repo needs no nextest config for catchwire, and its default profile,
such as a `slow-timeout`, still applies. Its `default-filter` does not: a catcher names its test, so
`--ignore-default-filter` keeps a filter that leaves out slow tests from hiding it. A repo that
defines its own `[profile.catchwire]` outranks the preset's profile, including its `junit.path`. The
title becomes nextest's contains matcher with every character other than a letter, a digit, `_` and
`:` written as a `\u{...}` escape, so it matches literally and never breaks the filterset's syntax. A
request without a title gets the filter `all()`, which runs every test of the package.

cargo builds into `target/catchwire` inside the copy, passed as an absolute path, whatever the
repo's own target directory is. A copy carries the working tree's `target/`, and cargo finds a test
binary built there up to date in the copy. An integration test that runs the crate's binary through
`env!("CARGO_BIN_EXE_<name>")` has that binary's absolute path compiled in, so it would keep running
the working tree's binary, which no mutant touches, and every such mutant would survive. A repo whose
`.cargo/config.toml` sets an absolute `build.target-dir` would also have every worker build into one
directory. The first build in each copy starts cold. cargo rejects a second `--target-dir`, so a
launcher must not pass its own.

The preset reads the status from the JUnit report (`outcomeOf`). A panic whose message starts with
`assertion`, as `assert!`, `assert_eq!` and `assert_ne!` write it, is an `assertion`; an `assert!`
with a message of its own panics with that message and counts as `thrown`, and a `panic!` whose
message starts with `assertion` counts as an `assertion`. nextest's own `slow-timeout` termination
is a `timeout`, and any other failure is `thrown`. A title that matches no test, or only `#[ignore]`
tests, is `not-found`: nextest reports neither, so the preset never replies `skipped`. nextest
writes a report for every run that gets as far as running tests, one that matches no test included.
When it writes none, as when the mutated crate does not compile, or exits non-zero with no failed
test, the preset writes the end of cargo's output to stderr and exits, so the run is broken. When
its stdin closes mid-run, the preset stops nextest the way the vitest preset stops vitest, and
nextest stops the tests it started, each in a process group of its own. Both presets run their
command and keep the end of its output through `runTestCommand` in
[`test-command.ts`](../packages/harness-command/src/test-command.ts).

`catchwire-command tsc [-- <command>...]` is its type-checker preset, in
[`tsc-preset.ts`](../packages/harness-command/src/tsc-preset.ts). For each request it runs the
command, `tsc --noEmit --pretty false` by default, found through `node_modules/.bin`, and ignores
`test`, `title` and `changed`. A tsconfig with `"pretty": true` makes TypeScript 5 print pretty
diagnostics even to a pipe, and `--pretty false` overrides it. It reads stdout and stderr, each on
its own so a write to one cannot split a line of the other, for lines of the form
`path(line,col): error TS<n>: <message>`, the form tsc prints, with pico's pattern
`^(.+?)\((\d+),\d+\): (error TS\d+: .*)$`:

| The command                               | The reply                                                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| prints one or more such lines             | `failed`, reason `diagnostic`, with every line                                                                                                       |
| prints none and exits 0                   | `passed`                                                                                                                                             |
| prints none and exits with any other code | none: the preset writes the last 9 lines of stdout, then of stderr, to stderr and exits, so the run is broken and the core's 20-line tail shows both |

A repo that type-checks another way names its command, such as `-- bun run typecheck`. The
preset spawns the command itself rather than through `runTestCommand`, which keeps only the last
64 KiB of the output, because every diagnostic counts.

## Verdicts

The core decides every verdict, so a third-party harness cannot change the rules. `verdictOf` in
[`packages/catchwire/src/verdict.ts`](../packages/catchwire/src/verdict.ts) maps a reply to a
verdict:

| Catcher on the unmutated source | Catcher with the mutant applied | Verdict                                       |
| ------------------------------- | ------------------------------- | --------------------------------------------- |
| `failed`                        | not run                         | none: the run stops before any mutant, exit 1 |
| `skipped` or `not-found`        | not run                         | empty                                         |
| broken                          | not run                         | broken                                        |
| `passed`                        | `failed`, with its reason       | caught                                        |
| `passed`                        | `passed`                        | survived                                      |
| `passed`                        | `skipped` or `not-found`        | empty                                         |
| `passed`                        | broken                          | broken                                        |

Broken means the harness crashed, broke the protocol, or did not reply within its timeout. A test
framework's own timeout, such as vitest's 5 seconds, is `failed` with reason `timeout` and counts
as caught, as in pico's tool. A diagnostic catcher's `failed` reply goes through the rules in
[Diagnostic catchers](#diagnostic-catchers).

## Diagnostic catchers

Some behaviors are pinned by the type checker rather than by a test: pico has 200 such mutants at
commit `05150b7`, most of them on `// @ts-expect-error` lines of its type tests. A diagnostic
catcher (a catcher with no `title`, see [Catalogs](#catalogs)) runs through any harness, usually
`catchwire-command tsc`, and the core judges the diagnostics of a `failed` reply.
`diagnosticVerdict` and `pinProblems` in
[`diagnostic-catcher.ts`](../packages/catchwire/src/diagnostic-catcher.ts) hold the rules, ported
from pico's `typecheckVerdict` and `catcherProblems` in `scripts/mutate-catchers.ts`:

| With the mutant applied, the harness reports            | Verdict                                                     |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| a diagnostic under `test`, and one on every pinned line | caught (diagnostic)                                         |
| diagnostics under `test`, but none on some pinned line  | survived, naming the pin and the first diagnostic in `test` |
| diagnostics, none under `test`                          | broken, naming the first diagnostic                         |
| `failed` without a diagnostic                           | broken                                                      |
| `passed`                                                | survived (the harness reported no diagnostic)               |

The core resolves the `.` and `..` segments of each diagnostic's file first (`normalizedPath` in
[`repo-path.ts`](../packages/catchwire/src/repo-path.ts), as POSIX `path.normalize` does), and
shows the resolved path in the verdict. A diagnostic is under `test` when its file is `test` or
lies inside it; a file that then starts with `../` or `/` lies outside the repo, so it is under no
`test`, not even `.`. A pinned line holds a
diagnostic when the diagnostic's file is `test` and its line is the line equal to the pin, counted
in the file as the mutant left it, so a mutant that adds lines above a pin still finds it. Lines end
at LF or CRLF, for pins in `check` and in the verdict alike.

```text
$ catchwire run
mutants/kind.toml:2: "a kind can be b": caught (diagnostic)
mutants/kind.toml:9: "a kind can be b, pinned elsewhere": survived (no diagnostic on the pinned line "export const label = (kind: Kind): string => {"; the first in src/kind.ts is at src/kind.ts:7: error TS2678: Type '"b"' is not comparable to type '"a"'.)
mutants/kind.toml:16: "a kind can be b, caught in lib": broken (every diagnostic lands outside lib, the first at src/kind.ts:7: error TS2678: Type '"b"' is not comparable to type '"a"'.)
```

Two rules differ from pico's tool on purpose:

- A pin is the whole text of a line, indentation included; pico matches a pin as a part of a line.
  A whole line cannot start to match a second line when a nearby line changes.
- Diagnostics under `test` that miss a pinned line make the mutant survive; pico calls that an
  error. The type checker ran and found the mutant elsewhere in the file, but not where the
  catcher says the behavior is pinned, which is what survived means for a test catcher.

Rust's `cargo check --message-format=json` has no preset yet.

## Parallel workers and `--json`

### Parallel workers

`catchwire run --jobs <n>` runs the mutants on `<n>` workers at once. Each worker has its own copy
of the repo, opened as [Copies](#copies) describes, and its own harness processes inside that copy,
so a harness never sees parallelism and the protocol is the same as for one worker. `<n>` is a
positive integer; `0`, a negative number or a fraction is a usage error, exit code 2. The name
follows `make --jobs` and `cargo build --jobs`.

The default is half the CPUs, at least 1. Catchers often start processes of their own, such as
pico's CLI tests, which start daemons: on a 10-core Mac, 80 of pico's catchers took 43.0s, 16.3s
and 13.9s on 1, 4 and 8 workers, so workers beyond about half the cores buy little. `--jobs 1` runs
as catchwire ran before it had workers: one copy, one harness per name, the same requests in the
same order.

A run opens `min(--jobs, selected mutants)` workers, at least one, so a run of 3 mutants opens no
idle copies. It opens the first worker's copy, checks it, then opens the other workers' copies at
once. The two phases of [`catchwire run`](#catchwire-run) stay apart: every distinct baseline runs,
spread over the workers, before any mutant is applied, and a failing baseline stops the run with
the same output as on one worker. Then the workers take mutants from one queue in catalog order,
each mutant to whichever worker is free. A mutant's files are written into the copy of the worker
that runs it.

The output does not depend on `--jobs`: verdict lines print in catalog order, each as soon as
every earlier mutant has its verdict, and only the summary's time differs. The exception is a
harness that breaks the protocol, whose damage depends on which mutant its worker runs next.

`runOnWorkers` in [`run-workers.ts`](../packages/catchwire/src/run-workers.ts) runs the two
phases, `onWorkers` in [`worker-pool.ts`](../packages/catchwire/src/worker-pool.ts) hands items to
free workers and releases the results in order, and `withRepoCopies` in
[`repo-copy.ts`](../packages/catchwire/src/repo-copy.ts) opens and closes the copies. The workers'
harnesses live in one scope whose finalizers run in parallel, so Ctrl-C stops every worker's
harnesses at once, then closes every copy at once.

### `--json`

`catchwire run --json` and `catchwire changed <base> --json` print JSON Lines on stdout instead of
text: one object per line, and nothing else on stdout. The exit codes are those of the text
output. Messages that print on stderr in text mode, such as a stale copy that would not close, a
usage error or another error that exits 2, still print on stderr, so a run that exits 2 or 130 may
end without a summary. Every object carries `"catchwire": 1`, the format's version, and a `kind`,
the way `go test -json` carries `Action` and cargo's JSON messages carry `reason`. The schema is `JsonLine` in
[`json-report.ts`](../packages/catchwire/src/json-report.ts). A run of four mutants, with each
object wrapped onto two or three lines here:

```text
{"catchwire": 1, "kind": "mutant", "catalog": "mutants/add.toml", "line": 2, "id": "add returns the sum", "file": "src/add.ts",
 "catcher": {"harness": "vitest", "test": "src/add.test.ts", "title": "adds"}, "outcome": "caught", "reason": "assertion", "detail": "assertion", "ms": 412}
{"catchwire": 1, "kind": "mutant", "catalog": "mutants/add.toml", "line": 9, "id": "add ignores the order of its arguments", "file": "src/add.ts",
 "catcher": {"harness": "vitest", "test": "src/add.test.ts", "title": "adds"}, "outcome": "survived", "detail": "every test passed", "ms": 388}
{"catchwire": 1, "kind": "mutant", "catalog": "mutants/kind.toml", "line": 2, "id": "a kind can be b", "file": "src/kind.ts",
 "catcher": {"harness": "typecheck", "test": "src/kind.ts", "lines": ["    case \"b\":"]}, "outcome": "caught", "reason": "diagnostic", "detail": "diagnostic", "ms": 2310}
{"catchwire": 1, "kind": "mutant", "catalog": "mutants/add.toml", "line": 23, "id": "add runs under the other harness", "file": "src/add.ts",
 "catcher": {"harness": "other", "test": "src/add.test.ts", "title": "adds"}, "outcome": "broken",
 "detail": "on the unmutated source, the harness exited with code 3 before its handshake", "output": ["cannot start: no runtime"], "ms": 0}
{"catchwire": 1, "kind": "summary", "mutants": 4, "caught": 2, "survived": 1, "empty": 0, "broken": 1, "failing": 0, "problems": 0,
 "ms": 3311, "jobs": 4, "uncommitted": false}
```

| `kind`      | When                                                                                                       | Keys                                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mutant`    | one per selected mutant, in catalog order                                                                  | `catalog`, `line`, `id`, `file`, `catcher`, `outcome`, `reason`, `detail`, `output`, `ms`, `cached`                                                                                                       |
| `baseline`  | a catcher that fails on the unmutated source, in the order the text lines take; no `mutant` object follows | `catcher`, `reason`, `diagnostic`, `output`                                                                                                                                                               |
| `problem`   | a `check` problem, or the lines a harness wrote after its last reply                                       | `file`, `line`, `id`, `harness`, `message`                                                                                                                                                                |
| `unmutated` | `changed` only: a source file that gained code and has no added or changed mutant                          | `file`                                                                                                                                                                                                    |
| `summary`   | always the last line of a run that exits 0 or 1                                                            | `mutants`, `caught`, `survived`, `empty`, `broken`, `failing`, `problems`, `ms`, `jobs`, `uncommitted`; `changed` adds `gained`, `unmutated`, `changed`, `selected`, and `changed --direct` adds `cached` |

- `catalog`, `line`, `id` and `file` mean what they mean in `diff --json`: `line` is the line of
  the mutant's `id`, left out when catchwire cannot find it, and `file` is the file of the first
  edit.
- `catcher` holds the `harness` that runs it, its `test`, and its `title`, or for a diagnostic
  catcher its pinned `lines` when it has any. A `baseline` catcher leaves `lines` out, since
  catchers that differ only in `lines` share one baseline.
- `outcome` is the verdict: `caught`, `survived`, `empty` or `broken`. `reason` is there only for
  `caught`: `assertion`, `thrown`, `timeout` or `diagnostic`. `detail` is the text the verdict line
  shows in parentheses, and `output` the end of a broken harness's stderr, the lines the text output
  indents under it, left out when there are none.
- `ms` of a mutant is how long its own run took, from writing its files to writing them back,
  a harness start included; it is 0 for a mutant whose verdict came from its catcher's baseline.
- A `baseline` object's `reason` is the failure's reason, and `diagnostic`, when the harness sent
  one, is the first diagnostic as the protocol carries it: `file`, `line` and `message`. Its
  `output` holds the lines the text output indents under the baseline line, cleaned and cut the
  same way, and is left out when the harness sent no error text.
- A `problem` from `check` has the `file`, `line`, `id` and `message` its text line shows; a
  harness's extra lines have `harness` and the `message` that follows the harness's name in text.
- The summary counts the mutants tested, each outcome, the catchers `failing` on the unmutated
  source, and the `problems`. `ms` is the wall time of the whole command, `jobs` the `--jobs`
  value, and `uncommitted` whether the working tree had uncommitted changes. `changed` adds
  `gained`, the source files that gained code, `unmutated`, those of them with no mutant,
  `changed`, the mutants added or changed, and `selected`, the other mutants the changed paths
  select, once it has compared the trees; when it runs no mutant its summary is the only line after the
  `unmutated` objects.
- Keys are single lowercase words, and a reader ignores keys it does not know, as in the harness
  protocol; a change of meaning bumps `catchwire`.

## Mechanism and policy

catchwire provides mechanism: `check`, `run`, `changed`, `diff`, the harnesses, and JSON output.
Repo policy stays in the repo that adopts it. In pico, "every changed source file needs a mutant",
the base and head output a PR body shows, and running in 4 shards stay in pico's `AGENTS.md` and
test configuration.

## Plan

| PR  | Lands                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | the toolchain, lints, `AGENTS.md`, this design, and `catchwire check`                                                                    |
| 2   | `catchwire run`, the protocol package, `harness-command` with a vitest preset, and catchwire's own catalog of the behaviors this PR adds |
| 3   | `catchwire changed <base>`, its `[changed]` table, and catalog entries for the behaviors of `check` and `changed`                        |
| 4   | compile-diagnostic catchers                                                                                                              |
| 5   | `--jobs`: parallel workers, each with its own copy and harnesses; `--json` results for `run` and `changed`                               |
| 6   | the persistent vitest harness                                                                                                            |
| 7   | `catchwire diff <base> [<head>]`: added, removed, renamed and changed mutants, as text or JSON                                           |

## Toolchain

- `bun run fmt:check`: oxfmt.
- `bun run lint`: oxlint with the rules in [`.oxlintrc.json`](../.oxlintrc.json) (correctness, no
  `any`, no non-null assertion, kebab-case file names, no import cycles, no `effect` barrel imports,
  no harness import in the core, and no `vi.mock`, `vi.spyOn` or `toHaveBeenCalled*` in tests),
  then [`scripts/check-line-caps.ts`](../scripts/check-line-caps.ts): 300 lines per source file and
  600 per test file, blank lines not counted, then
  [`scripts/check-package-deps.ts`](../scripts/check-package-deps.ts).
- `bun run typecheck`: `effect-tsgo tsc` with the Effect diagnostics in
  [`tsconfig.json`](../tsconfig.json).
- `bun run test:all`: vitest with `@effect/vitest`.
- `bun run catchwire run`: catchwire runs its own catalog,
  [`mutants/*.toml`](../mutants), named by [`catchwire.toml`](../catchwire.toml), with the
  catchwire and the harness of the checkout it runs in. Its `typecheck` harness runs
  `catchwire-command tsc -- bun run typecheck` for the mutants whose catcher is the type check.

GitHub Actions runs these commands. Every pull request to `main` runs
[`pull-request.yml`](../.github/workflows/pull-request.yml) on Linux, as three jobs side by side:
`checks` (`fmt:check`, `lint` and `typecheck`), `tests` (`test:all`) and `mutants`
(`catchwire changed --direct origin/main`). `tests` runs every test, because the tests start the CLI
as a process, so no import links a test to the source it covers. Once a day
[`daily.yml`](../.github/workflows/daily.yml) runs the same checks and tests and the whole catalog,
`catchwire run`, on `main`, on Linux and macOS. When one of its jobs does not pass, it opens an issue
labeled `daily-failure`, or comments on the one that is still open.

## Distribution

catchwire ships as one tarball, `usepico-catchwire-<version>.tgz`, attached to the GitHub release
`v<version>`. `bun run pack` ([`scripts/pack.ts`](../scripts/pack.ts)) writes it to `dist/`: package
`@usepico/catchwire` at the version in `packages/catchwire/package.json`, with two bins, each a
`bun build --target bun` bundle of its package's `src/main.ts` and every module it imports.
`catchwire` comes from `packages/catchwire` and `catchwire-command` from
`packages/harness-command`. The tarball has no dependencies, and its bins run under Bun. A repo
installs it by the release URL. Publishing to npm comes later.
