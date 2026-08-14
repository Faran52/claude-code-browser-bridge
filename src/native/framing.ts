// 32-bit length then that many UTF-8 JSON bytes. The protocol says native order; Firefox ships only little-endian.

export interface Decoded {
  messages: unknown[];
  rest: Buffer;
}

export const MAX_MESSAGE_BYTES = 1024 * 1024;

export const encode = (value: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
};

// stdin arrives in arbitrary chunks, so callers hand `rest` back with the next one.
export const decode = (buffer: Buffer): Decoded => {
  const messages: unknown[] = [];
  let offset = 0;

  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32LE(offset);
    if (length > MAX_MESSAGE_BYTES) {
      throw new Error(`native message of ${String(length)} bytes exceeds the limit`);
    }
    if (buffer.length - offset - 4 < length) {
      break;
    }
    messages.push(JSON.parse(buffer.toString('utf8', offset + 4, offset + 4 + length)));
    offset += 4 + length;
  }

  return { messages, rest: buffer.subarray(offset) };
};
