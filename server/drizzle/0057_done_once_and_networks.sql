CREATE TABLE "done_once" (
	"mark" text PRIMARY KEY NOT NULL,
	"answer" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "page_panel_offers" ADD COLUMN "network" text;--> statement-breakpoint
CREATE INDEX "done_once_at_idx" ON "done_once" USING btree ("at");--> statement-breakpoint
-- As 0001 says of every table: closed to Supabase's Data API, should it ever be on. The server owns them, so nothing changes for it.
ALTER TABLE "admin_commands" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "admin_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book_adult" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book_langs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "copied_books" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cover_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "done_once" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extension_asks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extensions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "language_asks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "library_extensions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "library_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "library_sources_off" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "news_seen" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_votes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "panel_votes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tracker_asks" ENABLE ROW LEVEL SECURITY;