CREATE TABLE "done_once" (
	"mark" text PRIMARY KEY NOT NULL,
	"answer" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "page_panel_offers" ADD COLUMN "network" text;--> statement-breakpoint
CREATE INDEX "done_once_at_idx" ON "done_once" USING btree ("at");