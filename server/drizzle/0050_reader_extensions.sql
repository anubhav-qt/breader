CREATE TABLE "extension_asks" (
	"library_id" text NOT NULL,
	"pkg" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extension_asks_library_id_pkg_pk" PRIMARY KEY("library_id","pkg")
);
--> statement-breakpoint
CREATE TABLE "extensions" (
	"pkg" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"lang" text NOT NULL,
	"adult" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"trial" jsonb,
	"fails" integer DEFAULT 0 NOT NULL,
	"core" boolean DEFAULT false NOT NULL,
	"installed_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"listed" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_extensions" (
	"library_id" text NOT NULL,
	"pkg" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_extensions_library_id_pkg_pk" PRIMARY KEY("library_id","pkg")
);
--> statement-breakpoint
ALTER TABLE "extension_asks" ADD CONSTRAINT "extension_asks_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extension_asks" ADD CONSTRAINT "extension_asks_pkg_extensions_pkg_fk" FOREIGN KEY ("pkg") REFERENCES "public"."extensions"("pkg") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_extensions" ADD CONSTRAINT "library_extensions_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_extensions" ADD CONSTRAINT "library_extensions_pkg_extensions_pkg_fk" FOREIGN KEY ("pkg") REFERENCES "public"."extensions"("pkg") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extension_asks_pkg_idx" ON "extension_asks" USING btree ("pkg");--> statement-breakpoint
CREATE INDEX "extensions_state_idx" ON "extensions" USING btree ("state");--> statement-breakpoint
CREATE INDEX "library_extensions_pkg_idx" ON "library_extensions" USING btree ("pkg");