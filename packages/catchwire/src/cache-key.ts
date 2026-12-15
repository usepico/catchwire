import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import packageJson from "../package.json" with { type: "json" };
import { filesUnder } from "./git-change.ts";
import type { Mutant } from "./mutant.ts";
import { configFile } from "./repo-config.ts";
import type { Planned } from "./selection.ts";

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

const sha256 = (data: Uint8Array | string): string =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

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

const testFiles = (realRoot: string, test: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const type = yield* fs.stat(test).pipe(
      Effect.map((info) => info.type),
      Effect.orElseSucceed(() => "missing"),
    );
    if (type !== "Directory") return [test];
    return yield* filesUnder(path.relative(realRoot, yield* fs.realPath(test)) || ".");
  });

export const mutantKeys = (planned: ReadonlyArray<Planned>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const realRoot = yield* fs.realPath(".");
    const tests = new Map<string, ReadonlyArray<string>>();
    for (const test of new Set(planned.map(({ mutant }) => mutant.catcher.test)))
      tests.set(test, yield* testFiles(realRoot, test));
    const paths = new Set([
      configFile,
      ...lockfiles,
      ...planned.flatMap(({ mutant }) => mutant.edits.map(({ file }) => file)),
      ...[...tests.values()].flat(),
    ]);
    const digests = new Map(
      yield* Effect.forEach(
        paths,
        (file) =>
          fs.readFile(file).pipe(
            Effect.map(sha256),
            Effect.catch((error) => Effect.succeed(error.reason._tag)),
            Effect.map((content) => [file, content] as const),
          ),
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
            tests: contentsOf(tests.get(entry.mutant.catcher.test) ?? [], digests),
          }),
        ),
      ]),
    );
  });
