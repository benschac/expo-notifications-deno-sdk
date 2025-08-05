/**
 * expo-server-sdk for Deno
 *
 * Use this if you are running Deno on your server backend when you are working with Expo
 * Application Services
 * https://expo.dev
 */
import { assert } from "https://deno.land/std@0.210.0/assert/mod.ts";

import {
  defaultConcurrentRequestLimit,
  getReceiptsApiUrl,
  pushNotificationChunkLimit,
  pushNotificationReceiptChunkLimit,
  requestRetryMinTimeout,
  sendApiUrl,
} from "./ExpoClientValues.ts";

import type {
  ApiResult,
  ApiResultError,
  ExpoClientOptions,
  ExpoPushMessage,
  ExpoPushReceipt,
  ExpoPushReceiptId,
  ExpoPushTicket,
  ExpoPushToken,
  ExtensibleError,
  RequestOptions,
} from "./types.ts";

import { maybeGzipJson } from "./utils/compression.ts";
import { promiseLimit } from "./utils/concurrency.ts";
import { promiseRetry } from "./utils/retry.ts";

// SDK version - hardcoded for Deno
const SDK_VERSION = "1.0.0";

/**
 * Client for interacting with the Expo Push Notification service from Deno.
 *
 * This class wraps the Expo Push API providing batching, automatic retries and
 * conditional GZip compression so you can reliably deliver large volumes of
 * push notifications from a Deno backend.
 *
 * Example:
 * ```ts
 * import { Expo } from "https://deno.land/x/expo_notifications/mod.ts";
 *
 * const expo = new Expo({ accessToken: Deno.env.get("EXPO_ACCESS_TOKEN") });
 * await expo.sendPushNotificationsAsync([
 *   {
 *     to: "ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
 *     title: "Hello",
 *     body: "World",
 *   },
 * ]);
 * ```
 */
export class Expo {
  static pushNotificationChunkSizeLimit = pushNotificationChunkLimit;
  static pushNotificationReceiptChunkSizeLimit =
    pushNotificationReceiptChunkLimit;

  private limitConcurrentRequests: ReturnType<typeof promiseLimit>;
  private accessToken: string | undefined;
  private useFcmV1: boolean | undefined;
  private retryMinTimeout: number;

  /**
   * Create a new Expo client instance.
   *
   * @param options Optional configuration values.
   * @param options.accessToken Bearer token retrieved from your Expo account.
   * @param options.maxConcurrentRequests Maximum number of concurrent fetch
   *                                     requests (defaults to `defaultConcurrentRequestLimit`).
   * @param options.retryMinTimeout Minimum delay in milliseconds used as the
   *                                base for exponential back-off retries
   *                                (defaults to `requestRetryMinTimeout`).
   * @param options.useFcmV1 Explicitly set to `false` if you want to disable
   *                         FCM V1 on Android.
   */
  constructor(options: Partial<ExpoClientOptions> = {}) {
    this.limitConcurrentRequests = promiseLimit(
      options.maxConcurrentRequests ?? defaultConcurrentRequestLimit,
    );
    this.retryMinTimeout = options.retryMinTimeout ?? requestRetryMinTimeout;
    this.accessToken = options.accessToken;
    this.useFcmV1 = options.useFcmV1;
  }

  /**
   * Determine whether the provided value is a syntactically valid Expo push
   * token (either the bracketed legacy format or the UUID format).
   *
   * @example
   * ```ts
   * Expo.isExpoPushToken("ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]"); // true
   * ```
   *
   * @param token Value to test.
   * @returns `true` if `token` looks like an Expo push token, otherwise `false`.
   */
  static isExpoPushToken(token: unknown): token is ExpoPushToken {
    return (
      typeof token === "string" &&
      (((token.startsWith("ExponentPushToken[") ||
        token.startsWith("ExpoPushToken[")) &&
        token.endsWith("]")) ||
        /^[a-z\d]{8}-[a-z\d]{4}-[a-z\d]{4}-[a-z\d]{4}-[a-z\d]{12}$/i.test(
          token,
        ))
    );
  }

