CREATE TABLE "book_langs" (
	"key" text PRIMARY KEY NOT NULL,
	"lang" text NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "library_items" ADD COLUMN "lang" text;