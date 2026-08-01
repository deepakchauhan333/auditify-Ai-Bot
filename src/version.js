import { readFileSync } from 'node:fs';
import { resolvePath } from './config.js';

export const APP_VERSION = JSON.parse(readFileSync(resolvePath('package.json'), 'utf8')).version;
