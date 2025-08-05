/**
 * Compression and decompression helper utilities used by the Expo Notifications SDK.
 *
 * The helpers in this module provide:
 * 1. Strongly-typed, JSON-safe data structures.
 * 2. Transparent Gzip compression of request payloads that exceed a configurable byte threshold.
 * 3. Graceful fallback to uncompressed payloads when compression is unavailable or fails.
 * 4. Convenience helpers for constructing and merging HTTP headers that respect content-encoding.
 *
 * The implementation relies on the Web Streams API (`CompressionStream`, `DecompressionStream`)
 * when available (Deno, modern browsers, etc.). If these classes are not present in the global
 * scope the helpers will silently bypass compression so that calling code need not perform any
 * feature-detection logic.
 *
 * All public APIs are runtime-agnostic and do not import Node-specific modules which allows them
 * to run in the browser, Deno, and Node (with `--experimental-web` streams).
 */

/**
 * Union of all valid JSON data types including nested arrays/objects.
 */
type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
/**
 * A plain-old JavaScript object whose property values are themselves JSON values.
 */
interface JsonObject {
  [key: string]: JsonValue;
}
/**
 * Public alias used when a function accepts or returns any JSON-serialisable value.
 */
type JsonSerializable = JsonValue;

// Export the JSON types
export type { JsonValue, JsonObject, JsonSerializable };

// Discriminated union for response types
/**
 * Discriminated union describing the shape of the object returned from
 * {@link maybeGzipJson}.
 *
 * – When `compressed` is `false` the `body` property is a UTF-8 JSON string and only a
 *   `content-type` header is included.
 * – When `compressed` is `true` the `body` property is gzip-encoded (either a
 *   `Uint8Array` or a `ReadableStream` depending on the chosen strategy) and the relevant
 *   `content-encoding` / `content-length` headers are supplied.
 */
export type CompressionResponse =
  | {
      readonly body: string;
      readonly headers: { readonly "content-type": "application/json" };
      readonly compressed: false;
    }
  | {
      readonly body: BodyInit;
      readonly headers: {
        readonly "content-type": "application/json";
        readonly "content-encoding": "gzip";
        readonly "content-length"?: string;
      };
      readonly compressed: true;
    };

/**
 * Configuration options that control when and how JSON payloads are compressed.
 *
 * @property threshold     Minimum payload size in bytes before compression is attempted. Defaults to
 *                         {@link DEFAULT_GZIP_THRESHOLD}.
 * @property useStreaming  If `true` the compressed payload is returned as a stream and the
 *                         `content-length` header is omitted.  If `false` the data is fully buffered
 *                         so that a precise length can be provided.
 */
export interface CompressionOptions {
  readonly threshold?: number;
  /**
   * Use streaming compression. Omits content-length header,
   * uses chunked encoding instead which is fine for Expo.
   */
  readonly useStreaming?: boolean;
}

// Module-level instances for performance
const te = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
const td = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

// Feature detection
const hasCompression = "CompressionStream" in globalThis;
const hasDecompression = "DecompressionStream" in globalThis;

/**
 * Default compression threshold in bytes (1 KiB). Payloads at or below this size will be sent
 * uncompressed to avoid the overhead of gzip.
 */
export const DEFAULT_GZIP_THRESHOLD = 1024;

// Helper function to measure byte length
/**
 * Calculates the UTF-8 byte length of a string using `TextEncoder` where available. This mirrors the
 * behaviour of Node's `Buffer.byteLength`.
 */
function byteLength(s: string): number {
  return te ? te.encode(s).byteLength : s.length;
}

// Helper function to create gzip stream from JSON string
/**
 * Converts a JSON string into a gzip-compressed {@link ReadableStream}. Requires `CompressionStream`
 * support in the current runtime.
 */
function gzipStreamFromJson(json: string): ReadableStream<Uint8Array> {
  return new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
}

// Simplified compression function with proper JSON typing
/**
 * Serialises a JSON-serialisable value and conditionally gzip-compresses it according to the supplied
 * {@link CompressionOptions}.
 *
 * The function encapsulates all feature detection; callers only need to inspect the returned
 * {@link CompressionResponse}.
 *
 * @typeParam T - Any JSON-serialisable value.
 * @param value       The data to serialise and (optionally) compress.
 * @param options     Behaviour overrides.
 * @returns           A {@link CompressionResponse} describing the encoded body and associated HTTP headers.
 */
