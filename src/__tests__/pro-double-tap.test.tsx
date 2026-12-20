/**
 * One Pro payment per tap (GPT review on Tec-Elite #61, round 1). Two quick taps used
 * to create two payment records (the BFF gives each its own idempotency key) and start
 * two Pi flows. The handler now refuses a second call synchronously, the button is
 * disabled while its own request runs, and a failed start frees it for a retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { createElement } from 'react';

const pay = vi.hoisted(() => ({
  isHubNavigation:      vi.fn(() => false),
  redirectToHubPayment: vi.fn(),
  createPaymentRecord:  vi.fn(async () => 'pay-1' as string | null),
  createU2APayment:     vi.fn(async () => ({ status: 'completed', success: true, txid: 'tx-1' }) as unknown),
}));
vi.mock('@/lib/pi-payment', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...pay }));

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  vi.clearAllMocks();
  pay.isHubNavigation.mockReturnValue(false);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: { subscription: { plan: 'FREE' } } }), { status: 200 })));
  (window as { Pi?: unknown }).Pi = {};
  (window as { __TEC_PI_READY?: boolean }).__TEC_PI_READY = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { Pi?: unknown }).Pi;
  delete (window as { __TEC_PI_READY?: boolean }).__TEC_PI_READY;
});

async function mount() {
  const { ExplorerPro: Pro } = await import('@/app/app/components/ExplorerPro');
  render(createElement(Pro));
  await flush();
  return screen.getByRole('button', { name: /^Upgrade —/ }) as HTMLButtonElement;
}

describe('ExplorerPro: one payment per tap', () => {
  it('two immediate taps start ONE payment, and the button is disabled meanwhile', async () => {
    let finish: (v: unknown) => void = () => {};
    pay.createU2APayment.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    const btn = await mount();
    fireEvent.click(btn);
    fireEvent.click(btn);
    await flush();
    expect(pay.createPaymentRecord).toHaveBeenCalledTimes(1);
    expect(pay.createU2APayment).toHaveBeenCalledTimes(1);
    expect(btn.disabled).toBe(true);
    await act(async () => { finish({ status: 'completed', success: true, txid: 'tx-1' }); });
    await flush();
    // A completed Pi payment (PaymentResult status 'completed') shows the success card.
    expect(screen.getByText(/Pro active/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Upgrade —/ })).toBeNull();
  });

  it('two taps inside one render (before the button can disable) still start ONE payment', async () => {
    pay.createU2APayment.mockImplementationOnce(() => new Promise(() => {}));
    const btn = await mount();
    await act(async () => { btn.click(); btn.click(); });
    await flush();
    expect(pay.createPaymentRecord).toHaveBeenCalledTimes(1);
    expect(pay.createU2APayment).toHaveBeenCalledTimes(1);
  });

  it('a failed start frees the button for a retry', async () => {
    pay.createPaymentRecord.mockResolvedValueOnce(null);
    const btn = await mount();
    fireEvent.click(btn);
    await flush();
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await flush();
    expect(pay.createPaymentRecord).toHaveBeenCalledTimes(2);
  });
});
