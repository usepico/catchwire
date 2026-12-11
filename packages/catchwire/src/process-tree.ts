import * as Effect from "effect/Effect";
import { commandOutput } from "./command-output.ts";

const childrenOf = (listing: string): ReadonlyMap<number, ReadonlyArray<number>> => {
  const children = new Map<number, Array<number>>();
  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (match === null) continue;
    const [pid, parent] = [Number(match[1]), Number(match[2])];
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  return children;
};

export const descendants = (pid: number) =>
  Effect.gen(function* () {
    const { stdout } = yield* commandOutput(["ps", "-A", "-o", "pid=,ppid="]);
    const children = childrenOf(stdout);
    const found: Array<number> = [];
    for (let next = [pid]; next.length > 0;) {
      next = next.flatMap((parent) => children.get(parent) ?? []);
      found.push(...next);
    }
    return found;
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<number> => []));

export const killAll = (pids: ReadonlyArray<number>) =>
  pids.length === 0
    ? Effect.void
    : commandOutput(["kill", "-KILL", ...pids.map(String)]).pipe(Effect.ignore);
