import { Filters, fail, rows } from "./common";
import { Listing, listingQuery } from "./queries";
import { sql } from "drizzle-orm";

export function csvCell(value: unknown) {
  let text =
    value === null || value === undefined
      ? ""
      : value instanceof Date
        ? value.toISOString()
        : String(value);
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text))
    text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
const columns = {
  orders: [
    "id",
    "created_at",
    "firm_name",
    "gstin",
    "status",
    "total_amount",
    "discount_amount",
    "captured_paise",
    "refunded_paise",
  ],
  businesses: ["id", "created_at", "firm_name", "gstin", "email", "whatsapp", "contact_person", "products_dealt_in"],
  bookings: [
    "id",
    "month",
    "day",
    "time",
    "firm_name",
    "product_code",
    "order_id",
    "status",
    "include_fifth_reel",
  ],
  payments: [
    "id",
    "created_at",
    "order_id",
    "razorpay_payment_id",
    "status",
    "amount",
    "amount_refunded",
    "requires_review",
  ],
};
export async function report(kind: Exclude<Listing, "audit-logs">, q: Filters) {
  const query = listingQuery(kind, q);
  const records = await rows(
    sql`${query.base} ORDER BY ${query.sort} LIMIT 10001`,
  );
  if (records.length > 10000)
    fail(422, "EXPORT_TOO_LARGE", "Narrow filters to at most 10,000 rows.");
  const keys = columns[kind];
  const headers = keys.map((k) =>
    ["total_amount", "discount_amount", "amount", "amount_refunded"].includes(k)
      ? k + "_paise"
      : k,
  );
  const csv = [
    headers.map(csvCell).join(","),
    ...records.map((record) =>
      keys.map((key) => csvCell(record[key])).join(","),
    ),
  ].join("\r\n");
  return new Response("\uFEFF" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
