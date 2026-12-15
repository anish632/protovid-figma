/** Decode values written by the plugin's ASCII-safe UTF-8 header encoding. */
export function decodeShareHeaderValue(value: string | null): string | null {
  if (value === null || !value.startsWith('utf8:')) return value;
  try {
    // Postgres text cannot hold NUL, so a decoded %00 would fail the whole share.
    return decodeURIComponent(value.slice('utf8:'.length)).replace(/\u0000/g, '');
  } catch {
    return null;
  }
}
