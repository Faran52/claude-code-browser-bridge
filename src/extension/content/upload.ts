// A file picker is invisible to the model, so the bytes go straight to the page as a real File.
import {
  CommandFailure,
  type JsonObject,
  type UploadFile,
} from '@lib/protocol';

import { resolveRef } from './accessibilityTree';
import { elementAt } from './hitTest';

export interface Uploaded extends JsonObject {
  uploaded: number;
}

export interface Dropped extends JsonObject {
  dropped: number;
}

interface UploadArgs {
  coordinate?: number[] | undefined;
  files: UploadFile[];
  ref?: string | undefined;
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
  const uploaded: Uploaded = { uploaded: transfer.files.length };
  return uploaded;
};

const ontoPoint = (point: number[], transfer: DataTransfer): Dropped => {
  const [left = 0, top = 0] = point;
  const {
    element,
    x,
    y,
  } = elementAt(document, left, top);

  const init = {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    dataTransfer: transfer,
  };

  const items = [
    'dragenter',
    'dragover',
    'drop',
  ];

  for (const name of items) {
    element.dispatchEvent(new DragEvent(name, init));
  }

  const dropped: Dropped = { dropped: transfer.files.length };
  return dropped;
};

export const upload = (args: UploadArgs): Dropped | Uploaded => {
  const transfer = transferFor(args.files);

  if (args.ref !== undefined) {
    const ref = resolveRef(args.ref);
    return intoInput(ref, transfer);
  }

  if (args.coordinate !== undefined) {
    return ontoPoint(args.coordinate, transfer);
  }

  throw new CommandFailure('INVALID_ARGS', 'Provide either ref or coordinate.');
};
