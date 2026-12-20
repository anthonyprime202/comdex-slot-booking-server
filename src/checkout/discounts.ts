import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { DiscountType } from "../shared/types";
import { db, QueryDatabase } from "../db/client";
import { businessTable, discountTable, discountRequirementTable, discountRuleTable, orderTable, orderItemTable } from "../db/schema";

export async function getPurchaseHistory(
  gstin: string,
  database: QueryDatabase = db
) {
  return database
    .select({
      productId: orderItemTable.productId,
      discountId: orderItemTable.discountId,
    })
    .from(orderItemTable)
    .innerJoin(
      orderTable,
      eq(orderTable.id, orderItemTable.orderId)
    )
    .innerJoin(
      businessTable,
      eq(businessTable.id, orderTable.businessId)
    )
    .where(
      and(
        eq(businessTable.gstin, gstin),
        eq(orderTable.status, "paid"),
        eq(orderItemTable.status, "placed")
      )
    );
}

export async function getDiscountRules(
  requiredProductIds: string[],
  database: QueryDatabase = db
) {
  if (!requiredProductIds.length) return [];

  const rules = await database
    .select({
      code: discountTable.code,
      ruleId: discountRuleTable.id,
      discountId: discountTable.id,
      productId: discountRuleTable.productId,
      once: discountTable.once,
      type: discountRuleTable.type,
      value: discountRuleTable.value,
      maxQuantity: discountRuleTable.maxQuantity,
    })
    .from(discountRequirementTable)
    .innerJoin(
      discountTable,
      eq(
        discountRequirementTable.discountId,
        discountTable.id
      )
    )
    .innerJoin(
      discountRuleTable,
      eq(discountRuleTable.discountId, discountTable.id)
    )
    .where(
      and(
        inArray(
          discountRequirementTable.productId,
          requiredProductIds
        ),
        eq(discountTable.isActive, true),
        or(
          isNull(discountTable.expiresAt),
          gt(discountTable.expiresAt, new Date())
        )
      )
    );

  // A discount may qualify through multiple requirements.
  return [
    ...new Map(
      rules.map((rule) => [rule.ruleId, rule])
    ).values(),
  ];
}

export function calculateDiscount(
  unitPrice: number,
  type: DiscountType,
  value: number
) {
  let amount = 0;

  switch (type) {
    case "fixed":
      amount = value;
      break;

    case "percentage":
      amount = Math.round(unitPrice * value / 100);
      break;
  }

  return Math.max(0, Math.min(unitPrice, amount));
}
