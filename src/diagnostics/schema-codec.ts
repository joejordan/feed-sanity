// Zero-dependency, zero-DOM, zero-happy-path-allocation runtime schema validator
// combinators shared by `src/diagnostics/schema-validate.ts`,
// `src/platform/diagnostics-ipc.ts`, and `src/diagnostics/triage.ts`.

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly path: string; readonly reason: string };

interface FailureNode {
  readonly segments: string[];
  readonly reason: string;
}

/** Returns `null` on valid values (zero allocations) or a failure chain on error. */
export type Checker = (value: unknown) => FailureNode | null;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const fail = (reason: string): FailureNode => ({ segments: [], reason });

const withSegment = (err: FailureNode, segment: string): FailureNode => {
  err.segments.push(segment);
  return err;
};

export function runChecker<T>(checker: Checker, value: unknown): ValidationResult<T> {
  const err = checker(value);
  if (!err) {
    return { ok: true, value: value as T };
  }
  const path = `$${err.segments.reverse().join('')}`;
  return { ok: false, path, reason: err.reason };
}

export const vString: Checker = (value) =>
  typeof value === 'string' ? null : fail('expected string');

export const vBoolean: Checker = (value) =>
  typeof value === 'boolean' ? null : fail('expected boolean');

export const vFiniteNumber: Checker = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? null : fail('expected finite number');

export const vUnknownRecord: Checker = (value) =>
  isPlainRecord(value) ? null : fail('expected object');

export function vLiteral(expected: string | number | boolean): Checker {
  const msg = `expected ${JSON.stringify(expected)}`;
  return (value) => (value === expected ? null : fail(msg));
}

export function vOneOf(allowed: readonly string[]): Checker {
  const set = new Set<string>(allowed);
  const msg = `expected one of ${allowed.join('|')}`;
  return (value) => (typeof value === 'string' && set.has(value) ? null : fail(msg));
}

export function vOptional(checker: Checker): Checker {
  return (value) => (value === undefined ? null : checker(value));
}

export function vNullable(checker: Checker): Checker {
  return (value) => (value === null ? null : checker(value));
}

export function vArray(item: Checker): Checker {
  return (value) => {
    if (!Array.isArray(value)) {
      return fail('expected array');
    }
    for (let i = 0; i < value.length; i++) {
      const err = item(value[i]);
      if (err) {
        return withSegment(err, `[${i}]`);
      }
    }
    return null;
  };
}

export function vRecord(val: Checker): Checker {
  return (value) => {
    if (!isPlainRecord(value)) {
      return fail('expected object');
    }
    for (const [k, v] of Object.entries(value)) {
      const err = val(v);
      if (err) {
        return withSegment(err, `.${k}`);
      }
    }
    return null;
  };
}

export function vObject(shape: Readonly<Record<string, Checker>>): Checker {
  const entries = Object.entries(shape);
  return (value) => {
    if (!isPlainRecord(value)) {
      return fail('expected object');
    }
    for (const [key, checker] of entries) {
      const err = checker(value[key]);
      if (err) {
        return withSegment(err, `.${key}`);
      }
    }
    return null;
  };
}
