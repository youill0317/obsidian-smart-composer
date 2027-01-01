import { Platform } from 'obsidian'

import { openSystemAudio } from './systemAudio'

type FakeTrack = {
  readyState: 'live' | 'ended'
  stop: jest.Mock
}

type FakeStream = {
  getVideoTracks: jest.Mock<FakeTrack[]>
  getAudioTracks: jest.Mock<FakeTrack[]>
  removeTrack: jest.Mock
}

type DisplayMediaRequest = {
  frame: { processId: number; routingId: number } | null
  userGesture?: boolean
}

type DisplayMediaHandler = (
  request: DisplayMediaRequest,
  callback: (streams: { video?: unknown; audio?: 'loopback' }) => void,
) => void

function createTrack(readyState: 'live' | 'ended' = 'live'): FakeTrack {
  return {
    readyState,
    stop: jest.fn(),
  }
}

function createFakeStream(
  videoTracks: FakeTrack[],
  audioTracks: FakeTrack[],
): FakeStream {
  let videos = [...videoTracks]
  const audios = [...audioTracks]
  return {
    getVideoTracks: jest.fn(() => [...videos]),
    getAudioTracks: jest.fn(() => [...audios]),
    removeTrack: jest.fn((track: FakeTrack) => {
      videos = videos.filter((other) => other !== track)
    }),
  }
}

