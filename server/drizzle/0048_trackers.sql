CREATE TABLE "tracker_links" (
	"library_id" text NOT NULL,
	"tracker" text NOT NULL,
	"user_name" text NOT NULL,
	"access_sealed" text NOT NULL,
	"refresh_sealed" text,
	"expires_at" timestamp with time zone,
	"asked_at" timestamp with time zone,
	"broken_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "tracker_links_library_id_tracker_pk" PRIMARY KEY("library_id","tracker")
);
--> statement-breakpoint
CREATE TABLE "tracker_series" (
	"library_id" text NOT NULL,
	"book_id" text NOT NULL,
	"anilist_id" integer,
	"mal_id" integer,
	"sure" boolean NOT NULL,
	"listed" text DEFAULT '' NOT NULL,
	"found_at" timestamp with time zone,
	"sent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "tracker_series_library_id_book_id_pk" PRIMARY KEY("library_id","book_id")
);
--> statement-breakpoint
ALTER TABLE "tracker_links" ADD CONSTRAINT "tracker_links_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_series" ADD CONSTRAINT "tracker_series_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Fed to the laptop's copy like the other tables (0001_change_feed.sql), so backups keep them.
CREATE TRIGGER tracker_links_version BEFORE INSERT OR UPDATE ON tracker_links FOR EACH ROW EXECUTE FUNCTION breader_stamp_version();
--> statement-breakpoint
CREATE TRIGGER tracker_links_feed AFTER INSERT OR UPDATE OR DELETE ON tracker_links FOR EACH ROW EXECUTE FUNCTION breader_log_change('library_id', 'tracker');
--> statement-breakpoint
CREATE TRIGGER tracker_series_version BEFORE INSERT OR UPDATE ON tracker_series FOR EACH ROW EXECUTE FUNCTION breader_stamp_version();
--> statement-breakpoint
CREATE TRIGGER tracker_series_feed AFTER INSERT OR UPDATE OR DELETE ON tracker_series FOR EACH ROW EXECUTE FUNCTION breader_log_change('library_id', 'book_id');
--> statement-breakpoint
ALTER TABLE tracker_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tracker_series ENABLE ROW LEVEL SECURITY;
