import { openMicrophone } from '../../utils/microphone'
import { openSystemAudio } from '../../utils/systemAudio'

import { AudioRecorder } from './audioUtils'

jest.mock('../../utils/microphone', () => ({
  openMicrophone: jest.fn(),
}))

jest.mock('../../utils/systemAudio', () => ({
  openSystemAudio: jest.fn(),
}))

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  mimeType = 'audio/webm'
  state: RecordingState = 'inactive'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null

  constructor(public readonly stream?: MediaStream) {
    FakeMediaRecorder.instances.push(this)
  }

  start() {
    this.state = 'recording'
  }

  stop() {
    this.state = 'inactive'
    void Promise.resolve().then(() => {
      this.emit('.')
      this.onstop?.()
    })
  }

  emit(data: string) {
    this.ondataavailable?.({ data: new Blob([data]) })
  }
}

type FakeTrack = {
  readyState: 'live' | 'ended'
  stop: jest.Mock
  addEventListener: jest.Mock
  removeEventListener: jest.Mock
  triggerEnded: () => void
}

function createFakeTrack(): FakeTrack {
  const listeners = new Map<string, Set<() => void>>()
  const track: FakeTrack = {
    readyState: 'live',
    stop: jest.fn(),
    addEventListener: jest.fn((event: string, listener: () => void) => {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(listener)
    }),
    removeEventListener: jest.fn((event: string, listener: () => void) => {
      listeners.get(event)?.delete(listener)
    }),
    triggerEnded: () => {
      track.readyState = 'ended'
      for (const listener of [...(listeners.get('ended') ?? [])]) {
        listener()
      }
    },
  }
  return track
}

function createFakeStream(audioTracks: FakeTrack[]): MediaStream {
  return {
    getTracks: () => audioTracks,
    getAudioTracks: () => audioTracks,
  } as unknown as MediaStream
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  state: AudioContextState = 'running'
  onstatechange: (() => void) | null = null
  destination = { kind: 'speakers' }
  destinationTrack = createFakeTrack()
  createdDestination = {
    channelCount: 2,
    stream: createFakeStream([this.destinationTrack]),
  }
  sourceNodes: {
    stream: MediaStream
    connect: jest.Mock
    disconnect: jest.Mock
  }[] = []
  resume = jest.fn(async () => {
    this.state = 'running'
  })
  close = jest.fn(async () => {
    this.state = 'closed'
  })

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  createMediaStreamDestination() {
    return this.createdDestination
  }

  createMediaStreamSource(stream: MediaStream) {
    const node = {
      stream,
      connect: jest.fn(),
      disconnect: jest.fn(),
    }
    this.sourceNodes.push(node)
    return node
  }
}

const originalRecorder = globalThis.MediaRecorder
const originalAudioContext = (globalThis as { AudioContext?: unknown })
  .AudioContext
const track = { stop: jest.fn() }
const onPart = jest.fn((_segment: number, _part: number, _data: Blob) => {})
const onWarning = jest.fn((_message: string) => {})
const onSourcesChanged = jest.fn(
  (_sources: { microphone: boolean; systemAudio: boolean }) => {},
)
const callbacks = {
  onPart,
  onUnexpectedStop: jest.fn(),
  onWarning,
  onSourcesChanged,
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(openMicrophone).mockResolvedValue({
    getTracks: () => [track],
  } as unknown as MediaStream)
  jest.mocked(openSystemAudio).mockResolvedValue({ status: 'unsupported' })
  Object.assign(globalThis, {
    MediaRecorder: FakeMediaRecorder,
    AudioContext: FakeAudioContext,
  })
  FakeMediaRecorder.instances = []
  FakeAudioContext.instances = []
})

afterEach(() => {
  globalThis.MediaRecorder = originalRecorder
  if (originalAudioContext === undefined) {
    delete (globalThis as { AudioContext?: unknown }).AudioContext
  } else {
    Object.defineProperty(globalThis, 'AudioContext', {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    })
  }
  jest.restoreAllMocks()
})

