/*
 * The server's code logs as JSON lines, which would bury a run's report: only warnings are kept.
 * Imported before anything of the server's, as its log reads this once.
 */
process.env.LOG_LEVEL ??= 'warn';
