# catchwire

Hand-written mutation testing: each mutant names a behavior and the test that must catch it.

```sh
catchwire check   # validate catchwire.toml and every catalog it names, without running a test
catchwire run     # run every mutant in a copy of the repo and print whether its test caught it
catchwire changed origin/main # require a mutant for each source file that gained code, and run the added and changed mutants and those the changed files select
catchwire diff origin/main    # list the mutants added, removed, renamed and changed since origin/main
```

Each problem names the catalog line it is about:

```text
$ catchwire check
mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts
1 problem in 1 catalog
```

`catchwire run` prints a verdict for each mutant, then a summary:

```text
$ catchwire run
mutants/add.toml:2: "add returns the sum": caught (assertion)
mutants/add.toml:9: "add ignores the order of its arguments": survived (every test passed)
2 mutants tested in 1.2s: 1 caught, 1 survived
```

`catchwire run packages/protocol` runs only the catalogs under `packages/protocol`, and
`--shard 2/4` runs the second of four parts of a run. `--jobs 4` runs the mutants on four workers
at once, each in its own copy of the repo; the default is half the CPUs. `--json` prints one JSON
object per mutant and a summary object instead of text.

`catchwire changed` also runs the existing mutants a change could weaken: those whose file or
catcher test changed, and those whose `select` globs match a changed file. A catalog lists the files
its mutants depend on, and `[select] always` in `catchwire.toml` lists the files that run every
mutant:

```toml
# mutants/math.toml
select = ["src/**", "!src/**/*.md"] # a mutant may add its own select

# catchwire.toml
[select]
always = ["catchwire.toml"]
```

```text
$ catchwire changed origin/main
0 source files gained code since origin/main; 0 mutants added or changed, 2 selected by changed files
mutants/math.toml:4: "add returns the sum": survived (every test passed)
mutants/math.toml:11: "sub returns the difference": caught (assertion)
2 mutants tested in 1.2s: 1 caught, 1 survived
```

The formats, the plan, and the rules behind them are in [docs/design.md](docs/design.md).

## Install

catchwire ships as a tarball on each GitHub release. Its bins start with `#!/usr/bin/env bun`, so
Bun must be installed where they run.

```sh
bun add -d https://github.com/usepico/catchwire/releases/download/v<version>/usepico-catchwire-<version>.tgz
```

The package has two bins: `catchwire`, and `catchwire-command`, the harness that runs vitest,
cargo-nextest or tsc for catchwire. `catchwire.toml` names the harness by its bin:

```toml
catalogs = ["mutants/*.toml"]

[harness.vitest]
tests = ["src/**/*.test.ts"]
command = ["bunx", "catchwire-command", "vitest", "--", "bunx", "vitest", "run"]
```
