import { sql, SQL } from "drizzle-orm";
import { db, Transaction } from "../db/client";
import { adminAuditTable } from "../db/schema";
import { ApiError } from "../shared/api-error";

export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}
export function required<T>(value: T | undefined): T {
  return value ?? fail(404, "NOT_FOUND", "Resource not found.");
}
export async function audit(
  tx: Transaction,
  action: string,
  entityType: string,
  entityId?: string,
  changes?: unknown,
  reason?: string,
  outcome = "success",
) {
  await tx
    .insert(adminAuditTable)
    .values({ action, entityType, entityId, changes, reason, outcome });
}
export type Filters = {
  page?: number;
  pageSize?: number;
  search?: string;
  from?: string;
  to?: string;
  status?: string;
  paymentStatus?: string;
  productId?: string;
  businessId?: string;
  month?: string;
  day?: string;
  time?: string;
  sort?: string;
  direction?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
};
export function dateBounds(q: Filters, column: SQL): SQL[] {
  const result: SQL[] = [];
  for (const value of [q.from, q.to]) {
    if (
      value &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value + "T00:00:00Z")) ||
        new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value)
    )
      fail(422, "INVALID_DATE", "Use a valid YYYY-MM-DD date.");
  }
  if (q.from && q.to && q.from > q.to)
    fail(422, "INVALID_DATE_RANGE", "from must not exceed to.");
  if (q.from)
    result.push(
      sql`${column} >= ${q.from}::date::timestamp AT TIME ZONE 'Asia/Kolkata'`,
    );
  if (q.to)
    result.push(
      sql`${column} < (${q.to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`,
    );
  return result;
}
export const where = (parts: SQL[]) =>
  parts.length ? sql`WHERE ${sql.join(parts, sql` AND `)}` : sql``;
export async function rows(query: SQL): Promise<Record<string, any>[]> {
  return (await db.execute(query)) as unknown as Record<string, any>[];
}
export async function paginate(base: SQL, count: SQL, q: Filters, sort: SQL) {
  const page = q.page ?? 1,
    pageSize = q.pageSize ?? 25;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`,
    );
    const items = await tx.execute(
      sql`${base} ORDER BY ${sort} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    );
    const totals = (await tx.execute(count)) as unknown as { total: number }[];
    const total = Number(totals[0].total);
    return {
      items: Array.from(items as unknown as Record<string, any>[]),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  });
}
