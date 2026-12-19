import { openMicrophone } from '../../utils/microphone'

import { AudioRecorder } from './audioUtils'

jest.mock('../../utils/microphone', () => ({
  openMicrophone: jest.fn(),
}))

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  mimeType = 'audio/webm'
  state: RecordingState = 'inactive'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null

  constructor() {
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

const originalRecorder = globalThis.MediaRecorder
const track = { stop: jest.fn() }
const onPart = jest.fn((_segment: number, _part: number, _data: Blob) => {})
const callbacks = { onPart, onUnexpectedStop: jest.fn() }

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(openMicrophone).mockResolvedValue({
    getTracks: () => [track],
  } as unknown as MediaStream)
  Object.assign(globalThis, { MediaRecorder: FakeMediaRecorder })
  FakeMediaRecorder.instances = []
})

afterEach(() => {
  globalThis.MediaRecorder = originalRecorder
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
