// The checks of scripts/check-public.ts that need no private record: strings shaped like a secret or like
// the id of one deployment, and files in a language this repository does not use. Pure functions over a
// path and a line, so scripts/check-public.test.ts can try them without a repository.
//
// Nothing here ever returns more of a suspected secret than its first six characters.

/** What was found on a line: the detector, and the first six characters of the value. */
export interface SecretHit {
  /** The detector's name ("AWS access key id", "JWT", …). */
  what: string;
  /** The start of the value, never more than six characters, then "…". */
  shown: string;
  /** For an ARN: the account id in it, so the caller does not report the same digits twice. */
  account?: string;
}

/** The first six characters of a value and no more. */
export const mask = (value: string): string => `${value.slice(0, 6)}…`;

// ---- exemptions: committed, short, each with its reason -------------------------------------------------

/**
 * Exact values that have the shape of a secret and are not one. A value is listed here only when a
 * committed file has to spell it out, with where and why; anything else is reworded or built at run time.
 */
export const PLACEHOLDER_VALUES: ReadonlyMap<string, string> = new Map([
  // services/api/test/e2e.test.ts puts this in a cookie to show that a forged token is refused. It is
  // {"alg":"none"}.{"sub":"x","token_use":"id"} with no signature: it was issued by nobody and opens nothing.
  ['eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4IiwidG9rZW5fdXNlIjoiaWQifQ.', 'the unsigned token the api tests forge to see it refused'],
]);

/**
 * A detector that is switched off for some paths: never a whole path skipped, always one detector, with
 * the reason. Every other check still runs on these files.
 */
export const PATH_EXEMPTIONS: readonly { path: RegExp; what: string; why: string }[] = [];

// ---- what a placeholder looks like ----------------------------------------------------------------------

const PLACEHOLDER_WORD = /^(?:changeme|change[-_]?me|example|placeholder|redacted|dummy|fake|test|testing|secret|password|passwd|token|none|null|undefined|true|false|todo|tbd|n\/a)$/i;

/** A value that stands for "put yours here": empty, a variable, <angle brackets>, dots, one repeated character, a stock word. */
export function isPlaceholder(value: string): boolean {
  const v = value.trim();
  if (!v || PLACEHOLDER_VALUES.has(v) || PLACEHOLDER_WORD.test(v)) return true;
  if (/[<>{}$()]|\.\.\.|…|\*{3}/.test(v)) return true;                       // <your token>, ${VAR}, $(command), abc...
  if (/^(.)\1*$/.test(v)) return true;                                      // xxxxxxxx, 00000000
  if (/example|placeholder|changeme|redacted|your[-_]/i.test(v)) return true;
  return false;
}

/** Letters of both cases, or letters and digits: what a generated token looks like, and a word does not. */
export function looksGenerated(value: string): boolean {
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((re) => re.test(value)).length;
  return classes >= 2;
}

const DUMMY_ACCOUNT = /^(\d)\1{11}$|^123456789012$/;

// ---- the detectors ------------------------------------------------------------------------------------------

interface Detector {
  what: string;
  /** Global, with the value in group 1. */
  re: RegExp;
  /** Where the value is, when it is not simply group 1. */
  value?: (match: RegExpMatchArray) => string;
  /** Further conditions on the value (the default: not a placeholder). */
  real?: (value: string, match: RegExpMatchArray) => boolean;
  /** Only in files whose path matches. */
  only?: RegExp;
  /** The value is an account id inside something longer. */
  account?: boolean;
}

