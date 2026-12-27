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

const USER_INFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i;
const PARAMETER = /([?&#;])([^=&#;?]+)=([^&#;]*)/g;

const decoded = (name: string): string => {
  try {
    return decodeURIComponent(name);
  }
  catch {
    return name;
  }
};

const isSecret = (name: string): boolean => {
  const plain = decoded(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  return SECRET_NAMES.has(plain) || SECRET_PARTS.test(plain);
};

// Text rather than URL parsing, because a page may request a relative address.
export const redactUrl = (url: string): string => {
  return url
    .replace(USER_INFO, `$1${HIDDEN}@`)
    .replace(PARAMETER, (whole: string, separator: string, name: string) => {
      return isSecret(name) ? `${separator}${name}=${HIDDEN}` : whole;
    });
};
