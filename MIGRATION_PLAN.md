# Expo Server SDK - Node.js to Deno Migration Plan

## Overview
Port the expo-server-sdk from Node.js to Deno, maintaining API compatibility while using Deno-native APIs and zero external dependencies.

## File Structure
```
src/
├── mod.ts              # Main entry point
├── Expo.ts             # Core Expo class
├── ExpoClientValues.ts # Constants and configuration
├── types.ts            # All TypeScript type definitions
└── utils/
    ├── compression.ts  # Gzip implementation using CompressionStream
    ├── concurrency.ts  # Promise limiting implementation
    └── retry.ts        # Retry logic implementation
```

## Migration Steps

### 1. Extract Types (types.ts)
- Move all type definitions from index.ts to dedicated file
- Export all types: ExpoPushToken, ExpoPushMessage, ExpoPushTicket, etc.
- Keep ExtensibleError class here

### 2. Port Constants (ExpoClientValues.ts)
- Replace `process.env["EXPO_BASE_URL"]` with `Deno.env.get("EXPO_BASE_URL")`
- Keep all other constants unchanged

### 3. Implement Utilities

#### compression.ts
```typescript
export async function maybeGzipJson(
  value: unknown,
  threshold = 1024
): Promise<{ body: BodyInit; headers: Record<string, string> }>
```
- Use CompressionStream when available
- Fallback to uncompressed JSON

#### concurrency.ts
```typescript
export function createConcurrencyLimiter(limit: number): 
  <T>(fn: () => Promise<T>) => Promise<T>
```
- Simple queue-based implementation
- Match promise-limit behavior

#### retry.ts
```typescript
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: { retries: number; factor: number; minTimeout: number }
): Promise<T>
```
- Implement exponential backoff
- Handle 429 status codes

### 4. Port Main Class (Expo.ts)
- Remove all Node.js imports
- Use Deno std library for assertions
- Replace gzipSync with maybeGzipJson
- Remove httpAgent completely
- Add feature detection for future Deno.createHttpClient
- Use native fetch without agent
- Import utilities from utils/

### 5. Create Entry Point (mod.ts)
```typescript
export { Expo } from "./Expo.ts";
export default Expo;
export * from "./types.ts";
```

## Key Changes

### Dependencies
| Node.js | Deno |
|---------|------|
| node-fetch | Native fetch API |
| node:assert | https://deno.land/std/assert/mod.ts |
| node:http Agent | Omitted (with feature detection) |
| node:zlib | CompressionStream API |
| promise-limit | Custom implementation |
| promise-retry | Custom implementation |
| process.env | Deno.env.get() |
| require() | import with hardcoded version |

### API Compatibility
- Maintain exact same public API
- Same class methods and signatures
- Same type exports
- Both default and named exports

### Runtime Compatibility
- Works in Deno CLI (v1 and v2)
- Works in Supabase Edge Functions
- Works in Deno Deploy
- Zero external dependencies
- Fast cold starts

## Testing Strategy
- Create basic tests to verify API compatibility
- Test compression fallback behavior
- Test retry logic
- Test concurrency limiting

## Implementation Order
1. Create types.ts with all type definitions
2. Create ExpoClientValues.ts with environment handling
3. Create utility functions (compression, concurrency, retry)
4. Create main Expo.ts class
5. Create mod.ts entry point
6. Add basic tests
7. Update documentation