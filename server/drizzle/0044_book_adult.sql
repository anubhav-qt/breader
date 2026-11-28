CREATE TABLE "book_adult" (
	"key" text PRIMARY KEY NOT NULL,
	"adult" boolean NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "library_items" ADD COLUMN "edit_adult" boolean;