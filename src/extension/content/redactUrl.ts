// Query and fragment names that carry a credential, compared after everything but letters and digits is dropped.
const SECRET_PARTS = /token(?!s|iz)|secret|passw|signature|credential|apikey|accesskey|authorization|sessionid|jwt/;
const SECRET_NAMES = new Set([
  'auth',
  'code',
  'key',
  'otp',
  'pwd',
  'samlresponse',
  'sid',
  'sig',
]);

const HIDDEN = 'REDACTED';

const MAX_LAYERS = 3;

const USER_INFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i;
const NESTED_USER_INFO = /(^|[:=])\/\/[^/?#&]*@/g;
const PARAMETER = /([?&#;])([^?&#;=]*)(=?)[^?&#;]*/g;
const ENCODABLE = /(?<==)[^?&#;=]+|[^/?&#;=]+/g; // a value whole, anything else one path segment at a time

const asciiDecoded = (text: string): string => {
  return text
    .replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return String.fromCharCode(code);
    });
};

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  }
  catch {
    return asciiDecoded(text); // one malformed escape must not hide the rest from the check
  }
};

const isSecret = (name: string): boolean => {
  const spellings = [name, decoded(name)];

  return spellings
    .some((spelling) => {
      const plain = spelling
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');

      return SECRET_NAMES.has(plain) || SECRET_PARTS.test(plain);
    });
};

const hideParameters = (text: string): string => {
  let isHiding = false;

  return text
    .replace(PARAMETER, (whole: string, separator: string, name: string, equals: string) => {
      if (isHiding && separator === '?') {
        return ''; // a secret runs on past a question mark
      }

      isHiding = equals !== '' && isSecret(name);
      return isHiding ? `${separator}${name}=${HIDDEN}` : whole;
    });
};

const hideIn = (text: string, layers: number): string => {
  const withoutUserInfo = text
    .replace(USER_INFO, `$1${HIDDEN}@`)
    .replace(NESTED_USER_INFO, `$1//${HIDDEN}@`);

  const readable = hideParameters(withoutUserInfo);

  return readable
    .replace(ENCODABLE, (part) => {
      const plain = decoded(part);

      if (plain === part) {
        return part;
      }

      if (layers === 0) {
        return HIDDEN;
      }

      const shown = hideIn(plain, layers - 1);
      const wellFormed = shown.toWellFormed(); // a lone surrogate cannot be encoded
      return shown === plain ? part : encodeURIComponent(wellFormed);
    });
};

// Text rather than URL parsing, because a page may request a relative address.
export const redactUrl = (url: string): string => {
  return hideIn(url, MAX_LAYERS);
};
