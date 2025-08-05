/**
 * Expo Notifications SDK for Deno
 * 
 * A Deno-native implementation of the Expo Server SDK for sending push notifications.
 * 
 * @module
 */

// Main export
export { Expo } from "./Expo.ts";
export { default } from "./Expo.ts";

// Type exports
export type {
  ExpoClientOptions,
  ExpoPushToken,
  ExpoPushMessage,
  ExpoPushReceiptId,
  ExpoPushSuccessTicket,
  ExpoPushErrorTicket,
  ExpoPushTicket,
  ExpoPushSuccessReceipt,
  ExpoPushErrorReceipt,
  ExpoPushReceipt,
  ExtensibleError,
} from "./types.ts";

// Constants
export {
  pushNotificationChunkLimit,
  pushNotificationReceiptChunkLimit,
} from "./ExpoClientValues.ts";