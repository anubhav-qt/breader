CREATE TABLE "account_keys" (
	"user_id" text PRIMARY KEY NOT NULL,
	"keys" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_keys" ADD CONSTRAINT "account_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Fed to the laptop's copy like the other tables (0001_change_feed.sql), so backups keep them.
CREATE TRIGGER account_keys_version BEFORE INSERT OR UPDATE ON account_keys FOR EACH ROW EXECUTE FUNCTION breader_stamp_version();
--> statement-breakpoint
CREATE TRIGGER account_keys_feed AFTER INSERT OR UPDATE OR DELETE ON account_keys FOR EACH ROW EXECUTE FUNCTION breader_log_change('user_id');
--> statement-breakpoint
ALTER TABLE account_keys ENABLE ROW LEVEL SECURITY;
