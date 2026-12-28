import { mergeConfig } from 'vitest/config';
import base from './vitest.config';

/** The same tests on what a self-hosted site runs on (test/stores.ts). */
export default mergeConfig(base, { test: { env: { FH_TEST_STORES: 'disk' } } });