  /**
   * Send one or more push notifications.
   *
   * The body is automatically compressed with GZip when it exceeds 1 KiB. Any
   * transient errors such as rate-limiting (HTTP 429) or server errors (5xx)
   * are retried up to two additional times using exponential back-off.
   *
   * @param messages Array of messages to deliver. Use
   *                 `chunkPushNotifications()` first if you expect to exceed
   *                 the per-request limit.
   * @returns An array of push tickets in the same order as `messages`.
   * @throws Error When the network request fails or the Expo API returns an
   *               error response.
   */
  async sendPushNotificationsAsync(
    messages: ExpoPushMessage[],
  ): Promise<ExpoPushTicket[]> {
    const url = new URL(sendApiUrl);
    // Only append the useFcmV1 option if the option is set to false
    if (this.useFcmV1 === false) {
      url.searchParams.append("useFcmV1", String(this.useFcmV1));
    }
    const actualMessagesCount = Expo._getActualMessageCount(messages);
    const data = await this.limitConcurrentRequests(
      async (): Promise<ExpoPushTicket[]> => {
        return await promiseRetry<ExpoPushTicket[]>(
          async (retry): Promise<ExpoPushTicket[]> => {
            try {
              return await this.requestAsync<ExpoPushTicket[]>(url.toString(), {
                httpMethod: "post",
                body: messages,
                shouldCompress(body) {
                  return body.length > 1024;
                },
              });
            } catch (e: unknown) {
              if (e instanceof Error) {
                // Retry on HTTP 429, any 5xx status, or transient network errors (no status code)
                const status = (e as ExtensibleError)?.statusCode;
                if (
                  status === 429 ||
                  (typeof status === "number" && status >= 500 &&
                    status < 600) ||
                  status === undefined
                ) {
                  return retry(e);
                }
                throw e;
              }
              throw new Error("Unknown error occurred");
            }
          },
          {
            retries: 2,
            factor: 2,
            minTimeout: this.retryMinTimeout,
          },
        );
      },
    );

    if (!Array.isArray(data) || data.length !== actualMessagesCount) {
      const apiError: ExtensibleError = new Error(
        `Expected Expo to respond with ${actualMessagesCount} ${
          actualMessagesCount === 1 ? "ticket" : "tickets"
        } but got ${data.length}`,
      );
      apiError["data"] = data;
      throw apiError;
    }

    return data;
  }

  /**
   * Fetch delivery receipts for previously sent notifications.
   *
   * @param receiptIds Array of receipt IDs obtained from
   *                   `sendPushNotificationsAsync()`.
   * @returns Map of receipt IDs to their corresponding receipt objects.
   * @throws Error When the server indicates a failure.
   */
  async getPushNotificationReceiptsAsync(
    receiptIds: ExpoPushReceiptId[],
  ): Promise<{ [id: string]: ExpoPushReceipt }> {
    const data = await this.requestAsync<{ [id: string]: ExpoPushReceipt }>(
      getReceiptsApiUrl,
      {
        httpMethod: "post",
        body: { ids: receiptIds },
        shouldCompress(body) {
          return body.length > 1024;
        },
      },
    );

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      const apiError: ExtensibleError = new Error(
        `Expected Expo to respond with a map from receipt IDs to receipts but received data of another type`,
      );
      apiError["data"] = data;
      throw apiError;
    }

