/**
 * Type definitions for Expo Server SDK
 */

// Template literal type for Expo push tokens
// Matches: ExponentPushToken[<22 chars>] or ExpoPushToken[<22 chars>]
type ExpoTokenFormat = `${"ExponentPushToken" | "ExpoPushToken"}[${string}]`;

// UUID v4 format
type UUIDFormat = `${string}-${string}-${string}-${string}-${string}`;

export type ExpoPushToken = ExpoTokenFormat | UUIDFormat | string;

export type ExpoClientOptions = {
  httpAgent?: unknown; // Not used in Deno version, kept for API compatibility
  maxConcurrentRequests?: number;
  retryMinTimeout?: number;
  accessToken?: string;
  useFcmV1?: boolean;
};

// see "Message request format" at https://docs.expo.dev/push-notifications/sending-notifications/#message-request-format
export type ExpoPushMessage = {
  to: ExpoPushToken | ExpoPushToken[];
  data?: Record<string, unknown>;
  title?: string;
  subtitle?: string;
  body?: string;
  sound?:
    | string
    | null
    | {
      critical?: boolean;
      name?: string | null;
      volume?: number;
    };
  ttl?: number;
  expiration?: number;
  priority?: "default" | "normal" | "high";
  interruptionLevel?: "active" | "critical" | "passive" | "time-sensitive";
  badge?: number;
  channelId?: string;
  icon?: string;
  richContent?: {
    image?: string;
  };
  categoryId?: string;
  mutableContent?: boolean;
  _contentAvailable?: boolean;
};

export type ExpoPushReceiptId = string;

export type ExpoPushSuccessTicket = {
  status: "ok";
  id: ExpoPushReceiptId;
};

export type ExpoPushErrorTicket = ExpoPushErrorReceipt;

export type ExpoPushTicket = ExpoPushSuccessTicket | ExpoPushErrorTicket;

export type ExpoPushSuccessReceipt = {
  status: "ok";
  details?: object;
  // Internal field used only by developers working on Expo
  __debug?: any;
};

export type ExpoPushErrorReceipt = {
  status: "error";
  message: string;
  details?: {
    error?:
      | "DeveloperError"
      | "DeviceNotRegistered"
      | "ExpoError"
      | "InvalidCredentials"
      | "MessageRateExceeded"
      | "MessageTooBig"
      | "ProviderError"
      | "MismatchSenderId"
      // Be future-proof:
      // deno-lint-ignore ban-types
      | (string & {});
    expoPushToken?: string;
    // Internal field used only by developers working on Expo
    // deno-lint-ignore no-explicit-any
    __debug?: any;
  };
  // Internal field used only by developers working on Expo
  // deno-lint-ignore no-explicit-any
  __debug?: any;
};

export type ExpoPushReceipt = ExpoPushSuccessReceipt | ExpoPushErrorReceipt;

export type RequestOptions = {
  httpMethod: "get" | "post";
  body?: any;
  shouldCompress: (body: string) => boolean;
};

export type ApiResult<T = unknown> = {
  errors?: ApiResultError[];
  data?: T;
};

export type ApiResultError = {
  message: string;
  code: string;
  details?: any;
  stack?: string;
};

export class ExtensibleError extends Error {
  [key: string]: any;
}
