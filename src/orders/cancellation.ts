import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import {
  orderTable,
  orderItemTable,
  orderCancellationTable,
  paymentTable,
} from "../db/schema";
import { ApiError } from "../shared/api-error";
import { CURRENCY, RazorpayPayment } from "../shared/types";
import { razorpayRequest } from "../payments/razorpay";
import { reconcilePayment } from "../payments/service";
import { requireCancellationToken } from "./capability";
import { releaseOrderItems } from "./reservations";
import { getOrderStatus } from "./handlers";

function unresolved(): never {
  throw new ApiError(
    409,
    "CANCELLATION_UNRESOLVED",
    "Payment state does not permit cancellation. Check the order status or retry later.",
  );
}
export async function cancelCustomerOrder(id: string, token: string) {
  const [capability] = await db
    .select()
    .from(orderCancellationTable)
    .where(eq(orderCancellationTable.orderId, id));
  requireCancellationToken(capability?.tokenHash, token);
  const [order] = await db
    .select()
    .from(orderTable)
    .where(eq(orderTable.id, id));
  if (!order) unresolved();
  if (order.status === "cancelled") return getOrderStatus(id);
  if (order.status !== "pending" || !order.razorpayOrderId) unresolved();
  const path = `/orders/${encodeURIComponent(order.razorpayOrderId)}`;
  type GatewayOrder = {
    id: string;
    status: string;
    amount: number;
    amount_paid: number;
    amount_due: number;
    currency: string;
    attempts: number;
  };
  let first: GatewayOrder,
    last: GatewayOrder,
    collection: { entity: string; count: number; items: RazorpayPayment[] };
  try {
    first = await razorpayRequest<GatewayOrder>(path);
    collection = await razorpayRequest<typeof collection>(path + "/payments");
    last = await razorpayRequest<GatewayOrder>(path);
  } catch {
    throw new ApiError(
      502,
      "PAYMENT_GATEWAY_ERROR",
      "Unable to verify payment state. Cancellation was not performed.",
    );
  }
  for (const snapshot of [first, last]) {
    if (
      !snapshot ||
      snapshot.id !== order.razorpayOrderId ||
      snapshot.amount !== order.totalAmount ||
      snapshot.currency !== CURRENCY ||
      !Number.isSafeInteger(snapshot.attempts) ||
      snapshot.attempts < 0
    )
      unresolved();
  }
  if (
    !collection ||
    collection.entity !== "collection" ||
    !Array.isArray(collection.items) ||
    collection.count !== collection.items.length
  )
    unresolved();
  const seen = new Set<string>();
  for (const payment of collection.items) {
    if (
      !payment ||
      typeof payment.id !== "string" ||
      seen.has(payment.id) ||
      payment.order_id !== order.razorpayOrderId ||
      payment.amount !== order.totalAmount ||
      payment.currency !== CURRENCY
    )
      unresolved();
    seen.add(payment.id);
    await reconcilePayment(payment);
  }
  if (
    collection.count !== last.attempts ||
    first.attempts !== last.attempts ||
    first.status !== last.status ||
    first.amount_paid !== last.amount_paid ||
    first.amount_due !== last.amount_due
  )
    unresolved();
  if (
    !["created", "attempted"].includes(last.status) ||
    last.amount_paid !== 0 ||
    last.amount_due !== order.totalAmount ||
    collection.items.some((payment) => payment.status !== "failed")
  )
    unresolved();
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(orderTable)
      .where(eq(orderTable.id, id))
      .for("update");
    if (current.status === "cancelled") return;
    if (
      current.status !== "pending" ||
      current.razorpayOrderId !== order.razorpayOrderId
    )
      unresolved();
    const payments = await tx
      .select()
      .from(paymentTable)
      .where(eq(paymentTable.orderId, id));
    if (
      payments.some(
        (payment) =>
          payment.status !== "failed" ||
          !payment.razorpayPaymentId ||
          !seen.has(payment.razorpayPaymentId),
      )
    )
      unresolved();
    const metadata = {
      cancelledAt: new Date(),
      cancellationReason: "Customer abandoned checkout",
    };
    await tx
      .update(orderTable)
      .set({ ...metadata, status: "cancelled" })
      .where(eq(orderTable.id, id));
    await tx
      .update(orderItemTable)
      .set(metadata)
      .where(
        and(
          eq(orderItemTable.orderId, id),
          eq(orderItemTable.status, "placed"),
        ),
      );
    await releaseOrderItems(tx, [id]);
  });
  return getOrderStatus(id);
}
