import { eq, inArray, sql } from "drizzle-orm";
import { db, type Transaction } from "./src/db/client";

import {
  productTable,
  discountTable,
  discountRequirementTable,
  discountRuleTable,
} from "./src/db/schema";
import { PRODUCT_CODES } from "./src/shared/types";

export async function applyCommercialSettings() {
  await db.transaction(seedProductsAndOffers);
}

export async function seedProductsAndOffers(tx: Transaction) {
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
        price: 1800000,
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

  await tx.update(discountTable)
    .set({ isActive: false })
    .where(inArray(discountTable.code, ["introductory", "free_membership"]));

  const settings = { once: false, isActive: true, expiresAt: null };
  const [offer] = await tx.insert(discountTable)
    .values({ code: "purchase_savings", ...settings })
    .onConflictDoUpdate({ target: discountTable.code, set: settings })
    .returning();
  if (!offer) throw new Error("Could not configure purchase discount");

  // Either promotion qualifies the cart. Membership alone never triggers this offer.
  const membership = products.find(p => p.code === PRODUCT_CODES.GROUP);
  if (!membership) throw new Error("Missing membership product");
  const targets = products.map(({ id }) => ({
    productId: id,
    discountId: offer.id,
  }));
  await tx.delete(discountRequirementTable)
    .where(eq(discountRequirementTable.discountId, offer.id));
  const requirements = targets.filter(row => row.productId !== membership.id);
  await tx.insert(discountRequirementTable)
    .values(requirements);

  const rules = targets.map(row => ({
    ...row,
    type: "percentage" as const,
    value: row.productId === membership.id ? 100 : 10,
    maxQuantity: row.productId === membership.id ? 1 : null,
  }));
  await tx.insert(discountRuleTable)
    .values(rules)
    .onConflictDoUpdate({
      target: [discountRuleTable.discountId, discountRuleTable.productId],
      set: {
        type: sql`excluded.type`,
        value: sql`excluded.value`,
        maxQuantity: sql`excluded.max_quantity`,
      },
    });
}

if (import.meta.main) {
  if (!Bun.argv.includes("--confirm")) {
    throw new Error("Review the target database and commercial policy before running bun run seed.ts --confirm");
  }
  await applyCommercialSettings();
  console.log("Commercial settings applied.");
}
