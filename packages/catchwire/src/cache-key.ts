import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { bunLockDigest } from "./bun-lock.ts";
import packageJson from "../package.json" with { type: "json" };
import type { Mutant } from "./mutant.ts";
import { configFile } from "./repo-config.ts";
import type { Planned } from "./selection.ts";
import { repoPaths } from "./git-change.ts";
import { selectRule } from "./path-selection.ts";
import { fileDigest, resolvedPath, sha256, treeDigests } from "./tree-digest.ts";

const lockfiles = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "Cargo.lock",
];

const Contents = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));

const KeyMaterial = Schema.Struct({
  catchwire: Schema.String,
  config: Schema.String,
  lockfiles: Contents,
  always: Contents,
  catalog: Schema.String,
  mutant: Schema.Struct({
    id: Schema.String,
    edits: Schema.Array(
      Schema.Struct({ file: Schema.String, find: Schema.String, replace: Schema.String }),
    ),
    catcher: Schema.Struct({
      test: Schema.String,
      title: Schema.optionalKey(Schema.String),
      lines: Schema.optionalKey(Schema.Array(Schema.String)),
      harness: Schema.optionalKey(Schema.String),
    }),
    select: Schema.Array(Schema.String),
  }),
  files: Schema.Array(Schema.Tuple([Schema.String, Schema.String, Schema.String])),
  testPath: Schema.String,
  tests: Contents,
});

const encodeMaterial = Schema.encodeSync(Schema.fromJsonString(KeyMaterial));

export const plannedKey = ({ catalog, mutant }: Planned): string => `${catalog}\0${mutant.id}`;

const mutantMaterial = ({ id, edits, catcher, select }: Mutant) => ({
  id,
  edits: edits.map(({ file, find, replace }) => ({ file, find, replace })),
  catcher: {
    test: catcher.test,
    ...("title" in catcher ? { title: catcher.title } : { lines: catcher.lines }),
    ...(catcher.harness === undefined ? {} : { harness: catcher.harness }),
  },
  select,
});

const contentsOf = (paths: Iterable<string>, digests: ReadonlyMap<string, string>) =>
  [...new Set(paths)].toSorted().map((file) => [file, digests.get(file) ?? ""] as const);

export const mutantKeys = (planned: ReadonlyArray<Planned>, always: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const testPaths = planned.map(({ mutant }) => mutant.catcher.test);
    const tests = yield* treeDigests(testPaths);
    const edited = new Set(planned.flatMap(({ mutant }) => mutant.edits.map(({ file }) => file)));
    const alwaysFiles = always.length === 0 ? [] : (yield* repoPaths).filter(selectRule(always));
    const paths = new Set([configFile, ...edited, ...alwaysFiles]);
    const resolved = new Map<string, string>(
      yield* Effect.forEach(
        new Set([...edited, ...testPaths]),
        (file) => Effect.map(resolvedPath(file), (real) => [file, real] as const),
        { concurrency: 16 },
      ),
    );
    const digests = new Map(
      yield* Effect.forEach(
        paths,
        (file) => Effect.map(fileDigest(file), (content) => [file, content] as const),
        { concurrency: 16 },
      ),
    );
    const lockDigests = new Map(
      yield* Effect.forEach(
        lockfiles,
        (file) =>
          Effect.map(
            fileDigest(file, file === "bun.lock" ? bunLockDigest : undefined),
            (content) => [file, content] as const,
          ),
        { concurrency: 16 },
      ),
    );
    const shared = {
      catchwire: packageJson.version,
      config: digests.get(configFile) ?? "",
      lockfiles: contentsOf(lockfiles, lockDigests),
      always: contentsOf(alwaysFiles, digests),
    };
    return new Map(
      planned.map((entry) => [
        plannedKey(entry),
        sha256(
          encodeMaterial({
            ...shared,
            catalog: entry.catalog,
            mutant: mutantMaterial(entry.mutant),
            files: contentsOf(
              entry.mutant.edits.map(({ file }) => file),
              digests,
            ).map(([file, content]) => [file, resolved.get(file) ?? "", content] as const),
            testPath: resolved.get(entry.mutant.catcher.test) ?? "",
            tests: tests.get(entry.mutant.catcher.test) ?? [],
          }),
        ),
      ]),
    );
  });
