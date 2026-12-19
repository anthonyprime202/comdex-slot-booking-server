import { inArray } from "drizzle-orm";
import {
  getMonths,
  getPromotionSlots,
  validateSelection,
  assertSlotsAvailable,
} from "../booking/slots";
import { normalizeGstin } from "../business/gstin";
import {
  getPurchaseHistory,
  getDiscountRules,
  calculateDiscount,
} from "./discounts";
import {
  PRODUCT_CODES,
  FIFTH_REEL_SURCHARGE,
  CURRENCY,
  QuoteInput,
  EstimateInput,
  QuoteItem,
} from "../shared/types";
import { db, QueryDatabase } from "../db/client";
import { productTable, slotBookingTable } from "../db/schema";
import { ApiError } from "../shared/api-error";
import { expirePendingOrders } from "../orders/reservations";

export async function checkoutAvailability() {
  await expirePendingOrders();
  const monthlyMonths = getMonths(2, 6);
  const weeklyMonths = getMonths(1, 4);

  const months = [...new Set([...monthlyMonths, ...weeklyMonths])];

  const bookings = await db
    .select({
      month: slotBookingTable.month,
      day: slotBookingTable.day,
      time: slotBookingTable.time,
    })
    .from(slotBookingTable)
    .where(inArray(slotBookingTable.month, months));

  const monthly = monthlyMonths.map((month) => {
    const bookedCount = bookings.filter(
      (booking) => booking.month == month,
    ).length;
    const status =
      bookedCount === 0
        ? "available"
        : bookedCount === 21
          ? "booked"
          : "partial";
    return {
      month,
      status,
    };
  });

  const weekly = weeklyMonths.map((month) => {
    const bookedSlots = bookings
      .filter((booking) => booking.month === month)
      .map(({ day, month }) => ({ day, month }));
    return {
      month,
      availableCount: 21 - bookedSlots.length,
      bookedSlots,
    };
  });
  return { monthly, weekly };
}

export async function checkoutQuote(
  input: QuoteInput,
  database: QueryDatabase = db,
) {
  const gstin = normalizeGstin(input.gstin);
  return calculateQuote(input, database, gstin);
}

export async function checkoutEstimate(
  input: EstimateInput,
  database: QueryDatabase = db,
) {
  return {
    ...(await calculateQuote(input, database)),
    isEstimate: true as const,
  };
}

async function calculateQuote(
  input: EstimateInput,
  database: QueryDatabase,
  gstin?: string,
) {
  validateSelection(input);

  const allSlots = input.promotions.flatMap(getPromotionSlots);

  await assertSlotsAvailable(allSlots, database);

  const products = await database.select().from(productTable);

  function getProduct(code: string) {
    const product = products.find((p) => p.code === code);

    if (!product) {
      throw new Error(`Missing seeded product: ${code}`);
    }

    return product;
  }

  const groupProduct = getProduct(PRODUCT_CODES.GROUP);

  const history =
    gstin === undefined ? [] : await getPurchaseHistory(gstin, database);

  const usedDiscounts = new Set(history.map((item) => item.discountId));

  const hasMembership = history.some(
    (item) => item.productId === groupProduct.id,
  );

  const items: QuoteItem[] = input.promotions.map((promotion) => {
    const product = getProduct(promotion.productCode);
    if (!product.isActive)
      throw new ApiError(
        409,
        "PRODUCT_DISABLED",
        "Selected product is unavailable.",
      );

    const surchargeAmount =
      promotion.productCode === PRODUCT_CODES.WEEKLY &&
      promotion.includeFifthReel
        ? FIFTH_REEL_SURCHARGE
        : 0;

    return {
      includeFifthReel:
        promotion.productCode === PRODUCT_CODES.WEEKLY
          ? promotion.includeFifthReel
          : true,
      productId: product.id,
      productCode: promotion.productCode,
      discountId: null,
      unitPrice: product.price,
      surchargeAmount,
      discountAmount: 0,
      totalAmount: product.price + surchargeAmount,
      slots: getPromotionSlots(promotion),
    };
  });

  if (input.includeGroupMembership && !hasMembership) {
    if (!groupProduct.isActive)
      throw new ApiError(
        409,
        "PRODUCT_DISABLED",
        "Group membership is unavailable. Remove it from the selection.",
      );
    items.push({
      productId: groupProduct.id,
      productCode: PRODUCT_CODES.GROUP,
      discountId: null,
      unitPrice: groupProduct.price,
      surchargeAmount: 0,
      discountAmount: 0,
      totalAmount: groupProduct.price,
      slots: [],
    });
  }

  if (!items.length) {
    throw new ApiError(
      409,
      "MEMBERSHIP_ALREADY_OWNED",
      "This business already owns group membership.",
    );
  }

  const requiredProductIds = [
    ...new Set(
      input.promotions.map((promotion) => getProduct(promotion.productCode).id),
    ),
  ];

  const rules = await getDiscountRules(requiredProductIds, database);

  const ruleUsage = new Map<number, number>();

  for (const item of items) {
    const candidates = rules
      .filter((rule) => {
        const used = ruleUsage.get(rule.ruleId) ?? 0;

        return (
          rule.productId === item.productId &&
          (!rule.once ||
            (gstin !== undefined && !usedDiscounts.has(rule.discountId))) &&
          (rule.maxQuantity == null || used < rule.maxQuantity)
        );
      })
      .map((rule) => ({
        ...rule,
        amount: calculateDiscount(item.unitPrice, rule.type, rule.value ?? 0),
      }))
      .sort(
        (a, b) =>
          b.amount - a.amount ||
          String(a.ruleId).localeCompare(String(b.ruleId)),
      );

    const best = candidates[0];

    if (best && best.amount > 0) {
      item.discountId = best.discountId;
      item.discountAmount = best.amount;

      ruleUsage.set(best.ruleId, (ruleUsage.get(best.ruleId) ?? 0) + 1);
    }

    item.totalAmount =
      item.unitPrice + item.surchargeAmount - item.discountAmount;
  }

  // Membership must be free when bundled with a promotion.
  const groupItem = items.find(
    (item) => item.productCode === PRODUCT_CODES.GROUP,
  );

  if (input.promotions.length && groupItem && groupItem.totalAmount !== 0) {
    throw new ApiError(
      409,
      "BUNDLE_UNAVAILABLE",
      "The free membership offer is unavailable. Remove membership from the selection or contact the business.",
    );
  }

  const subtotalAmount = items.reduce(
    (sum, item) => sum + item.unitPrice + item.surchargeAmount,
    0,
  );

  const discountAmount = items.reduce(
    (sum, item) => sum + item.discountAmount,
    0,
  );

  return {
    items,
    subtotalAmount,
    discountAmount,
    totalAmount: subtotalAmount - discountAmount,
    currency: CURRENCY,
  };
}
