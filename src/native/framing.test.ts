import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  decode,
  encode,
  MAX_MESSAGE_BYTES,
} from './framing';

describe('encode', () => {
  it('prefixes the payload with its byte length', () => {
    const frame = encode({ ok: true });
    const body = JSON.stringify({ ok: true });

    const uInt32LE = frame.readUInt32LE(0);
    expect(uInt32LE).toBe(Buffer.byteLength(body));
    const text = frame.toString('utf8', 4);
    expect(text).toBe(body);
  });

  it('counts bytes rather than characters', () => {
    const frame = encode('née');
    const uInt32LE = frame.readUInt32LE(0);
    const json = JSON.stringify('née');
    expect(uInt32LE).toBe(Buffer.byteLength(json));
    expect(decode(frame).messages).toEqual(['née']);
  });
});

describe('decode', () => {
  it('round-trips a single message', () => {
    const { messages, rest } = decode(encode({ token: 'abc' }));

    expect(messages).toEqual([{ token: 'abc' }]);
    expect(rest).toHaveLength(0);
  });

  it('pulls several messages out of one chunk', () => {
    const buffer = Buffer.concat([
      encode(1),
      encode(2),
      encode(3),
    ]);

    expect(decode(buffer).messages).toEqual([
      1,
      2,
      3,
    ]);
  });

  it('holds a partial body until the rest arrives', () => {
    const whole = encode({ hello: 'world' });
    const first = decode(whole.subarray(0, 8));

    expect(first.messages).toEqual([]);

    const second = decode(Buffer.concat([first.rest, whole.subarray(8)]));
    expect(second.messages).toEqual([{ hello: 'world' }]);
  });

  it('holds a partial header until the rest arrives', () => {
    const whole = encode('x');
    const first = decode(whole.subarray(0, 2));

    expect(first.messages).toEqual([]);
    expect(first.rest).toHaveLength(2);

    const concatResult = Buffer.concat([first.rest, whole.subarray(2)]);
    expect(decode(concatResult).messages).toEqual(['x']);
  });

  it('keeps the tail of a chunk that ends mid-message', () => {
    const buffer = Buffer.concat([encode('first'), encode('second').subarray(0, 5)]);
    const { messages, rest } = decode(buffer);

    expect(messages).toEqual(['first']);
    expect(rest).toHaveLength(5);
  });

  it('refuses an absurd declared length instead of allocating for it', () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(MAX_MESSAGE_BYTES + 1, 0);

    expect(() => {
      return decode(header);
    }).toThrow(/exceeds the limit/);
  });

  it('waits for a message of exactly the largest size allowed', () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(MAX_MESSAGE_BYTES, 0);

    const { messages, rest } = decode(header);
    expect(messages).toEqual([]);
    expect(rest).toHaveLength(4);
  });

  it('returns nothing for an empty buffer', () => {
    const allocResult = Buffer.alloc(0);
    expect(decode(allocResult).messages).toEqual([]);
  });
});
