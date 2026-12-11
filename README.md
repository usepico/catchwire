# catchwire

Hand-written mutation testing: each mutant names a behavior and the test that must catch it.

```sh
catchwire check   # validate catchwire.toml and every catalog it names, without running a test
```

Each problem names the catalog line it is about:

```text
$ catchwire check
mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts
1 problem in 1 catalog
```

The formats, the plan, and the rules behind them are in [docs/design.md](docs/design.md).