it('releases the microphone if recording cannot start', async () => {
  jest
    .spyOn(FakeMediaRecorder.prototype, 'start')
    .mockImplementationOnce(() => {
      throw new Error('Cannot record')
    })
  const recorder = new AudioRecorder({}, callbacks)
  await expect(recorder.start()).rejects.toThrow('Cannot record')
  expect(track.stop).toHaveBeenCalledTimes(1)
})

it('saves all audio across a segment boundary', async () => {
  const recorder = new AudioRecorder({ maxBytes: 2 }, callbacks)
  await recorder.start()
  FakeMediaRecorder.instances[0].emit('ab')
  FakeMediaRecorder.instances[1].emit('c')

  const segments = await recorder.stop()
  const recorded = await Promise.all(segments.map((segment) => segment.text()))
  const saved = await Promise.all(
    onPart.mock.calls.map(([, , part]) => part.text()),
  )
  expect(recorded).toEqual(['ab.', 'c.'])
  expect(saved).toEqual(recorded)
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()
})

it('discards the final audio chunk after cancellation', async () => {
  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()
  const [media] = FakeMediaRecorder.instances
  media.emit('a')
  recorder.cancel()
  media.stop()
  await Promise.resolve()

  expect(track.stop).toHaveBeenCalled()
  expect(onPart).not.toHaveBeenCalled()
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()
})

it('mixes microphone and system audio without connecting to speakers and cleans up on stop', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  const micStream = createFakeStream([micTrack])
  const systemStream = createFakeStream([systemTrack])
  jest.mocked(openMicrophone).mockResolvedValue(micStream)
  jest
    .mocked(openSystemAudio)
    .mockResolvedValue({ status: 'live', stream: systemStream })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()

  expect(recorder.activeSources).toEqual({
    microphone: true,
    systemAudio: true,
  })
  expect(onSourcesChanged).toHaveBeenCalledWith({
    microphone: true,
    systemAudio: true,
  })
  expect(onWarning).not.toHaveBeenCalled()

  const ctx = FakeAudioContext.instances[0]
  expect(ctx.createdDestination.channelCount).toBe(1)
  expect(ctx.sourceNodes).toHaveLength(2)
  for (const node of ctx.sourceNodes) {
    expect(node.connect).toHaveBeenCalledWith(ctx.createdDestination)
    expect(node.connect).not.toHaveBeenCalledWith(ctx.destination)
  }
  expect(FakeMediaRecorder.instances[0].stream).toBe(
    ctx.createdDestination.stream,
  )

  await recorder.stop()
  expect(micTrack.stop).toHaveBeenCalledTimes(1)
  expect(systemTrack.stop).toHaveBeenCalledTimes(1)
  expect(ctx.destinationTrack.stop).toHaveBeenCalledTimes(1)
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(onWarning).not.toHaveBeenCalled()
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()
})

it('cleans up mixed resources on cancel without firing warnings', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  jest.mocked(openMicrophone).mockResolvedValue(createFakeStream([micTrack]))
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'live',
    stream: createFakeStream([systemTrack]),
  })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()
  const ctx = FakeAudioContext.instances[0]

  recorder.cancel()
  await Promise.resolve()

  expect(micTrack.stop).toHaveBeenCalledTimes(1)
  expect(systemTrack.stop).toHaveBeenCalledTimes(1)
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(onWarning).not.toHaveBeenCalled()
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()
})

it('falls back to microphone only with a warning when system audio is unavailable', async () => {
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'unavailable',
    reason: 'Permission missing.',
  })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()

  expect(recorder.activeSources).toEqual({
    microphone: true,
    systemAudio: false,
  })
  expect(onWarning).toHaveBeenCalledWith(
    'Recording microphone only. Permission missing.',
  )
  expect(FakeAudioContext.instances).toHaveLength(0)
})

it('falls back to system audio only with a warning when microphone fails', async () => {
  const systemTrack = createFakeTrack()
  const systemStream = createFakeStream([systemTrack])
  jest.mocked(openMicrophone).mockRejectedValue(new Error('Mic denied'))
  jest
    .mocked(openSystemAudio)
    .mockResolvedValue({ status: 'live', stream: systemStream })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()

  expect(recorder.activeSources).toEqual({
    microphone: false,
    systemAudio: true,
  })
  expect(onWarning).toHaveBeenCalledWith(
    'Microphone unavailable — recording system audio only.',
  )
  expect(FakeMediaRecorder.instances[0].stream).toBe(systemStream)
})

