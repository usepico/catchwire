import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { catchwire, exampleRepo } from "../test/example-repo.ts";

describe("catchwire", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("states what catchwire does in its help", () =>
      Effect.gen(function* () {
        const result = yield* catchwire(yield* exampleRepo({}), "--help");
        expect(result.code).toBe(0);
        expect(result.stdout).toContain(
          "DESCRIPTION\n  Mutation testing that breaks each named behavior and checks that its test catches it.\n",
        );
      }),
    );
  });
});
