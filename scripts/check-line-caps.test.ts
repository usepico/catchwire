import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

const script = `${import.meta.dirname}/check-line-caps.ts`;

const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd }));
    const stderr = yield* Stream.mkString(Stream.decodeText(handle.stderr));
    return { code: Number(yield* handle.exitCode), stderr };
  }).pipe(Effect.scoped);

const lines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `export const n${index} = ${index};`).join("\n\n");

const linesChecked = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-line-caps-" });
    yield* run(root, "git", ["init", "--quiet"]);
    yield* fs.makeDirectory(`${root}/src`);
    for (const [path, text] of Object.entries(files))
      yield* fs.writeFileString(`${root}/${path}`, text);
    return yield* run(root, "bun", [script]);
  });

describe("check-line-caps", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("passes a 300-line source file and a 600-line test file, blank lines aside", () =>
      Effect.gen(function* () {
        expect(
          yield* linesChecked({ "src/a.ts": lines(300), "src/a.test.ts": lines(600) }),
        ).toStrictEqual({ code: 0, stderr: "" });
      }),
    );

    it.effect("fails a 301-line source file and a 601-line test file, and names both", () =>
      Effect.gen(function* () {
        const result = yield* linesChecked({ "src/a.ts": lines(301), "src/a.test.ts": lines(601) });
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("src/a.test.ts has 601 lines; a test file may have 600");
        expect(result.stderr).toContain("src/a.ts has 301 lines; a source file may have 300");
      }),
    );
  });
});
