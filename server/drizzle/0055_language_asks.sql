CREATE TABLE "language_asks" (
	"library_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "language_asks_library_id_key_pk" PRIMARY KEY("library_id","key")
);
--> statement-breakpoint
ALTER TABLE "language_asks" ADD CONSTRAINT "language_asks_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "language_asks_key_idx" ON "language_asks" USING btree ("key");