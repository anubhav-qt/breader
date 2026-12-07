ALTER TABLE "sync_meta" ADD COLUMN "version" bigint DEFAULT 0 NOT NULL;
--> statement-breakpoint

-- sync_meta is fed now so every read copy holds the primary's timeline for GET /v1/sync/pull.
CREATE TRIGGER sync_meta_version BEFORE INSERT OR UPDATE ON sync_meta FOR EACH ROW EXECUTE FUNCTION breader_stamp_version();
--> statement-breakpoint
CREATE TRIGGER sync_meta_feed AFTER INSERT OR UPDATE OR DELETE ON sync_meta FOR EACH ROW EXECUTE FUNCTION breader_log_change('id');
