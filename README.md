# catchwire

Hand-written mutation testing: each mutant names a behavior and the test that must catch it.

```sh
catchwire check   # validate catchwire.toml and every catalog it names, without running a test
catchwire run     # run every mutant in a copy of the repo and print whether its test caught it
catchwire changed origin/main # require a mutant for each source file that gained code, and run the added and changed mutants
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

The formats, the plan, and the rules behind them are in [docs/design.md](docs/design.md).
