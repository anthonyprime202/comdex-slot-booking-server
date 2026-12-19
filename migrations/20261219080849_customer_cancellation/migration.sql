CREATE TABLE "order_cancellation_capability" (
	"order_id" uuid PRIMARY KEY,
	"token_hash" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_cancellation_capability" ADD CONSTRAINT "order_cancellation_capability_order_id_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id");