import { useState, useEffect, useCallback, useRef } from 'react'
import { parseLogLine, parseLogRange } from '../../utils/log-format'
import { triggerDownload } from '../../utils/download'
import { useLogBuffer } from './useLogBuffer'
import { useLogStream } from './useLogStream'
import { ContainerSelect, LogRangeSelect } from './LogToolbarSelects'
import { LogCore } from './LogCore'
import { isStaleAnswer, logSourceKey, type LogSource } from './log-source'
import { placeStreamNotice, streamNoticeHeadline } from './stream-notice'
import type { LogExportPayload } from '../../utils/log-export'
import type { LogPalette } from './log-palette'
import { Tooltip } from '../ui/Tooltip'
import { useToast } from '../ui/Toast'

export interface LogsFetchParams {
  container: string
  tailLines?: number
  sinceSeconds?: number
  previous?: boolean
}

export interface LogsViewerProps {
  namespace: string
  podName: string
  containers: string[]
  initialContainer?: string
  /** Called to fetch logs. Return value is { [containerName]: rawLogText } */
  fetchLogs: (params: LogsFetchParams) => Promise<{ [container: string]: string }>
  /** If provided, the stream button is enabled. Called to open an SSE connection. */
  createStream?: (params: Omit<LogsFetchParams, 'previous'>) => EventSource
  /** Override the download mechanism (e.g. for desktop apps where blob URLs fail). */
  overrideDownload?: (content: string, mime: string, filename: string) => void
  /** Force dark mode on the logs container (default: true) */
  forceDark?: boolean
  /**
   * Open the stream automatically on mount (and on container switch) instead of
   * loading a static snapshot. The user can still Stop, and a manual Stop is not
   * re-armed. Requires `createStream`. Default: false.
   */
  autoStream?: boolean
}