describe('openSystemAudio', () => {
  const originalWindow = (globalThis as { window?: unknown }).window
  const originalNavigator = (globalThis as { navigator?: unknown }).navigator
  const originalIsDesktop = Platform.isDesktop
  const originalIsMacOS = Platform.isMacOS

  let activeHandler: DisplayMediaHandler | null = null
  const mainFrame = { processId: 10, routingId: 20 }
  let setDisplayMediaRequestHandler: jest.Mock
  let getDisplayMedia: jest.Mock
  let getSources: jest.Mock

  function setupElectron(options?: {
    withHandler?: boolean
    withDesktopCapturer?: boolean
    remoteModule?: 'electron' | '@electron/remote'
  }) {
    const withHandler = options?.withHandler ?? true
    const withDesktopCapturer = options?.withDesktopCapturer ?? false
    const remoteModule = options?.remoteModule ?? 'electron'

    setDisplayMediaRequestHandler = jest.fn(
      (handler: DisplayMediaHandler | null) => {
        activeHandler = handler
      },
    )
    getSources = jest.fn().mockResolvedValue([{ id: 'screen:1:0' }])
    getDisplayMedia = jest.fn()

    const remote = {
      getCurrentWebContents: jest.fn(() => ({
        mainFrame,
        session: withHandler ? { setDisplayMediaRequestHandler } : {},
      })),
      ...(withDesktopCapturer ? { desktopCapturer: { getSources } } : {}),
    }

    const req = jest.fn((id: string) => {
      if (remoteModule === 'electron' && id === 'electron') {
        return { remote }
      }
      if (remoteModule === '@electron/remote' && id === '@electron/remote') {
        return remote
      }
      throw new Error(`Module not found: ${id}`)
    })

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { require: req },
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { mediaDevices: { getDisplayMedia } },
    })

    return { req }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    activeHandler = null
    Platform.isDesktop = true
    Platform.isMacOS = false
  })

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    Platform.isMacOS = originalIsMacOS
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: originalWindow,
      })
    }
    if (originalNavigator === undefined) {
      delete (globalThis as { navigator?: unknown }).navigator
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: originalNavigator,
      })
    }
  })

  it('returns unsupported on mobile without touching Electron or getDisplayMedia', async () => {
    const { req } = setupElectron()
    Platform.isDesktop = false

    const result = await openSystemAudio(() => false)

    expect(result).toEqual({ status: 'unsupported' })
    expect(req).not.toHaveBeenCalled()
    expect(getDisplayMedia).not.toHaveBeenCalled()
  })

  it('returns unavailable when Electron remote or display media APIs are missing', async () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {},
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {},
    })

    await expect(openSystemAudio(() => false)).resolves.toEqual({
      status: 'unavailable',
      reason:
        'Desktop system audio capture is not supported in this version of Obsidian.',
    })

    setupElectron({ withHandler: false })
    await expect(openSystemAudio(() => false)).resolves.toEqual({
      status: 'unavailable',
      reason:
        'Desktop system audio capture is not supported in this version of Obsidian.',
    })
  })

  it('grants loopback only for mainFrame, removes video tracks, and clears the handler', async () => {
    setupElectron({ remoteModule: '@electron/remote' })
    const videoTrack = createTrack('live')
    const audioTrack = createTrack('live')
    const stream = createFakeStream([videoTrack], [audioTrack])

    const mismatchedCallback = jest.fn()
    const matchedCallback = jest.fn()

    getDisplayMedia.mockImplementationOnce(async () => {
      if (!activeHandler) throw new Error('Expected display media handler')
      activeHandler(
        { frame: { processId: 99, routingId: 20 } },
        mismatchedCallback,
      )
      await Promise.resolve()
      expect(mismatchedCallback).toHaveBeenCalledWith({})

      // Reset via a second request by verifying the first denial happened
      // cleanly without affecting the next call.
      return stream
    })

    const firstResult = await openSystemAudio(() => false)
    expect(firstResult).toEqual({ status: 'live', stream })
    expect(videoTrack.stop).toHaveBeenCalledTimes(1)
    expect(stream.removeTrack).toHaveBeenCalledWith(videoTrack)
    expect(audioTrack.stop).not.toHaveBeenCalled()
    expect(setDisplayMediaRequestHandler).toHaveBeenLastCalledWith(null)
    expect(activeHandler).toBeNull()

    const stream2 = createFakeStream([createTrack('live')], [createTrack()])
    getDisplayMedia.mockImplementationOnce(async () => {
      if (!activeHandler) throw new Error('Expected display media handler')
      activeHandler({ frame: mainFrame }, matchedCallback)
      await Promise.resolve()
      return stream2
    })

    const secondResult = await openSystemAudio(() => false)
    expect(secondResult).toEqual({ status: 'live', stream: stream2 })
    expect(matchedCallback).toHaveBeenCalledWith({
      video: mainFrame,
      audio: 'loopback',
    })
    expect(activeHandler).toBeNull()
  })

  it('returns macOS permission hint immediately on ended audio track without retrying', async () => {
    Platform.isMacOS = true
    setupElectron({ withDesktopCapturer: true })
    const videoTrack = createTrack('live')
    const endedAudioTrack = createTrack('ended')
    const stream = createFakeStream([videoTrack], [endedAudioTrack])
    getDisplayMedia.mockResolvedValue(stream)

    const result = await openSystemAudio(() => false)

    expect(result).toEqual({
      status: 'unavailable',
      reason:
        'System audio permission is required in macOS System Settings > Privacy & Security > Screen & System Audio Recording (restart Obsidian after enabling).',
    })
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(getSources).not.toHaveBeenCalled()
    expect(videoTrack.stop).toHaveBeenCalledTimes(1)
    expect(endedAudioTrack.stop).toHaveBeenCalledTimes(1)
    expect(activeHandler).toBeNull()
  })

  it('stops retrying immediately on NotAllowedError', async () => {
    Platform.isMacOS = true
    setupElectron({ withDesktopCapturer: true })
    const deniedError = new Error('Permission denied')
    deniedError.name = 'NotAllowedError'
    getDisplayMedia.mockRejectedValue(deniedError)

    const result = await openSystemAudio(() => false)

    expect(result.status).toBe('unavailable')
    if (result.status === 'unavailable') {
      expect(result.reason).toContain('Screen & System Audio Recording')
    }
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(getSources).not.toHaveBeenCalled()
    expect(activeHandler).toBeNull()
  })

  it('retries alternate constraint shapes and falls back to desktopCapturer.getSources', async () => {
    setupElectron({ withDesktopCapturer: true })
    const videoTrack = createTrack('live')
    const audioTrack = createTrack('live')
    const fallbackStream = createFakeStream([videoTrack], [audioTrack])

    const emptyStream = createFakeStream([createTrack('live')], [])
    getDisplayMedia
      .mockRejectedValueOnce(new Error('Invalid capture constraints'))
      .mockResolvedValueOnce(emptyStream)
      .mockRejectedValueOnce(new Error('Constraint failed'))
      .mockImplementationOnce(async () => {
        if (!activeHandler) throw new Error('Expected display media handler')
        const granted = jest.fn()
        activeHandler({ frame: mainFrame }, granted)
        await Promise.resolve()
        await Promise.resolve()
        expect(granted).toHaveBeenCalledWith({
          video: { id: 'screen:1:0' },
          audio: 'loopback',
        })
        return fallbackStream
      })

    const result = await openSystemAudio(() => false)

    expect(result).toEqual({ status: 'live', stream: fallbackStream })
    expect(getDisplayMedia).toHaveBeenCalledTimes(4)
    expect(getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 0, height: 0 },
    })
    expect(activeHandler).toBeNull()
  })

  it('stops tracks and returns canceled when stopped while getDisplayMedia is pending', async () => {
    setupElectron()
    let stopped = false
    const videoTrack = createTrack('live')
    const audioTrack = createTrack('live')
    const stream = createFakeStream([videoTrack], [audioTrack])

    getDisplayMedia.mockImplementationOnce(async () => {
      stopped = true
      return stream
    })

    const result = await openSystemAudio(() => stopped)

    expect(result).toEqual({ status: 'canceled' })
    expect(videoTrack.stop).toHaveBeenCalledTimes(1)
    expect(audioTrack.stop).toHaveBeenCalledTimes(1)
    expect(activeHandler).toBeNull()
  })
})
