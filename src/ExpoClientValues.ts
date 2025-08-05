/**
 * The URLs for the Expo push service endpoints.
 *
 * The EXPO_BASE_URL environment variable is only for internal Expo use
 * when testing the push service locally.
 */
const baseUrl = Deno.env.get("EXPO_BASE_URL") || "https://exp.host";

const expoClientConfig = Object.freeze({
  /**
   * The API endpoint URL for sending push notifications to the Expo push service.
   */
  sendApiUrl: `${baseUrl}/--/api/v2/push/send`,
  /**
   * The API endpoint URL for retrieving push notification receipts from the Expo push service.
   */
  getReceiptsApiUrl: `${baseUrl}/--/api/v2/push/getReceipts`,
  /**
   * The max number of push notifications to be sent at once. Since we can't automatically upgrade
   * everyone using this library, we should strongly try not to decrease it.
   */
  pushNotificationChunkLimit: 100,
  /**
   * The max number of push notification receipts to request at once.
   */
  pushNotificationReceiptChunkLimit: 300,
  /**
   * The default max number of concurrent HTTP requests to send at once and spread out the load,
   * increasing the reliability of notification delivery.
   */
  defaultConcurrentRequestLimit: 6,
  /**
   * Minimum timeout in ms for request retries.
   */
  requestRetryMinTimeout: 1000,
});

/**
 * The API endpoint URL for sending push notifications to the Expo push service.
 */
export const sendApiUrl = expoClientConfig.sendApiUrl;

/**
 * The API endpoint URL for retrieving push notification receipts from the Expo push service.
 */
export const getReceiptsApiUrl = expoClientConfig.getReceiptsApiUrl;

/**
 * The max number of push notifications to be sent at once. Since we can't automatically upgrade
 * everyone using this library, we should strongly try not to decrease it.
 */
export const pushNotificationChunkLimit =
  expoClientConfig.pushNotificationChunkLimit;

/**
 * The max number of push notification receipts to request at once.
 */
export const pushNotificationReceiptChunkLimit =
  expoClientConfig.pushNotificationReceiptChunkLimit;

/**
 * The default max number of concurrent HTTP requests to send at once and spread out the load,
 * increasing the reliability of notification delivery.
 */
export const defaultConcurrentRequestLimit =
  expoClientConfig.defaultConcurrentRequestLimit;

/**
 * Minimum timeout in ms for request retries.
 */
export const requestRetryMinTimeout = expoClientConfig.requestRetryMinTimeout;
