import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { CommandFailure } from '@lib/protocol';

import { present } from '@mocks/present';

import { readPage, resetRefs } from './accessibilityTree';
import { upload } from './upload';

interface DragInit extends EventInit {
  dataTransfer?: DataTransfer;
}

const FILE = {
  base64: btoa('hello'),
  mimeType: 'text/plain',
  name: 'note.txt',
};

const render = (html: string): void => {
  document.body.innerHTML = html;
};

const refFor = (selector: string): string => {
  readPage(document);
  const element = present(document.querySelector(selector));
  const marker = element.getAttribute('data-marker');
  const line = readPage(document).pageContent
    .split('\n')
    .find((entry) => {
      return entry.includes(marker ?? '');
    });
  const execution = /(ref_\d+)/.exec(line ?? '');
  return present(present(execution)[1]);
};

beforeEach(() => {
  resetRefs();

  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const rect: DOMRect = {
      bottom: 20,
      height: 20,
      left: 0,
      right: 20,
      top: 0,
      width: 20,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
    return rect;
  };
});

describe('upload', () => {
  it('puts the file on a file input and tells the page', () => {
    render('<form><input type="file" aria-label="marker-a" data-marker="marker-a"></form>');
    const input = present(document.querySelector('input'));
    const form = present(document.querySelector('form'));
    const events: string[] = [];

    const items = ['input', 'change'];

    for (const name of items) {
      form
        .addEventListener(name, () => {
          events.push(name);
        });
    }

    const result = upload({
      files: [FILE],
      ref: refFor('input'),
    });

    expect(result).toMatchObject({ uploaded: 1 });
    expect(input.files?.[0]?.name).toBe('note.txt');
    expect(events).toEqual(['input', 'change']);
  });

  it('carries the mime type through', () => {
    render('<input type="file" aria-label="marker-b" data-marker="marker-b">');

    upload({
      files: [FILE],
      ref: refFor('input'),
    });

    const inputElement = document.querySelector('input');
    expect((present(inputElement)).files?.[0]?.type).toBe('text/plain');
  });

  it('uploads several files at once', () => {
    render('<input type="file" aria-label="marker-c" data-marker="marker-c">');
    const result = upload({
      files: [FILE, {
        ...FILE,
        name: 'other.txt',
      }],
      ref: refFor('input'),
    });

    expect(result).toMatchObject({ uploaded: 2 });
  });

  it('refuses an element that is not a file input', () => {
    render('<button aria-label="marker-d" data-marker="marker-d">Upload</button>');
    const refusal = new CommandFailure(
      'INVALID_ARGS',
      'button is not a file input. Use read_page or find to locate one.',
    );

    expect(() => {
      return upload({
        files: [FILE],
        ref: refFor('button'),
      });
    }).toThrow(refusal);
  });

  it('refuses a text input', () => {
    render('<input type="text" aria-label="marker-e" data-marker="marker-e">');

    expect(() => {
      return upload({
        files: [FILE],
        ref: refFor('input'),
      });
    }).toThrow('is not a file input');
  });

  it('drops onto a coordinate for a target that only listens for drags', () => {
    class CarriesDataTransfer extends Event {
      readonly dataTransfer: DataTransfer | null;

      constructor(type: string, init: DragInit = {}) {
        super(type, init);
        this.dataTransfer = init.dataTransfer ?? null;
      }
    }
    vi.stubGlobal('DragEvent', CarriesDataTransfer);

    render('<div id="zone">Drop here</div>');
    const zone = present(document.querySelector('#zone'));

    document.elementFromPoint = (): Element => {
      return zone;
    };

    const seen: string[] = [];

    const items = [
      'dragenter',
      'dragover',
      'drop',
    ];

    for (const name of items) {
      document.body
        .addEventListener(name, (event) => {
          seen.push(name);
          expect(event.cancelable).toBe(true);
          expect(event instanceof DragEvent && event.dataTransfer?.files).toHaveLength(1);
        });
    }

    const result = upload({
      coordinate: [5, 5],
      files: [FILE],
    });

    expect(result).toMatchObject({ dropped: 1 });

    expect(seen).toEqual([
      'dragenter',
      'dragover',
      'drop',
    ]);
  });

  it('refuses to guess when given neither a ref nor a coordinate', () => {
    const refusal = new CommandFailure('INVALID_ARGS', 'Provide either ref or coordinate.');

    expect(() => {
      return upload({ files: [FILE] });
    }).toThrow(refusal);
  });

  it('decodes the bytes rather than passing base64 through', async () => {
    render('<input type="file" aria-label="marker-f" data-marker="marker-f">');

    upload({
      files: [FILE],
      ref: refFor('input'),
    });

    const inputElement = document.querySelector('input');
    const stored = present(present((present(inputElement)).files)[0]);
    expect(stored.size).toBe(5);
    const textResult = await stored.text();
    expect(textResult).toBe('hello');
  });
});
