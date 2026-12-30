import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { allCached, allTested, cacheRepo } from "../test/cache-repo.ts";
import { commitTree, git } from "../test/git-repo.ts";

const timeoutForManyRuns = 120_000;

interface Lock {
  readonly version?: number;
  readonly fields?: string;
  readonly workspaces?: ReadonlyArray<readonly [string, string]>;
  readonly packages?: string;
}

const external = (name: string, version: string, integrity: string) =>
  `    "${name}": ["${name}@${version}", "", {}, "sha512-${integrity}"],\n`;

const baseline = `${external("ms", "2.1.3", "aaaa")}${external("left-pad", "1.3.0", "bbbb")}`;

const lock = ({ version = 2, fields = "", workspaces = [], packages = baseline }: Lock = {}) =>
  [
    "{\n",
    `  "lockfileVersion": ${version},\n  "configVersion": 1,\n`,
    `  "workspaces": {\n    "": {\n      "name": "acme",\n    },\n`,
    ...workspaces.map(
      ([name, dir]) =>
        `    "${dir}": {\n      "name": "${name}",\n      "version": "1.0.0",\n    },\n`,
    ),
    "  },\n",
    fields,
    `  "packages": {\n`,
    ...workspaces.map(([name, dir]) => `    "${name}": ["${name}@workspace:${dir}"],\n`),
    packages,
    "  },\n}\n",
  ].join("");

const lockRepo = (text: string) => cacheRepo({ "bun.lock": text });

const expectLockChanges = (
  repo: Effect.Success<ReturnType<typeof lockRepo>>,
  changes: ReadonlyArray<string>,
  expected: string,
) =>
  Effect.gen(function* () {
    yield* repo.changed();
    for (const text of changes) {
      yield* commitTree(repo.root, { "bun.lock": text });
      expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: expected, stderr: "" });
    }
  });

