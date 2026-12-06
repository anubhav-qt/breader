CREATE TABLE "tracker_asks" (
	"library_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracker_asks_library_id_key_pk" PRIMARY KEY("library_id","key")
);
--> statement-breakpoint
ALTER TABLE "tracker_series" ADD COLUMN "mangabaka_id" integer;--> statement-breakpoint
ALTER TABLE "tracker_series" ADD COLUMN "mangabaka_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracker_asks" ADD CONSTRAINT "tracker_asks_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tracker_asks_key_idx" ON "tracker_asks" USING btree ("key");