import { syncRefunds } from "../payments/refunds";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/client";
import {
  businessTable,
  productTable,
  discountTable,
  discountRequirementTable,
  discountRuleTable,
} from "../db/schema";

import { audit, fail, required, rows } from "./common";
import { fetchRazorpayPayment } from "../payments/razorpay";
import { reconcilePayment } from "../payments/service";

export async function updateProduct(
  id: string,
  input: { price?: number; isActive?: boolean },
) {
  return db.transaction(async (tx) => {
    const old = required(
      (
        await tx
          .select()
          .from(productTable)
          .where(eq(productTable.id, id))
          .for("update")
      )[0],
    );
    const [updated] = await tx
      .update(productTable)
      .set(input)
      .where(eq(productTable.id, id))
      .returning();
    await audit(tx, "product.update", "product", id, {
      before: { price: old.price, isActive: old.isActive },
      after: input,
    });
    return updated;
  });
}
export async function updateBusiness(
  id: string,
  input: Partial<Pick<typeof businessTable.$inferInsert,
    "firmName" | "email" | "whatsapp" | "contactPerson" | "productsDealtIn"
  >>,
) {
  return db.transaction(async (tx) => {
    required(
      (
        await tx
          .select({ id: businessTable.id })
          .from(businessTable)
          .where(eq(businessTable.id, id))
          .for("update")
      )[0],
    );
    const [updated] = await tx
      .update(businessTable)
      .set({
        ...input,
        contactPerson: input.contactPerson?.trim(),
        productsDealtIn: input.productsDealtIn?.trim(),
      })
      .where(eq(businessTable.id, id))
      .returning();
    await audit(tx, "business.update", "business", id, {
      fields: Object.keys(input),
    });
    return updated;
  });
}
export { adminCancelOrder as cancelOrder } from "../orders/handlers";
export type DiscountInput = {
  code: string;
  once: boolean;
  expiresAt: string | null;
  isActive: boolean;
  requirements: string[];
  rules: {
    productId: string;
    type: "fixed" | "percentage";
    value: number;
    maxQuantity: number | null;
  }[];
};
export function validateDiscount(input: DiscountInput) {
  if (!input.requirements.length || !input.rules.length)
    fail(422, "INVALID_DISCOUNT", "Requirements and rules are required.");
  if (
    new Set(input.requirements).size !== input.requirements.length ||
    new Set(input.rules.map((r) => r.productId)).size !== input.rules.length
  )
    fail(
      422,
      "DUPLICATE_DISCOUNT_RULE",
      "Duplicate requirements or target products are not allowed.",
    );
  if (
    input.expiresAt &&
    (!/(Z|[+-]\d{2}:\d{2})$/.test(input.expiresAt) ||
      !Number.isFinite(Date.parse(input.expiresAt)))
  )
    fail(422, "INVALID_EXPIRATION", "Use an ISO timestamp with timezone.");
  for (const rule of input.rules) {
    if (
      !["fixed", "percentage"].includes(rule.type) ||
      !Number.isInteger(rule.value) ||
      rule.value < 0 ||
      rule.value > 2147483647 ||
      (rule.type === "percentage" && rule.value > 100) ||
      (rule.maxQuantity !== null &&
        (!Number.isInteger(rule.maxQuantity) || rule.maxQuantity < 1))
    )
      fail(
        422,
        "INVALID_DISCOUNT_RULE",
        "Invalid rule amount, percentage or quantity.",
      );
  }
}
export async function discounts(id?: string) {
  const result =
    await rows(sql`SELECT d.*, coalesce((SELECT jsonb_agg(r.product_id) FROM discount_requirement r WHERE r.discount_id=d.id),'[]'::jsonb) AS requirements,
    coalesce((SELECT jsonb_agg(jsonb_build_object('productId',r.product_id,'type',r.type,'value',r.value,'maxQuantity',r.max_quantity)) FROM discount_rule r WHERE r.discount_id=d.id),'[]'::jsonb) AS rules FROM discount d ${id ? sql`WHERE d.id=${id}::uuid` : sql``} ORDER BY d.code LIMIT 500`);
  return id ? required(result[0]) : result;
}
export async function saveDiscount(input: DiscountInput, id?: string) {
  validateDiscount(input);
  try {
    return await db.transaction(async (tx) => {
      if (id) {
        const old = required(
          (
            await tx
              .select()
              .from(discountTable)
              .where(eq(discountTable.id, id))
              .for("update")
          )[0],
        );
        if (old.code !== input.code || old.once !== input.once)
          fail(
            409,
            "DISCOUNT_IDENTITY_IMMUTABLE",
            "Existing code and once restriction are immutable. Deactivate the offer if needed.",
          );
      }
      const productIds = [
        ...new Set([
          ...input.requirements,
          ...input.rules.map((r) => r.productId),
        ]),
      ];
      const products = await tx
        .select({ id: productTable.id })
        .from(productTable)
        .where(inArray(productTable.id, productIds));
      if (products.length !== productIds.length)
        fail(422, "UNKNOWN_PRODUCT", "All products must exist.");
      const values = {
        code: input.code,
        once: input.once,
        isActive: input.isActive,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      };
      const discountId = id ?? crypto.randomUUID();
      if (id) {
        await tx
          .update(discountTable)
          .set(values)
          .where(eq(discountTable.id, id));
        await tx
          .delete(discountRequirementTable)
          .where(eq(discountRequirementTable.discountId, id));
        await tx
          .delete(discountRuleTable)
          .where(eq(discountRuleTable.discountId, id));
      } else
        await tx.insert(discountTable).values({ id: discountId, ...values });
      await tx
        .insert(discountRequirementTable)
        .values(
          input.requirements.map((productId) => ({ discountId, productId })),
        );
      await tx
        .insert(discountRuleTable)
        .values(input.rules.map((rule) => ({ ...rule, discountId })));
      await audit(
        tx,
        id ? "discount.update" : "discount.create",
        "discount",
        discountId,
        { after: input },
      );
      return { id: discountId, ...input };
    });
  } catch (error) {
    if (
      (error as any).code === "23505" ||
      (error as any).cause?.code === "23505"
    )
      fail(409, "DISCOUNT_CODE_EXISTS", "Discount code already exists.");
    throw error;
  }
}
export async function paymentDetails(id: string): Promise<Record<string, any>> {
  const payment = required(
    (
      await rows(
        sql`SELECT p.*,o.status AS order_status,o.razorpay_order_id,o.total_amount FROM payment p JOIN "order" o ON o.id=p.order_id WHERE p.id=${id}::uuid`,
      )
    )[0],
  );
  return {
    ...payment,
    refunds: await rows(sql`SELECT * FROM refund WHERE payment_id=${id}::uuid`),
  };
}
export async function reconcile(id: string) {
  const payment = await paymentDetails(id);
  if (!payment.razorpay_payment_id)
    fail(409, "NO_GATEWAY_PAYMENT", "No gateway payment is attached.");
  try {
    const current = await fetchRazorpayPayment(payment.razorpay_payment_id);
    if (
      current.id !== payment.razorpay_payment_id ||
      current.order_id !== payment.razorpay_order_id
    )
      fail(409, "PAYMENT_MISMATCH", "Gateway payment relationship differs.");
    const result = await reconcilePayment(current);
    const refunds = await syncRefunds(id, payment.razorpay_payment_id);
    await db.transaction((tx) =>
      audit(tx, "payment.reconcile", "payment", id, {
        paymentStatus: result.paymentStatus,
      }),
    );
    return { ...result, refunds };
  } catch (error) {
    await db.transaction((tx) =>
      audit(
        tx,
        "payment.reconcile",
        "payment",
        id,
        undefined,
        undefined,
        "failure",
      ),
    );
    throw error;
  }
}
