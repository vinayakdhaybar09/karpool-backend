CREATE TABLE "entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_id" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"weeks" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"discount_cents" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"pool_type" text NOT NULL,
	"status" text DEFAULT 'upcoming' NOT NULL,
	"from_place" jsonb NOT NULL,
	"to_place" jsonb NOT NULL,
	"from_point" geography(Point, 4326) NOT NULL,
	"to_point" geography(Point, 4326) NOT NULL,
	"via_points" jsonb NOT NULL,
	"line" geography(LineString, 4326) NOT NULL,
	"open_line" geography(LineString, 4326) NOT NULL,
	"distance_m" integer NOT NULL,
	"duration_s" integer NOT NULL,
	"via" text NOT NULL,
	"roads" jsonb NOT NULL,
	"depart_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"seats" integer NOT NULL,
	"seats_left" integer NOT NULL,
	"price_cents" integer,
	"commute_date" date,
	"commute_leg" text,
	"edited" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rides_one_per_commute_leg" UNIQUE("user_id","commute_date","commute_leg")
);
--> statement-breakpoint
CREATE TABLE "route_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"stops" jsonb NOT NULL,
	"line" geography(LineString, 4326) NOT NULL,
	"distance_m" integer NOT NULL,
	"duration_s" integer NOT NULL,
	"via" text NOT NULL,
	"roads" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rides" ADD CONSTRAINT "rides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_options" ADD CONSTRAINT "route_options_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entitlements_user_ends" ON "entitlements" USING btree ("user_id","ends_at");--> statement-breakpoint
CREATE INDEX "rides_user_status" ON "rides" USING btree ("user_id","status","depart_at");--> statement-breakpoint
CREATE INDEX "rides_search" ON "rides" USING btree ("status","kind","pool_type","depart_at");--> statement-breakpoint
CREATE INDEX "rides_open_line" ON "rides" USING gist ("open_line");--> statement-breakpoint
CREATE INDEX "rides_from_point" ON "rides" USING gist ("from_point");--> statement-breakpoint
CREATE INDEX "rides_to_point" ON "rides" USING gist ("to_point");--> statement-breakpoint
CREATE INDEX "route_options_user_id" ON "route_options" USING btree ("user_id");--> statement-breakpoint
INSERT INTO "plans" ("id", "name", "weeks", "price_cents", "discount_cents") VALUES
  ('prime-4', 'Prime', 4, 1200, 200),
  ('prime-12', 'Prime', 12, 3600, 900),
  ('prime-24', 'Prime', 24, 7200, 2200);
