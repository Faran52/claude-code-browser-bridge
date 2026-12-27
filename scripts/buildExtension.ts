import { build } from 'vite';

// background wipes dist/ first, so it has to run before the rest of the extension modes.
const modes = [
  'background',
  'content',
  'page',
  'options',
  'server',
  'broker',
];

for (const mode of modes) {
  await build({ mode });
}
