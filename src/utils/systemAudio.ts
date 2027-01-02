import { Platform } from 'obsidian'

export type SystemAudioResult =
  | { status: 'live'; stream: MediaStream }
  | { status: 'unsupported' }
  | { status: 'canceled' }
  | { status: 'unavailable'; reason: string }

type DisplayMediaFrame = {
  processId: number
  routingId: number
}

type DesktopCapturerSource = {
  id: string
  name?: string
}

type DesktopCapturer = {
  getSources: (options: {
    types: string[]
    thumbnailSize?: { width: number; height: number }
  }) => Promise<DesktopCapturerSource[]>
}

type DisplayMediaStreams = {
  video?: DisplayMediaFrame | DesktopCapturerSource
  audio?: 'loopback'
}

type DisplayMediaHandler = (
  request: { frame: DisplayMediaFrame | null; userGesture?: boolean },
  callback: (streams: DisplayMediaStreams) => void,
) => void

type DisplayMediaSession = {
  setDisplayMediaRequestHandler: (handler: DisplayMediaHandler | null) => void
}

type DisplayMediaHost = {
  mainFrame: DisplayMediaFrame
  session: DisplayMediaSession
}

type ElectronRemote = {
  getCurrentWebContents?: () => DisplayMediaHost | null | undefined
  desktopCapturer?: DesktopCapturer
  getBuiltin?: (name: string) => unknown
}

type ElectronLike = {
  remote?: ElectronRemote
}

type WindowWithRequire = Window & {
  require?: (id: string) => unknown
}

type CaptureAttemptResult =
  | { status: 'live'; stream: MediaStream }
  | { status: 'canceled' }
  | { status: 'ended-audio' }
  | { status: 'no-audio' }
  | { status: 'permission-denied' }
  | { status: 'error' }

const DISPLAY_AUDIO_CONSTRAINTS: DisplayMediaStreamOptions[] = [
  { video: true, audio: true },
  {
    video: true,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  },
  { video: { width: 1, height: 1 }, audio: true },
]

let isRequestingSystemAudio = false

function getPermissionHint(): string {
  if (Platform.isMacOS) {
    return 'System audio permission is required in macOS System Settings > Privacy & Security > Screen & System Audio Recording (restart Obsidian after enabling).'
  }
  return 'System audio loopback is unavailable on this device.'
}

function getErrorName(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const { name } = error as { name?: unknown }
    return typeof name === 'string' ? name : undefined
  }
  return undefined
}

function stopTracks(tracks: MediaStreamTrack[]): void {
  for (const track of tracks) {
    track.stop()
  }
}

function resolveElectronRemote(): ElectronRemote | undefined {
  if (typeof window === 'undefined') return undefined
  const req = (window as WindowWithRequire).require
  if (typeof req !== 'function') return undefined

  try {
    const electron = req('electron') as ElectronLike | undefined
    if (electron?.remote) return electron.remote
  } catch {
    // Try @electron/remote next.
  }

  try {
    const remote = req('@electron/remote') as ElectronRemote | undefined
    if (remote) return remote
  } catch {
    return undefined
  }

  return undefined
}

function resolveDesktopCapturer(
  remote: ElectronRemote,
): DesktopCapturer | undefined {
  if (typeof remote.desktopCapturer?.getSources === 'function') {
    return remote.desktopCapturer
  }
  try {
    const builtin = remote.getBuiltin?.('desktopCapturer') as
      | DesktopCapturer
      | undefined
    if (typeof builtin?.getSources === 'function') return builtin
  } catch {
    return undefined
  }
  return undefined
}

function isMatchingFrame(
  frame: DisplayMediaFrame | null,
  mainFrame: DisplayMediaFrame,
): frame is DisplayMediaFrame {
  return (
    frame !== null &&
    frame.processId === mainFrame.processId &&
    frame.routingId === mainFrame.routingId
  )
}

