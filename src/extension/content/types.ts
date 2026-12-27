// What each page action takes, beside the module that carries it out.
export type ModifierFlag = 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey';

export type Direction = 'down' | 'left' | 'right' | 'up';

export interface Point {
  x: number;
  y: number;
}

export interface ClickOptions {
  button?: 'left' | 'middle' | 'right' | undefined;
  clickCount?: number | undefined;
  modifiers?: string | undefined;
}

export interface TypeArgs {
  text: string;
}

export interface ParsedKey {
  key: string;
  modifiers: Partial<Record<ModifierFlag, boolean>>;
}

export interface PressKeyArgs {
  key: string;
  repeat?: number | undefined;
}

export type FormValue = boolean | number | string;

export interface FormInputArgs {
  ref: string;
  value: FormValue;
}

export interface ScrollArgs {
  amount?: number | undefined;
  direction?: Direction | undefined;
  point?: number[] | undefined;
}
