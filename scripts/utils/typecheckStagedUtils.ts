import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { logError } from './loggerUtils.ts';

interface Diagnostic {
  file: string;
  text: string;
}

const ANSI_ESCAPES = /\u001b\[[0-9;]*m/g;

const FILE_GROUP = '$<file>';

const DIAGNOSTICS = [
  // tsc and vue-tsc, plain or pretty, `ngc` and `astro check`.
  /(?<!.)(?<file>.+?)(?:\(\d+,\d+\): |:\d+:\d+ - )error .+/g,
  // svelte-check, with the message on the next line.
  /(?<!.)(?<file>.+):\d+:\d+\r?\n(?:Error|Warn): .+/g,
  // svelte-check under Claude Code.
  /^\d+ (?:ERROR|WARNING) "(?<file>.+?)" \d+:\d+ .+/gm,
];

// By its real path: git and a checker may name one folder by two, through a link or a short Windows name.
const realPathOf = (file: string): string => {
  const path = resolve(file);

  return existsSync(path) ? realpathSync.native(path) : path;
};

const failedOutput = (command: string): string | null => {
  const {
    status,
    stdout,
    stderr,
  } = spawnSync(command, {
    shell: true,
    maxBuffer: Infinity,
  });

  return status === 0 ? null : `${String(stdout)}\n${String(stderr)}`.replace(ANSI_ESCAPES, '');
};

const diagnosticsOf = (output: string): Diagnostic[] => {
  return DIAGNOSTICS
    .flatMap((pattern) => {
      const matches = [...output.matchAll(pattern)];

      return matches
        .map(([text]) => {
          const file = text.replace(pattern, FILE_GROUP);
          const diagnostic: Diagnostic = {
            file: realPathOf(file),
            text,
          };

          return diagnostic;
        });
    });
};

// Keeps only the errors in the staged files. A command that fails and names no file has checked none.
export const typecheckStaged = (staged: string[], command: string): number => {
  if (staged.length === 0) {
    return 0;
  }

  const output = failedOutput(command);

  if (output === null) {
    return 0;
  }

  const diagnostics = diagnosticsOf(output);

  if (diagnostics.length === 0) {
    logError(`\`${command}\` failed and named no file:\n${output.trim()}`);

    return 1;
  }

  const stagedPaths = new Set(staged.map(realPathOf));
  const errors = diagnostics
    .filter(({ file }) => {
      return stagedPaths.has(file);
    })
    .map(({ text }) => {
      return text;
    });

  if (errors.length === 0) {
    return 0;
  }

  logError(`Type errors in staged files:\n${errors.join('\n')}`);

  return 1;
};
