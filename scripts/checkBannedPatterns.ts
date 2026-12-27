// Your own patterns go in `PROJECT_BANNED`, the paths to leave out in `PROJECT_SKIPPED`. `sync` never writes this file.
import { argv, exit } from 'node:process';

import {
  type BannedPattern,
  BASE_SKIPPED,
  checkBanned,
  FLOORS,
  type TypeSafety,
} from './utils/bannedPatternsUtils.ts';

// Which floor this project runs. `@linteljs/create` writes this line from the `typeSafety` answer.
const TYPE_SAFETY: TypeSafety = 'strict';

// What a directory argument is searched for: every target's, so one copy serves every project.
const SCANNED_EXTENSIONS: string[] = [
  '.ts',
  '.tsx',
  '.vue',
  '.svelte',
  '.astro',
];

const PROJECT_BANNED: BannedPattern[] = [];

// JsonObject is the one honest index signature: a `Record` alias cannot close the recursion (TS2456).
const PROJECT_SKIPPED: string[] = ['src/lib/protocol/protocol.ts'];

const code = checkBanned(argv.slice(2), {
  patterns: [...FLOORS[TYPE_SAFETY], ...PROJECT_BANNED],
  skipped: [...BASE_SKIPPED, ...PROJECT_SKIPPED],
  extensions: SCANNED_EXTENSIONS,
});

exit(code);
