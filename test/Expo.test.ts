import { assertEquals } from "https://deno.land/std@0.210.0/assert/mod.ts";
import { Expo } from "../src/mod.ts";
import type { ExpoPushMessage } from "../src/types.ts";

Deno.test("Expo.isExpoPushToken", () => {
  // Valid tokens
  assertEquals(
    Expo.isExpoPushToken("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]"),
    true,
  );
  assertEquals(
    Expo.isExpoPushToken("ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]"),
    true,
  );
  assertEquals(
    Expo.isExpoPushToken("F5826A2D-6759-4C12-A2F3-8D2F18E58892"),
    true,
  );
  assertEquals(
    Expo.isExpoPushToken("f5826a2d-6759-4c12-a2f3-8d2f18e58892"),
    true,
  );

  // Invalid tokens
  assertEquals(Expo.isExpoPushToken(""), false);
  assertEquals(Expo.isExpoPushToken("ExponentPushToken[]"), true); // Empty content is still valid format
  assertEquals(Expo.isExpoPushToken("ExponentPushToken["), false);
  assertEquals(Expo.isExpoPushToken("ExponentPushToken]"), false);
  assertEquals(Expo.isExpoPushToken("not-a-token"), false);
  assertEquals(Expo.isExpoPushToken(null), false);
  assertEquals(Expo.isExpoPushToken(undefined), false);
  assertEquals(Expo.isExpoPushToken(123), false);
  assertEquals(Expo.isExpoPushToken({}), false);
});

Deno.test("Expo._getActualMessageCount", () => {
  const messages: ExpoPushMessage[] = [
    { to: "token1", body: "message 1" },
    { to: ["token2", "token3"], body: "message 2" },
    { to: "token4", body: "message 3" },
    { to: ["token5", "token6", "token7"], body: "message 4" },
  ];

  assertEquals(Expo._getActualMessageCount(messages), 7);
  assertEquals(Expo._getActualMessageCount([]), 0);
  assertEquals(Expo._getActualMessageCount([{ to: [], body: "empty" }]), 0);
});

Deno.test("Expo.chunkPushNotifications", () => {
  const expo = new Expo();

  // Test empty array
  assertEquals(expo.chunkPushNotifications([]), []);

  // Test single message
  const singleMessage: ExpoPushMessage[] = [
    { to: "token1", body: "message 1" },
  ];
  assertEquals(expo.chunkPushNotifications(singleMessage), [singleMessage]);

  // Test chunking with array recipients
  const manyRecipients: ExpoPushMessage = {
    to: Array(150).fill("token"),
    body: "broadcast message",
  };

  const chunks = expo.chunkPushNotifications([manyRecipients]);
  assertEquals(chunks.length, 2);
  assertEquals((chunks[0][0].to as string[]).length, 100);
  assertEquals((chunks[1][0].to as string[]).length, 50);
});

Deno.test("Expo.chunkPushNotificationReceiptIds", () => {
  const expo = new Expo();

  // Test empty array
  assertEquals(expo.chunkPushNotificationReceiptIds([]), []);

  // Test small array
  const smallIds = ["id1", "id2", "id3"];
  assertEquals(expo.chunkPushNotificationReceiptIds(smallIds), [smallIds]);

  // Test large array
  const largeIds = Array(500).fill("id");
  const chunks = expo.chunkPushNotificationReceiptIds(largeIds);
  assertEquals(chunks.length, 2);
  assertEquals(chunks[0].length, 300);
  assertEquals(chunks[1].length, 200);
});

Deno.test("Expo constructor options", () => {
  // Test default options
  const expo1 = new Expo();
  assertEquals(expo1 instanceof Expo, true);

  // Test with custom options
  const expo2 = new Expo({
    accessToken: "test-token",
    maxConcurrentRequests: 10,
    retryMinTimeout: 2000,
    useFcmV1: false,
  });
  assertEquals(expo2 instanceof Expo, true);
});

// Note: Integration tests for sendPushNotificationsAsync and getPushNotificationReceiptsAsync
// would require mocking the Expo API or using a test token with the actual service
