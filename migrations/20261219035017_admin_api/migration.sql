CREATE TABLE "admin_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"actor" text DEFAULT 'admin' NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"changes" jsonb,
	"reason" text,
	"outcome" text DEFAULT 'success' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_login_limit" (
	"key" text PRIMARY KEY,
	"attempts" integer NOT NULL,
	"resets_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_session" (
	"token_hash" text PRIMARY KEY,
	"credential_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refund" (
	"id" text PRIMARY KEY,
	"payment_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"status" text NOT NULL,
	"gateway_created_at" timestamp with time zone NOT NULL,
	"reconciled_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "include_fifth_reel" boolean;--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "booking_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_item" ADD COLUMN "cancellation_reason" text;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "amount_refunded" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "reconciled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "product" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "admin_audit_created_idx" ON "admin_audit" ("created_at");--> statement-breakpoint
CREATE INDEX "admin_audit_entity_idx" ON "admin_audit" ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "admin_session_expiry_idx" ON "admin_session" ("expires_at");--> statement-breakpoint
CREATE INDEX "refund_payment_idx" ON "refund" ("payment_id");--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_payment_id_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id");
--> statement-breakpoint
UPDATE order_item i SET booking_snapshot = (
  SELECT jsonb_agg(jsonb_build_object('month', s.month::text, 'day', s.day::text, 'time', s.time::text))
  FROM slot_booking s WHERE s.order_item_id = i.id
) WHERE EXISTS (SELECT 1 FROM slot_booking s WHERE s.order_item_id = i.id);
