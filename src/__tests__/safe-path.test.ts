// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { safePath } from '@/lib/safe-path';

describe('safePath', () => {
  it.each(['/', '/app', '/app?q=1&x=%2Fy', '/app/a.b/c#part', '/hub?pay=1&amount=1.5', '/api/auth/sso?target=https%3A%2F%2Flife.tecosystem.app%2Fapp', '/app?name=%D8%B3%D8%A7%D8%B1%D8%A9'])(
    'keeps a path of this app as it is: %s', (path) => { expect(safePath(path, '/home')).toBe(path); });

  it.each([null, undefined, '', 'app', 'https://other.test/', '//other.test', '/\\other.test', '/\t/other.test', '/\n/other.test', '\t//other.test',
    '/.//other.test', '/x/..//other.test', 'javascript:0', ' /app', 7, ['/app']])('anything else is the fallback: %j', (raw) => {
    expect(safePath(raw, '/home')).toBe('/home');
  });

  it('gives back no character that means something in HTML', () => {
    for (const at of ['/x', '/a?b=', '/a#']) expect(safePath(`${at}<b>"c"`, '/home')).toMatch(/^\/[^<>"]+$/);
  });

  it('whatever it gives stays on this host, read again by a browser', () => {
    const parts = ['/', '\\', '.', '..', '\t', '\n', '\r', '@', ':', '?', '#', 'other.test', '%2F', '%5C', ' '];
    for (const a of parts) for (const b of parts) for (const c of parts) for (const d of parts) {
      const out = safePath(`/${a}${b}${c}${d}`, '/home');
      expect(new URL(out, 'https://life.tecosystem.app').origin).toBe('https://life.tecosystem.app');
    }
  });

  it('the sign-in landing uses it', () => {
    const landing = readFileSync('src/app/api/auth/sso-callback/route.ts', 'utf8');
    expect(landing).toMatch(/safePath\(req\.nextUrl\.searchParams\.get\('redirect'\), /);
    expect(landing).not.toMatch(/rawRedirect/);
  });

  // HTML reads an attribute in its own way, after safePath has answered. So the page's part for a browser without
  // JavaScript goes to the default page, and the return path is only ever a string in the script.
  it('the landing puts no return path in its HTML', () => {
    const landing = readFileSync('src/app/api/auth/sso-callback/route.ts', 'utf8');
    expect(landing.match(/http-equiv="refresh" content="[^"]*"/g)).toEqual([expect.stringMatching(/content="0;url=(\$\{DEFAULT_REDIRECT\}|\/hub)"$/)]);
    expect(landing.match(/\$\{[^}]*\bredirect\b[^}]*\}/g)).toEqual(['${esc(JSON.stringify(redirect))}']);
  });
});
