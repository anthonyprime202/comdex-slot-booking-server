ALTER TABLE "discount_rule" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "discount_type";--> statement-breakpoint
CREATE TYPE "discount_type" AS ENUM('fixed', 'percentage');--> statement-breakpoint
ALTER TABLE "discount_rule" ALTER COLUMN "type" SET DATA TYPE "discount_type" USING "type"::"discount_type";--> statement-breakpoint
ALTER TABLE "discount_rule" ADD CONSTRAINT "discount_rule_discount_id_product_id_unique" UNIQUE("discount_id","product_id");