import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { FakeTime } from "https://deno.land/std@0.224.0/testing/time.ts";

import { promiseRetry, type PromiseRetryOptions } from "../src/utils/retry.ts";

function withFakeTime<T>(fn: (time: FakeTime) => Promise<T> | T) {
  return async () => {
    const time = new FakeTime();
    try {
      const result = await fn(time);
      // Ensure all pending operations complete
      await time.runMicrotasks();
      await time.next();
      await time.runMicrotasks();
      return result;
    } finally {
      time.restore();
    }
  };
}

Deno.test(
  "succeeds immediately without retry",
  async () => {
    const onRetryCalls: Array<[unknown, number, number]> = [];

    const result = await promiseRetry(
      // never calls retry()
      (_retry, attempt) => {
        assertEquals(attempt, 1);
        return "ok";
      },
      { onRetry: (...a) => onRetryCalls.push(a) },
    );

    assertEquals(result, "ok");
    assertEquals(onRetryCalls.length, 0);
  },
);

Deno.test(
  "retries when retry() is called and then succeeds",
  withFakeTime(async (t) => {
    let calls = 0;
    const onRetryCalls: Array<[unknown, number, number]> = [];

    // Create and await the promise in a controlled way
    const result = await (async () => {
      const p = promiseRetry<string>((retry, attempt) => {
        calls++;
        if (attempt < 3) {
          retry(new Error("transient"));
        }
        return "success";
      }, {
        retries: 5,
        minTimeout: 100,
        factor: 2,
        randomize: false,
        onRetry: (...a) => onRetryCalls.push(a),
      });

      // Advance time incrementally to handle each retry
      await t.tickAsync(100); // First retry delay
      await t.tickAsync(200); // Second retry delay
      
      return await p;
    })();

    assertEquals(result, "success");
    assertEquals(calls, 3);
    assertEquals(onRetryCalls.length, 2);
    // onRetry(err, attempt, delay)
    assertEquals(onRetryCalls[0][1], 1);
    assertEquals(onRetryCalls[0][2], 100);
    assertEquals(onRetryCalls[1][1], 2);
    assertEquals(onRetryCalls[1][2], 200);
  }),
);

Deno.test(
  "does not retry on non-RetryError (throws immediately)",
  async () => {
    let attempts = 0;

    await assertRejects(
      () =>
        promiseRetry(
          (_retry, attempt) => {
            attempts = attempt;
            throw new Error("boom");
          },
          { retries: 5, minTimeout: 10 },
        ),
      Error,
      "boom",
    );

    assertEquals(attempts, 1);
  },
);

Deno.test(
  "respects retries limit and throws the original error",
  async () => {
    const transient = new Error("transient"); // reuse same instance
    let attempts = 0;

    const err = await assertRejects(
      () => promiseRetry(
        (retry, attempt) => {
          attempts = attempt;
          retry(transient);
        },
        { retries: 2, minTimeout: 1, factor: 2, randomize: false },
      ),
    );
    
    // Should expose the original error that was passed to retry()
    assert(err === transient);
    assertEquals(attempts, 3); // 1 initial + 2 retries => final failure on attempt 3
  },
);

Deno.test(
  "enforces maxRetryTime deadline (caps waits and then fails)",
  async () => {
    const transient = new Error("flaky");

    const err = await assertRejects(
      () => promiseRetry(
        (retry) => {
          retry(transient);
        },
        {
          retries: 10,
          minTimeout: 1,
          factor: 2,
          randomize: false,
          maxRetryTime: 10, // Very short deadline to ensure it fails quickly
        },
      ),
    );
    
    assert(err === transient);
  },
);

Deno.test(
  "AbortSignal cancels between retries",
  async () => {
    const ac = new AbortController();
    let attempts = 0;

    // Set up the promise but abort immediately after first attempt
    setTimeout(() => ac.abort(new DOMException("stop", "AbortError")), 0);

    await assertRejects(
      () => promiseRetry(
        (retry, attempt) => {
          attempts = attempt;
          retry(new Error("please retry"));
        },
        {
          retries: 5,
          minTimeout: 10,
          factor: 2,
          signal: ac.signal,
        },
      ),
      DOMException,
      "stop", // matches the AbortController reason
    );
    
    // Only the initial attempt should have executed
    assertEquals(attempts, 1);
  },
);

Deno.test(
  "onRetry receives computed delay (no randomize; no deadline cap)",
  async () => {
    const calls: Array<[unknown, number, number]> = [];

    const out = await promiseRetry(
      (retry, attempt) => {
        if (attempt <= 2) retry(new Error("x"));
        return "done";
      },
      {
        retries: 5,
        minTimeout: 1,
        factor: 3, // delays: 1, 3
        randomize: false,
        onRetry: (...a) => calls.push(a),
      } satisfies PromiseRetryOptions,
    );

    assertEquals(out, "done");
    assertEquals(calls.length, 2);
    assertEquals(calls[0][1], 1);
    assertEquals(calls[0][2], 1);
    assertEquals(calls[1][1], 2);
    assertEquals(calls[1][2], 3);
  },
);

Deno.test(
  "unref option does not break in Deno",
  async () => {
    let attempts = 0;
    const res = await promiseRetry(
      (retry, attempt) => {
        attempts = attempt;
        if (attempt < 2) retry(new Error("x"));
        return "ok";
      },
      { retries: 5, minTimeout: 1, unref: true },
    );
    
    assertEquals(res, "ok");
    assertEquals(attempts, 2);
  },
);
