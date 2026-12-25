// Runs in every test file before its tests (vitest.config.ts, setupFiles).
import { afterEach } from 'vitest';
import { closeDatabases } from './fixtures';

afterEach(closeDatabases);