async function requestLoopbackStream(
  host: DisplayMediaHost,
  constraints: DisplayMediaStreamOptions,
  resolveVideo: (
    frame: DisplayMediaFrame,
  ) => Promise<DisplayMediaFrame | DesktopCapturerSource | null>,
  isStopped: () => boolean,
): Promise<CaptureAttemptResult> {
  const { session, mainFrame } = host
  let stream: MediaStream | undefined

  try {
    let answered = false
    const handler: DisplayMediaHandler = (request, callback) => {
      const reply = (streams: DisplayMediaStreams) => {
        if (answered) return
        answered = true
        try {
          callback(streams)
        } catch {
          // Request may already be canceled.
        }
      }

      if (!isMatchingFrame(request.frame, mainFrame) || answered) {
        reply({})
        return
      }

      const frame = request.frame
      resolveVideo(frame)
        .then((video) => {
          if (!video) {
            reply({})
            return
          }
          reply({ video, audio: 'loopback' })
        })
        .catch(() => {
          reply({})
        })
    }

    session.setDisplayMediaRequestHandler(handler)
    stream = await navigator.mediaDevices.getDisplayMedia(constraints)
  } catch (error) {
    if (isStopped()) return { status: 'canceled' }
    if (getErrorName(error) === 'NotAllowedError') {
      return { status: 'permission-denied' }
    }
    return { status: 'error' }
  } finally {
    try {
      session.setDisplayMediaRequestHandler(null)
    } catch {
      // Ignore cleanup errors if the session was torn down.
    }
  }

  for (const track of stream.getVideoTracks()) {
    track.stop()
    stream.removeTrack(track)
  }

  const audioTracks = stream.getAudioTracks()
  if (isStopped()) {
    stopTracks(audioTracks)
    return { status: 'canceled' }
  }

  if (audioTracks.some((track) => track.readyState === 'live')) {
    return { status: 'live', stream }
  }

  stopTracks(audioTracks)
  return audioTracks.length > 0
    ? { status: 'ended-audio' }
    : { status: 'no-audio' }
}

/**
 * Captures desktop system audio loopback via Electron's display media handler.
 * Returns `unsupported` on mobile and `unavailable` when loopback cannot start.
 */
export async function openSystemAudio(
  isStopped: () => boolean,
): Promise<SystemAudioResult> {
  if (!Platform.isDesktop) {
    return { status: 'unsupported' }
  }

  const remote = resolveElectronRemote()
  const host = (() => {
    try {
      return remote?.getCurrentWebContents?.()
    } catch {
      return undefined
    }
  })()

  if (
    !remote ||
    !host?.mainFrame ||
    typeof host.session?.setDisplayMediaRequestHandler !== 'function' ||
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.getDisplayMedia !== 'function'
  ) {
    return {
      status: 'unavailable',
      reason:
        'Desktop system audio capture is not supported in this version of Obsidian.',
    }
  }

  if (isRequestingSystemAudio) {
    return {
      status: 'unavailable',
      reason: 'System audio capture is already in progress.',
    }
  }

  isRequestingSystemAudio = true
  try {
    for (const constraints of DISPLAY_AUDIO_CONSTRAINTS) {
      if (isStopped()) return { status: 'canceled' }
      const result = await requestLoopbackStream(
        host,
        constraints,
        async (frame) => frame,
        isStopped,
      )
      if (result.status === 'live' || result.status === 'canceled') {
        return result
      }
      if (
        result.status === 'ended-audio' ||
        result.status === 'permission-denied'
      ) {
        return { status: 'unavailable', reason: getPermissionHint() }
      }
    }

    if (isStopped()) return { status: 'canceled' }
    const desktopCapturer = resolveDesktopCapturer(remote)
    if (desktopCapturer) {
      const result = await requestLoopbackStream(
        host,
        DISPLAY_AUDIO_CONSTRAINTS[0],
        async () => {
          const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: 0, height: 0 },
          })
          return sources[0] ?? null
        },
        isStopped,
      )
      if (result.status === 'live' || result.status === 'canceled') {
        return result
      }
    }

    return { status: 'unavailable', reason: getPermissionHint() }
  } finally {
    isRequestingSystemAudio = false
  }
}
