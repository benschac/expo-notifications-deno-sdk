// deno-lint-ignore-file no-explicit-any
import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.210.0/assert/mod.ts";
import { Expo } from "../src/mod.ts";
import type { ExpoPushTicket } from "../src/types.ts";
import { getReceiptsApiUrl, sendApiUrl } from "../src/ExpoClientValues.ts";

type Handler = (req: Request) => Promise<Response> | Response;
const originalFetch = globalThis.fetch;
const handlers = new Map<string, Handler>();

function installFetchMock() {
  globalThis.fetch = (
    input: Request | string | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const key = url.origin + url.pathname; // match by absolute path
    const h = handlers.get(key);
    if (!h) {
      return Promise.reject(
        new Error(`Unhandled request: ${req.method} ${req.url}`),
      );
    }
    const maybePromise = h(req);
    return maybePromise instanceof Promise
      ? maybePromise
      : Promise.resolve(maybePromise);
  };
}

function restoreFetch() {
  globalThis.fetch = originalFetch;
  handlers.clear();
}

async function parseJSONPossiblyGzipped(req: Request): Promise<any> {
  const enc = req.headers.get("content-encoding");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (enc === "gzip") {
    const ds = new DecompressionStream("gzip");
    const stream = new Response(bytes).body!.pipeThrough(ds);
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    return JSON.parse(new TextDecoder().decode(out));
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

Deno.test("sendPushNotificationsAsync mirrors Node/MSW happy path + gzip", async (t) => {
  installFetchMock();
  try {
    const tickets: ExpoPushTicket[] = [{
      status: "ok",
      id: crypto.randomUUID(),
    }];

    handlers.set(sendApiUrl, async (req) => {
      const url = new URL(req.url);
      // Node suite checks useFcmV1 handling
      const q = url.searchParams.get("useFcmV1");
      if (!(q === null || q === "true")) {
        return new Response(
          JSON.stringify({ errors: [{ code: "VALIDATION_ERROR" }] }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (req.headers.get("authorization") !== "Bearer foobar") {
        return new Response(JSON.stringify({ error: "invalid_token" }), {
          status: 401,
        });
      }
      if (req.headers.get("content-type") !== "application/json") {
        return new Response(
          JSON.stringify({ errors: [{ code: "VALIDATION_ERROR" }] }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        );
      }
      const body = await parseJSONPossiblyGzipped(req);
      if (!body || !(Array.isArray(body) ? body.length : (body as any).to)) {
        return new Response(
          JSON.stringify({ errors: [{ code: "VALIDATION_ERROR" }] }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify({ data: tickets }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const c = new Expo({ accessToken: "foobar", retryMinTimeout: 1 });

    await t.step("happy path", async () => {
      const res = await c.sendPushNotificationsAsync([{ to: "one" }]);
      assertEquals(res, tickets);
    });

    await t.step("compresses over threshold", async () => {
      const big = [{ to: "a", body: "?".repeat(1500) }];
      const res = await c.sendPushNotificationsAsync(big);
      assertEquals(res, tickets);
    });
  } finally {
    restoreFetch();
  }
});

Deno.test("sendPushNotificationsAsync: 200 with {errors} rejects (code/message)", async () => {
  installFetchMock();
  try {
    handlers.set(
      sendApiUrl,
      () =>
        new Response(
          JSON.stringify({
            errors: [{ code: "TEST_API_ERROR", message: "msg" }],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    const c = new Expo({ accessToken: "foobar" });
    await assertRejects(() => c.sendPushNotificationsAsync([]), Error, "msg");
  } finally {
    restoreFetch();
  }
});

Deno.test("sendPushNotificationsAsync: tickets length mismatch", async () => {
  installFetchMock();
  try {
    handlers.set(
      sendApiUrl,
      () =>
        new Response(JSON.stringify({ data: Array(2) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const c = new Expo({ accessToken: "foobar" });
    await assertRejects(
      () => c.sendPushNotificationsAsync([{ to: "a" }]),
      Error,
      "Expected Expo to respond with 1 ticket but got 2",
    );
  } finally {
    restoreFetch();
  }
});

Deno.test("sendPushNotificationsAsync: 429 retry then succeed", async () => {
  installFetchMock();
  try {
    let calls = 0;
    handlers.set(sendApiUrl, () => {
      calls++;
      if (calls < 3) {
        return new Response(
          JSON.stringify({
            errors: [{
              code: "RATE_LIMIT_ERROR",
              message: "Rate limit exceeded",
            }],
          }),
          {
            status: 429,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify({ data: ["one", "another"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const c = new Expo({ accessToken: "foobar", retryMinTimeout: 1 });
    const res: any = await c.sendPushNotificationsAsync([{ to: "a" }, {
      to: "b",
    }]);
    assertEquals(res, ["one", "another"]);
  } finally {
    restoreFetch();
  }
});

Deno.test("getPushNotificationReceiptsAsync: validates that data is a map", async () => {
  installFetchMock();
  try {
    handlers.set(
      getReceiptsApiUrl,
      () =>
        new Response(JSON.stringify({ data: [{ status: "ok" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const c = new Expo({ accessToken: "foobar" });
    await assertRejects(
      () => c.getPushNotificationReceiptsAsync([]),
      Error,
      "Expected Expo to respond with a map",
    );
  } finally {
    restoreFetch();
  }
});
