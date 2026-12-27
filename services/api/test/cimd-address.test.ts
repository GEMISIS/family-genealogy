/**
 * The guard on the addresses a client metadata document is fetched from (oauth/cimd.ts). The names are
 * looked up by a stand-in, and nothing here reaches the network.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { fetchClientMetadata as Fetcher } from '../src/oauth/cimd';

const answers = vi.hoisted(() => ({ address: '' }));
vi.mock('node:dns', async (original) => ({
  ...(await original<typeof import('node:dns')>()),
  lookup: (_name: string, _options: unknown, done: (e: null, a: { address: string; family: number }[]) => void) => done(null, [{ address: answers.address, family: 6 }]),
}));

let fetchClientMetadata: typeof Fetcher;
beforeAll(async () => {
  // the setup file has loaded the app already, with the real lookup: load it again with the stand-in
  vi.resetModules();
  ({ fetchClientMetadata } = await import('../src/oauth/cimd'));
});

describe('a name that resolves to an address that only looks public', () => {
  // the old site-local and IPv4-compatible forms, which name machines on this side of the router
  it.each(['fec0::1', '::127.0.0.1', '::10.0.0.1', '::a00:1'])('%s is never connected to', async (address) => {
    answers.address = address;
    await expect(fetchClientMetadata('https://app.records-client.org/client.json')).rejects.toThrow('address_not_public');
  });
});
