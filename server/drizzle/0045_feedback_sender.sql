ALTER TABLE "feedback" ADD COLUMN "sender" text;--> statement-breakpoint
CREATE INDEX "feedback_sender_idx" ON "feedback" USING btree ("sender");