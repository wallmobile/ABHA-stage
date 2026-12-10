/**
 * What may be written to a log about an unexpected error. The message is left out on purpose: database and
 * validation errors repeat the values they were given, which here can be a patient's name or clinical text.
 * The class, the database code and where it happened are enough to find the cause.
 */
export function safeErrorSummary(e: unknown): string {
  if (!(e instanceof Error)) return typeof e;
  const code = (e as { code?: unknown }).code;
  const where = e.stack?.split('\n').find((l) => /^\s+at /.test(l))?.trim().replace(/\(?[A-Za-z]:[\\/][^)]*[\\/](src|dist)[\\/]/, '(').replace(/^at /, '');
  return `${e.name}${typeof code === 'string' && /^[A-Z0-9_-]{1,12}$/.test(code) ? ` ${code}` : ''}${where ? ` at ${where}` : ''}`;
}
