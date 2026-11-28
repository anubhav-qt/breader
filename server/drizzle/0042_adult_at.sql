-- When jobs/adult.ts last asked whether a library manga is 18+, so it asks again a month on.
ALTER TABLE "library_items" ADD COLUMN "adult_at" timestamp with time zone;