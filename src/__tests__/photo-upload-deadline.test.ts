// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The shop-photo route PUTs the bytes to object storage under its own deadline
// (TEC-AUDIT-0033). That deadline has to end inside the function's own limit:
// one longer than `maxDuration` never fires, because the platform ends the
// function first (GPT review, Tec-Explorer #75).
const src = readFileSync(join(process.cwd(), 'src/app/api/bff/explorer/photo/route.ts'), 'utf8');
const num = (re: RegExp): number => {
  const m = re.exec(src);
  if (!m?.[1]) throw new Error(`not found: ${re}`);
  return Number(m[1].replace(/_/g, ''));
};

describe('photo upload deadline', () => {
  it('the PUT timeout ends well inside maxDuration, leaving room for the presign and the attach', () => {
    const maxDurationMs = num(/export const maxDuration = (\d+)/) * 1000;
    const uploadMs      = num(/const UPLOAD_TIMEOUT_MS = ([\d_]+)/);
    expect(uploadMs).toBeGreaterThan(0);
    expect(uploadMs).toBeLessThanOrEqual(maxDurationMs - 10_000);
  });

  it('the PUT uses that timeout', () => {
    expect(src).toMatch(/signal:\s*AbortSignal\.timeout\(UPLOAD_TIMEOUT_MS\)/);
  });
});
