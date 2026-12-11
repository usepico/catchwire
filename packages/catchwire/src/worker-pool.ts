import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export const onWorkers = <W, A, B, E, R, R2 = never>(
  workers: ReadonlyArray<W>,
  items: ReadonlyArray<A>,
  run: (worker: W, item: A) => Effect.Effect<B, E, R>,
  inOrder: (item: A, result: B) => Effect.Effect<void, never, R2> = () => Effect.void,
) =>
  Effect.gen(function* () {
    const slots = yield* Effect.forEach(items, (item) =>
      Effect.map(Deferred.make<B, E>(), (result) => ({ item, result })),
    );
    let next = 0;
    const work = (worker: W) =>
      Effect.gen(function* () {
        for (let slot = slots[next++]; slot !== undefined; slot = slots[next++])
          yield* Deferred.into(run(worker, slot.item), slot.result);
      });
    const released = Effect.forEach(slots, ({ item, result }) =>
      Effect.tap(Deferred.await(result), (value) => inOrder(item, value)),
    );
    const [, results] = yield* Effect.all(
      [Effect.forEach(workers, work, { concurrency: "unbounded", discard: true }), released],
      { concurrency: 2 },
    );
    return results;
  });
