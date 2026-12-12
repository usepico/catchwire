import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

const root = `${import.meta.dirname}/..`;

const output = (command: string, args: ReadonlyArray<string>, cwd = root) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd }));
    const [stdout, stderr, code] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: 3 },
    );
    return { code: Number(code), stdout, stderr };
  }).pipe(Effect.scoped);

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    description: Schema.String,
    license: Schema.String,
  }),
);

const packed = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* Effect.flatMap(
    fs.readFileString(`${root}/packages/catchwire/package.json`),
    Schema.decodeUnknownEffect(Manifest),
  );
  const tarball = `${root}/dist/usepico-catchwire-${source.version}.tgz`;
  yield* fs.remove(tarball, { force: true });
  const result = yield* output("bun", ["run", "pack"]);
  expect(result.code, result.stderr).toBe(0);
  const listing = yield* output("tar", ["-tzf", tarball]);
  return { source, tarball, files: listing.stdout.split("\n").filter(Boolean).toSorted() };
});

describe("pack", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "packs @usepico/catchwire with both bins bundled, so the tarball runs with no dependencies",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { source, tarball, files } = yield* packed;
          expect(files).toStrictEqual([
            "package/LICENSE",
            "package/README.md",
            "package/bin/catchwire-command.js",
            "package/bin/catchwire.js",
            "package/package.json",
          ]);
          const unpacked = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-pack-" });
          expect((yield* output("tar", ["-xzf", tarball, "-C", unpacked])).code).toBe(0);
          const manifest: unknown = yield* Effect.flatMap(
            fs.readFileString(`${unpacked}/package/package.json`),
            Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
          );
          expect(manifest).toStrictEqual({
            name: "@usepico/catchwire",
            version: source.version,
            description: source.description,
            license: source.license,
            type: "module",
            bin: { catchwire: "bin/catchwire.js", "catchwire-command": "bin/catchwire-command.js" },
          });
          for (const bin of ["catchwire", "catchwire-command"]) {
            const file = `${unpacked}/package/bin/${bin}.js`;
            const shebangs = (yield* fs.readFileString(file))
              .split("\n")
              .filter((line) => line.startsWith("#!"));
            expect(shebangs).toStrictEqual(["#!/usr/bin/env bun"]);
            const version = { code: 0, stdout: `${bin} v${source.version}\n`, stderr: "" };
            expect(
              yield* output("bun", ["--no-install", file, "--version"], unpacked),
            ).toStrictEqual(version);
            expect(yield* output(file, ["--version"], unpacked)).toStrictEqual(version);
          }
        }).pipe(Effect.scoped),
    );

    it.effect(
      "rerunning replaces the tarball and leaves nothing from the run before, and other files in dist/ stay",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const unrelated = `${root}/dist/unrelated.txt`;
          const first = yield* packed;
          yield* fs.writeFileString(`${root}/dist/package/bin/stale.js`, "");
          yield* fs.writeFileString(unrelated, "kept");
          yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(unrelated)));
          const second = yield* packed;
          expect(second.files).toStrictEqual(first.files);
          expect(yield* fs.exists(unrelated)).toBe(true);
        }).pipe(Effect.scoped),
    );
  });
});
