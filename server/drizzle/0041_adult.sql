-- Whether a library's manga series is 18+, null until known (jobs/adult.ts).
ALTER TABLE "library_items" ADD COLUMN "adult" boolean;
