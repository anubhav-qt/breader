CREATE TABLE "library_sources_off" (
	"library_id" text NOT NULL,
	"pkg" text NOT NULL,
	"off_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_sources_off_library_id_pkg_pk" PRIMARY KEY("library_id","pkg")
);
--> statement-breakpoint
ALTER TABLE "library_sources_off" ADD CONSTRAINT "library_sources_off_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;