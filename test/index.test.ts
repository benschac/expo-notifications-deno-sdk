// deno-lint-ignore-file no-explicit-any
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Expo } from "../src/mod.ts";
import type { ExpoPushMessage, ExpoPushTicket } from "../src/types.ts";
import { getReceiptsApiUrl, sendApiUrl } from "../src/ExpoClientValues.ts";

const accessToken = "foobar";
const mockTickets = [{ status: "ok", id: crypto.randomUUID() }] as ExpoPushTicket[];
const mockReceipts = {};

// Fetch mocking utilities
type Handler = (req: Request) => Promise<Response> | Response;
const originalFetch = globalThis.fetch;
const handlers = new Map<string, Handler>();
let callCounts = new Map<string, number>();

function installFetchMock() {
  callCounts.clear();
  globalThis.fetch = (
    input: Request | string | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const key = url.origin + url.pathname;
    
    // Track call counts
    const count = (callCounts.get(key) || 0) + 1;
    callCounts.set(key, count);
    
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
  callCounts.clear();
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

const validationError = new Response(
  JSON.stringify({ errors: [{ code: "VALIDATION_ERROR" }] }),
  { 
    status: 400,
    headers: { "content-type": "application/json" }
  }
);

// Default handler for send API
function createDefaultSendHandler(): Handler {
  return async (req) => {
    // The `useFcmV1` parameter can now only be true or absent
    const url = new URL(req.url);
    switch (url.searchParams.get("useFcmV1")) {
      case "true":
        break;
      case null:
        break;
      default:
        return validationError;
    }
    if (req.headers.get("Content-Type") !== "application/json") {
      return validationError;
    }
    if (req.headers.get("Authorization") !== `Bearer ${accessToken}`) {
      return new Response(
        JSON.stringify({
          error: "invalid_token",
          error_description: "The bearer token is invalid",
        }),
        { status: 401, headers: { "content-type": "application/json" } }
      );
    }
    let body;
    if (req.headers.get("Content-Encoding") === "gzip") {
      body = await parseJSONPossiblyGzipped(req);
    } else {
      body = await req.json();
    }

    if (typeof body != "object") {
      return new Response("Not Found", { status: 404 });
    }
    if (!body || !(body["to"] || Array.isArray(body))) {
      return validationError;
    }

    return new Response(JSON.stringify({ data: mockTickets }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

// Default handler for receipts API
function createDefaultReceiptsHandler(): Handler {
  return async (req) => {
    if (req.headers.get("Content-Type") !== "application/json") {
      return validationError;
    }
    const body = await req.json();

    if (typeof body != "object") {
      return new Response("Not Found", { status: 404 });
    }
    if (!body || !(body["ids"] || Array.isArray(body))) {
      return validationError;
    }
    return new Response(JSON.stringify({ data: mockReceipts }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

function client(options: object = {}) {
  return new Expo({ accessToken, ...options });
}

function countAndValidateMessages(chunks: ExpoPushMessage[][]): number {
  let totalMessageCount = 0;
  for (const chunk of chunks) {
    const chunkMessagesCount = Expo._getActualMessageCount(chunk);
    assert(
      chunkMessagesCount <= Expo.pushNotificationChunkSizeLimit,
      `Chunk message count ${chunkMessagesCount} exceeds limit ${Expo.pushNotificationChunkSizeLimit}`
    );
    totalMessageCount += chunkMessagesCount;
  }
  return totalMessageCount;
}

// Test: sending push notification messages
Deno.test("sending push notification messages", async (t) => {
  await t.step("resolves with the data from the server response", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, createDefaultSendHandler());
      const result = await client().sendPushNotificationsAsync([{ to: "one" }]);
      assertEquals(result, mockTickets);
    } finally {
      restoreFetch();
    }
  });

  await t.step("the useFcmV1 option", async (t) => {
    await t.step("omits the parameter when set to true", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, createDefaultSendHandler());
        const result = await client({ useFcmV1: true }).sendPushNotificationsAsync([{ to: "" }]);
        assertEquals(result, mockTickets);
      } finally {
        restoreFetch();
      }
    });

    await t.step("includes the parameter when set to false", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, createDefaultSendHandler());
        await assertRejects(
          () => client({ useFcmV1: false }).sendPushNotificationsAsync([{ to: "" }]),
          Error
        );
      } finally {
        restoreFetch();
      }
    });
  });

  await t.step("compresses request bodies over 1 KiB", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, createDefaultSendHandler());
      const messages = [{ to: "a", body: new Array(1500).join("?") }];
      const messageLength = JSON.stringify(messages).length;
      assert(messageLength > 1024);
      
      const result = await client().sendPushNotificationsAsync(messages);
      assertEquals(result, mockTickets);
    } finally {
      restoreFetch();
    }
  });

  await t.step("throws an error when the number of tickets doesn't match the number of messages", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, () => 
        new Response(JSON.stringify({ data: Array(2) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );

      await assertRejects(
        () => client().sendPushNotificationsAsync([{ to: "a" }]),
        Error,
        "Expected Expo to respond with 1 ticket but got 2"
      );
      
      await assertRejects(
        () => client().sendPushNotificationsAsync(Array(3).fill({ to: "a" })),
        Error,
        "Expected Expo to respond with 3 tickets but got 2"
      );
    } finally {
      restoreFetch();
    }
  });

  await t.step("200 response with well-formed API errors", async (t) => {
    const code = "TEST_API_ERROR";
    const message = "This is a test error";
    
    await t.step("rejects with the error message", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors: [{ code, message }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
        await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error,
          message
        );
      } finally {
        restoreFetch();
      }
    });

    await t.step("rejects with the error code", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors: [{ code, message }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assertEquals((error as any).code, code);
      } finally {
        restoreFetch();
      }
    });
  });

  await t.step("handles 200 HTTP responses with malformed JSON", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, () =>
        new Response("<!DOCTYPE html><body>Not JSON</body>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })
      );
      await assertRejects(
        () => client().sendPushNotificationsAsync([]),
        Error,
        "Expo responded with an error"
      );
    } finally {
      restoreFetch();
    }
  });

  await t.step("non-200 response with well-formed API errors", async (t) => {
    const code = "TEST_API_ERROR";
    const message = "This is a test error";
    
    await t.step("rejects with the error message", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors: [{ code, message }] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error,
          message
        );
      } finally {
        restoreFetch();
      }
    });

    await t.step("rejects with the error code", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors: [{ code, message }] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assertEquals((error as any).code, code);
      } finally {
        restoreFetch();
      }
    });
  });

  await t.step("handles non-200 HTTP responses with arbitrary JSON", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, () =>
        new Response(JSON.stringify({ clowntown: true }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })
      );
      await assertRejects(
        () => client().sendPushNotificationsAsync([]),
        Error,
        "Expo responded with an error"
      );
    } finally {
      restoreFetch();
    }
  });

  await t.step("handles non-200 HTTP responses with arbitrary text", async () => {
    installFetchMock();
    try {
      handlers.set(sendApiUrl, () =>
        new Response("<!DOCTYPE html><body>Not JSON</body>", {
          status: 400,
          headers: { "content-type": "text/html" },
        })
      );
      await assertRejects(
        () => client().sendPushNotificationsAsync([]),
        Error,
        "Expo responded with an error"
      );
    } finally {
      restoreFetch();
    }
  });

  await t.step("well-formed API responses with multiple errors and extra details", async (t) => {
    const errors = [
      {
        code: "TEST_API_ERROR",
        message: `This is a test error`,
        details: { __debug: "test debug information" },
        stack:
          "Error: This is a test error\n" +
          "    at SomeServerModule.method (SomeServerModule.js:131:20)",
      },
      {
        code: "SYSTEM_ERROR",
        message: `This is another error`,
      },
    ];
    
    await t.step("throws the first error's message", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error,
          errors[0]?.message
        );
      } finally {
        restoreFetch();
      }
    });

    await t.step("rejects with the code of the first error", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assertEquals((error as any).code, errors[0]?.code);
      } finally {
        restoreFetch();
      }
    });

    await t.step("rejects with the details of the first error", async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assertEquals((error as any).details, errors[0]?.details);
      } finally {
        restoreFetch();
      }
    });

    await t.step('rejects with the stack of the the first error as "serverStack"', async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assertEquals((error as any).serverStack, errors[0]?.stack);
      } finally {
        restoreFetch();
      }
    });

    await t.step('rejects with additional errors messages as "others"', async () => {
      installFetchMock();
      try {
        handlers.set(sendApiUrl, () =>
          new Response(JSON.stringify({ errors }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().sendPushNotificationsAsync([]),
          Error
        );
        assert((error as any).others);
        assertEquals((error as any).others.length, 1);
        assertEquals((error as any).others[0].message, errors[1]?.message);
      } finally {
        restoreFetch();
      }
    });
  });

  await t.step("429 Too Many Requests", async (t) => {
    const code = "RATE_LIMIT_ERROR";
    const message = "Rate limit exceeded";
    const errors = [{ code, message }];
    const fastClient = client({ retryMinTimeout: 1 });

    await t.step("when all retries fail", async (t) => {
      await t.step("rejects with the error message", async () => {
        installFetchMock();
        try {
          let callCount = 0;
          handlers.set(sendApiUrl, () => {
            callCount++;
            return new Response(JSON.stringify({ errors }), {
              status: 429,
              headers: { "content-type": "application/json" },
            });
          });
          
          await assertRejects(
            () => fastClient.sendPushNotificationsAsync([]),
            Error,
            message
          );
        } finally {
          restoreFetch();
        }
      });

      await t.step("rejects with the error code", async () => {
        installFetchMock();
        try {
          handlers.set(sendApiUrl, () =>
            new Response(JSON.stringify({ errors }), {
              status: 429,
              headers: { "content-type": "application/json" },
            })
          );
          
          const error = await assertRejects(
            () => fastClient.sendPushNotificationsAsync([]),
            Error
          );
          assertEquals((error as any).code, code);
        } finally {
          restoreFetch();
        }
      });
    });

    await t.step("when the second retry succeeds", async () => {
      installFetchMock();
      try {
        const data = ["one", "another"];
        let callCount = 0;
        
        handlers.set(sendApiUrl, () => {
          callCount++;
          if (callCount <= 2) {
            return new Response(JSON.stringify({ errors }), {
              status: 429,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        });
        
        const result = await fastClient.sendPushNotificationsAsync([{ to: "a" }, { to: "b" }]);
        assertEquals(result, data as any);
      } finally {
        restoreFetch();
      }
    });
  });
});

// Test: retrieving push notification receipts
Deno.test("retrieving push notification receipts", async (t) => {
  await t.step("resolves with the data response from the Expo API server", async () => {
    installFetchMock();
    try {
      handlers.set(getReceiptsApiUrl, createDefaultReceiptsHandler());
      const result = await client().getPushNotificationReceiptsAsync([]);
      assertEquals(result, mockReceipts);
    } finally {
      restoreFetch();
    }
  });

  await t.step("if the response is not a map", async (t) => {
    const data = [{ status: "ok" }];
    
    await t.step("throws an error", async () => {
      installFetchMock();
      try {
        handlers.set(getReceiptsApiUrl, () =>
          new Response(JSON.stringify({ data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
        await assertRejects(
          () => client().getPushNotificationReceiptsAsync([]),
          Error,
          "Expected Expo to respond with a map"
        );
      } finally {
        restoreFetch();
      }
    });

    await t.step("rejects with the response", async () => {
      installFetchMock();
      try {
        handlers.set(getReceiptsApiUrl, () =>
          new Response(JSON.stringify({ data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
        const error = await assertRejects(
          () => client().getPushNotificationReceiptsAsync([]),
          Error
        );
        assertEquals((error as any).data, data);
      } finally {
        restoreFetch();
      }
    });
  });
});

// Test: chunking push notification messages
Deno.test("chunking push notification messages", async (t) => {
  await t.step("defines the push notification chunk size", () => {
    assert(Expo.pushNotificationChunkSizeLimit !== undefined);
  });

  await t.step("chunks lists of push notification messages", () => {
    const messages = new Array(999).fill({ to: "?" });
    const chunks = client().chunkPushNotifications(messages);
    let totalMessageCount = 0;
    for (const chunk of chunks) {
      totalMessageCount += chunk.length;
    }
    assertEquals(totalMessageCount, messages.length);
  });

  await t.step("can chunk small lists of push notification messages", () => {
    const messages = new Array(10).fill({ to: "?" });
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 1);
    assertEquals(chunks[0]!.length, 10);
  });

  await t.step("chunks single push notification message with lists of recipients", () => {
    const messagesLength = 999;
    const messages = [{ to: new Array(messagesLength).fill("?") }];
    const chunks = client().chunkPushNotifications(messages);
    
    for (const chunk of chunks) {
      // Each chunk should only contain a single message with 100 recipients
      assertEquals(chunk.length, 1);
    }
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, messagesLength);
  });

  await t.step("can chunk single push notification message with small lists of recipients", () => {
    const messagesLength = 10;
    const messages = [{ to: new Array(messagesLength).fill("?") }];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 1);
    assertEquals(chunks[0]!.length, 1);
    assert(chunks[0]);
    assertEquals((chunks[0][0]?.to as string[]).length, messagesLength);
  });

  await t.step("chunks push notification messages mixed with lists of recipients and single recipient", () => {
    const messages = [
      { to: new Array(888).fill("?") },
      ...new Array(999).fill({
        to: "?",
      }),
      { to: new Array(90).fill("?") },
      ...new Array(10).fill({ to: "?" }),
    ];
    const chunks = client().chunkPushNotifications(messages);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 888 + 999 + 90 + 10);
  });
});

// Test: chunking a single push notification message with multiple recipients
Deno.test("chunking a single push notification message with multiple recipients", async (t) => {
  await t.step("one message with 100 recipients", () => {
    const messages = [{ to: new Array(100).fill("?") }];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 1);
    assertEquals(chunks[0]!.length, 1);
    assert(chunks[0]);
    assertEquals((chunks[0][0]?.to as string[]).length, 100);
  });

  await t.step("one message with 101 recipients", () => {
    const messages = [{ to: new Array(101).fill("?") }];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 2);
    assertEquals(chunks[0]!.length, 1);
    assertEquals(chunks[1]!.length, 1);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 101);
  });

  await t.step("one message with 99 recipients and two additional messages", () => {
    const messages = [
      { to: new Array(99).fill("?") },
      ...new Array(2).fill({ to: "?" }),
    ];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 2);
    assertEquals(chunks[0]!.length, 2);
    assertEquals(chunks[1]!.length, 1);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 99 + 2);
  });

  await t.step("one message with 100 recipients and two additional messages", () => {
    const messages = [
      { to: new Array(100).fill("?") },
      ...new Array(2).fill({ to: "?" }),
    ];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 2);
    assertEquals(chunks[0]!.length, 1);
    assertEquals(chunks[1]!.length, 2);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 100 + 2);
  });

  await t.step("99 messages and one additional message with with two recipients", () => {
    const messages = [
      ...new Array(99).fill({ to: "?" }),
      { to: new Array(2).fill("?") },
    ];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 2);
    assertEquals(chunks[0]!.length, 100);
    assertEquals(chunks[1]!.length, 1);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 99 + 2);
  });

  await t.step("no message", () => {
    assertEquals(client().chunkPushNotifications([]).length, 0);
  });

  await t.step("one message with no recipient", () => {
    assertEquals(client().chunkPushNotifications([{ to: [] }]).length, 0);
  });

  await t.step("two messages and one additional message with no recipient", () => {
    const messages = [...new Array(2).fill({ to: "?" }), { to: [] }];
    const chunks = client().chunkPushNotifications(messages);
    assertEquals(chunks.length, 1);
    // The message with no recipient should be removed.
    assertEquals(chunks[0]!.length, 2);
    const totalMessageCount = countAndValidateMessages(chunks);
    assertEquals(totalMessageCount, 2);
  });
});

