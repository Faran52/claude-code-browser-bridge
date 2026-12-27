import { homedir } from 'node:os';
import { join } from 'node:path';

// Where the server and the native host meet: the token, the port, the launcher and saved pictures.
export const stateDir = (): string => {
  const home = homedir();
  return join(home, '.claude-code-browser-bridge');
};
