type ExportEnvironment = {
  NODE_ENV?: string;
  AUTH_ENABLED?: string | boolean;
  DATABASE_URL?: string;
  REDIS_URL?: string;
};

export function shouldUseLocalExport(environment: ExportEnvironment): boolean {
  return environment.NODE_ENV === "development" &&
    (environment.AUTH_ENABLED === false || environment.AUTH_ENABLED === "false") &&
    (!environment.DATABASE_URL || !environment.REDIS_URL);
}
