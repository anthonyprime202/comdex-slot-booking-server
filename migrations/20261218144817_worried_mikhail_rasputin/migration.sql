CREATE TYPE "discount_type" AS ENUM('fixed', 'percentage', 'free_item');--> statement-breakpoint
CREATE TYPE "order_item_status" AS ENUM('placed', 'cancelled');--> statement-breakpoint
CREATE TYPE "order_status" AS ENUM('pending', 'paid', 'cancelled');--> statement-breakpoint
CREATE TYPE "payment_status" AS ENUM('pending', 'authorized', 'captured', 'failed', 'refunded');--> statement-breakpoint
CREATE TYPE "slot_time" AS ENUM('morning', 'afternoon', 'evening');--> statement-breakpoint
CREATE TYPE "weekday" AS ENUM('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday');--> statement-breakpoint
CREATE TABLE "business" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"gstin" text NOT NULL UNIQUE,
	"firm_name" text NOT NULL,
	"whatsapp" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discount_requirement" (
	"product_id" uuid,
	"discount_id" uuid,
	CONSTRAINT "discount_requirement_pkey" PRIMARY KEY("discount_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "discount_rule" (
	"id" serial PRIMARY KEY,
	"product_id" uuid NOT NULL,
	"discount_id" uuid NOT NULL,
	"max_quantity" integer,
	"type" "discount_type" NOT NULL,
	"value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discount" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" text NOT NULL UNIQUE,
	"once" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp with time zone,
	"is_active" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"product_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"discount_id" uuid,
	"unit_price" integer NOT NULL,
	"surcharge_amount" integer DEFAULT 0 NOT NULL,
	"discount_amount" integer DEFAULT 0 NOT NULL,
	"status" "order_item_status" DEFAULT 'placed'::"order_item_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '10 minutes' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text,
	"subtotal_amount" integer NOT NULL,
	"discount_amount" integer NOT NULL,
	"total_amount" integer NOT NULL,
	"status" "order_status" DEFAULT 'pending'::"order_status" NOT NULL,
	"razorpay_order_id" text UNIQUE
);
--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_id" uuid NOT NULL,
	"razorpay_payment_id" text UNIQUE,
	"amount" integer NOT NULL,
	"status" "payment_status" DEFAULT 'pending'::"payment_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" text NOT NULL UNIQUE,
	"price" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slot_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"order_item_id" uuid NOT NULL,
	"month" date NOT NULL,
	"day" "weekday" NOT NULL,
	"time" "slot_time" NOT NULL,
	CONSTRAINT "slot_booking_day_time_month_unique" UNIQUE("day","time","month")
);
--> statement-breakpoint
ALTER TABLE "discount_requirement" ADD CONSTRAINT "discount_requirement_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "discount_requirement" ADD CONSTRAINT "discount_requirement_discount_id_discount_id_fkey" FOREIGN KEY ("discount_id") REFERENCES "discount"("id");--> statement-breakpoint
ALTER TABLE "discount_rule" ADD CONSTRAINT "discount_rule_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "discount_rule" ADD CONSTRAINT "discount_rule_discount_id_discount_id_fkey" FOREIGN KEY ("discount_id") REFERENCES "discount"("id");--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_product_id_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "product"("id");--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_order_id_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id");--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_discount_id_discount_id_fkey" FOREIGN KEY ("discount_id") REFERENCES "discount"("id");--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_business_id_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "business"("id");--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_order_id_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id");--> statement-breakpoint
ALTER TABLE "slot_booking" ADD CONSTRAINT "slot_booking_order_item_id_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_item"("id");