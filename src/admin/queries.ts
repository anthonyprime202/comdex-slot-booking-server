import { sql, SQL } from "drizzle-orm";
import { dateBounds, Filters, paginate, required, rows, where } from "./common";
import { expirePendingOrders } from "../orders/reservations";
import { getPurchaseHistory } from "../checkout/discounts";
import { PRODUCT_CODES, Slot } from "../shared/types";
import { generateMonthlySlots, getDailySlots, slotKey } from "../booking/slots";

const DAILY_TIME_WARNING = "HISTORICAL_DAILY_TIME_UNKNOWN";

function hasConsistentDailyTime(slots: unknown) {
  if (!Array.isArray(slots)) return false;
  const first = slots[0];
  if (!first) return false;
  const expected = getDailySlots(first.month, first.time);
  const keys = new Set(slots.map(slotKey));
  return (
    slots.length === expected.length &&
    expected.every((slot) => keys.has(slotKey(slot)))
  );
}

export type Listing =
  "orders" | "businesses" | "bookings" | "payments" | "audit-logs";
export function listingQuery(kind: Listing, q: Filters) {
  const conditions: SQL[] = [];
  let from: SQL, select: SQL, time: SQL, sort: SQL;
  const search = `%${(q.search ?? "").replace(/[\\%_]/g, "\\$&")}%`;
  if (kind === "orders") {
    from = sql`"order" o JOIN business b ON b.id = o.business_id`;
    select = sql`o.*, b.firm_name, b.gstin, (SELECT count(*)::int FROM order_item i WHERE i.order_id=o.id) AS item_count,
      (SELECT coalesce(sum(p.amount),0)::text FROM payment p WHERE p.order_id=o.id AND p.status IN ('captured','refunded')) AS captured_paise,
      (SELECT coalesce(sum(p.amount_refunded),0)::text FROM payment p WHERE p.order_id=o.id) AS refunded_paise`;
    time = sql`o.created_at`;
    sort = q.sort === "value" ? sql`o.total_amount` : time;
    if (q.search)
      conditions.push(
        sql`(o.id::text ILIKE ${search} OR o.razorpay_order_id ILIKE ${search} OR b.gstin ILIKE ${search} OR b.firm_name ILIKE ${search} OR b.email ILIKE ${search} OR b.whatsapp ILIKE ${search})`,
      );
    if (q.status) conditions.push(sql`o.status::text = ${q.status}`);
    if (q.businessId)
      conditions.push(sql`o.business_id = ${q.businessId}::uuid`);
    if (q.paymentStatus)
      conditions.push(
        sql`EXISTS (SELECT 1 FROM payment p WHERE p.order_id=o.id AND p.status::text=${q.paymentStatus})`,
      );
    if (q.productId)
      conditions.push(
        sql`EXISTS (SELECT 1 FROM order_item i WHERE i.order_id=o.id AND i.product_id=${q.productId}::uuid)`,
      );
    if (q.month)
      conditions.push(
        sql`EXISTS (SELECT 1 FROM order_item i WHERE i.order_id=o.id AND (EXISTS (SELECT 1 FROM slot_booking s WHERE s.order_item_id=i.id AND s.month=${q.month}::date) OR i.booking_snapshot @> ${JSON.stringify([{ month: q.month }])}::jsonb))`,
      );
  } else if (kind === "businesses") {
    from = sql`business b`;
    select = sql`b.*`;
    time = sql`b.created_at`;
    sort = time;
    if (q.search)
      conditions.push(
        sql`(b.gstin ILIKE ${search} OR b.firm_name ILIKE ${search} OR b.email ILIKE ${search} OR b.whatsapp ILIKE ${search})`,
      );
  } else if (kind === "payments") {
    from = sql`payment p JOIN "order" o ON o.id=p.order_id`;
    select = sql`p.*, o.status AS order_status, o.razorpay_order_id,
      (p.amount <> o.total_amount OR (p.status='captured' AND o.status<>'paid') OR
      (SELECT count(*) FROM payment p2 WHERE p2.order_id=o.id AND p2.status='captured')>1 OR p.reconciled_at IS NULL) AS requires_review`;
    time = sql`p.created_at`;
    sort = time;
    if (q.search)
      conditions.push(
        sql`(p.razorpay_payment_id ILIKE ${search} OR p.order_id::text ILIKE ${search})`,
      );
    if (q.status) conditions.push(sql`p.status::text=${q.status}`);
  } else if (kind === "audit-logs") {
    from = sql`admin_audit a`;
    select = sql`a.*`;
    time = sql`a.created_at`;
    sort = time;
    if (q.action) conditions.push(sql`a.action=${q.action}`);
    if (q.entityType) conditions.push(sql`a.entity_type=${q.entityType}`);
    if (q.entityId) conditions.push(sql`a.entity_id=${q.entityId}`);
  } else {
    from = sql`slot_booking s JOIN order_item i ON i.id=s.order_item_id JOIN "order" o ON o.id=i.order_id JOIN business b ON b.id=o.business_id JOIN product p ON p.id=i.product_id`;
    select = sql`s.*, s.month::text AS month, i.order_id, i.include_fifth_reel, p.code AS product_code, p.id AS product_id, b.id AS business_id, b.firm_name, b.whatsapp, b.email,
      o.expires_at, CASE WHEN o.status='paid' THEN 'confirmed' ELSE 'pending' END AS status`;
    time = sql`s.month::timestamp AT TIME ZONE 'Asia/Kolkata'`;
    sort = sql`s.month, s.day, s.time`;
    conditions.push(
      sql`i.status='placed' AND (o.status='paid' OR (o.status='pending' AND o.expires_at>now()))`,
    );
    if (q.month) conditions.push(sql`s.month=${q.month}::date`);
    if (q.day) conditions.push(sql`s.day::text=${q.day}`);
    if (q.time) conditions.push(sql`s.time::text=${q.time}`);
    if (q.businessId) conditions.push(sql`b.id=${q.businessId}::uuid`);
    if (q.productId) conditions.push(sql`p.id=${q.productId}::uuid`);
    if (q.status)
      conditions.push(
        q.status === "confirmed"
          ? sql`o.status='paid'`
          : sql`o.status='pending'`,
      );
  }
  conditions.push(...dateBounds(q, time));
  const suffix = where(conditions);
  const id =
    kind === "orders"
      ? sql`o.id`
      : kind === "payments"
        ? sql`p.id`
        : kind === "businesses"
          ? sql`b.id`
          : kind === "bookings"
            ? sql`s.id`
            : sql`a.id`;
  return {
    base: sql`SELECT ${select} FROM ${from} ${suffix}`,
    count: sql`SELECT count(*)::int AS total FROM ${from} ${suffix}`,
    sort: sql`${sort} ${q.direction === "asc" ? sql`ASC` : sql`DESC`}, ${id}`,
  };
}
export async function list(kind: Listing, q: Filters) {
  if (kind === "orders" || kind === "bookings") await expirePendingOrders();
  const query = listingQuery(kind, q);
  return paginate(query.base, query.count, q, query.sort);
}
export async function orderDetails(id: string) {
  await expirePendingOrders();
  const order = required(
    (await rows(sql`SELECT * FROM "order" WHERE id=${id}::uuid`))[0],
  );
  const [business, items, slots, payments] = await Promise.all([
    rows(sql`SELECT * FROM business WHERE id=${order.business_id}::uuid`),
    rows(
      sql`SELECT i.*, p.code AS product_code, i.unit_price+i.surcharge_amount-i.discount_amount AS total_amount FROM order_item i JOIN product p ON p.id=i.product_id WHERE i.order_id=${id}::uuid`,
    ),
    rows(
      sql`SELECT s.* FROM slot_booking s JOIN order_item i ON i.id=s.order_item_id WHERE i.order_id=${id}::uuid`,
    ),
    rows(
      sql`SELECT p.*, coalesce((SELECT jsonb_agg(r) FROM refund r WHERE r.payment_id=p.id),'[]'::jsonb) AS refunds FROM payment p WHERE p.order_id=${id}::uuid`,
    ),
  ]);
  const warnings: string[] = [];
  if (payments.filter((p) => p.status === "captured").length > 1)
    warnings.push("MULTIPLE_CAPTURES");
  if (
    order.status === "cancelled" &&
    payments.some((p) => p.status === "captured")
  )
    warnings.push("CAPTURE_AFTER_CANCELLATION");
  if (payments.some((p) => p.amount !== order.total_amount))
    warnings.push("AMOUNT_MISMATCH");
  if (payments.some((p) => !p.reconciled_at))
    warnings.push("RECONCILIATION_REQUIRED");
  if (
    items.some((i) => i.status === "cancelled") &&
    payments.some((p) => p.status === "captured")
  )
    warnings.push("CANCELLED_ITEMS_REVIEW_REFUND");
  if (
    items.some((item) =>
      item.product_code === PRODUCT_CODES.MONTHLY &&
      !hasConsistentDailyTime(
        item.booking_snapshot ??
          slots.filter((slot) => slot.order_item_id === item.id),
      ),
    )
  )
    warnings.push(DAILY_TIME_WARNING);
  return { order, business: business[0], items, slots, payments, warnings };
}
export async function businessDetails(id: string) {
  const business = required(
    (await rows(sql`SELECT * FROM business WHERE id=${id}::uuid`))[0],
  );
  const history = await getPurchaseHistory(business.gstin);
  const products = await rows(
    sql`SELECT id FROM product WHERE code=${PRODUCT_CODES.GROUP}`,
  );
  const [totals] = await rows(
    sql`SELECT coalesce(sum(p.amount) FILTER (WHERE p.status IN ('captured','refunded')),0)::text AS captured_paise, coalesce(sum(p.amount_refunded),0)::text AS refunded_paise FROM payment p JOIN "order" o ON o.id=p.order_id WHERE o.business_id=${id}::uuid`,
  );
  return {
    ...business,
    ...totals,
    hasMembership: history.some((i) => i.productId === products[0]?.id),
    orders: await list("orders", { businessId: id, pageSize: 10 }),
    bookings: await list("bookings", { businessId: id, pageSize: 21 }),
  };
}
export async function products(id?: string) {
  const result = await rows(
    sql`SELECT p.*, (SELECT count(*)::int FROM order_item i JOIN "order" o ON o.id=i.order_id WHERE i.product_id=p.id AND i.status='placed' AND o.status='paid') AS sales_count FROM product p ${id ? sql`WHERE p.id=${id}::uuid` : sql``} ORDER BY p.code`,
  );
  return id ? required(result[0]) : result;
}
export async function bookingDetails(id: string) {
  const q = listingQuery("bookings", {});
  return required(
    (
      await rows(sql`SELECT * FROM (${q.base}) booking WHERE id=${id}::uuid`)
    )[0],
  );
}
export function reelDates(booking: {
  month: string;
  day: string;
  product_code: string;
  include_fifth_reel: boolean | null;
}) {
  const weekdays = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ];
  const dates: string[] = [];
  const [year, month] = booking.month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let day = 1, occurrence = 0; day <= daysInMonth; day++) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (weekdays[date.getUTCDay()] !== booking.day) continue;
    occurrence++;
    if (
      booking.product_code === PRODUCT_CODES.WEEKLY &&
      occurrence === 5 &&
      booking.include_fifth_reel !== true
    )
      continue;
    dates.push(date.toISOString().slice(0, 10));
  }
  return dates;
}
export async function calendar(month: string) {
  const bookings = (await list("bookings", { month, pageSize: 100 })).items;
  const slots = generateMonthlySlots(month).map((slot) => ({
    ...slot,
    booking:
      bookings.find((b) => b.day === slot.day && b.time === slot.time) ?? null,
  }));
  const dailyBookings = new Map<string, Slot[]>();
  for (const booking of bookings) {
    if (booking.product_code !== PRODUCT_CODES.MONTHLY) continue;
    const group = dailyBookings.get(booking.order_item_id) ?? [];
    group.push({ month, day: booking.day, time: booking.time });
    dailyBookings.set(booking.order_item_id, group);
  }
  const ambiguousDailyItems = new Set<string>();
  for (const [itemId, group] of dailyBookings) {
    if (!hasConsistentDailyTime(group)) ambiguousDailyItems.add(itemId);
  }
  const reels = bookings
    .filter((booking) => !ambiguousDailyItems.has(booking.order_item_id))
    .flatMap((booking) =>
      reelDates({
        month,
        day: booking.day,
        product_code: booking.product_code,
        include_fifth_reel: booking.include_fifth_reel,
      }).map((date) => ({ date, ...booking })),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const warnings: string[] = [];
  if (
    bookings.some(
      (b) =>
        b.product_code === PRODUCT_CODES.WEEKLY &&
        b.include_fifth_reel === null,
    )
  ) warnings.push("HISTORICAL_FIFTH_REEL_UNKNOWN");
  if (ambiguousDailyItems.size) warnings.push(DAILY_TIME_WARNING);
  return { month, slots, reels, warnings };
}
