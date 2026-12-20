import { audit, fail, required } from "../admin/common";
import { cancellationHash, requireCancellationToken } from "./capability";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { normalizeGstin } from "../business/gstin";
import { releaseOrderItems, expirePendingOrders } from "./reservations";
import { createRazorpayOrder } from "../payments/razorpay";
import { paymentCheckoutResponse } from "../payments/service";
import { checkoutQuote } from "../checkout/handlers";
import { slotKey } from "../booking/slots";
import {
  RESERVATION_MINUTES,
  CURRENCY,
  CreateOrderInput,
} from "../shared/types";
import { db } from "../db/client";
import {
  businessTable,
  orderTable,
  orderItemTable,
  slotBookingTable,
  paymentTable,
  orderCancellationTable,
} from "../db/schema";
import { ApiError } from "../shared/api-error";

export async function createOrder(input: CreateOrderInput) {
  const gstin = normalizeGstin(input.gstin);

  await expirePendingOrders();

  const result = await db.transaction(async (tx) => {
    await tx
      .insert(businessTable)
      .values({
        id: crypto.randomUUID(),
        gstin,
        firmName: input.firmName,
        contactPerson: input.contactPerson?.trim(),
        productsDealtIn: input.productsDealtIn?.trim(),
        whatsapp: input.whatsapp,
        email: input.email,
      })
      .onConflictDoNothing({
        target: businessTable.gstin,
      });

    // Serialize simultaneous checkouts for the same business.
    const [business] = await tx
      .select()
      .from(businessTable)
      .where(eq(businessTable.gstin, gstin))
      .for("update");

    if (!business) {
      throw new Error("Business creation failed");
    }

    // Repeated submission of the same checkout.
    const [existingOrder] = await tx
      .select()
      .from(orderTable)
      .where(eq(orderTable.id, input.checkoutId));

    if (existingOrder) {
      const [capability] = await tx
        .select()
        .from(orderCancellationTable)
        .where(eq(orderCancellationTable.orderId, existingOrder.id));
      if (capability)
        requireCancellationToken(capability.tokenHash, input.cancellationToken);
      if (
        existingOrder.businessId !== business.id ||
        existingOrder.totalAmount !== input.expectedTotalAmount
      ) {
        throw new ApiError(
          409,
          "CHECKOUT_ID_CONFLICT",
          "Use a new checkout ID.",
        );
      }

      if (
        existingOrder.status !== "pending" ||
        !existingOrder.razorpayOrderId
      ) {
        throw new ApiError(
          409,
          "CHECKOUT_ALREADY_STARTED",
          "Check the existing order status.",
        );
      }

      return {
        order: existingOrder,
        created: false,
      };
    }

    // Prevent parallel pending orders for the same business,
    // which could otherwise reuse a one-time discount.
    const [pendingOrder] = await tx
      .select({ id: orderTable.id })
      .from(orderTable)
      .where(
        and(
          eq(orderTable.businessId, business.id),
          eq(orderTable.status, "pending"),
        ),
      )
      .limit(1);

    if (pendingOrder) {
      throw new ApiError(
        409,
        "PENDING_ORDER_EXISTS",
        "Complete the existing checkout or wait for it to expire.",
      );
    }

    const quote = await checkoutQuote({ ...input, gstin }, tx);

    if (quote.totalAmount !== input.expectedTotalAmount) {
      throw new ApiError(
        409,
        "PRICE_CHANGED",
        "Please review the updated quotation.",
      );
    }

    if (quote.totalAmount <= 0) {
      throw new ApiError(
        400,
        "INVALID_AMOUNT",
        "This order has no payable amount.",
      );
    }

    const [order] = await tx
      .insert(orderTable)
      .values({
        id: input.checkoutId,
        businessId: business.id,
        subtotalAmount: quote.subtotalAmount,
        discountAmount: quote.discountAmount,
        totalAmount: quote.totalAmount,
        status: "pending",
        expiresAt: new Date(Date.now() + RESERVATION_MINUTES * 60000),
      })
      .onConflictDoNothing({
        target: orderTable.id,
      })
      .returning();

    if (!order) {
      throw new ApiError(409, "CHECKOUT_ID_CONFLICT", "Use a new checkout ID.");
    }

    const items = quote.items.map((item) => ({
      ...item,
      id: crypto.randomUUID(),
    }));

    if (input.cancellationToken)
      await tx
        .insert(orderCancellationTable)
        .values({
          orderId: order.id,
          tokenHash: cancellationHash(input.cancellationToken),
        });

    await tx.insert(orderItemTable).values(
      items.map((item) => ({
        id: item.id,
        orderId: order.id,
        productId: item.productId,
        discountId: item.discountId,
        unitPrice: item.unitPrice,
        surchargeAmount: item.surchargeAmount,
        discountAmount: item.discountAmount,
        includeFifthReel: item.includeFifthReel ?? null,
        bookingSnapshot: item.slots,
        status: "placed" as const,
      })),
    );

    const bookings = items.flatMap((item) =>
      item.slots.map((slot) => ({
        id: crypto.randomUUID(),
        orderItemId: item.id,
        ...slot,
      })),
    );

    if (bookings.length) {
      // Acquire conflicting slot keys in the same order across checkouts.
      bookings.sort((a, b) => slotKey(a).localeCompare(slotKey(b)));
      const reserved = await tx
        .insert(slotBookingTable)
        .values(bookings)
        .onConflictDoNothing({
          target: [
            slotBookingTable.month,
            slotBookingTable.day,
            slotBookingTable.time,
          ],
        })
        .returning({
          id: slotBookingTable.id,
        });

      if (reserved.length !== bookings.length) {
        // Throwing rolls back the entire transaction.
        throw new ApiError(
          409,
          "SLOT_UNAVAILABLE",
          "A selected slot was booked by another customer.",
        );
      }
    }

    return {
      order,
      created: true,
    };
  });

  if (!result.created) {
    return paymentCheckoutResponse(result.order);
  }

  // External network request happens AFTER the database transaction.
  try {
    const gatewayOrder = await createRazorpayOrder(
      result.order.id,
      result.order.totalAmount,
    );

    if (
      gatewayOrder.amount !== result.order.totalAmount ||
      gatewayOrder.currency !== CURRENCY
    ) {
      throw new Error("Gateway order amount mismatch");
    }

    const [updated] = await db
      .update(orderTable)
      .set({
        razorpayOrderId: gatewayOrder.id,
      })
      .where(
        and(
          eq(orderTable.id, result.order.id),
          eq(orderTable.status, "pending"),
          isNull(orderTable.razorpayOrderId),
          gt(orderTable.expiresAt, new Date()),
        ),
      )
      .returning();

    if (!updated) {
      throw new ApiError(409, "ORDER_EXPIRED", "The reservation has expired.");
    }

    return paymentCheckoutResponse(updated);
  } catch (error) {
    // Release only an order whose gateway ID was never saved.
    // A failed HTTP response does not always mean the operation failed.
    await db.transaction(async (tx) => {
      const cancelled = await tx
        .update(orderTable)
        .set({
          status: "cancelled",
          cancelledAt: new Date(),
          cancellationReason: "Payment gateway initialization failed",
        })
        .where(
          and(
            eq(orderTable.id, result.order.id),
            eq(orderTable.status, "pending"),
            isNull(orderTable.razorpayOrderId),
          ),
        )
        .returning({ id: orderTable.id });

      await releaseOrderItems(
        tx,
        cancelled.map((order) => order.id),
      );
    });

    throw error;
  }
}

