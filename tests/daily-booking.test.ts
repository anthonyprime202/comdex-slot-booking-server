import { expect, test } from "bun:test";
import { app } from "../src/app";
import {
  getMonthlyAvailability,
  getMonths,
  slotKey,
  validateSelection,
} from "../src/booking/slots";
import { EstimateInput, SlotTime } from "../src/shared/types";
import { reelDates } from "../src/admin/queries";

const month = getMonths(2, 1)[0];
const times = ["morning", "afternoon", "evening"] as const;
const daily = (time: SlotTime) => ({ productCode: "daily_promo" as const, month, time });
const weekly = {
  productCode: "weekly_promo" as const,
  month,
  day: "monday" as const,
  time: "morning" as const,
  includeFifthReel: false,
};
const selection = (promotions: EstimateInput["promotions"]) => ({
  promotions,
  includeGroupMembership: false,
});

test("three daily times each reserve seven distinct weekdays", () => {
  const groups = validateSelection(selection(times.map(daily)));
  for (const [index, slots] of groups.entries()) {
    expect(slots).toHaveLength(7);
    expect(new Set(slots.map((slot) => slot.day)).size).toBe(7);
    expect(slots.every((slot) => slot.time === times[index])).toBe(true);
  }
  expect(new Set(groups.flat().map(slotKey)).size).toBe(21);
});

test("cart validation rejects overlaps while allowing distinct weekly and daily times", () => {
  for (const promotions of [
    [daily("morning"), daily("morning")],
    [weekly, daily("morning")],
    [daily("morning"), weekly],
    [weekly, weekly],
  ]) {
    expect(() => validateSelection(selection(promotions))).toThrow("overlapping slots");
  }
  expect(validateSelection(selection([weekly, daily("afternoon")])).flat()).toHaveLength(8);
});

test("monthly availability counts only complete times", () => {
  const occupied = new Set<string>();
  expect(getMonthlyAvailability(month, occupied)).toEqual({
    month, status: "available", availableTimes: [...times],
  });
  occupied.add(slotKey(weekly));
  expect(getMonthlyAvailability(month, occupied)).toEqual({
    month, status: "partial", availableTimes: ["afternoon", "evening"],
  });
  occupied.add(slotKey({ ...weekly, time: "afternoon" }));
  expect(getMonthlyAvailability(month, occupied)).toEqual({
    month, status: "partial", availableTimes: ["evening"],
  });
  occupied.add(slotKey({ ...weekly, time: "evening" }));
  expect(occupied.size).toBe(3);
  expect(getMonthlyAvailability(month, occupied)).toEqual({
    month, status: "booked", availableTimes: [],
  });
});

test("estimate, quote and order reject missing or invalid daily time", async () => {
  for (const path of ["estimate", "quote", "order"]) {
    for (const time of [undefined, "night"]) {
      const response = await app.handle(new Request(
        "http://localhost/api/checkout/" + path,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(path !== "estimate" ? { gstin: "22AAAAA0000A1ZC" } : {}),
            ...(path === "order" ? {
              checkoutId: crypto.randomUUID(),
              expectedTotalAmount: 2000000,
              firmName: "Test",
              whatsapp: "9999999999",
              email: "test@example.com",
            } : {}),
            promotions: [{ ...daily("morning"), time }],
            includeGroupMembership: false,
          }),
        },
      ));
      expect(response.status).toBe(422);
    }
  }
});

test("seven daily slots expand to exactly one reel per calendar date", () => {
  for (const [month, days] of [
    ["2027-02-01", 28], ["2028-02-01", 29],
    ["2027-04-01", 30], ["2027-03-01", 31],
  ] as const) {
    const dates = validateSelection(selection([daily("evening")]))[0].flatMap(({ day }) =>
      reelDates({ month, day, product_code: "daily_promo", include_fifth_reel: null }),
    );
    expect(dates.sort()).toEqual(Array.from({ length: days }, (_, index) =>
      month.slice(0, 8) + String(index + 1).padStart(2, "0"),
    ));
  }
});
