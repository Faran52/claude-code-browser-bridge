// A 32-bit length, then UTF-8 JSON. The protocol says native order; Firefox ships only little-endian.
import type { JsonValue } from '@lib/protocol';

export interface Decoded {
  messages: JsonValue[];
  rest: Buffer;
}

export const MAX_MESSAGE_BYTES = 1_048_576;

// Firefox prefixes every message with its length as a 32-bit integer.
const HEADER_BYTES = 4;

export const encode = (value: JsonValue): Buffer => {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
};

// stdin arrives in arbitrary chunks, so callers hand `rest` back with the next one.
export const decode = (buffer: Buffer): Decoded => {
  const messages: JsonValue[] = [];
  let offset = 0;

  while (buffer.length - offset >= HEADER_BYTES) {
    const length = buffer.readUInt32LE(offset);

    if (length > MAX_MESSAGE_BYTES) {
      throw new Error(`native message of ${String(length)} bytes exceeds the limit`);
    }

    if (buffer.length - offset - HEADER_BYTES < length) {
      break;
    }

    const text = buffer.toString('utf8', offset + HEADER_BYTES, offset + HEADER_BYTES + length);
    messages.push(JSON.parse(text) as JsonValue);
    offset += HEADER_BYTES + length;
  }

  const decoded: Decoded = {
    messages,
    rest: buffer.subarray(offset),
  };
  return decoded;
};
