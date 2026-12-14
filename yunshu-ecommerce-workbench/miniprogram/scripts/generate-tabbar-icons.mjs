import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { House, SquarePen, Images, ListChecks, UserRound } from 'lucide-react';

// Rebuild native PNG resources from the project's existing vector icon set.
// Pass a bundled node_modules directory if sharp is not installed in this repo.
const require = createRequire(import.meta.url);
const sharp = process.argv[2] ? require(resolve(process.argv[2], 'sharp')) : require('sharp');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = JSON.parse(await readFile(resolve(root, 'app.json'), 'utf8'));
const directory = resolve(root, 'assets/tabbar');
await mkdir(directory, { recursive: true });
const icons = { home: House, create: SquarePen, assets: Images, tasks: ListChecks, profile: UserRound };
for (const [name, Icon] of Object.entries(icons)) {
  for (const selected of [false, true]) {
    const color = selected ? app.tabBar.selectedColor : app.tabBar.color;
    const svg = renderToStaticMarkup(createElement(Icon, {
      width: 81, height: 81, color, strokeWidth: selected ? 2.1 : 1.7,
    }));
    await sharp(Buffer.from(svg)).png().toFile(resolve(directory, name + (selected ? '-active' : '') + '.png'));
  }
}
await writeFile(resolve(directory, 'LICENSE.txt'), await readFile(resolve(root, '../node_modules/lucide-react/LICENSE')));
console.log('Generated 10 native TabBar PNG icons (81 × 81, transparent).');
