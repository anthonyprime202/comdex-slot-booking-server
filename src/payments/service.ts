import { and, eq, or } from "drizzle-orm";
import { requireEnv } from "../config/env";
import { CURRENCY, RazorpayPayment, PAYMENT_STATUS_MAP } from "../shared/types";
import { db } from "../db/client";
import { orderTable, paymentTable } from "../db/schema";
import { ApiError } from "../shared/api-error";
import { releaseOrderItems } from "../orders/reservations";

export function paymentCheckoutResponse(order: typeof orderTable.$inferSelect) {
  return {
    orderId: order.id,
    razorpayOrderId: order.razorpayOrderId,
    amount: order.totalAmount,
    currency: CURRENCY,
    keyId: requireEnv("RAZORPAY_KEY_ID"),
    expiresAt: order.expiresAt,
  };
}

export async function reconcilePayment(payment: RazorpayPayment) {
  if (
    !["created", "authorized", "captured", "failed", "refunded"].includes(
      payment.status,
    ) ||
    !Number.isSafeInteger(payment.amount) ||
    payment.amount <= 0 ||
    !Number.isSafeInteger(payment.amount_refunded) ||
    payment.amount_refunded < 0 ||
    payment.amount_refunded > payment.amount ||
    (payment.status === "refunded" &&
      payment.amount_refunded !== payment.amount)
  ) {
    throw new ApiError(
      502,
      "INVALID_GATEWAY_RESPONSE",
      "Invalid payment amounts.",
    );
  }
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orderTable)
      .where(eq(orderTable.razorpayOrderId, payment.order_id))
      .for("update");

    if (!order) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Order not found.");
    }

    if (order.status === "pending" && order.expiresAt <= new Date()) {
      await tx
        .update(orderTable)
        .set({
          status: "cancelled",
          cancelledAt: new Date(),
          cancellationReason: "Reservation expired",
        })
        .where(eq(orderTable.id, order.id));
      await releaseOrderItems(tx, [order.id]);
      order.status = "cancelled";
    }

    if (payment.amount !== order.totalAmount || payment.currency !== CURRENCY) {
      throw new ApiError(
        409,
        "PAYMENT_MISMATCH",
        "Payment does not match the order.",
      );
    }

    const incomingStatus = PAYMENT_STATUS_MAP[payment.status];

    if (!incomingStatus) {
      throw new Error("Unknown gateway payment status");
    }

    const [existing] = await tx
      .select()
      .from(paymentTable)
      .where(eq(paymentTable.razorpayPaymentId, payment.id));

    if (existing && existing.orderId !== order.id) {
      throw new Error("Payment belongs to another order");
    }

    // Do not allow delayed notifications to reverse a
    // successfully captured or refunded payment.
    let paymentStatus = incomingStatus;

    if (existing?.status === "refunded") {
      paymentStatus = "refunded";
    } else if (
      existing?.status === "captured" &&
      incomingStatus !== "refunded"
    ) {
      paymentStatus = "captured";
    } else if (
      existing?.status === "authorized" &&
      incomingStatus === "pending"
    ) {
      paymentStatus = "authorized";
    } else if (existing?.status === "failed" && incomingStatus === "pending") {
      paymentStatus = "failed";
    }

    if (existing) {
      await tx
        .update(paymentTable)
        .set({
          status: paymentStatus,
          amountRefunded: Math.max(
            existing.amountRefunded,
            payment.amount_refunded,
          ),
          reconciledAt: new Date(),
        })
        .where(eq(paymentTable.id, existing.id));
    } else {
      await tx.insert(paymentTable).values({
        id: crypto.randomUUID(),
        orderId: order.id,
        razorpayPaymentId: payment.id,
        amount: payment.amount,
        status: paymentStatus,
        amountRefunded: payment.amount_refunded,
        reconciledAt: new Date(),
      });
    }

    // A pending order still owns its reserved slots.
    // A cancelled order must NEVER be resurrected.
    if (
      paymentStatus === "captured" &&
      Math.max(existing?.amountRefunded ?? 0, payment.amount_refunded) === 0 &&
      order.status === "pending"
    ) {
      await tx
        .update(orderTable)
        .set({
          status: "paid",
        })
        .where(
          and(eq(orderTable.id, order.id), eq(orderTable.status, "pending")),
        );
    }

    return {
      orderId: order.id,
      paymentStatus,
      requiresRefund:
        order.status === "cancelled" && paymentStatus === "captured",
    };
  });
}
