// compression_test.ts
// deno test -A compression_test.ts

import {
  type CompressionResponse,
  createCompressionAwareRequest,
  createRequestHeaders,
  DEFAULT_GZIP_THRESHOLD,
  getBodyAsString,
  isCompressed,
  maybeGzipJson,
  mergeCompressionHeaders,
} from "../src/utils/compression.ts";
import {
  assert,
  assertEquals,
  assertExists,
  assertFalse,
  assertMatch,
} from "jsr:@std/assert";

Deno.test("uncompressed when <= threshold", async () => {
  const payload = { a: 1, b: "tiny" };
  const res = await maybeGzipJson(payload, {
    threshold: DEFAULT_GZIP_THRESHOLD,
  });
  assertFalse(isCompressed(res), "Expected uncompressed for small payload");
  assertEquals(res.headers["content-type"], "application/json");
  // no content-encoding header
  // @ts-expect-error - header does not exist on uncompressed
  assertEquals(res.headers["content-encoding"], undefined);
});

Deno.test("compressed (buffered) when > threshold", async () => {
  const payload = { data: "x".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
  const res = await maybeGzipJson(payload, {
    /* buffered path by default */
  });
  assert(isCompressed(res), "Expected compressed for large payload");
  assertEquals(res.headers["content-type"], "application/json");
  if (isCompressed(res)) {
    assertEquals(res.headers["content-encoding"], "gzip");
    // Buffered path sets content-length
    assertExists(res.headers["content-length"]);
  }
  // Body should not be a stream in buffered mode
  assert(!(res.body instanceof ReadableStream));
  // Round trip check
  const s = await getBodyAsString(res);
  assertEquals(s, JSON.stringify(payload));
});

Deno.test("compressed (streaming) when > threshold", async () => {
  const payload = { data: "y".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
  const res = await maybeGzipJson(payload, { useStreaming: true });
  assert(
    isCompressed(res),
    "Expected compressed (streaming) for large payload",
  );
  if (isCompressed(res)) {
    assertEquals(res.headers["content-encoding"], "gzip");
    // Streaming path should not set content-length
    assertEquals(res.headers["content-length"], undefined);
  }
  assert(res.body instanceof ReadableStream, "Expected stream body");
  const s = await getBodyAsString(res);
  assertEquals(s, JSON.stringify(payload));
});

Deno.test("byte-length threshold uses UTF-8 bytes (emoji case)", async () => {
  const emoji = "😀"; // 4 bytes in UTF-8, length 2 in JS (UTF-16)
  const n = Math.floor(DEFAULT_GZIP_THRESHOLD / 4) + 10; // push over threshold by bytes
  const payload = { data: emoji.repeat(n) };
  const res = await maybeGzipJson(payload);
  assert(
    isCompressed(res),
    "Expected compressed due to byte-length over threshold",
  );
  const s = await getBodyAsString(res);
  assertEquals(s, JSON.stringify(payload));
});

Deno.test(
  "createCompressionAwareRequest returns proper headers/body",
  async () => {
    const payload = { data: "z".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
    const {
      body,
      headers,
      isCompressed: c,
    } = await createCompressionAwareRequest(payload);
    assertEquals(c, true);
    // headers returned from createCompressionAwareRequest are the compression headers
    assertEquals(
      (headers as Record<string, string>)["content-type"],
      "application/json",
    );
    assertEquals(
      (headers as Record<string, string>)["content-encoding"],
      "gzip",
    );
    // body is BodyInit (buffered by default here)
    assert(!(body instanceof ReadableStream));
  },
);

Deno.test(
  "createRequestHeaders merges base + compression headers (object base)",
  async () => {
    const payload = { data: "w".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
    const { headers: compressionHeaders } = await createCompressionAwareRequest(
      payload,
    );
    const merged = createRequestHeaders(
      { "x-foo": "bar" },
      compressionHeaders as any,
    );
    assertEquals(merged.get("x-foo"), "bar");
    assertEquals(merged.get("accept"), "application/json");
    assertEquals(merged.get("accept-encoding"), "gzip, deflate");
    assertEquals(merged.get("content-encoding"), "gzip");
    assertEquals(merged.get("content-type"), "application/json");
  },
);

Deno.test(
  "mergeCompressionHeaders works with Headers and tuple bases",
  async () => {
    const payload = { data: "v".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
    const { headers: compressionHeaders } = await createCompressionAwareRequest(
      payload,
    );

    // With Headers
    const base1 = new Headers([["x-a", "1"]]);
    const h1 = mergeCompressionHeaders(base1, compressionHeaders as any);
    assertEquals(h1.get("x-a"), "1");
    assertEquals(h1.get("content-encoding"), "gzip");

    // With tuple array
    const base2: [string, string][] = [["x-b", "2"]];
    const h2 = mergeCompressionHeaders(base2, compressionHeaders as any);
    assertEquals(h2.get("x-b"), "2");
    assertEquals(h2.get("content-type"), "application/json");
  },
);

Deno.test("getBodyAsString returns raw body for uncompressed", async () => {
  const payload = { small: true };
  const res: CompressionResponse = await maybeGzipJson(payload, {
    threshold: 10_000,
  });
  assertFalse(isCompressed(res));
  const s = await getBodyAsString(res);
  assertEquals(s, JSON.stringify(payload));
});

Deno.test(
  "headers shapes - content-length looks numeric when present",
  async () => {
    const payload = { data: "q".repeat(DEFAULT_GZIP_THRESHOLD * 2) };
    const res = await maybeGzipJson(payload);
    assert(isCompressed(res));
    const cl = (res.headers as Record<string, string>)["content-length"];
    assertMatch(String(cl), /^[1-9]\d*$/);
  },
);
