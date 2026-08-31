// A file picker is invisible to the model, so the bytes go straight to the page as a real File.
import { CommandFailure } from '@lib/protocol';

import { resolveRef } from './accessibilityTree';
import { elementAt } from './hitTest';

import type { JsonObject, UploadFile } from '@lib/protocol';

export interface Uploaded extends JsonObject {
  uploaded: number;
}

export interface Dropped extends JsonObject {
  dropped: number;
}

const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const transferFor = (files: UploadFile[]): DataTransfer => {
  const transfer = new DataTransfer();
  for (const file of files) {
    transfer.items.add(new File([bytesOf(file.base64)], file.name, { type: file.mimeType }));
  }
  return transfer;
};

const intoInput = (element: Element, transfer: DataTransfer): Uploaded => {
  if (!(element instanceof HTMLInputElement) || element.type.toLowerCase() !== 'file') {
    throw new CommandFailure(
      'INVALID_ARGS',
      `${element.tagName.toLowerCase()} is not a file input. Use read_page or find to locate one.`,
    );
  }

  element.files = transfer.files;
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return { uploaded: transfer.files.length };
};

const ontoPoint = (point: number[], transfer: DataTransfer): Dropped => {
  const [x = 0, y = 0] = point;
  const { element } = elementAt(document, x, y);

  const init = {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    dataTransfer: transfer,
  };
  for (const name of ['dragenter', 'dragover', 'drop']) {
    element.dispatchEvent(new DragEvent(name, init));
  }
  return { dropped: transfer.files.length };
};

export const upload = (args: {
  coordinate?: number[] | undefined;
  files: UploadFile[];
  ref?: string | undefined;
}): Dropped | Uploaded => {
  const transfer = transferFor(args.files);

  if (args.ref !== undefined) {
    return intoInput(resolveRef(args.ref), transfer);
  }
  if (args.coordinate !== undefined) {
    return ontoPoint(args.coordinate, transfer);
  }
  throw new CommandFailure('INVALID_ARGS', 'Provide either ref or coordinate.');
};
