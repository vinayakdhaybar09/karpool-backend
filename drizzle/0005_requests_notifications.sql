CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ride_id" uuid,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"dedupe_key" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "ride_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_ride_id" uuid NOT NULL,
	"seek_ride_id" uuid NOT NULL,
	"sent_by" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"close_reason" text,
	"cancelled_by" text,
	"seats" integer DEFAULT 1 NOT NULL,
	"price_cents" integer,
	"pickup" jsonb NOT NULL,
	"drop" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ride_id_rides_id_fk" FOREIGN KEY ("ride_id") REFERENCES "public"."rides"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ride_requests" ADD CONSTRAINT "ride_requests_offer_ride_id_rides_id_fk" FOREIGN KEY ("offer_ride_id") REFERENCES "public"."rides"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ride_requests" ADD CONSTRAINT "ride_requests_seek_ride_id_rides_id_fk" FOREIGN KEY ("seek_ride_id") REFERENCES "public"."rides"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ride_requests_one_open_per_pair" ON "ride_requests" USING btree ("offer_ride_id","seek_ride_id") WHERE "ride_requests"."status" in ('waiting', 'accepted');--> statement-breakpoint
CREATE UNIQUE INDEX "ride_requests_one_driver_per_seat_request" ON "ride_requests" USING btree ("seek_ride_id") WHERE "ride_requests"."status" = 'accepted';--> statement-breakpoint
CREATE INDEX "ride_requests_offer" ON "ride_requests" USING btree ("offer_ride_id","status");--> statement-breakpoint
CREATE INDEX "ride_requests_seek" ON "ride_requests" USING btree ("seek_ride_id","status");