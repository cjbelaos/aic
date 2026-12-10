/**
 * The test site: PostgreSQL that has not been declared production.
 * Fails safe, so staging needs no setting. AT CUTOVER set APP_ENV=production on the
 * production project, or it will show the test banner and send no email.
 */
export function isStagingSite(): boolean {
  return process.env.DATA_BACKEND === "postgres" && process.env.APP_ENV !== "production";
}
