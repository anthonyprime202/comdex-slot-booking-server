import { sql } from "drizzle-orm";
import { db } from "../src/db/client";
import { seedProductsAndOffers } from "../seed";

const url = new URL(Bun.env.DATABASE_URI!);
const target = url.host + url.pathname;

if (Bun.argv[2] !== "--confirm" || Bun.argv[3] !== target) {
  console.error("This permanently deletes all COMDEX data, including payments and admin history.");
  console.error("To reset and reseed this database, run");
  console.error("bun run db:reset --confirm " + target);
  process.exit(1);
}

await db.transaction(async (tx) => {
  // Never cascade into unrelated tables or touch migration history.
  await tx.execute(sql`TRUNCATE TABLE
    public.refund, public.payment, public.slot_booking,
    public.order_cancellation_capability, public.order_item, public."order",
    public.business, public.discount_rule, public.discount_requirement,
    public.discount, public.product, public.admin_session,
    public.admin_login_limit, public.admin_audit
    RESTART IDENTITY`);
  await seedProductsAndOffers(tx);
});
console.log("Reset and reseeded " + target);
