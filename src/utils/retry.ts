/**
 * Options that fine-tune {@link promiseRetry}.
 *
 * All fields are optional; the defaults aim to match the behaviour of the
 * popular *p-retry* package while remaining dependency-free.
 *
 * @property {number}  [retries=10]          Maximum number of retries (the
 *   initial call is not counted).
 * @property {number}  [factor=2]            Multiplier applied to the delay
 *   after each failed attempt (classic exponential back-off).
 * @property {number}  [minTimeout=1000]     Minimum delay before the first
 *   retry (in milliseconds).
 * @property {number}  [maxTimeout=Infinity] Upper bound for any individual
 *   retry delay.
 * @property {boolean} [randomize=false]     When *true*, adds equal jitter
 *   (random factor 1.0–2.0×) to each computed delay to help prevent the
 *   "thundering herd" problem.
 * @property {number}  [maxRetryTime]        Total time budget (ms). Once the
 *   deadline is exceeded, no further retries are scheduled.
 * @property {(err: unknown, attempt: number, delayMs: number) => void} [onRetry]
 *   Callback invoked right before a retry is scheduled. Receives the original
 *   error, the 1-based attempt number, and the computed delay.
 * @property {boolean} [unref=false]         When running under Deno, unrefs the
 *   internal timer so the process can exit if nothing else is pending (noop in
 *   Node).
 * @property {AbortSignal} [signal]          Optional abort signal that cancels
 *   both the user function and the pending delay.
 */
export interface PromiseRetryOptions {
  retries?: number; // default 10
  factor?: number; // default 2
  minTimeout?: number; // default 1000 ms
  maxTimeout?: number; // default Infinity
  randomize?: boolean; // default false (equal jitter 1.0–2.0x if true)
  maxRetryTime?: number; // total deadline in ms
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  unref?: boolean; // uses Deno.unrefTimer in Deno
  signal?: AbortSignal; // optional cancellation
}

class RetryError extends Error {
  constructor(public originalError: unknown) {
    super("Retry requested");
    this.name = "RetryError";
  }
}

const monoNow = () => (globalThis as any).performance?.now?.() ?? Date.now();

/**
 * Execute an asynchronous or synchronous task and automatically retry it with
 * exponential back-off until it succeeds or the retry budget is exhausted.
 *
 * The supplied `fn` receives a *retry* helper as its first argument. Call
 * `retry(error)` to immediately abort the current attempt and schedule the next
 * one. Any other thrown value (or a rejection) is treated as a final failure
 * and is re-thrown after optional unwrapping.
 *
 * @template T
 * @param {(retry: (err: unknown) => never, attempt: number) => T | Promise<T>} fn
 *   Task to perform. The second argument is the 1-based attempt counter.
 * @param {PromiseRetryOptions} [opts] Configuration object – all fields are
 *   optional.
 * @returns {Promise<T>} Resolves with the value returned by `fn` once it
 *   succeeds.
 * @throws {Error} Propagates the final error (or abort reason) if all retry
 *   attempts fail or the operation is aborted.
 *
 * @example
 * ```ts
 * const data = await promiseRetry(async (retry) => {
 *   const res = await fetch("/api");
 *   if (!res.ok) retry(new Error("HTTP " + res.status));
 *   return res.json();
 * });
 * ```
 */
export async function promiseRetry<T>(
  fn: (retry: (err: unknown) => never, attempt: number) => T | Promise<T>,
  opts: PromiseRetryOptions = {},
): Promise<T> {
  const {
    retries = 10,
    factor = 2,
    minTimeout = 1000,
    maxTimeout = Infinity,
    randomize = false,
    maxRetryTime,
    onRetry,
    unref,
    signal,
  } = opts;

  const startedAt = monoNow();
  let lastError: unknown;

  const maybeAbort = () => {
    if (signal?.aborted) {
      // Throw a standard AbortError if possible
      const reason = (signal as any).reason ??
        new DOMException("Aborted", "AbortError");
      throw reason;
    }
  };

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    maybeAbort();

    try {
      const result = await fn((err: unknown): never => {
        lastError = err;
        // We only know it's a *candidate* retry here; the loop decides if we actually retry.
        throw new RetryError(err);
      }, attempt);
      return result;
    } catch (error) {
      lastError = error;

      const isRetrySignal = error instanceof RetryError;
      const haveRetriesLeft = attempt <= retries;

      if (!isRetrySignal || !haveRetriesLeft) {
        // Unwrap RetryError on final failure
        const original = isRetrySignal
          ? (error as RetryError).originalError
          : error;
        if (original instanceof Error) throw original;
        // Re-throw unknowns as Error for better stacks
        throw new Error(
          typeof original === "string" ? original : "Operation failed",
        );
      }

      // Compute exponential delay
      const base = minTimeout * Math.pow(factor, attempt - 1);
      let delay = randomize ? base * (1 + Math.random()) : base;
      delay = Math.min(delay, maxTimeout);

      // Enforce overall deadline
      if (maxRetryTime != null) {
        const elapsed = monoNow() - startedAt;
        const remaining = maxRetryTime - elapsed;
        if (remaining <= 0) {
          const original = (error as RetryError).originalError;
          if (original instanceof Error) throw original;
          throw new Error(
            typeof original === "string" ? original : "Retry deadline exceeded",
          );
        }
        delay = Math.min(delay, remaining);
      }

      onRetry?.((error as RetryError).originalError, attempt, delay);

      // Sleep (abortable + Deno unref support)
      await new Promise<void>((resolve, reject) => {
        maybeAbort();
        const onAbort = () => {
          clearTimeout(timerId as any);
          reject(
            (signal as any)?.reason ??
              new DOMException("Aborted", "AbortError"),
          );
        };

        const done = () => {
          signal?.removeEventListener?.("abort", onAbort);
          resolve();
        };

        const timerId = setTimeout(done, delay);

        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }

        if (unref) {
          // Deno: unref so the process can exit if nothing else is pending
          const g = globalThis as unknown as {
            Deno?: { unrefTimer?: (id: number) => void };
          };
          if (
            typeof g.Deno?.unrefTimer === "function" &&
            typeof timerId === "number"
          ) {
            g.Deno.unrefTimer(timerId);
          }
          // Node branch (no-op in Deno; included for completeness)
          if (typeof (timerId as any).unref === "function") {
            (timerId as any).unref();
          }
        }
      });
    }
  }

  // Should be unreachable
  // eslint-disable-next-line @typescript-eslint/no-throw-literal
  throw lastError;
}
