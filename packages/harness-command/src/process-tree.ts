import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

const outputOf = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(command, args));
    const [stdout] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.runDrain(handle.stderr)],
      { concurrency: 2 },
    );
    yield* handle.exitCode;
    return stdout;
  }).pipe(Effect.scoped);

const descendants = (pid: number) =>
  Effect.gen(function* () {
    const children = new Map<number, Array<number>>();
    for (const line of (yield* outputOf("ps", ["-A", "-o", "pid=,ppid="])).split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
      if (match === null) continue;
      const [child, parent] = [Number(match[1]), Number(match[2])];
      children.set(parent, [...(children.get(parent) ?? []), child]);
    }
    const found: Array<number> = [];
    for (let next = [pid]; next.length > 0;) {
      next = next.flatMap((parent) => children.get(parent) ?? []);
      found.push(...next);
    }
    return found;
  });

// A descendant in a process group of its own escapes a group kill, so the tree is read before.
export const killTree = (handle: ChildProcessSpawner.ChildProcessHandle) =>
  Effect.gen(function* () {
    const tree = yield* descendants(handle.pid);
    yield* handle.kill({ forceKillAfter: "1 second" });
    if (tree.length > 0) yield* outputOf("kill", ["-KILL", ...tree.map(String)]);
  }).pipe(Effect.ignore);
