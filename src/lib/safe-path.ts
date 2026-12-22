/**
 * Where to go next inside this app, from a value that came in a URL. Returns a path of this app, or `fallback`.
 *
 * The value is read the way a browser reads it, and what comes back is what was read, not what was given: written out
 * again by the URL parser, so it holds no character that means something in HTML. Use this and nothing hand-made: a
 * pattern on the raw text sees another address than the browser does.
 */
export function safePath(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return fallback;
  const here = 'https://app.invalid';
  try {
    const url  = new URL(raw, here);
    const path = url.pathname + url.search + url.hash;
    return url.origin === here && !path.startsWith('//') ? path : fallback;
  } catch {
    return fallback;
  }
}