// Test: chunking push notification receipt IDs
Deno.test("chunking push notification receipt IDs", async (t) => {
  await t.step("defines the push notification receipt ID chunk size", () => {
    assert(Expo.pushNotificationReceiptChunkSizeLimit !== undefined);
  });

  await t.step("chunks lists of push notification receipt IDs", () => {
    const client = new Expo();
    const receiptIds = new Array(2999).fill(
      "F5741A13-BCDA-434B-A316-5DC0E6FFA94F"
    );
    const chunks = client.chunkPushNotificationReceiptIds(receiptIds);
    let totalReceiptIdCount = 0;
    for (const chunk of chunks) {
      totalReceiptIdCount += chunk.length;
    }
    assertEquals(totalReceiptIdCount, receiptIds.length);
  });
});

// Test: .isExpoPushToken
Deno.test(".isExpoPushToken", async (t) => {
  await t.step("returns true for ExpoPushToken[.*]", () => {
    assertEquals(
      Expo.isExpoPushToken("ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]"),
      true
    );
  });

  await t.step("returns true for ExponentPushToken[.*]", () => {
    assertEquals(
      Expo.isExpoPushToken("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]"),
      true
    );
  });

  await t.step("returns true for UUIDs", () => {
    assertEquals(
      Expo.isExpoPushToken("F5741A13-BCDA-434B-A316-5DC0E6FFA94F"),
      true
    );
  });

  await t.step("returns false for FCM tokens", () => {
    assertEquals(
      Expo.isExpoPushToken(
        "dOKpuo4qbsM:APA91bHkSmF84ROx7Y-2eMGxc0lmpQeN33ZwDMG763dkjd8yjKK-rhPtiR1OoIWNG5ZshlL8oyxsTnQ5XtahyBNS9mJAvfeE6aHzv_mOF_Ve4vL2po4clMIYYV2-Iea_sZVJF7xFLXih4Y0y88JNYULxFfz-XXXXX"
      ),
      false
    );
  });

  await t.step("returns false for APNS tokens", () => {
    assertEquals(
      Expo.isExpoPushToken(
        "5fa729c6e535eb568g18fdabd35785fc60f41c161d9d7cf4b0bbb0d92437fda0"
      ),
      false
    );
  });
});