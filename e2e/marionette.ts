// Firefox's own remote protocol, spoken directly so the suite needs no driver binary.
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  fieldOf,
  type JsonObject,
  type JsonValue,
} from '@lib/protocol';

export type RealmContext = 'chrome' | 'content';

interface Waiter {
  reject: (error: Error) => void;
  resolve: (value: JsonValue) => void;
}

const HOST = '127.0.0.1';
const POLL_MS = 200;
const START_LIMIT_MS = 30_000;
const PROMPT_LIMIT_MS = 15_000;

const textField = (value: JsonValue, name: string): string => {
  const field = fieldOf(value, name);
  return typeof field === 'string' ? field : '';
};

const open = async (port: number): Promise<Socket> => {
  return await new Promise((resolve, reject) => {
    const socket = connect(port, HOST);
    socket.once('error', reject);

    socket
      .once('connect', () => {
        resolve(socket);
      });
  });
};

const openOnceListening = async (port: number): Promise<Socket> => {
  const deadline = Date.now() + START_LIMIT_MS;

  for (;;) {
    try {
      return await open(port);
    }
    catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }

      await sleep(POLL_MS);
    }
  }
};

export class Marionette {
  readonly #socket: Socket;
  readonly #waiting = new Map<number, Waiter>();
  #pending = Buffer.alloc(0);
  #lastId = 0;

  private constructor(socket: Socket) {
    this.#socket = socket;

    socket
      .on('data', (chunk: Buffer) => {
        this.#pending = Buffer.concat([this.#pending, chunk]);
        this.#drain();
      });

    socket
      .on('close', () => {
        this.#abandon();
      });
  }

  static async attach(port: number): Promise<Marionette> {
    const socket = await openOnceListening(port);
    const driver = new Marionette(socket);
    await driver.send('WebDriver:NewSession', {});
    return driver;
  }

  async send(command: string, params: JsonObject): Promise<JsonValue> {
    this.#lastId += 1;
    const id = this.#lastId;
    const packet = JSON.stringify([
      0,
      id,
      command,
      params,
    ]);

    return await new Promise((resolve, reject) => {
      this.#waiting.set(id, {
        reject,
        resolve,
      });

      const length = Buffer.byteLength(packet);
      this.#socket.write(`${String(length)}:${packet}`);
    });
  }

  async run(context: RealmContext, script: string, args: JsonValue[] = []): Promise<JsonValue> {
    // The window last looked at may be a prompt that has closed since.
    await this
      .showing(() => {
        return true;
      });

    await this.send('Marionette:SetContext', { value: context });

    try {
      const reply = await this.send('WebDriver:ExecuteScript', {
        args,
        script,
      });
      return fieldOf(reply, 'value') ?? null;
    }
    finally {
      await this.send('Marionette:SetContext', { value: 'content' });
    }
  }

  // Switches to the first window or tab whose address matches, waiting for it to open.
  async showing(matches: (url: string) => boolean): Promise<void> {
    const deadline = Date.now() + PROMPT_LIMIT_MS;
    let seen: string[] = [];

    while (Date.now() < deadline) {
      seen = [];
      const handles = await this.send('WebDriver:GetWindowHandles', {});

      for (const handle of Array.isArray(handles) ? handles : []) {
        const url = await this.#addressOf(handle);

        if (url === null) {
          continue;
        }

        seen.push(url);

        if (matches(url)) {
          return;
        }
      }

      await sleep(POLL_MS);
    }

    throw new Error(`no window opened at the expected address, only: ${seen.join(', ')}`);
  }

  async click(selector: string): Promise<void> {
    const reply = await this.send('WebDriver:FindElement', {
      using: 'css selector',
      value: selector,
    });
    const element = fieldOf(reply, 'value') ?? null;
    const [id] = typeof element === 'object' && element !== null ? Object.values(element) : [];

    if (typeof id !== 'string') {
      throw new TypeError(`nothing on the page matches ${selector}`);
    }

    await this.send('WebDriver:ElementClick', { id });
  }

  // Every tab and prompt that is open, because a failure may be in any of them.
  async photographs(): Promise<Buffer[]> {
    const pictures: Buffer[] = [];
    const handles = await this.send('WebDriver:GetWindowHandles', {});

    for (const handle of Array.isArray(handles) ? handles : []) {
      const url = await this.#addressOf(handle);

      if (url === null) {
        continue;
      }

      const reply = await this.send('WebDriver:TakeScreenshot', { full: false });
      const encoded = textField(reply, 'value');
      const picture = Buffer.from(encoded, 'base64');
      pictures.push(picture);
    }

    return pictures;
  }

  close(): void {
    this.#socket.destroy();
  }

  // A window can close between being listed and being looked at.
  async #addressOf(handle: JsonValue): Promise<string | null> {
    try {
      await this.send('WebDriver:SwitchToWindow', {
        focus: false,
        handle,
      });

      const reply = await this.send('WebDriver:GetCurrentURL', {});
      return textField(reply, 'value');
    }
    catch {
      return null;
    }
  }

  // Each packet is `<bytes>:<json>`, and the first one is a greeting nobody waits for.
  #drain(): void {
    for (;;) {
      const colon = this.#pending.indexOf(':');
      const digits = Math.max(colon, 0);
      const prefix = this.#pending
        .subarray(0, digits)
        .toString();
      const end = colon + 1 + Number(prefix);

      if (colon === -1 || this.#pending.length < end) {
        return;
      }

      const text = this.#pending
        .subarray(colon + 1, end)
        .toString();
      this.#pending = this.#pending.subarray(end);
      this.#settle(JSON.parse(text) as JsonValue);
    }
  }

  #settle(packet: JsonValue): void {
    if (!Array.isArray(packet)) {
      return;
    }

    const [
      ,
      id,
      error = null,
      value = null,
    ] = packet;
    const waiter = this.#waiting.get(Number(id));
    this.#waiting.delete(Number(id));

    if (error === null) {
      waiter?.resolve(value);
      return;
    }

    const kind = textField(error, 'error');
    const message = textField(error, 'message');
    const reason = `${kind}: ${message}`;
    waiter?.reject(new Error(reason));
  }

  #abandon(): void {
    for (const { reject } of this.#waiting.values()) {
      reject(new Error('Firefox closed the connection'));
    }

    this.#waiting.clear();
  }
}
