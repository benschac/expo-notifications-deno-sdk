# Expo Notifications Deno SDK

A Deno port of the official
[expo-server-sdk-node](https://github.com/expo/expo-server-sdk-node) for sending
push notifications. This SDK maintains full API compatibility with the Node.js
version while leveraging Deno's built-in features and Web Standards APIs.

## Features

- 🚀 **Zero Dependencies** - Uses only Deno standard library and Web APIs
- 🔒 **Type-Safe** - Full TypeScript support with enhanced type definitions
- 🌐 **Runtime Agnostic** - Works in Deno CLI, Deno Deploy, and Supabase Edge
  Functions
- ⚡ **Performance Optimized** - Streaming compression, connection pooling ready
- 🛡️ **Production Ready** - Robust error handling, retries, and rate limiting

## Installation

```typescript
// Replace <your_module> once the module is published to deno.land/x
import { Expo } from "https://deno.land/x/<your_module>/mod.ts";
```

## Usage

```typescript
// Create a new Expo SDK client
const expo = new Expo({
  accessToken: Deno.env.get("EXPO_ACCESS_TOKEN"), // optional
  maxConcurrentRequests: 6, // optional, defaults to 6
});

// Check if a token is a valid Expo push token
if (!Expo.isExpoPushToken(pushToken)) {
  console.error(`Push token ${pushToken} is not a valid Expo push token`);
}

// Create messages
const messages = [
  {
    to: pushToken,
    sound: "default",
    body: "This is a test notification",
    data: { withSome: "data" },
  },
];

// Send notifications in chunks
const chunks = expo.chunkPushNotifications(messages);
const tickets = [];

for (const chunk of chunks) {
  try {
    const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
    tickets.push(...ticketChunk);
  } catch (error) {
    console.error(error);
  }
}

// Later, after the Expo push notification service has delivered the
// notifications to Apple or Google (usually quickly, but allow the service
// up to 30 minutes when under load), fetch the receipts
const receiptIds = tickets
  .filter((ticket) => ticket.status === "ok")
  .map((ticket) => ticket.id);

const receiptIdChunks = expo.chunkPushNotificationReceiptIds(receiptIds);

for (const chunk of receiptIdChunks) {
  try {
    const receipts = await expo.getPushNotificationReceiptsAsync(chunk);

    // The receipts object contains receipt IDs as keys
    for (const receiptId in receipts) {
      const receipt = receipts[receiptId];
      if (receipt.status === "error") {
        console.error(
          `There was an error sending a notification: ${receipt.message}`,
        );
        if (receipt.details && receipt.details.error) {
          console.error(`The error code is ${receipt.details.error}`);
        }
      }
    }
  } catch (error) {
    console.error(error);
  }
}
```

## Compression Utilities

The SDK includes Web Streams-based compression utilities optimized for Supabase
Edge Functions and other modern JavaScript runtimes.

### Basic Usage

```typescript
import {
  maybeGzipJson,
  mergeCompressionHeaders,
} from "https://deno.land/x/<your_module>/src/utils/compression.ts";

// Compress your data (automatically applies gzip if > 1KB)
const { body, headers } = await maybeGzipJson(data);

// Use with fetch
const res = await fetch(url, {
  method: "POST",
  headers: mergeCompressionHeaders({ accept: "application/json" }, headers),
  body,
});
```

### Configuration Options

```typescript
// Custom threshold (default: 1024 bytes)
const result = await maybeGzipJson(data, {
  threshold: 2048,
});

// Enable streaming compression (lower memory usage)
const result = await maybeGzipJson(data, {
  useStreaming: true,
});
```

### Expo Push Notifications Example

```typescript
import {
  createCompressionAwareRequest,
  mergeCompressionHeaders,
} from "https://deno.land/x/<your_module>/src/utils/compression.ts";

const { body, headers } = await createCompressionAwareRequest(messages, {
  useStreaming: true,
});

await fetch("https://exp.host/--/api/v2/push/send", {
  method: "POST",
  headers: mergeCompressionHeaders(
    {
      accept: "application/json",
      // optionally: "accept-encoding": "gzip, deflate",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    headers,
  ),
  body,
});
```

### Decompression

```typescript
import { getBodyAsString } from "https://deno.land/x/<your_module>/src/utils/compression.ts";

// Decompress response if needed
const textContent = await getBodyAsString(compressionResult);
```

### API Reference

- `maybeGzipJson<T>(value: T, options?)` - Compresses JSON if above threshold
- `mergeCompressionHeaders(base, compression)` - Merges headers for fetch
  requests
- `getBodyAsString(response)` - Safely decompresses response body
- `DEFAULT_GZIP_THRESHOLD` - Default compression threshold (1024 bytes)
- `isCompressed(response)` - Type guard for compression state

### Features

- ✅ **Byte-accurate threshold** - Measures actual bytes like Node SDK
- ✅ **Streaming & buffered modes** - Choose memory vs compatibility
- ✅ **Auto feature detection** - Graceful fallbacks for older runtimes
- ✅ **TypeScript support** - Full type safety with discriminated unions
- ✅ **Header helpers** - Prevents common mistakes with compression headers

## Implementation Details

### Enhanced Utility Functions

This SDK includes production-ready utility implementations that provide robust
functionality with zero external dependencies:

#### Compression Utility (`compression.ts`)

The compression utility provides transparent gzip compression with graceful
fallback:

- **Strong Type Safety**: Includes `JsonValue`, `JsonObject`, and
  `JsonSerializable` types for JSON-safe data structures
- **Discriminated Unions**: `CompressionResponse` type ensures compile-time
  safety when handling compressed vs uncompressed data
- **Dual Strategies**:
  - Streaming compression for lower memory usage
  - Buffered compression when content-length headers are required
- **Automatic Feature Detection**: Falls back to uncompressed payloads when
  CompressionStream is unavailable
- **Helper Functions**:
  - `isCompressed()` - Type guard for checking compression state
  - `mergeCompressionHeaders()` - Safely merge compression-related headers
  - `createRequestHeaders()` - Build complete request headers with proper
    encoding
  - `getBodyAsString()` - Transparently decompress response bodies

#### Concurrency Utility (`concurrency.ts`)

A full-featured promise concurrency limiter that matches `promise-limit`
behavior:

- **Enhanced API**: Includes a `map()` method for concurrent array processing
- **Queue Monitoring**: Real-time visibility into pending tasks via the `queue`
  property
- **Flexible Limits**: Set to 0 or undefined for unlimited concurrency
- **Fail-Fast**: Stops scheduling new tasks on first rejection
- **Usage Example**:
  ```typescript
  const limit = promiseLimit(3); // Max 3 concurrent operations

  // Process array with concurrency limit
  const results = await limit.map(urls, (url) => fetch(url));

  // Check queue status
  console.log(`${limit.queue} tasks waiting`);
  ```

#### Retry Utility (`retry.ts`)

Implements exponential backoff with fine-grained control:

- **Exponential Backoff**: Configurable factor and timeouts
- **RetryError Pattern**: Explicit retry control using special error type
- **Rate Limit Handling**: Automatically retries on HTTP 429 responses
- **Configuration Options**:
  ```typescript
  await retryWithBackoff(
    async (retry, attempt) => {
      const response = await fetch(url);
      if (response.status === 429) {
        retry(new Error("Rate limited"));
      }
      return response;
    },
    {
      retries: 3,
      factor: 2,
      minTimeout: 1000,
      maxTimeout: 30000,
    },
  );
  ```

### Benefits

- **Zero External Dependencies**: All utilities are implemented using Web
  Standards APIs
- **Full TypeScript Support**: Comprehensive type definitions with IntelliSense
  support
- **Runtime Agnostic**: Works in Deno, Node.js (with experimental web streams),
  and browsers
- **Production Ready**: Battle-tested error handling and edge case management
- **Performance Optimized**: Module-level instance caching and efficient
  algorithms

## API Reference

### `new Expo(options?)`

Create a new Expo SDK client.

Options:

- `accessToken` (string): Your Expo access token
- `maxConcurrentRequests` (number): Maximum concurrent HTTP requests
  (default: 6)
- `retryMinTimeout` (number): Minimum retry timeout in ms (default: 1000)

### `Expo.isExpoPushToken(token)`

Returns `true` if the token is a valid Expo push token.

### `expo.sendPushNotificationsAsync(messages)`

Send push notifications. Returns an array of push tickets.

### `expo.getPushNotificationReceiptsAsync(receiptIds)`

Retrieve push notification receipts. Returns an object mapping receipt IDs to
receipts.

### `expo.chunkPushNotifications(messages)`

Split an array of messages into chunks for sending. Handles multi-recipient
messages correctly.

### `expo.chunkPushNotificationReceiptIds(receiptIds)`

Split an array of receipt IDs into chunks for retrieval.

## Differences from Node.js SDK

- Uses `Deno.env.get()` instead of `process.env`
- No `httpAgent` option (use Deno's built-in fetch)
- Imports use URLs or bare specifiers with `.ts` extensions
- Zero external dependencies

## License

MIT
