/**
 * How long a file store (R2) may keep us waiting, for every S3 client here. A limit on silence, not on
 * the whole: a large book over a slow line takes as long as it needs while bytes still move. The
 * client itself asks 3 times in all.
 */
export const STORE_LIMITS = { connectionTimeout: 5_000, socketTimeout: 60_000 };

/** A question with a short answer (is it there?), which a reader may be waiting on. */
export const STORE_QUICK_MS = 15_000;
