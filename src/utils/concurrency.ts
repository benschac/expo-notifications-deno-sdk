/**
 * Create a concurrency-limited task runner.
 *
 * `promiseLimit` returns a *limit* function that schedules promise-returning
 * thunks so that no more than `concurrency` of them are active at the same
 * time.  When `concurrency` is `0`, `null`, or `undefined`, the number of
 * concurrent tasks is unlimited.
 *
 * The returned function behaves similarly to `p-limit` in the npm ecosystem
 * but is completely dependency-free and typed for Deno/TypeScript.
 *
 * Usage:
 * ```ts
 * import { promiseLimit } from "./concurrency.ts";
 *
 * const limit = promiseLimit(3); // only 3 tasks at once
 *
 * const urls = ["/a", "/b", "/c", "/d", "/e"];
 * const responses = await limit.map(urls, (u) => fetch(u));
 * // At most three fetches were in-flight at any given moment.
 * ```
 *
 * The *limit* function is also augmented with two properties:
 *
 * • `map<T, R>(items, mapper)` – concurrently maps over an array with the same
 *   concurrency limit.  Scheduling stops on the first rejection and the
 *   returned promise rejects with that error.
 *
 * • `queue` – the current number of tasks waiting to be executed.
 *
 * @template T,R
 * @param {number | undefined} [concurrency] Maximum number of promises that
 * may run simultaneously.  Use `0`/`undefined`/`Infinity` for no limit.
 * @returns {( (<T>(fn: () => Promise<T>) => Promise<T>) & {
 *   /** Map over an array respecting the concurrency limit *\/
 *   map: <T, R>(items: T[], mapper: (item: T) => Promise<R>) => Promise<R[]>;
 *   /** Number of tasks currently queued *\/
 *   readonly queue: number;
 * })} Concurrency-limiting wrapper.
 */
export function promiseLimit(concurrency?: number) {
  // 0 or undefined => unlimited
  const max = !concurrency ? Infinity : concurrency;

  let activeCount = 0;
  const queue: Array<() => void> = [];

  const runNext = () => {
    while (activeCount < max && queue.length > 0) {
      const next = queue.shift()!;
      next();
    }
  };

  const limit = (<T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        activeCount++;
        // ensure we handle sync throw or non-promise returns gracefully
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            activeCount--;
            runNext();
          });
      };

      if (activeCount < max) run();
      else queue.push(run);
    })) as (<T>(fn: () => Promise<T>) => Promise<T>) & {
    map<T, R>(items: T[], mapper: (item: T) => Promise<R>): Promise<R[]>;
    readonly queue: number;
  };

  // limit.map: start up to `max`, stop scheduling on first reject
  /**
   * Concurrency-aware variant of `Array.prototype.map`.
   *
   * The function schedules calls to `mapper` so that at most `concurrency`
   * promises are active.  New tasks are launched as running tasks settle.  If
   * any invocation rejects, no further items are scheduled and the returned
   * promise rejects with the same error.
   *
   * @template T,R
   * @param {T[]} items Input items to process.
   * @param {(item: T) => Promise<R>} mapper Async function applied to each
   * item.
   * @returns {Promise<R[]>} A promise that resolves to an array containing the
   * results in the original order.
   */
  limit.map = function map<T, R>(
    items: T[],
    mapper: (item: T) => Promise<R>
  ): Promise<R[]> {
    return new Promise<R[]>((resolve, reject) => {
      const results = new Array<R>(items.length);
      let nextIndex = 0;
      let inFlight = 0;
      let rejected = false;

      const launch = () => {
        // Fill available slots
        while (!rejected && inFlight < max && nextIndex < items.length) {
          const i = nextIndex++;
          inFlight++;
          limit(() => mapper(items[i]))
            .then((res) => {
              results[i] = res;
            })
            .then(
              () => {
                inFlight--;
                if (rejected) return;
                if (nextIndex < items.length) launch();
                else if (inFlight === 0) resolve(results);
              },
              (err) => {
                if (!rejected) {
                  rejected = true; // do not schedule further mapper calls
                  reject(err);
                }
                inFlight--;
              }
            );
        }
        // Edge case: max === Infinity => start all at once
        if (max === Infinity && items.length === 0) resolve(results);
      };

      // Kick off initial batch (handles Infinity, too)
      launch();
      // If concurrency was unlimited and items > 0, all were launched already;
      // on first reject, we won't schedule any *further* calls, which matches the spec.
    });
  };

  Object.defineProperty(limit, "queue", {
    get: () => queue.length,
  });

  return limit;
}