    return data;
  }

  /**
   * Split an array of messages into chunks such that each chunk targets no more
   * than `pushNotificationChunkLimit` individual recipients.
   *
   * @param messages Messages to chunk.
   * @returns Array of message chunks ready to be passed to
   *          `sendPushNotificationsAsync()`.
   */
  chunkPushNotifications(messages: ExpoPushMessage[]): ExpoPushMessage[][] {
    const chunks: ExpoPushMessage[][] = [];
    let chunk: ExpoPushMessage[] = [];

    let chunkMessagesCount = 0;
    for (const message of messages) {
      if (Array.isArray(message.to)) {
        let partialTo: ExpoPushToken[] = [];
        for (const recipient of message.to) {
          partialTo.push(recipient);
          chunkMessagesCount++;
          if (chunkMessagesCount >= pushNotificationChunkLimit) {
            // Cap this chunk here if it already exceeds PUSH_NOTIFICATION_CHUNK_LIMIT.
            // Then create a new chunk to continue on the remaining recipients for this message.
            chunk.push({ ...message, to: partialTo });
            chunks.push(chunk);
            chunk = [];
            chunkMessagesCount = 0;
            partialTo = [];
          }
        }
        if (partialTo.length) {
          // Add remaining `partialTo` to the chunk.
          chunk.push({ ...message, to: partialTo });
        }
      } else {
        chunk.push(message);
        chunkMessagesCount++;
      }

      if (chunkMessagesCount >= pushNotificationChunkLimit) {
        // Cap this chunk if it exceeds PUSH_NOTIFICATION_CHUNK_LIMIT.
        // Then create a new chunk to continue on the remaining messages.
        chunks.push(chunk);
        chunk = [];
        chunkMessagesCount = 0;
      }
    }
    if (chunkMessagesCount) {
      // Add the remaining chunk to the chunks.
      chunks.push(chunk);
    }

    return chunks;
  }

  /**
   * Split an array of receipt IDs into chunks that respect
   * `pushNotificationReceiptChunkLimit`.
   *
   * @param receiptIds Receipt IDs to chunk.
   * @returns Array of receipt ID chunks.
   */
  chunkPushNotificationReceiptIds(
    receiptIds: ExpoPushReceiptId[],
  ): ExpoPushReceiptId[][] {
    return this.chunkItems(receiptIds, pushNotificationReceiptChunkLimit);
  }

  private chunkItems<T>(items: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    let chunk: T[] = [];
    for (const item of items) {
      chunk.push(item);
      if (chunk.length >= chunkSize) {
        chunks.push(chunk);
        chunk = [];
      }
    }

    if (chunk.length) {
      chunks.push(chunk);
    }

    return chunks;
  }

  private async requestAsync<TReturn>(
    url: string,
    options: RequestOptions,
  ): Promise<TReturn> {
    let requestBody: BodyInit | undefined;

    const requestHeaders = new Headers({
      Accept: "application/json",
      "Accept-Encoding": "gzip, deflate",
      "User-Agent": `expo-server-sdk-deno/${SDK_VERSION}`,
    });
    if (this.accessToken) {
      requestHeaders.set("Authorization", `Bearer ${this.accessToken}`);
    }

    if (options.body != null) {
      const json = JSON.stringify(options.body);
      assert(json != null, `JSON request body must not be null`);

      if (options.shouldCompress(json)) {
        const compressed = await maybeGzipJson(options.body);
        requestBody = compressed.body;
        // Merge compression headers
        for (const [key, value] of Object.entries(compressed.headers)) {
          requestHeaders.set(key, value);
        }
      } else {
        requestBody = json;
        requestHeaders.set("Content-Type", "application/json");
      }
    }

    const response = await fetch(url, {
      method: options.httpMethod,
      body: requestBody,
      headers: requestHeaders,
    });

    if (response.status !== 200) {
      const apiError = await this.parseErrorResponseAsync(response);
      throw apiError;
    }

    const textBody = await response.text();
    // We expect the API response body to be JSON
    let result: ApiResult<TReturn>;
    try {
      result = JSON.parse(textBody);
    } catch {
      const apiError = this.getTextResponseErrorAsync(response, textBody);
      throw apiError;
    }

    if (result.errors) {
      const apiError = this.getErrorFromResult(response, result);
      throw apiError;
    }

    assert(result.data !== undefined, "Expected 'data' field in API response");
    return result.data;
  }

  private async parseErrorResponseAsync(
    response: Response,
  ): Promise<Error> {
    const textBody = await response.text();
    let result: ApiResult;
    try {
      result = JSON.parse(textBody);
    } catch {
      return this.getTextResponseErrorAsync(response, textBody);
    }

    if (
      !result.errors ||
      !Array.isArray(result.errors) ||
      !result.errors.length
    ) {
      const apiError: ExtensibleError = this.getTextResponseErrorAsync(
        response,
        textBody,
      );
      apiError["errorData"] = result;
      return apiError;
    }

    return this.getErrorFromResult(response, result);
  }

  private getTextResponseErrorAsync(
    response: Response,
    text: string,
  ): Error {
    const apiError: ExtensibleError = new Error(
      `Expo responded with an error with status code ${response.status}: ` +
        text,
    );
    apiError["statusCode"] = response.status;
    apiError["errorText"] = text;
    return apiError;
  }

  /**
   * Returns an error for the first API error in the result, with an optional `others` field that
   * contains any other errors.
   */
  private getErrorFromResult(
    response: Response,
    result: ApiResult,
  ): Error {
    const noErrorsMessage = `Expected at least one error from Expo`;
    assert(result.errors, noErrorsMessage);
    const [errorData, ...otherErrorData] = result.errors;
    assert(errorData, noErrorsMessage);
    const error = this.getErrorFromResultError(errorData);
    if (otherErrorData.length) {
      error["others"] = otherErrorData.map((data) =>
        this.getErrorFromResultError(data)
      );
    }
    error["statusCode"] = response.status;
    return error;
  }

  /**
   * Returns an error for a single API error
   */
  private getErrorFromResultError(errorData: ApiResultError): ExtensibleError {
    const error: ExtensibleError = new Error(errorData.message);
    error["code"] = errorData.code;

    if (errorData.details != null) {
      error["details"] = errorData.details;
    }

    if (errorData.stack != null) {
      error["serverStack"] = errorData.stack;
    }

    return error;
  }

  /**
   * Count the total number of individual recipients represented by an array of
   * messages. Used internally to validate server responses.
   *
   * @internal
   */
  static _getActualMessageCount(messages: ExpoPushMessage[]): number {
    return messages.reduce((total, message) => {
      if (Array.isArray(message.to)) {
        total += message.to.length;
      } else {
        total++;
      }
      return total;
    }, 0);
  }
}

export default Expo;