export function LogsViewer({
  namespace: _namespace,
  podName,
  containers,
  initialContainer,
  fetchLogs,
  createStream,
  overrideDownload,
  forceDark,
  autoStream = false,
}: LogsViewerProps) {
  const [selectedContainer, setSelectedContainer] = useState(initialContainer || containers[0] || '')
  const [isLoading, setIsLoading] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [fetchErrorTone, setFetchErrorTone] = useState<'failure' | 'state'>('failure')
  const [logRange, setLogRange] = useState('500')
  const [showPrevious, setShowPrevious] = useState(false)
  const { showError, showSuccess } = useToast()

  // Everything below belongs to this source. When it changes, all of it goes.
  const source: LogSource = { namespace: _namespace, pod: podName, container: selectedContainer, previous: showPrevious }
  const sourceKey = logSourceKey(source)
  const sourceRef = useRef(source)
  sourceRef.current = source

  const { tailLines, sinceSeconds } = parseLogRange(logRange)
  const { entries, append, set, clear } = useLogBuffer()
  // Whether this source ever delivered a line. The buffer cannot answer that:
  // it is also empty right after the reader hits Clear.
  const everReceivedRef = useRef(false)
  // Bumped by every load and by a source switch; an answer whose number is no
  // longer current has been superseded.
  const loadGenRef = useRef(0)
  if (entries.length > 0) everReceivedRef.current = true
  const { isStreaming, streamError, streamEnded, connecting, startStreaming, stopStreaming, resetStream } = useLogStream()

  // Following and reading the previous run are mutually exclusive: a container
  // that already exited cannot be followed. Without this the auto-stream
  // re-arms after the previous-run fetch, clears the buffer and refills it
  // from the current run, leaving the checkbox ticked over the wrong logs.
  const willAutoStream = autoStream && !!createStream && !showPrevious
  // Tracks the container we've already auto-started for, so re-renders don't
  // re-open the stream, and a container switch arms a fresh auto-start.
  const autoStartedForRef = useRef<string | null>(null)
  // Once the user explicitly Stops, don't auto-resume for this viewer's lifetime.
  const userStoppedRef = useRef(false)

  const loadLogs = useCallback(async () => {
    if (!selectedContainer) return
    const askedFor: LogSource = { namespace: _namespace, pod: podName, container: selectedContainer, previous: showPrevious }
    // Two requests for one source are equally current by source alone, so a
    // range change or refresh while one is in flight could let the older
    // answer land last and win.
    const gen = ++loadGenRef.current
    const superseded = () => gen !== loadGenRef.current || isStaleAnswer(askedFor, sourceRef.current)
    setIsLoading(true)
    setFetchError(null)
    setFetchErrorTone('failure')
    try {
      const data = await fetchLogs({ container: selectedContainer, tailLines, sinceSeconds, previous: showPrevious })
      if (superseded()) return
      const logText = data[selectedContainer] ?? Object.values(data)[0] ?? ''
      set(logText.split('\n').filter(Boolean).map(line => {
        const { timestamp, content } = parseLogLine(line)
        return { timestamp, content, container: selectedContainer }
      }))
    } catch (err) {
      if (superseded()) return
      console.error('Failed to fetch logs:', err)
      // 404/410 mean the cluster has nothing to give, not that Radar broke.
      const status = (err as { status?: number } | null)?.status
      setFetchErrorTone(status === 404 || status === 410 || status === 503 ? 'state' : 'failure')
      setFetchError(err instanceof Error ? err.message : 'Failed to fetch logs')
    } finally {
      if (!superseded()) setIsLoading(false)
    }
  }, [_namespace, podName, selectedContainer, tailLines, sinceSeconds, showPrevious, fetchLogs, set])

  // Switching run discards the run we left, in full. Leaving any of it behind
  // is what put one run's error, lines or notice over another's.
  //
  // Declared before the effect that loads, because effects run in order and
  // this one must not undo the load that follows it. Clearing the flag after
  // that load has set it means the spinner never appears at all.
  useEffect(() => {
    loadGenRef.current++
    resetStream()
    clear()
    setIsLoading(false)
    setFetchError(null)
    setFetchErrorTone('failure')
    everReceivedRef.current = false
    autoStartedForRef.current = null
  }, [sourceKey, resetStream, clear])

  // When auto-streaming the stream supplies the initial tail, so the static
  // snapshot fetch is skipped to avoid a redundant request and a flash of
  // snapshot content before the stream takes over. If the user has Stopped we
  // won't auto-start, so fall back to the snapshot — otherwise a container
  // switch would keep showing the previous container's lines.
  useEffect(() => {
    if (!willAutoStream || userStoppedRef.current) loadLogs()
  }, [loadLogs, willAutoStream])

  // If auto-stream turns off while a stream is open (e.g. the pod went
  // terminal), stop following so live appends don't race the snapshot.
  const prevWillAutoStreamRef = useRef(willAutoStream)
  useEffect(() => {
    if (prevWillAutoStreamRef.current && !willAutoStream && isStreaming) stopStreaming()
    prevWillAutoStreamRef.current = willAutoStream
  }, [willAutoStream, isStreaming, stopStreaming])

  const handleStartStreaming = useCallback(() => {
    if (!createStream) return
    // A failure from the run we just left must not outlive it. Without this the
    // stream delivers lines into a buffer the reader never sees, because the
    // old fetch error is still holding the body.
    setFetchError(null)
    // The stream replays the last N lines (TailLines + Follow); clear first so
    // they don't duplicate lines already in the buffer (the snapshot on the
    // manual path, or an earlier stream on restart).
    clear()
    startStreaming(
      () => createStream({ container: selectedContainer, tailLines: 100, sinceSeconds }),
      {
        onLog: (data: any) => append({
          timestamp: data.timestamp || '',
          content: data.content || '',
          container: data.container || selectedContainer,
        }),
      },
      'Log stream connection failed',
    )
  }, [createStream, startStreaming, selectedContainer, sinceSeconds, append, clear])

  const handleStopStreaming = useCallback(() => {
    userStoppedRef.current = true
    stopStreaming()
  }, [stopStreaming])

  useEffect(() => {
    if (!willAutoStream || !selectedContainer) return
    if (userStoppedRef.current) return
    if (autoStartedForRef.current === selectedContainer) return
    autoStartedForRef.current = selectedContainer
    handleStartStreaming()
    // Reset the arm latch on teardown so a re-run re-streams — without this,
    // React Strict Mode's mount→unmount→mount closes the stream but the latch
    // stays set, leaving the viewer static.
    return () => { autoStartedForRef.current = null }
  }, [willAutoStream, selectedContainer, handleStartStreaming])

  const downloadLogs = useCallback(({ content, mime, extension }: LogExportPayload) => {
    const filename = `${podName}-${selectedContainer}-logs.${extension}`
    try {
      triggerDownload(content, mime, filename, overrideDownload)
      if (!overrideDownload) {
        showSuccess('Log download started', `Saving ${filename}. Check your browser Downloads.`)
      }
    } catch (err) {
      showError('Failed to download logs', err instanceof Error ? err.message : 'Unknown download error')
    }
  }, [podName, selectedContainer, overrideDownload, showError, showSuccess])

  const renderToolbarExtra = ({ isDark, palette }: { isDark: boolean; palette: LogPalette }) => (
    <>
      <ContainerSelect containers={containers} value={selectedContainer} onChange={setSelectedContainer} isDark={isDark} />

      <Tooltip content={isStreaming ? 'Stop streaming to view the previous instance' : "Show logs from the pod's previous instance (if it was restarted). Useful for troubleshooting crashed containers."} position="bottom">
        <label className={`flex items-center gap-1.5 text-xs ${palette.textSecondary} ${isStreaming ? 'opacity-50 cursor-not-allowed' : ''}`}>
          <input
            type="checkbox"
            checked={showPrevious}
            onChange={(e) => setShowPrevious(e.target.checked)}
            disabled={isStreaming}
            className={`w-3 h-3 rounded ${palette.borderLight} ${palette.elevatedBg} text-blue-500 focus:ring-blue-500 focus:ring-offset-0`}
          />
          <span className={`border-b border-dotted ${isDark ? 'border-slate-500' : 'border-slate-400'}`}>Previous</span>
        </label>
      </Tooltip>

      <LogRangeSelect value={logRange} onChange={setLogRange} isDark={isDark} disabled={isStreaming} />
    </>
  )

  // While the auto-stream is opening (before it first settles), show the
  // loading state rather than the empty-logs placeholder.
  const isConnecting = willAutoStream && connecting && entries.length === 0

  const streamNotice = showPrevious
    ? { body: null, banner: null }
    : placeStreamNotice(streamError, streamEnded, entries.length > 0)
  const bodyNotice = streamNotice.body
    ? [streamNoticeHeadline(streamNotice.body.tone, everReceivedRef.current), streamNotice.body.detail].filter(Boolean).join(' ')
    : null
  const bannerNotice = streamNotice.banner
    ? {
        headline: streamNoticeHeadline(streamNotice.banner.tone, true),
        detail: streamNotice.banner.detail,
        tone: streamNotice.banner.tone === 'ended' ? ('state' as const) : ('failure' as const),
      }
    : null

  return (
    <LogCore
      entries={entries}
      isLoading={isLoading || isConnecting}
      errorMessage={fetchError || bodyNotice}
      errorTone={fetchError ? fetchErrorTone : streamNotice.body?.tone === 'ended' ? 'state' : 'failure'}
      notice={bannerNotice}
      isStreaming={isStreaming}
      onStartStream={createStream && !showPrevious ? handleStartStreaming : undefined}
      onStopStream={handleStopStreaming}
      onRefresh={loadLogs}
      onDownload={downloadLogs}
      onClear={clear}
      toolbarExtra={renderToolbarExtra}
      forceDark={forceDark}
    />
  )
}
