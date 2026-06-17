/**
 * Error model for Krikos, the identity registry and lifecycle manager for fleets of Massive
 * Intelligence (IM) agents and non-human entities (NHE).
 *
 * Krikos throws exactly one error class so that host applications can catch and branch on a
 * single type, then dispatch on the stable machine-readable {@link KrikosError.code}. New codes
 * may be added in minor versions, so consumers must treat the code space as open and fall back
 * gracefully on codes they do not recognize.
 *
 * @packageDocumentation
 */

/**
 * The only error type thrown by Krikos.
 *
 * Invariants:
 * - `name` is always the literal string `'KrikosError'`, safe for cross-realm checks where
 *   `instanceof` fails (multiple bundles, workers, iframes).
 * - `code` is a stable, machine-readable, SCREAMING_SNAKE identifier prefixed with `ERR_`.
 *   It never changes meaning across versions, although new codes may appear in minors.
 * - `message` is human-readable English prose intended for logs, never for parsing.
 *
 * @example
 * ```ts
 * try {
 *   krikos.activate(id);
 * } catch (error) {
 *   if (error instanceof KrikosError && error.code === 'ERR_INVALID_TRANSITION') {
 *     // The agent cannot move to active from its current lifecycle state.
 *   }
 * }
 * ```
 */
export class KrikosError extends Error {
  /**
   * Stable machine-readable error code, for example `'ERR_INVALID_TRANSITION'`.
   *
   * Branch on this field, never on `message`. The code space is minor-extensible.
   */
  readonly code: string;

  /**
   * @param message - Human-readable description of what went wrong and how to fix it.
   * @param code - Stable machine-readable code, see {@link KrikosError.code}.
   */
  constructor(message: string, code: string) {
    super(message);
    this.name = 'KrikosError';
    this.code = code;
  }

  /**
   * Builds a {@link KrikosError} with code `'ERR_INVALID_INPUT'`.
   *
   * Used for every caller-side contract violation: an agent with no name, an empty capability
   * name, a non-finite expiration timestamp, a capability action that is not a string, and any
   * other input the type system cannot reject for untyped JavaScript callers.
   *
   * @param message - Human-readable description of the invalid input.
   * @returns A new error instance, never thrown by this factory itself.
   */
  static invalid(message: string): KrikosError {
    return new KrikosError(message, 'ERR_INVALID_INPUT');
  }

  /**
   * Builds a {@link KrikosError} with code `'ERR_NOT_FOUND'`.
   *
   * Used when a caller references an agent by id that the registry does not hold, for example
   * activating an id that was never issued.
   *
   * @param message - Human-readable description of what was not found.
   * @returns A new error instance, never thrown by this factory itself.
   */
  static notFound(message: string): KrikosError {
    return new KrikosError(message, 'ERR_NOT_FOUND');
  }

  /**
   * Builds a {@link KrikosError} with code `'ERR_INVALID_TRANSITION'`.
   *
   * Used when a lifecycle operation is requested from a state that does not allow it, for
   * example resuming an agent that was revoked, or activating one that is archived. The
   * registry stays consistent; the offending transition is rejected whole.
   *
   * @param message - Human-readable description of the illegal transition.
   * @returns A new error instance, never thrown by this factory itself.
   */
  static transition(message: string): KrikosError {
    return new KrikosError(message, 'ERR_INVALID_TRANSITION');
  }

  /**
   * Builds a {@link KrikosError} with code `'ERR_CONFLICT'`.
   *
   * Used when an operation collides with existing state, for example issuing an agent with an
   * explicit id that is already registered.
   *
   * @param message - Human-readable description of the conflict.
   * @returns A new error instance, never thrown by this factory itself.
   */
  static conflict(message: string): KrikosError {
    return new KrikosError(message, 'ERR_CONFLICT');
  }

  /**
   * Builds a {@link KrikosError} with code `'ERR_LIMIT_REACHED'`.
   *
   * Used when an operation would exceed a configured bound, for example issuing past
   * `maxAgents`. The registry stays consistent; the offending write is rejected whole.
   *
   * @param message - Human-readable description of the limit that was hit.
   * @returns A new error instance, never thrown by this factory itself.
   */
  static limit(message: string): KrikosError {
    return new KrikosError(message, 'ERR_LIMIT_REACHED');
  }
}
