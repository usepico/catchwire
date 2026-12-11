import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

export const protocolPackage = "@usepico/catchwire-protocol";

const Dependencies = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    dependencies: Dependencies,
    devDependencies: Dependencies,
    peerDependencies: Dependencies,
    optionalDependencies: Dependencies,
  }),
);

type PackageJson = typeof PackageJson.Type;

export const dependencyProblems = (
  packages: ReadonlyArray<{ readonly path: string; readonly json: PackageJson }>,
): ReadonlyArray<string> => {
  const workspace = new Set(packages.map(({ json }) => json.name));
  return packages.flatMap(({ path, json }) =>
    [json.dependencies, json.devDependencies, json.peerDependencies, json.optionalDependencies]
      .flatMap((dependencies) => Object.keys(dependencies ?? {}))
      .filter((name) => workspace.has(name) && name !== protocolPackage)
      .map(
        (name) =>
          `${path} depends on ${name}; a workspace package may depend only on ${protocolPackage} among the workspace packages, so the core and the harnesses never depend on each other.`,
      ),
  );
};

class DependenciesCrossed extends Schema.TaggedError<
  DependenciesCrossed,
  { readonly brand: unique symbol }
>()("DependenciesCrossed", {}) {}

const checkPackageDeps = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = (yield* fs.glob("packages/*/package.json")).toSorted();
  const packages = yield* Effect.forEach(paths, (path) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(path), Schema.decodeUnknownEffect(PackageJson)),
      (json) => ({ path, json }),
    ),
  );
  const problems = dependencyProblems(packages);
  for (const problem of problems) yield* Console.error(problem);
  if (problems.length > 0) return yield* new DependenciesCrossed();
});

if (import.meta.main)
  BunRuntime.runMain(checkPackageDeps.pipe(Effect.provide(BunServices.layer)), {
    disableErrorReporting: true,
  });
