import { test, expect } from "bun:test";
import { encodePasswordHash, decodePasswordHash } from "../src/config/password-hash";

test("environment-safe hashes preserve password verification and legacy hashes", async () => {
  const raw = await Bun.password.hash("test-only-password", {algorithm:"argon2id"});
  const encoded = encodePasswordHash(raw);
  expect(encoded).toMatch(/^base64url_[A-Za-z0-9_-]+$/);
  expect(decodePasswordHash(encoded)).toBe(raw);
  expect(decodePasswordHash(raw)).toBe(raw);
  expect(await Bun.password.verify("test-only-password", decodePasswordHash(encoded)!)).toBe(true);
  expect(await Bun.password.verify("wrong-password", decodePasswordHash(encoded)!)).toBe(false);
  expect(decodePasswordHash("base64url_!invalid")).toBeUndefined();
  expect(decodePasswordHash(undefined)).toBeUndefined();
});
