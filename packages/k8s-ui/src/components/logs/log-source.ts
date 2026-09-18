/**
 * Identifies which run the viewer is showing.
 *
 * The lines, the failure and the end notice all describe one thing: a
 * container of a pod, and whether the run being read is the live one or the
 * one before it. Keying them to that identity is what lets the viewer drop
 * anything belonging to a run the reader has left, rather than letting it sit
 * over the run they are on.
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
