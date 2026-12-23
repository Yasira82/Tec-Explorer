import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * APP_SOURCE is defined once, in src/lib/app-source.ts (KB C-12 rule 10, TEC-AUDIT-0062).
 * A second copy that drifts sends a payment under another app's Pi key: approve fails with
 * Pi 404 payment_not_found. 17 apps carried a copy in pi-payment.ts.
 *
 * Read with the TypeScript parser, so an example inside a string is not a definition.
 */
const SRC = join(process.cwd(), 'src');

/** Every name a declaration introduces, destructuring included. */
const names = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((e) => (ts.isBindingElement(e) ? names(e.name) : []));

const definesAppSource = (text: string): boolean => {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && names(node.name).includes('APP_SOURCE')) found = true;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('f.tsx', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return found;
};

const definitions = (): string[] =>
  readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'))
    .map((f) => join(SRC, f))
    .filter((f) => { const text = readFileSync(f, 'utf8'); return text.includes('APP_SOURCE') && definesAppSource(text); })
    .map((f) => relative(process.cwd(), f).replace(/\\/g, '/'));

describe('APP_SOURCE', () => {
  it('is defined in src/lib/app-source.ts and nowhere else', () => {
    expect(definitions()).toEqual(['src/lib/app-source.ts']);
  });

  it('the reader sees a definition, and not an import or an example in a string', () => {
    expect(definesAppSource("const APP_SOURCE = 'x';")).toBe(true);
    expect(definesAppSource("export const APP_SOURCE: string = 'x';")).toBe(true);
    expect(definesAppSource('const { APP_SOURCE } = config;')).toBe(true);
    expect(definesAppSource('const { a: { slug: APP_SOURCE } } = config;')).toBe(true);
    expect(definesAppSource('const [APP_SOURCE] = values;')).toBe(true);
    expect(definesAppSource('const { APP_SOURCE: slug } = config;')).toBe(false);
    expect(definesAppSource("import { APP_SOURCE } from './app-source';")).toBe(false);
    expect(definesAppSource("const code = `\nexport const APP_SOURCE = 'yourslug';\n`;")).toBe(false);
  });
});
