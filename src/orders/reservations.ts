import { and, eq, inArray, lte } from "drizzle-orm";
import { db, Transaction } from "../db/client";
import { orderTable, orderItemTable, slotBookingTable } from "../db/schema";

export async function releaseOrderItems(
  tx: Transaction,
  orderIds: string[]
) {
  if (!orderIds.length) return;

  const items = await tx
    .update(orderItemTable)
    .set({
      status: "cancelled",
    })
    .where(inArray(orderItemTable.orderId, orderIds))
    .returning({
      id: orderItemTable.id,
    });

  if (items.length) {
    await tx
      .delete(slotBookingTable)
      .where(
        inArray(
          slotBookingTable.orderItemId,
          items.map((item) => item.id)
        )
      );
  }
}

export async function expirePendingOrders() {
  return db.transaction(async (tx) => {
    const expired = await tx
      .update(orderTable)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
        cancellationReason: "Reservation expired",
      })
      .where(
        and(
          eq(orderTable.status, "pending"),
          lte(orderTable.expiresAt, new Date())
        )
      )
      .returning({
        id: orderTable.id,
      });

    await releaseOrderItems(
      tx,
      expired.map((order) => order.id)
    );

    return expired.length;
  });
}
