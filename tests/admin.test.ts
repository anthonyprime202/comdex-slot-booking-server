import { beforeAll, describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import { adminRoutes } from "../src/admin/routes";
import { checkOrigin, sessionCookie, tokenFrom } from "../src/admin/auth";
import { validateDiscount, DiscountInput } from "../src/admin/mutations";
import { csvCell } from "../src/admin/reports";
import { dateBounds } from "../src/admin/common";
import { reelDates } from "../src/admin/queries";
import { calculateDiscount } from "../src/checkout/discounts";
import { sql } from "drizzle-orm";

beforeAll(async () => {
  Bun.env.ADMIN_PASSWORD_HASH = await Bun.password.hash(
    "test-only-password-not-for-deployment",
    { algorithm: "argon2id" },
  );
  Bun.env.ADMIN_ALLOWED_ORIGINS = "http://localhost:5173";
  Bun.env.NODE_ENV = "test";
});
const app = new Elysia({ prefix: "/api" }).use(adminRoutes);
describe("admin boundary", () => {
  for (const path of [
    "/session",
    "/dashboard",
    "/orders",
    "/bookings",
    "/businesses",
    "/products",
    "/discounts",
    "/payments",
    "/audit-logs",
    "/reports/orders.csv",
  ]) {
    test(`anonymous ${path} denied`, async () => {
      const response = await app.handle(
        new Request("http://localhost/api/admin" + path),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });
  }
  test("mutations require CSRF header and Origin, including login", async () => {
    for (const headers of [
      {},
      { origin: "http://evil.test" },
      { origin: "http://localhost:5173" },
    ] as Record<string, string>[]) {
      const response = await app.handle(
        new Request("http://localhost/api/admin/login", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: '{"password":"invalid"}',
        }),
      );
      expect(response.status).toBe(403);
    }
  });
  test("allowed CORS preflight does not require a session", async () => {
    const response = await app.handle(
      new Request("http://localhost/api/admin/orders", {
        method: "OPTIONS",
        headers: { origin: "http://localhost:5173" },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );
  });
  test("session cookie flags and malformed tokens", () => {
    expect(sessionCookie("token", new Date())).toContain(
      "HttpOnly; SameSite=Strict; Expires=",
    );
    expect(
      tokenFrom(
        new Request("http://localhost", {
          headers: { cookie: "comdex-admin=bad" },
        }),
      ),
    ).toBeUndefined();
    expect(() =>
      checkOrigin(
        new Request("http://localhost", {
          method: "POST",
          headers: { origin: "http://localhost:5173", "x-admin-csrf": "1" },
        }),
      ),
    ).toThrow();
  });
});
const offer: DiscountInput = {
  code: "INTRO",
  once: false,
  expiresAt: null,
  isActive: true,
  requirements: ["p1"],
  rules: [{ productId: "p2", type: "percentage", value: 100, maxQuantity: 1 }],
};
test("discount validation preserves repeatable 100 percent offers", () => {
  expect(() => validateDiscount(offer)).not.toThrow();
  for (const invalid of [
    { ...offer, requirements: ["p1", "p1"] },
    { ...offer, rules: [...offer.rules, ...offer.rules] },
    { ...offer, rules: [{ ...offer.rules[0], value: 101 }] },
    { ...offer, rules: [{ ...offer.rules[0], maxQuantity: 0 }] },
    { ...offer, expiresAt: "nonsense" },
  ])
    expect(() => validateDiscount(invalid)).toThrow();
  expect(calculateDiscount(50000, "percentage", 100)).toBe(50000);
  expect(calculateDiscount(50000, "fixed", 60000)).toBe(50000);
});
test("calendar respects immutable fifth selection and unknown history", () => {
  const slot = {
    month: "2027-03-01",
    day: "monday",
    product_code: "weekly_promo",
    include_fifth_reel: false,
  };
  expect(reelDates(slot)).toHaveLength(4);
  expect(reelDates({ ...slot, include_fifth_reel: true })).toHaveLength(5);
  expect(reelDates({ ...slot, include_fifth_reel: null })).toHaveLength(4);
  expect(reelDates({ ...slot, product_code: "daily_promo" })).toHaveLength(5);
});
test("date filters reject impossible and inverted dates", () => {
  expect(() => dateBounds({ from: "2027-02-30" }, sql`created_at`)).toThrow();
  expect(() =>
    dateBounds({ from: "2027-03-01", to: "2027-02-01" }, sql`created_at`),
  ).toThrow();
  expect(
    dateBounds({ from: "2027-02-01", to: "2027-02-28" }, sql`created_at`),
  ).toHaveLength(2);
});
test("CSV escapes formulas, quotes and line breaks", () => {
  expect(csvCell('=HYPERLINK("bad")')).toBe('"\'=HYPERLINK(""bad"")"');
  expect(csvCell(" +1")).toBe('"\' +1"');
  expect(csvCell("a,b\nc")).toBe('"a,b\nc"');
  expect(csvCell(50000)).toBe('"50000"');
});
