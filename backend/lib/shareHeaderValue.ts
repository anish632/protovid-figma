/** Decode values written by the plugin's ASCII-safe UTF-8 header encoding. */
export function decodeShareHeaderValue(value: string | null): string | null {
  if (value === null || !value.startsWith('utf8:')) return value;
  try {
    return decodeURIComponent(value.slice('utf8:'.length));
  } catch {
    return null;
  }
}
