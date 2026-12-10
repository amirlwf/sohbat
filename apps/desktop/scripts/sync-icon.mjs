// Copies the chosen SohBat brand app icon into the desktop build/assets
// folders. Source of truth: ~/workspace/sohbat/assets/brand/sohbat-app-icon.png
// (orange middle symbol from the user-approved logo sheet).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, '..', '..', 'assets', 'brand', 'sohbat-app-icon.png');
for (const dir of ['build', 'assets']) {
  mkdirSync(join(root, dir), { recursive: true });
  copyFileSync(source, join(root, dir, 'icon.png'));
}
console.log('brand app icon synced to build/icon.png and assets/icon.png');
