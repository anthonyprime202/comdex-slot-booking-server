import { sql } from "drizzle-orm";
import { dateBounds, Filters, rows, where } from "./common";
import { list } from "./queries";
import { expirePendingOrders } from "../orders/reservations";

export async function dashboard(q: Filters) {
  await expirePendingOrders();
  const ordersWhere = where(dateBounds(q, sql`o.created_at`));
  const paymentsWhere = where(dateBounds(q, sql`p.created_at`));
  const [
    orders,
    revenue,
    businesses,
    sales,
    occupancy,
    upcoming,
    review,
    recent,
  ] = await Promise.all([
    rows(sql`SELECT count(*)::int AS total, count(*) FILTER (WHERE o.status='paid')::int AS paid, count(*) FILTER (WHERE o.status='pending')::int AS pending, count(*) FILTER (WHERE o.status='cancelled')::int AS cancelled,
      coalesce(sum(o.total_amount),0)::text AS order_value_paise,
      coalesce(sum(o.discount_amount) FILTER (WHERE o.status='paid'),0)::text AS discounts_paise,
      coalesce(sum((SELECT sum(i.surcharge_amount) FROM order_item i WHERE i.order_id=o.id)) FILTER (WHERE o.status='paid'),0)::text AS surcharges_paise FROM "order" o ${ordersWhere}`),
    rows(sql`SELECT coalesce(sum(p.amount) FILTER (WHERE p.status IN ('captured','refunded')),0)::text AS captured_paise,
      coalesce(sum(p.amount_refunded),0)::text AS confirmed_refunds_paise,
      (coalesce(sum(p.amount) FILTER (WHERE p.status IN ('captured','refunded')),0)-coalesce(sum(p.amount_refunded),0))::text AS net_collected_paise,
      count(*) FILTER (WHERE p.status='refunded' AND p.reconciled_at IS NULL)::int AS legacy_refunds_needing_reconciliation FROM payment p ${paymentsWhere}`),
    rows(
      sql`SELECT count(*)::int AS total FROM business b ${where(dateBounds(q, sql`b.created_at`))}`,
    ),
    rows(
      sql`SELECT p.code,count(*)::int AS items,count(DISTINCT o.id)::int AS orders FROM order_item i JOIN "order" o ON o.id=i.order_id JOIN product p ON p.id=i.product_id ${where([sql`o.status='paid' AND i.status='placed'`, ...dateBounds(q, sql`o.created_at`)])} GROUP BY p.code`,
    ),
    rows(
      sql`SELECT s.month, count(*)::int AS occupied, count(*) FILTER (WHERE o.status='paid')::int AS confirmed, 21-count(*)::int AS available FROM slot_booking s JOIN order_item i ON i.id=s.order_item_id JOIN "order" o ON o.id=i.order_id ${where([sql`i.status='placed' AND (o.status='paid' OR (o.status='pending' AND o.expires_at>now()))`, ...dateBounds(q, sql`s.month::timestamp AT TIME ZONE 'Asia/Kolkata'`)])} GROUP BY s.month ORDER BY s.month LIMIT 120`,
    ),
    list("bookings", {
      pageSize: 21,
      direction: "asc",
      from:
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        })
          .format(new Date())
          .slice(0, 7) + "-01",
    }),
    rows(
      sql`SELECT p.id,p.order_id,p.razorpay_payment_id,p.status FROM payment p JOIN "order" o ON o.id=p.order_id WHERE (p.status IN ('pending','authorized') OR p.reconciled_at IS NULL OR p.amount<>o.total_amount OR (p.status='captured' AND (o.status<>'paid' OR (SELECT count(*) FROM payment p2 WHERE p2.order_id=o.id AND p2.status='captured')>1))) ORDER BY p.created_at DESC LIMIT 25`,
    ),
    list("orders", { ...q, page: 1, pageSize: 10 }),
  ]);
  return {
    orders: orders[0],
    revenue: revenue[0],
    businesses: businesses[0].total,
    productSales: sales,
    occupancy,
    upcomingBookings: upcoming.items,
    reconciliation: review,
    recentOrders: recent.items,
    dateBasis: {
      timezone: "Asia/Kolkata",
      orders: "order.created_at",
      sales: "order.created_at; paid orders and placed items",
      revenue:
        "payment.created_at cohort; current authoritative cumulative refunds, not refund activity by date",
      businesses: "business.created_at",
      occupancy: "booking month; current active reservations",
      upcoming: "current and future months, independent of date filter",
      reconciliation: "current warnings, independent of date filter",
    },
  };
}