const ENV_NAME = '[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|APIKEY|API_KEY|PRIVATE_KEY|SECRET_KEY|ACCESS_KEY|CREDENTIALS?)';
/** The value of NAME=value: what is inside the quotes, or the first word. */
const envValue = (rest: string): string => {
  const quoted = /^(["'])(.*?)\1/.exec(rest);
  return quoted ? quoted[2]! : (rest.split(/\s/)[0] ?? '');
};
const envAssigned = (m: RegExpMatchArray): string => envValue(m[2] ?? '');
const envReal = (value: string, m: RegExpMatchArray): boolean => {
  if (isPlaceholder(value) || /^\d{1,7}$/.test(value)) return false;         // a number is a setting (a lifetime, a size), not a secret
  return value.length >= (/PASS/.test(m[1] ?? '') ? 4 : 8);
};

const DETECTORS: readonly Detector[] = [
  // AKIA (long-term) and ASIA (temporary) access key ids: four letters and sixteen capitals or digits
  { what: 'AWS access key id', re: /(?<![A-Za-z0-9/+])((?:AKIA|ASIA)[A-Z0-9]{16})(?![A-Za-z0-9/+=])/g },
  // forty base64 characters beside a name that says secret (aws_secret_access_key = …, "secretAccessKey": "…")
  { what: 'AWS secret access key', re: /(?:aws_secret_access_key|secret_?access_?key|secret_?key|secret)["']?\s*[:=]\s*["'`]?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi },
  { what: 'private key block', re: /(-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----)/g, real: () => true },
  // three base64url parts, the first two starting with the encoding of {" : a signed (or unsigned) JSON Web Token
  { what: 'JWT', re: /(?<![A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*)/g },
  // token prefixes of services that mark their secrets
  { what: 'GitHub token', re: /(?<![A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { what: 'Slack token', re: /(?<![A-Za-z0-9_-])(xox[abeoprs]-[A-Za-z0-9-]{10,})/g },
  { what: 'Slack webhook', re: /hooks\.slack\.com\/services\/([A-Za-z0-9/]{20,})/g },
  { what: 'Stripe key', re: /(?<![A-Za-z0-9_])((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,})/g },
  { what: 'npm token', re: /(?<![A-Za-z0-9_])(npm_[A-Za-z0-9]{36})(?![A-Za-z0-9])/g },
  { what: 'Google API key', re: /(?<![A-Za-z0-9_-])(AIza[0-9A-Za-z_-]{35})(?![A-Za-z0-9_-])/g },
  // this site's own tokens (services/api/src/core/tokens.ts, oauth/common.ts): personal, access, refresh, code
  { what: 'site token', re: /(?<![A-Za-z0-9_-])(fh[pacr]_[A-Za-z0-9_-]{32,})/g },
  { what: 'API key', re: /(?<![A-Za-z0-9_-])(sk-ant-[A-Za-z0-9_-]{20,})/g },
  // "Bearer" followed by a literal token (not `Bearer ${token}`, not "Bearer <token>")
  { what: 'bearer token', re: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, real: (v) => !isPlaceholder(v) && looksGenerated(v) },
  // an Authorization header with a literal value: a scheme and its credentials, or one opaque string
  { what: 'Authorization header', re: /\bauthorization["']?\s*[:=]\s*["'`]?(?:basic|bearer|token|digest|negotiate|apikey)\s+([A-Za-z0-9._~+/=-]{8,})/gi, real: (v) => !isPlaceholder(v) && looksGenerated(v) },
  { what: 'Authorization header', re: /\bauthorization["']?\s*[:=]\s*["'`]?([A-Za-z0-9_~+/=-]{20,})(?![A-Za-z0-9._~+/=-])/gi, real: (v) => !isPlaceholder(v) && /[0-9]/.test(v) && looksGenerated(v) },
  // NAME_SECRET=value, …_TOKEN=value, …PASSWORD=value as in an environment file or a shell line
  { what: 'secret in an environment assignment', re: new RegExp(`^\\s*(?:export\\s+|set\\s+)?(${ENV_NAME})\\s*=\\s*(.*)$`, 'g'), value: envAssigned, real: envReal },
  // the same in YAML (a workflow's env: block), where it is NAME: value
  { what: 'secret in an environment assignment', re: new RegExp(`^\\s*(?:-\\s+)?(${ENV_NAME})\\s*:\\s+(.*)$`, 'g'), value: envAssigned, real: envReal, only: /\.ya?ml$/i },
  // Cognito: a user pool id is <region>_<nine letters or digits>; an app client id is 26 lower-case letters and digits
  { what: 'Cognito user pool id', re: /(?<![A-Za-z0-9-])((?:us|eu|ap|sa|ca|me|af|il|cn|mx)(?:-gov)?-[a-z]+-\d_[A-Za-z0-9]{9})(?![A-Za-z0-9])/g, real: (v) => !isPlaceholder(v) && !isPlaceholder(v.slice(v.indexOf('_') + 1)) },
  { what: 'Cognito app client id', re: /(?:client[_-]?id|app[_-]?client|audience|\baud)["']?\s*[:=]\s*["'`]?([a-z0-9]{26})(?![A-Za-z0-9])/gi, real: (v) => !isPlaceholder(v) && /[a-z]/.test(v) && /[0-9]/.test(v) },
  // an ARN names its account: in that place twelve digits are an account id whatever they look like
  { what: 'ARN with an account id', re: /arn:aws(?:-cn|-us-gov)?:[a-z0-9-]+:[a-z0-9-]*:(\d{12}):/g, real: (v) => !DUMMY_ACCOUNT.test(v), account: true },
];

/** The names of the detectors, for the exemption list and the tests. */
export const SECRET_KINDS: readonly string[] = [...new Set(DETECTORS.map((d) => d.what))];

/** Every secret-shaped string on one line of one file. Each value is reported once, by the first detector that knows it. */
export function findSecrets(file: string, line: string): SecretHit[] {
  const hits: SecretHit[] = [];
  const seen = new Set<string>();
  for (const d of DETECTORS) {
    if (d.only && !d.only.test(file)) continue;
    if (PATH_EXEMPTIONS.some((x) => x.what === d.what && x.path.test(file))) continue;
    for (const m of line.matchAll(d.re)) {
      const value = d.value ? d.value(m) : (m[1] ?? '');
      if (PLACEHOLDER_VALUES.has(value)) continue;
      if (d.real ? !d.real(value, m) : isPlaceholder(value)) continue;
      // a token inside a header, or a key id inside an assignment, is one finding
      if ([...seen].some((s) => s.includes(value) || value.includes(s))) continue;
      seen.add(value);
      hits.push(d.account ? { what: d.what, shown: mask(value), account: value } : { what: d.what, shown: mask(value) });
    }
  }
  return hits;
}

// ---- languages -----------------------------------------------------------------------------------------------

const LANGUAGES: ReadonlyMap<string, string> = new Map([['js', 'JavaScript'], ['mjs', 'JavaScript'], ['cjs', 'JavaScript'], ['py', 'Python'], ['sh', 'a shell script']]);

/**
 * This repository is TypeScript only. Returns what a committed path is when it is JavaScript, Python or a
 * shell script, else null. Generated JavaScript (bundles, cdk.out, node_modules) is git-ignored, so it is
 * never among the files git would commit and needs no exemption here.
 */
export function forbiddenLanguage(file: string): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(file)?.[1]?.toLowerCase();
  const language = ext ? LANGUAGES.get(ext) : undefined;
  return language ? `${language} (.${ext}): this repository is TypeScript only` : null;
}
