// The one place page-influenced input reaches the filesystem, so the allow-list is the whole defence.
import {
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import {
  basename,
  extname,
  sep,
} from 'node:path';

import type { UploadFile } from '@lib/protocol';

const MAX_TOTAL_BYTES = 10_485_760;

const MIME_TYPES: Record<string, string> = {
  '.csv': 'text/csv',
  '.gif': 'image/gif',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
};

const real = (path: string): string | undefined => {
  let resolved: string | undefined;

  try {
    resolved = realpathSync(path);
  }
  catch {
    // A path that leads nowhere stays undefined, and each caller says what that means.
  }

  return resolved;
};

// The session's working directory, plus whatever the user explicitly opened up.
const allowedRoots = (): string[] => {
  const configured = process.env.BROWSER_BRIDGE_UPLOAD_ROOT;
  const wanted = configured ? [process.cwd(), configured] : [process.cwd()];
  const matches: string[] = wanted
    .map(real)
    .filter((root): root is string => {
      return root !== undefined;
    });
  return matches;
};

const within = (path: string, root: string): boolean => {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
};

export const readFiles = (paths: string[]): UploadFile[] => {
  const roots = allowedRoots();
  const files: UploadFile[] = [];
  let total = 0;

  for (const requested of paths) {
    const resolved = real(requested);

    if (resolved === undefined) {
      throw new Error(`No such file: ${requested}`);
    }

    if (!roots
      .some((root) => {
        return within(resolved, root);
      })) {
      throw new Error(
        `Refusing to upload ${requested}: it resolves outside the allowed directories `
        + `(${roots.join(', ')}). Set BROWSER_BRIDGE_UPLOAD_ROOT to widen this.`,
      );
    }

    const stats = statSync(resolved);

    if (!stats.isFile()) {
      throw new Error(`Not a file: ${requested}`);
    }

    total += stats.size;

    if (total > MAX_TOTAL_BYTES) {
      throw new Error('The files in one upload must total less than 10 MB.');
    }

    files.push({
      base64: readFileSync(resolved).toString('base64'),
      mimeType: MIME_TYPES[extname(resolved).toLowerCase()] ?? 'application/octet-stream',
      name: basename(resolved),
    });
  }

  return files;
};
