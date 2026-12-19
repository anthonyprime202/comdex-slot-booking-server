import { eq } from "drizzle-orm";
import { requireEnv } from "../config/env";
import { fetchRazorpayPayment, verifyHmac } from "./razorpay";
import { reconcilePayment } from "./service";
import { getOrderStatus } from "../orders/handlers";
import { VerifyPaymentInput } from "../shared/types";
import { db } from "../db/client";
import { orderTable } from "../db/schema";
import { ApiError } from "../shared/api-error";

export async function verifyPayment(input: VerifyPaymentInput) {
  const [order] = await db
    .select()
    .from(orderTable)
    .where(eq(orderTable.id, input.orderId));

  if (!order || !order.razorpayOrderId) {
    throw new ApiError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  if (order.razorpayOrderId !== input.razorpay_order_id) {
    throw new ApiError(400, "INVALID_PAYMENT", "Invalid gateway order.");
  }

  const payload = `${order.razorpayOrderId}|${input.razorpay_payment_id}`;

  const valid = verifyHmac(
    payload,
    input.razorpay_signature,
    requireEnv("RAZORPAY_KEY_SECRET"),
  );

  if (!valid) {
    throw new ApiError(
      400,
      "INVALID_SIGNATURE",
      "Payment verification failed.",
    );
  }

  const payment = await fetchRazorpayPayment(input.razorpay_payment_id);

  if (payment.order_id !== order.razorpayOrderId) {
    throw new ApiError(
      400,
      "PAYMENT_MISMATCH",
      "Payment belongs to another order.",
    );
  }

  await reconcilePayment(payment);

  return getOrderStatus(order.id);
}

export async function handleRazorpayWebhook(
  rawBody: Uint8Array,
  signature: string,
) {
  const valid = verifyHmac(
    rawBody,
    signature,
    requireEnv("RAZORPAY_WEBHOOK_SECRET"),
  );

  if (!valid) {
    throw new ApiError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Invalid webhook signature.",
    );
  }

  const event = JSON.parse(new TextDecoder().decode(rawBody));

  let paymentId: string | undefined;

  switch (event.event) {
    case "payment.captured":
    case "payment.authorized":
    case "payment.failed":
      paymentId = event.payload?.payment?.entity?.id;
      break;

    case "refund.processed":
      paymentId = event.payload?.refund?.entity?.payment_id;
      break;

    default:
      return { received: true };
  }

  if (!paymentId) {
    throw new ApiError(
      400,
      "INVALID_WEBHOOK_PAYLOAD",
      "Payment ID is missing.",
    );
  }

  // Fetch authoritative current state instead of relying
  // solely on a potentially delayed webhook notification.
  const payment = await fetchRazorpayPayment(paymentId);

  const [order] = await db
    .select({ id: orderTable.id })
    .from(orderTable)
    .where(eq(orderTable.razorpayOrderId, payment.order_id));

  // Ignore transactions unrelated to COMDEX orders.
  if (!order) {
    return { received: true };
  }

  const result = await reconcilePayment(payment);

  if (event.event === "refund.processed") {
    const { syncRefunds } = await import("./refunds");
    const { paymentTable } = await import("../db/schema");
    const [stored] = await db
      .select({ id: paymentTable.id })
      .from(paymentTable)
      .where(eq(paymentTable.razorpayPaymentId, payment.id));
    if (stored) await syncRefunds(stored.id, payment.id);
  }

  if (result.requiresRefund) {
    console.error("Captured payment requires refund:", result.orderId);
  }

  return { received: true };
}
