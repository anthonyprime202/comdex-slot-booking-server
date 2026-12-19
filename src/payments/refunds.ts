import { eq, sql } from "drizzle-orm";
import { db } from "../db/client";
import { paymentTable, refundTable } from "../db/schema";
import { fail, required, rows } from "../admin/common";
import { razorpayRequest } from "./razorpay";
type GatewayRefund = {
  id: string;
  payment_id: string;
  amount: number;
  status: "pending" | "processed" | "failed";
  created_at: number;
};
export async function syncRefunds(paymentId: string, gatewayId: string) {
  const refunds: GatewayRefund[] = [];
  for (let skip = 0; skip < 1000; skip += 100) {
    const page = await razorpayRequest<{ items: GatewayRefund[] }>(
      `/payments/${encodeURIComponent(gatewayId)}/refunds?count=100&skip=${skip}`,
    );
    if (!Array.isArray(page.items))
      fail(502, "INVALID_GATEWAY_RESPONSE", "Invalid refund response.");
    refunds.push(...page.items);
    if (page.items.length < 100) break;
    if (skip === 900)
      fail(502, "REFUND_LIMIT", "Too many refunds to reconcile safely.");
  }
  for (const r of refunds)
    if (
      r.payment_id !== gatewayId ||
      !Number.isInteger(r.amount) ||
      r.amount < 0 ||
      !["pending", "processed", "failed"].includes(r.status) ||
      !Number.isInteger(r.created_at)
    )
      fail(502, "INVALID_GATEWAY_RESPONSE", "Invalid refund record.");
  await db.transaction(async (tx) => {
    required(
      (
        await tx
          .select()
          .from(paymentTable)
          .where(eq(paymentTable.id, paymentId))
          .for("update")
      )[0],
    );
    for (const r of refunds)
      await tx
        .insert(refundTable)
        .values({
          id: r.id,
          paymentId,
          amount: r.amount,
          status: r.status,
          gatewayCreatedAt: new Date(r.created_at * 1000),
        })
        .onConflictDoUpdate({
          target: refundTable.id,
          set: {
            status: sql`CASE WHEN ${refundTable.status}='processed' THEN 'processed' ELSE ${r.status} END`,
            reconciledAt: new Date(),
          },
        });
  });
  return rows(
    sql`SELECT * FROM refund WHERE payment_id=${paymentId}::uuid ORDER BY gateway_created_at DESC`,
  );
}