it('rethrows the microphone error when both microphone and system audio fail', async () => {
  const micError = new Error('No microphone')
  jest.mocked(openMicrophone).mockRejectedValue(micError)
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'unavailable',
    reason: 'Loopback unavailable.',
  })

  const recorder = new AudioRecorder({}, callbacks)
  await expect(recorder.start()).rejects.toBe(micError)
})

it('keeps recording when system audio ends mid-recording while mic stays live', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  jest.mocked(openMicrophone).mockResolvedValue(createFakeStream([micTrack]))
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'live',
    stream: createFakeStream([systemTrack]),
  })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()
  onSourcesChanged.mockClear()

  systemTrack.triggerEnded()

  expect(recorder.activeSources).toEqual({
    microphone: true,
    systemAudio: false,
  })
  expect(onSourcesChanged).toHaveBeenCalledWith({
    microphone: true,
    systemAudio: false,
  })
  expect(onWarning).toHaveBeenCalledWith(
    'System audio capture stopped. Continuing with microphone only.',
  )
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()
})

it('keeps recording when mic ends mid-recording and stops unexpectedly when last source ends', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  jest.mocked(openMicrophone).mockResolvedValue(createFakeStream([micTrack]))
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'live',
    stream: createFakeStream([systemTrack]),
  })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()
  onSourcesChanged.mockClear()

  micTrack.triggerEnded()
  expect(recorder.activeSources).toEqual({
    microphone: false,
    systemAudio: true,
  })
  expect(onSourcesChanged).toHaveBeenCalledWith({
    microphone: false,
    systemAudio: true,
  })
  expect(onWarning).toHaveBeenCalledWith(
    'Microphone disconnected. Continuing with system audio only.',
  )
  expect(callbacks.onUnexpectedStop).not.toHaveBeenCalled()

  systemTrack.triggerEnded()
  await Promise.resolve()
  expect(callbacks.onUnexpectedStop).toHaveBeenCalledTimes(1)
})

it('releases both streams cleanly when canceled during start without warnings', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  let resolveMic!: (stream: MediaStream) => void
  let resolveSystem!: (result: { status: 'live'; stream: MediaStream }) => void

  jest.mocked(openMicrophone).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveMic = resolve
      }),
  )
  jest.mocked(openSystemAudio).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSystem = resolve
      }),
  )

  const recorder = new AudioRecorder({}, callbacks)
  const startPromise = recorder.start()
  recorder.cancel()
  resolveMic(createFakeStream([micTrack]))
  resolveSystem({ status: 'live', stream: createFakeStream([systemTrack]) })
  await startPromise

  expect(micTrack.stop).toHaveBeenCalledTimes(1)
  expect(systemTrack.stop).toHaveBeenCalledTimes(1)
  expect(onWarning).not.toHaveBeenCalled()
  expect(FakeMediaRecorder.instances).toHaveLength(0)
})

it('falls back to microphone only when AudioContext mixing fails', async () => {
  const micTrack = createFakeTrack()
  const systemTrack = createFakeTrack()
  const micStream = createFakeStream([micTrack])
  jest.mocked(openMicrophone).mockResolvedValue(micStream)
  jest.mocked(openSystemAudio).mockResolvedValue({
    status: 'live',
    stream: createFakeStream([systemTrack]),
  })
  jest
    .spyOn(FakeAudioContext.prototype, 'createMediaStreamDestination')
    .mockImplementationOnce(() => {
      throw new Error('AudioContext failed')
    })

  const recorder = new AudioRecorder({}, callbacks)
  await recorder.start()

  expect(recorder.activeSources).toEqual({
    microphone: true,
    systemAudio: false,
  })
  expect(systemTrack.stop).toHaveBeenCalledTimes(1)
  expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1)
  expect(FakeMediaRecorder.instances[0].stream).toBe(micStream)
  expect(onWarning).toHaveBeenCalledWith(
    'Failed to mix system audio — recording microphone only.',
  )
})