describe("catchwire changed --direct keys bun.lock without its workspace entries", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "keeps the cache when a workspace joins, is renamed, or leaves bun.lock",
      () =>
        Effect.gen(function* () {
          const repo = yield* lockRepo(lock());
          yield* expectLockChanges(
            repo,
            [
              lock({ workspaces: [["@acme/x", "plugins/x"]] }),
              lock({ workspaces: [["@acme/y", "tools/y"]] }),
              lock({
                workspaces: [
                  ["@acme/y", "tools/y"],
                  ["@acme/z", "tools/z"],
                ],
              }),
              lock(),
            ],
            allCached,
          );
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "runs every mutant again when an external package in bun.lock changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* lockRepo(lock({ workspaces: [["@acme/x", "plugins/x"]] }));
          const workspaces = [["@acme/x", "plugins/x"]] as const;
          yield* expectLockChanges(
            repo,
            [
              lock({
                workspaces,
                packages: external("ms", "2.1.4", "aaaa") + external("left-pad", "1.3.0", "bbbb"),
              }),
              lock({
                workspaces,
                packages: external("ms", "2.1.3", "cccc") + external("left-pad", "1.3.0", "bbbb"),
              }),
              lock({ workspaces, packages: baseline + external("is-odd", "3.0.1", "dddd") }),
              lock({ workspaces, packages: external("ms", "2.1.3", "aaaa") }),
              lock({ workspaces, packages: baseline + external("@acme/x/ms", "2.1.2", "eeee") }),
              lock({ packages: baseline + external("@acme/x", "1.0.0", "ffff") }),
              lock({
                workspaces,
                packages:
                  baseline +
                  `    "left-pad2": ["left-pad2@git+https://example.test/a@workspace:b"],\n`,
              }),
            ],
            allTested,
          );
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "runs every mutant again when a top-level field of bun.lock other than workspaces changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* lockRepo(lock());
          yield* expectLockChanges(
            repo,
            [
              lock({ fields: `  "overrides": {\n    "ms": "2.1.3",\n  },\n` }),
              lock({
                fields: `  "patchedDependencies": {\n    "ms@2.1.3": "patches/ms.patch",\n  },\n`,
              }),
              lock({ fields: `  "catalog": {\n    "ms": "2.1.3",\n  },\n` }),
              lock({ fields: `  "futureField": 1,\n` }),
              lock({ version: 3 }),
            ],
            allTested,
          );
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock of an unknown lockfileVersion whole",
      () =>
        Effect.gen(function* () {
          const repo = yield* lockRepo(lock({ version: 3 }));
          yield* expectLockChanges(
            repo,
            [lock({ version: 3, workspaces: [["@acme/x", "plugins/x"]] })],
            allTested,
          );
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock whole when a comment hides a duplicate key from a key count",
      () =>
        Effect.gen(function* () {
          const only = (version: string) => external("ms", version, "aaaa");
          const twice = (first: string) =>
            `{/* " */"lockfileVersion":2,"configVersion":/* " */1,\n  "workspaces": {"": {"name": "acme"}},\n  "packages": {\n${first}  },\n  "packages": {\n${only("2.1.3")}  },\n}\n`;
          const repo = yield* lockRepo(twice(only("2.1.3")));
          yield* expectLockChanges(repo, [twice(only("2.1.4"))], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock with a duplicate key whole",
      () =>
        Effect.gen(function* () {
          const twice = (first: string) =>
            `{"lockfileVersion":2,"workspaces":{"":{}},"packages":{${first}},"packages":{${baseline}}}`;
          const repo = yield* lockRepo(twice(baseline));
          yield* expectLockChanges(repo, [twice(external("ms", "2.1.4", "aaaa"))], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock whole when a number would not survive being written back",
      () =>
        Effect.gen(function* () {
          const field = (value: string) => lock({ fields: `  "custom": ${value},\n` });
          const repo = yield* lockRepo(field("9007199254740992"));
          yield* expectLockChanges(repo, [field("9007199254740993")], allTested);
          const inPackage = (digits: string) =>
            lock({
              packages: `    "ms": ["ms@2.1.3", "", { "size": ${digits} }, "sha512-aaaa"],\n`,
            });
          const second = yield* lockRepo(inPackage("9007199254740992"));
          yield* expectLockChanges(second, [inPackage("9007199254740993")], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock whole when a value is not valid JSON",
      () =>
        Effect.gen(function* () {
          const field = (value: string) => lock({ fields: `  "custom": ${value},\n` });
          const repo = yield* lockRepo(field("NaN"));
          yield* expectLockChanges(repo, [field("Infinity")], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock whole when a workspaces entry is not an object",
      () =>
        Effect.gen(function* () {
          const workspaces = (value: number) =>
            `{"lockfileVersion":2,"workspaces":{"":${value}},"packages":{${baseline}}}`;
          const repo = yield* lockRepo(workspaces(1));
          yield* expectLockChanges(repo, [workspaces(2)], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "never mistakes a bun.lock for another file that holds what the workspace-free key would be",
      () =>
        Effect.gen(function* () {
          const repo = yield* lockRepo('{"lockfileVersion":2,"workspaces":{}}');
          yield* expectLockChanges(repo, ['{"lockfileVersion":2}'], allTested);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "keys a bun.lock that does not parse by its whole text",
      () =>
        Effect.gen(function* () {
          const broken = '{ "lockfileVersion": 2,';
          const repo = yield* lockRepo(broken);
          yield* expectLockChanges(repo, ['{ "lockfileVersion": 2, "workspaces": {'], allTested);
          yield* expectLockChanges(repo, [lock()], allTested);
          yield* expectLockChanges(repo, [broken], allCached);
        }),
      timeoutForManyRuns,
    );

    it.effect(
      "runs every mutant again when bun.lock becomes executable",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* lockRepo(lock());
          yield* repo.changed();
          yield* fs.chmod(`${repo.root}/bun.lock`, 0o755);
          yield* git(repo.root, "add", "-A");
          yield* git(repo.root, "commit", "-qm", "change");
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
        }),
      timeoutForManyRuns,
    );
  });
});