export async function maybeGzipJson<T extends JsonSerializable>(
  value: T,
  options: CompressionOptions = {}
): Promise<CompressionResponse> {
  const { threshold = DEFAULT_GZIP_THRESHOLD, useStreaming = false } = options;
  const json = JSON.stringify(value);

  // Measure bytes like Node (Buffer.byteLength equivalent)
  const len = byteLength(json);

  if (!hasCompression || len <= threshold) {
    return {
      body: json,
      headers: { "content-type": "application/json" } as const,
      compressed: false,
    };
  }

  if (useStreaming) {
    // Streaming approach - lower memory usage
    // Note: useStreaming may omit Content-Length header (chunked encoding is used instead, which is fine for Expo)
    try {
      return {
        body: gzipStreamFromJson(json),
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
        } as const,
        compressed: true,
      };
    } catch (err) {
      console.warn("Streaming compression failed, sending uncompressed:", err);
      return {
        body: json,
        headers: { "content-type": "application/json" } as const,
        compressed: false,
      };
    }
  }

  // Buffered approach for compatibility
  try {
    const stream = gzipStreamFromJson(json);
    const response = new Response(stream);
    const compressedBuffer = await response.arrayBuffer();
    const bytes = new Uint8Array(compressedBuffer);

    return {
      body: bytes,
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(bytes.byteLength),
      } as const,
      compressed: true,
    };
  } catch (error) {
    // If compression fails, fall back to uncompressed
    console.warn("Compression failed, sending uncompressed:", error);
    return {
      body: json,
      headers: { "content-type": "application/json" } as const,
      compressed: false,
    };
  }
}

/**
 * Type-guard that narrows a {@link CompressionResponse} to the compressed variant (`compressed === true`).
 */
export function isCompressed(
  response: CompressionResponse
): response is CompressionResponse & { compressed: true } {
  return response.compressed;
}

/**
 * Returns a new {@link Headers} object containing the union of the original headers and the
 * compression-related headers (with compression headers taking precedence).
 */
export function mergeCompressionHeaders(
  base: HeadersInit | undefined,
  compression: CompressionResponse["headers"]
): Headers {
  const h = new Headers(base);
  for (const [k, v] of Object.entries(compression)) h.set(k, v);
  return h;
}

/**
 * Creates a `Headers` instance suitable for JSON requests that accept gzip responses. Any compression
 * headers generated by {@link maybeGzipJson} are also merged in so the caller can pass the headers
 * directly to `fetch`.
 */
export function createRequestHeaders(
  base: HeadersInit | undefined,
  compression: CompressionResponse["headers"]
): Headers {
  const h = new Headers(base);
  h.set("accept", "application/json");
  h.set("accept-encoding", "gzip, deflate");
  for (const [k, v] of Object.entries(compression)) h.set(k, v);
  return h;
}

/**
 * Decodes the `body` from a {@link CompressionResponse} into a UTF-8 string, transparently handling
 * compressed streams and buffers.
 *
 * @throws Error If the current runtime does not support `DecompressionStream` and the body is
 *               gzip-encoded.
 */
export async function getBodyAsString(r: CompressionResponse): Promise<string> {
  if (!r.compressed) return r.body;
  if (!hasDecompression) {
    throw new Error("DecompressionStream not available to decode gzipped body");
  }
  const ds = new DecompressionStream("gzip");
  const input: ReadableStream<Uint8Array> =
    r.body instanceof ReadableStream
      ? (r.body as ReadableStream<Uint8Array>)
      : new Blob([r.body as Uint8Array]).stream();

  const stream = input.pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return td ? td.decode(buf) : new TextDecoder().decode(buf);
}

/**
 * Combines {@link maybeGzipJson} with a friendlier return type that can be directly spread into `fetch`.
 *
 * @typeParam T - Any JSON-serialisable value.
 * @param data        The data to encode.
 * @param options     Behaviour overrides passed to {@link maybeGzipJson}.
 * @returns           `{ body, headers, isCompressed }` which can be supplied directly to `fetch`.
 */
export async function createCompressionAwareRequest<T extends JsonSerializable>(
  data: T,
  options?: CompressionOptions
): Promise<{
  readonly body: BodyInit;
  readonly headers: HeadersInit;
  readonly isCompressed: boolean;
}> {
  const response = await maybeGzipJson(data, options);

  return {
    body: response.body,
    headers: response.headers,
    isCompressed: response.compressed,
  } as const;
}
