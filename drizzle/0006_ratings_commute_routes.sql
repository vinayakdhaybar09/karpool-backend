CREATE TABLE "commute_routes" (
	"user_id" uuid NOT NULL,
	"leg" text NOT NULL,
	"key" text NOT NULL,
	"line" geography(LineString, 4326) NOT NULL,
	"distance_m" integer NOT NULL,
	"duration_s" integer NOT NULL,
	"via" text NOT NULL,
	"roads" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commute_routes_user_id_leg_pk" PRIMARY KEY("user_id","leg")
);
--> statement-breakpoint
CREATE TABLE "ratings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"rater_id" uuid NOT NULL,
	"ratee_id" uuid NOT NULL,
	"stars" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ratings_one_per_person_per_request" UNIQUE("request_id","rater_id"),
	CONSTRAINT "ratings_stars_range" CHECK ("ratings"."stars" is null or "ratings"."stars" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "commute_routes" ADD CONSTRAINT "commute_routes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_request_id_ride_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."ride_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_rater_id_users_id_fk" FOREIGN KEY ("rater_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_ratee_id_users_id_fk" FOREIGN KEY ("ratee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ratings_ratee" ON "ratings" USING btree ("ratee_id");