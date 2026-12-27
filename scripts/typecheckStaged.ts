import {
  argv,
  env,
  exit,
} from 'node:process';

import { typecheckStaged } from './utils/typecheckStagedUtils.ts';

const { TYPECHECK_COMMAND } = env;

// By node, since npm refuses to run a script where `devEngines` names another package manager.
const code = typecheckStaged(argv.slice(2), TYPECHECK_COMMAND ?? 'node --run typecheck');

exit(code);
