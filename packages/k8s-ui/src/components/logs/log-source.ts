/**
 * Identifies which run the viewer is showing.
 *
 * The lines, the failure and the end notice are three separate pieces of state
 * that all describe one thing: a container, and whether we are reading the run
 * that is alive or the one before it. Nothing recorded which, so switching
 * between them left one run's state sitting over another's. Every symptom of
 * that had to be chased separately: the wrong run's lines on screen, a finished
 * fetch's error hiding live output, a notice about a stream that had already
 * been replaced.
 *
 * Keying all of it to a source turns those into one rule. State belongs to the
 * source it came from, and a late answer from a source we have left is dropped
 * rather than shown.
 */
export interface LogSource {
  /** Namespaced pod the container belongs to. Two pods can name a container
   *  the same, so the container alone does not identify a source. */
  namespace: string
  pod: string
  container: string
  /** True while reading the run before the current one. */
  previous: boolean
}

/**
 * Stable identity for a source. Compare these, never the object.
 *
 * Joined with "/" because none of the parts can contain one: namespace, pod
 * and container names are DNS labels, and the run is one of two literals. A
 * separator the parts could contain would let two different sources collide.
 */
export function logSourceKey(source: LogSource): string {
  return [
    source.previous ? 'previous' : 'current',
    source.namespace,
    source.pod,
    source.container,
  ].join('/')
}

export function sameLogSource(a: LogSource, b: LogSource): boolean {
  return logSourceKey(a) === logSourceKey(b)
}

/**
 * Whether an answer that has just arrived still belongs on screen.
 *
 * Requests are not cancelled when the reader switches run, so a slow one can
 * land after a faster one from a source they have since moved away from.
 * Without this the older answer wins purely by arriving last.
 */
export function isStaleAnswer(answeredFor: LogSource, showing: LogSource): boolean {
  return !sameLogSource(answeredFor, showing)
}
