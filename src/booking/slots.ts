import { and, eq, gt, inArray, or } from "drizzle-orm";
import {
  PRODUCT_CODES,
  Weekday,
  Slot,
  SlotTime,
  Promotion,
  EstimateInput,
} from "../shared/types";
import { db, QueryDatabase } from "../db/client";
import {
  slotTimeEnum,
  weekdayEnum,
  slotBookingTable,
  orderItemTable,
  orderTable,
} from "../db/schema";
import { ApiError } from "../shared/api-error";

export function getMonths(offset: number, count: number) {
  const now = new Date();
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(now.getFullYear(), now.getMonth() + offset + i, 1))
      .toISOString()
      .slice(0, 10),
  );
}

export function getFifthWeekdays(month: string): Weekday[] {
  const [year, m] = month.split("-").map(Number);

  const weekdays = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ] as const;

  const daysInMonth = new Date(Date.UTC(year, m, 0)).getUTCDate();

  return Array.from(
    { length: daysInMonth - 28 },
    (_, i) => weekdays[new Date(Date.UTC(year, m - 1, 29 + i)).getUTCDay()]!,
  );
}

export function generateMonthlySlots(month: string): Slot[] {
  return weekdayEnum.enumValues.flatMap((day) =>
    slotTimeEnum.enumValues.map((time) => ({ month, day, time })),
  );
}

export function getDailySlots(month: string, time: SlotTime): Slot[] {
  return weekdayEnum.enumValues.map((day) => ({ month, day, time }));
}

export function getMonthlyAvailability(
  month: string,
  occupied: ReadonlySet<string>,
) {
  const availableTimes = slotTimeEnum.enumValues.filter((time) =>
    getDailySlots(month, time).every((slot) => !occupied.has(slotKey(slot))),
  );
  const status =
    availableTimes.length === slotTimeEnum.enumValues.length
      ? "available"
      : availableTimes.length > 0
        ? "partial"
        : "booked";
  return { month, status, availableTimes };
}

export function slotKey(slot: Slot) {
  return `${slot.month}:${slot.day}:${slot.time}`;
}

export function getPromotionSlots(promotion: Promotion): Slot[] {
  if (promotion.productCode === PRODUCT_CODES.MONTHLY) {
    return getDailySlots(promotion.month, promotion.time);
  }

  return [
    {
      month: promotion.month,
      day: promotion.day,
      time: promotion.time,
    },
  ];
}

export function validateSelection(input: EstimateInput) {
  if (input.promotions.length === 0 && !input.includeGroupMembership) {
    throw new ApiError(400, "EMPTY_CART", "No products selected.");
  }

  const weeklyMonths = getMonths(1, 4);
  const monthlyMonths = getMonths(2, 6);

  const selectedSlots = new Set<string>();

  return input.promotions.map((promotion) => {
    const weekly = promotion.productCode === PRODUCT_CODES.WEEKLY;

    const allowedMonths = weekly ? weeklyMonths : monthlyMonths;

    if (!allowedMonths.includes(promotion.month)) {
      throw new ApiError(
        400,
        "INVALID_MONTH",
        "Month is outside the booking window.",
      );
    }

    if (promotion.productCode === PRODUCT_CODES.WEEKLY) {
      if (
        promotion.includeFifthReel &&
        !getFifthWeekdays(promotion.month).includes(promotion.day)
      ) {
        throw new ApiError(
          400,
          "INVALID_SURCHARGE",
          "Selected weekday does not occur five times.",
        );
      }
    }

    const slots = getPromotionSlots(promotion);
    for (const slot of slots) {
      const key = slotKey(slot);

      if (selectedSlots.has(key)) {
        throw new ApiError(
          400,
          "DUPLICATE_SLOT",
          "Your selections contain overlapping slots.",
        );
      }

      selectedSlots.add(key);
    }
    return slots;
  });
}

export async function assertSlotsAvailable(
  slots: Slot[],
  database: QueryDatabase = db,
) {
  if (!slots.length) return;

  const months = [...new Set(slots.map((slot) => slot.month))];

  const bookings = await database
    .select({
      month: slotBookingTable.month,
      day: slotBookingTable.day,
      time: slotBookingTable.time,
    })
    .from(slotBookingTable)
    .innerJoin(
      orderItemTable,
      eq(orderItemTable.id, slotBookingTable.orderItemId),
    )
    .innerJoin(orderTable, eq(orderTable.id, orderItemTable.orderId))
    .where(
      and(
        inArray(slotBookingTable.month, months),
        eq(orderItemTable.status, "placed"),
        or(
          eq(orderTable.status, "paid"),
          and(
            eq(orderTable.status, "pending"),
            gt(orderTable.expiresAt, new Date()),
          ),
        ),
      ),
    );

  const occupied = new Set(bookings.map(slotKey));

  for (const slot of slots) {
    if (occupied.has(slotKey(slot))) {
      throw new ApiError(
        409,
        "SLOT_UNAVAILABLE",
        "One or more selected slots are unavailable.",
      );
    }
  }
}
