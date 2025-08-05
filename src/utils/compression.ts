/**
 * Compression utilities for the Expo SDK
 * Uses Web Streams API CompressionStream when available
 */

// Proper JSON typing that supports arrays at top level
type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
interface JsonObject {
  [key: string]: JsonValue;
}
type JsonSerializable = JsonValue;

// Export the JSON types
export type { JsonValue, JsonObject, JsonSerializable };

// Discriminated union for response types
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

// Configuration options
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

/** Default compression threshold in bytes - requests smaller than this won't be compressed */
export const DEFAULT_GZIP_THRESHOLD = 1024;

// Helper function to measure byte length
function byteLength(s: string): number {
  return te ? te.encode(s).byteLength : s.length;
}

// Helper function to create gzip stream from JSON string
function gzipStreamFromJson(json: string): ReadableStream<Uint8Array> {
  return new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
}

// Simplified compression function with proper JSON typing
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

// Utility type guard for checking compression state
export function isCompressed(
  response: CompressionResponse
): response is CompressionResponse & { compressed: true } {
  return response.compressed;
}

// Helper for merging compression headers with existing headers
export function mergeCompressionHeaders(
  base: HeadersInit | undefined,
  compression: CompressionResponse["headers"]
): Headers {
  const h = new Headers(base);
  for (const [k, v] of Object.entries(compression)) h.set(k, v);
  return h;
}

// Helper for creating request headers with accept-encoding support (for response gzip)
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

// Corrected function to get body as string (handles stream or buffer)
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

// Generic utility for compression-aware requests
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
