import { OpenAILiveTranscriptTracker } from './openaiLiveSession'

function createTracker() {
  const onUserTranscript = jest.fn()
  const tracker = new OpenAILiveTranscriptTracker({
    onStatusChange: jest.fn(),
    onUserTranscript,
    onAssistantTranscript: jest.fn(),
    onError: jest.fn(),
    onClose: jest.fn(),
    onDelegation: jest.fn(),
  })
  return { tracker, onUserTranscript }
}

it('does not reuse an earlier question when a request is missing', () => {
  const { tracker } = createTracker()
  tracker.add('user', 'What is X?', 0, 900)
  tracker.add('assistant', 'It is Y.', 1000, 1300)
  tracker.flushAll()

  expect(tracker.flushUser(10900)).toBeUndefined()
})

it('keeps a late request separate from speech after its delegation', () => {
  const { tracker, onUserTranscript } = createTracker()
  tracker.hold(2100)
  tracker.add('user', 'Find my notes', 1000, 2000)
  tracker.add('user', 'Next question', 2200, 3000)

  expect(tracker.flushUser(2100)).toBe('1000')
  expect(onUserTranscript).toHaveBeenCalledWith('1000', 'Find my notes', true)
  tracker.release()
  tracker.flushAll()
  expect(onUserTranscript).toHaveBeenCalledWith('2200', 'Next question', true)
})
