import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import packageJson from "../package.json" with { type: "json" };
import type { Mutant } from "./mutant.ts";
import { configFile } from "./repo-config.ts";
import type { Planned } from "./selection.ts";
import { fileDigest, sha256, treeDigests } from "./tree-digest.ts";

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
  files: Contents,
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

export const mutantKeys = (planned: ReadonlyArray<Planned>) =>
  Effect.gen(function* () {
    const tests = yield* treeDigests(planned.map(({ mutant }) => mutant.catcher.test));
    const paths = new Set([
      configFile,
      ...lockfiles,
      ...planned.flatMap(({ mutant }) => mutant.edits.map(({ file }) => file)),
    ]);
    const digests = new Map(
      yield* Effect.forEach(
        paths,
        (file) => Effect.map(fileDigest(file), (content) => [file, content] as const),
        { concurrency: 16 },
      ),
    );
    const shared = {
      catchwire: packageJson.version,
      config: digests.get(configFile) ?? "",
      lockfiles: contentsOf(lockfiles, digests),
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
            ),
            tests: tests.get(entry.mutant.catcher.test) ?? [],
          }),
        ),
      ]),
    );
  });
