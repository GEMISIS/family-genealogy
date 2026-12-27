// replaced at merge by the real one
import type { WebFetcher } from '../ports';
import { WebFetchError } from '../ports';

export function createWebFetcher(): WebFetcher {
  return { get: () => Promise.reject(new WebFetchError('unreachable')) };
}
