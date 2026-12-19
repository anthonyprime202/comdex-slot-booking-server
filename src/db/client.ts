import { drizzle } from "drizzle-orm/bun-sql";
import { SQL } from "bun";

const client = new SQL(Bun.env.DATABASE_URI!);
export const db = drizzle({ client });
export type QueryDatabase = Pick<typeof db, "select">;
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
