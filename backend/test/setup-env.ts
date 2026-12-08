import { config } from 'dotenv';
import { resolve } from 'node:path';

// Test configuration always wins over a developer's local .env so tests never touch the dev database.
config({ path: resolve(__dirname, '../.env.test'), override: true });
