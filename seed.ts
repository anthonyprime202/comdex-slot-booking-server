import { and, eq, sql } from "drizzle-orm";
import { db } from "./src/db/client";

import {
  productTable,
  discountTable,
  discountRequirementTable,
  discountRuleTable,
} from "./src/db/schema";
import { PRODUCT_CODES } from "./src/shared/types";


async function seed() {
  await db.transaction(async (tx) => {

    // 1. Products
    const products = await tx
      .insert(productTable)
      .values([
        {
          code: PRODUCT_CODES.WEEKLY,
          price: 500000,
        },
        {
          code: PRODUCT_CODES.MONTHLY,
          price: 3000000,
        },
        {
          code: PRODUCT_CODES.GROUP,
          price: 49900,
        },
      ])
      .onConflictDoUpdate({
        target: productTable.code,
        set: {
          price: sql`excluded.price`,
        },
      })
      .returning();

    function getProductId(code: string) {
      const product = products.find((p) => p.code === code);

      if (!product) {
        throw new Error(`Missing product: ${code}`);
      }

      return product.id;
    }

    const weeklyId = getProductId(PRODUCT_CODES.WEEKLY);
    const monthlyId = getProductId(PRODUCT_CODES.MONTHLY);
    const groupId = getProductId(PRODUCT_CODES.GROUP);

    console.log("Products seeded");

    // 2. Discounts
    const discounts = await tx
      .insert(discountTable)
      .values([
        {
          code: "introductory",
          once: false,
          isActive: true,
          expiresAt: null,
        },
        {
          code: "free_membership",
          once: false,
          isActive: true,
          expiresAt: null,
        },
      ])
      .onConflictDoUpdate({
        target: discountTable.code,
        set: {
          once: false,
          isActive: true,
          expiresAt: null,
        },
      })
      .returning();

    const introductoryId = discounts.find(
      (d) => d.code === "introductory"
    )!.id;

    const freeMembershipId = discounts.find(
      (d) => d.code === "free_membership"
    )!.id;

    console.log("Discounts seeded");

    // 3. Discount requirements
    await tx
      .insert(discountRequirementTable)
      .values([
        {
          discountId: introductoryId,
          productId: weeklyId,
        },
        {
          discountId: freeMembershipId,
          productId: weeklyId,
        },
        {
          discountId: freeMembershipId,
          productId: monthlyId,
        },
      ])
      .onConflictDoNothing();

    console.log("Discount requirements seeded");

    // 4. Discount rules
    type RuleSeed = Omit<
      typeof discountRuleTable.$inferInsert,
      "id"
    >;

    const rules: RuleSeed[] = [
      {
        discountId: introductoryId,
        productId: weeklyId,
        maxQuantity: null,
        type: "fixed",
        value: 100000,
      },
      {
        discountId: freeMembershipId,
        productId: groupId,
        maxQuantity: 1,
        type: "percentage",
        value: 100,
      },
    ];

    for (const rule of rules) {
      const existing = await tx
        .select({
          id: discountRuleTable.id,
        })
        .from(discountRuleTable)
        .where(
          and(
            eq(
              discountRuleTable.discountId,
              rule.discountId
            ),
            eq(
              discountRuleTable.productId,
              rule.productId
            )
          )
        );

      if (existing.length > 1) {
        throw new Error("Duplicate discount rules found");
      }

      if (existing[0]) {
        await tx
          .update(discountRuleTable)
          .set(rule)
          .where(
            eq(discountRuleTable.id, existing[0].id)
          );
      } else {
        await tx
          .insert(discountRuleTable)
          .values(rule);
      }
    }

    console.log("Discount rules seeded");
  });

  console.log("Database seeding complete!");
}

await seed();
