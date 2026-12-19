import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { businessTable } from "../db/schema";

export async function firmNameLookup(gstin: string) {
  const [record] = await db
        .select({
          firmName: businessTable.firmName,
        })
        .from(businessTable)
        .where(eq(businessTable.gstin, gstin))
        .limit(1);
  return {
    firmName: record?.firmName ?? null,
  }
}
