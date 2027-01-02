// A 32-bit length, then UTF-8 JSON. The protocol says native order; Firefox ships only little-endian.
import type { JsonValue } from '@lib/protocol';

export interface Decoded {
  messages: JsonValue[];
  rest: Buffer;
}

interface Frame {
  message: JsonValue;
  rest: Buffer;
}

export const MAX_MESSAGE_BYTES = 1_048_576;

// Firefox prefixes every message with its length as a 32-bit integer.
const HEADER_BYTES = 4;

export const encode = (value: JsonValue): Buffer => {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
};

const takeFrame = (buffer: Buffer): Frame | null => {
  if (buffer.length < HEADER_BYTES) {
    return null;
  }

  const length = buffer.readUInt32LE(0);

  if (length > MAX_MESSAGE_BYTES) {
    throw new Error(`native message of ${String(length)} bytes exceeds the limit`);
  }

  if (buffer.length - HEADER_BYTES < length) {
    return null;
  }

  const text = buffer.toString('utf8', HEADER_BYTES, HEADER_BYTES + length);
  const frame: Frame = {
    message: JSON.parse(text) as JsonValue,
    rest: buffer.subarray(HEADER_BYTES + length),
  };
  return frame;
};

// stdin arrives in arbitrary chunks, so callers hand `rest` back with the next one.
export const decode = (buffer: Buffer): Decoded => {
  const messages: JsonValue[] = [];
  let rest = buffer;

  for (let frame = takeFrame(buffer); frame !== null; frame = takeFrame(frame.rest)) {
    messages.push(frame.message);
    ({ rest } = frame);
  }

  const decoded: Decoded = {
    messages,
    rest,
  };
  return decoded;
};