export async function getOrderStatus(orderId: string) {
  await expirePendingOrders();

  const [order] = await db
    .select()
    .from(orderTable)
    .where(eq(orderTable.id, orderId));

  if (!order) {
    throw new ApiError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const payments = await db
    .select({
      status: paymentTable.status,
    })
    .from(paymentTable)
    .where(eq(paymentTable.orderId, order.id));

  const capturedCount = payments.filter(
    (payment) => payment.status === "captured",
  ).length;

  const paymentStatus = capturedCount
    ? "captured"
    : payments.some((p) => p.status === "refunded")
      ? "refunded"
      : payments.some((p) => p.status === "authorized")
        ? "authorized"
        : payments.some((p) => p.status === "pending")
          ? "pending"
          : payments.some((p) => p.status === "failed")
            ? "failed"
            : "pending";

  const requiresReview =
    capturedCount > 1 || (capturedCount > 0 && order.status !== "paid");

  return {
    orderId: order.id,
    status: order.status,
    paymentStatus,
    totalAmount: order.totalAmount,
    currency: CURRENCY,
    expiresAt: order.expiresAt,
    requiresReview,

    checkout:
      order.status === "pending" && order.razorpayOrderId
        ? paymentCheckoutResponse(order)
        : null,
  };
}

export async function adminCancelOrder(
  id: string,
  reason: string,
  itemId?: string,
) {
  return db.transaction(async (tx) => {
    const order = required(
      (
        await tx
          .select()
          .from(orderTable)
          .where(eq(orderTable.id, id))
          .for("update")
      )[0],
    );
    if (itemId) {
      if (order.status === "pending")
        fail(
          409,
          "CANCEL_WHOLE_PENDING_ORDER",
          "Cancel the entire pending order to preserve its payment amount.",
        );
      const item = required(
        (
          await tx
            .select()
            .from(orderItemTable)
            .where(
              and(
                eq(orderItemTable.id, itemId),
                eq(orderItemTable.orderId, id),
              ),
            )
            .for("update")
        )[0],
      );
      if (item.status === "cancelled")
        return { cancelled: true, changed: false };
      await tx
        .update(orderItemTable)
        .set({
          status: "cancelled",
          cancelledAt: new Date(),
          cancellationReason: reason,
        })
        .where(eq(orderItemTable.id, itemId));
      await tx
        .delete(slotBookingTable)
        .where(eq(slotBookingTable.orderItemId, itemId));
      const remaining = await tx
        .select({ id: orderItemTable.id })
        .from(orderItemTable)
        .where(
          and(
            eq(orderItemTable.orderId, id),
            eq(orderItemTable.status, "placed"),
          ),
        )
        .limit(1);
      if (!remaining.length)
        await tx
          .update(orderTable)
          .set({
            status: "cancelled",
            cancelledAt: new Date(),
            cancellationReason: reason,
          })
          .where(eq(orderTable.id, id));
    } else {
      if (order.status === "cancelled")
        return { cancelled: true, changed: false };
      await tx
        .update(orderTable)
        .set({
          status: "cancelled",
          cancelledAt: new Date(),
          cancellationReason: reason,
        })
        .where(eq(orderTable.id, id));
      await tx
        .update(orderItemTable)
        .set({ cancelledAt: new Date(), cancellationReason: reason })
        .where(
          and(
            eq(orderItemTable.orderId, id),
            eq(orderItemTable.status, "placed"),
          ),
        );
      await releaseOrderItems(tx, [id]);
    }
    await audit(
      tx,
      itemId ? "order.item.cancel" : "order.cancel",
      itemId ? "order_item" : "order",
      itemId ?? id,
      undefined,
      reason,
    );
    const captured = await tx
      .select({ id: paymentTable.id })
      .from(paymentTable)
      .where(
        and(eq(paymentTable.orderId, id), eq(paymentTable.status, "captured")),
      )
      .limit(1);
    return {
      cancelled: true,
      changed: true,
      requiresRefund: captured.length > 0,
    };
  });
}
