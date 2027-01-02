import { Extension } from '@codemirror/state'
import debounce from 'lodash.debounce'
import { App, MarkdownView, Notice, TFile } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { confirmAsync } from '../../components/modals/ConfirmModal'
import { ErrorModal } from '../../components/modals/ErrorModal'
import {
  clampConcurrency,
  mapWithConcurrency,
} from '../../utils/common/bounded-concurrency'
import { neutralizeExecutableCodeBlocks } from '../../utils/markdown/neutralize-executable-blocks'
import {
  insertTextIntoFileContent,
  resolveTextInsertion,
} from '../../utils/obsidian'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from '../llm/exception'

import { ActiveAudioSources, AudioRecorder } from './audioUtils'
import { SEGMENT_LIMIT, TranscriptionService } from './transcriptionService'
import { VoiceNoteGenerator } from './voiceNoteGenerator'
import {
  StoredVoiceNote,
  VoiceNoteStore,
  voiceNoteIdSchema,
} from './voiceNoteStore'
import {
  VoiceNote,
  VoiceNoteActions,
  createVoiceNoteElement,
  createVoiceNoteMarker,
} from './voiceRecordingEditorExtension'

// Everything a voice note needs to go on from the step that failed.
type VoiceNoteRun = VoiceNote &
  StoredVoiceNote & {
    segments: Blob[] | null // read back from the store when null
    abortController: AbortController
    // The run's writes, one after another, so they land in order and none
    // comes after its folder was removed.
    writes: Promise<void>
    deleted: boolean
  }

// Names this device's voice notes. Kept per device, never synced.
const DEVICE_ID_STORAGE_KEY = 'smtcmp-voice-note-device-id'

const DEFAULT_TRANSCRIPTION_CONCURRENCY = 3
const MIN_TRANSCRIPTION_CONCURRENCY = 1
const MAX_TRANSCRIPTION_CONCURRENCY = 5

function getDeviceId(app: App): string {
  const saved = voiceNoteIdSchema.safeParse(
    app.loadLocalStorage(DEVICE_ID_STORAGE_KEY),
  )
  if (saved.success) return saved.data
  const deviceId = uuidv4()
  app.saveLocalStorage(DEVICE_ID_STORAGE_KEY, deviceId)
  return deviceId
}

function getMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function getFailedStep({
  transcript,
  note,
}: Pick<StoredVoiceNote, 'transcript' | 'note'>): string {
  if (transcript === null) return 'Transcription'
  return note === null ? 'Formatting' : 'Insertion'
}

function getNoteName(run: VoiceNoteRun): string {
  return run.file?.basename ?? run.path
}

function getRecordingLabel(sources: ActiveAudioSources): string {
  if (sources.microphone && sources.systemAudio) {
    return 'Voice note (mic + system)'
  }
  if (sources.systemAudio && !sources.microphone) {
    return 'Voice note (system audio)'
  }
  return 'Voice note'
}

/**
 * Records voice notes while the user goes on working, and inserts each
 * formatted note at the position where its recording was started. A voice note
 * that could not be inserted is kept, also across reloads, until it is retried
 * or discarded.
 */
export class VoiceRecordingController {
  readonly editorExtension: Extension
  private readonly refreshEditors: () => void
  private readonly store: VoiceNoteStore
  private readonly transcriptionConcurrency: number
  private readonly insertions = new WeakMap<TFile, Promise<void>>()
  // At most one recording. It joins the runs when it is stopped.
  private recording: { run: VoiceNoteRun; recorder: AudioRecorder } | null =
    null
  // Stopped runs, being processed or failed, oldest first.
  private runs: VoiceNoteRun[] = []
  // Runs currently awaiting user confirmation to cancel/discard.
  private readonly confirmingCancel = new Set<VoiceNoteRun>()
  // Shows the runs on mobile, which has no status bar.
  private notice: Notice | null = null
  /**
   * Saves the stopped runs once changes pause: positions move with every edit,
   * and renaming a folder renames all notes in it.
   */
  readonly saveRuns = debounce(() => {
    this.runs.forEach((run) => this.save(run))
  }, 1000)

  constructor(
    private readonly deps: {
      app: App
      statusBarEl: HTMLElement | null // null on mobile, which has no status bar
      transcriptionService: TranscriptionService
      voiceNoteGenerator: VoiceNoteGenerator
      transcriptionConcurrency?: number
    },
  ) {
    this.store = new VoiceNoteStore(
      deps.app.vault.adapter,
      getDeviceId(deps.app),
    )
    this.transcriptionConcurrency = clampConcurrency(
      deps.transcriptionConcurrency ?? DEFAULT_TRANSCRIPTION_CONCURRENCY,
      MIN_TRANSCRIPTION_CONCURRENCY,
      MAX_TRANSCRIPTION_CONCURRENCY,
      DEFAULT_TRANSCRIPTION_CONCURRENCY,
    )
    const { extension, refresh } = createVoiceNoteMarker<VoiceNoteRun>({
      getVoiceNotes: () => this.getRuns(),
      getActions: (run) => this.getActions(run),
      onTargetMoved: (run, offset) => {
        run.offset = offset
        this.saveRuns()
      },
    })
    this.editorExtension = extension
    this.refreshEditors = refresh
    this.render()
  }

  get recordingPhase(): VoiceNote['phase'] | null {
    return this.recording?.run.phase ?? null
  }

  hasActiveRuns(): boolean {
    return this.getRuns().length > 0
  }

  /** Resurfaces the mobile notice when active voice-note runs exist. */
  showNotice(): void {
    if (this.deps.statusBarEl || !this.hasActiveRuns()) return
    this.notice?.hide()
    this.notice = null
    this.renderNotice()
  }

  /** The failed run to retry: the one in the active note, else the latest. */
  getRunToRetry(): VoiceNoteRun | undefined {
    return this.pickRun(this.runs.filter((run) => run.phase === 'failed'))
  }

  /**
   * The failed run whose raw transcript can be inserted: the one in the active
   * note, else the latest.
   */
  getRunToInsertTranscript(): VoiceNoteRun | undefined {
    return this.pickRun(
      this.runs.filter(
        (run) =>
          run.phase === 'failed' &&
          run.transcript !== null &&
          run.note === null,
      ),
    )
  }

  /**
   * The run to cancel: the recording, else the one in the active note, else
   * the latest.
   */
  getRunToCancel(): VoiceNoteRun | undefined {
    return (
      this.recording?.run ??
      this.pickRun(this.runs.filter((run) => run.phase !== 'inserting'))
    )
  }

  /** Brings back the voice notes of earlier sessions, as failed. */
  async restore(): Promise<void> {
    for (const stored of await this.store.list()) {
      if (this.getRuns().some((run) => run.id === stored.id)) continue
      this.runs.push({
        ...stored,
        file: this.deps.app.vault.getFileByPath(stored.path),
        phase: 'failed',
        label: `${getFailedStep(stored)} failed`,
        error: 'Obsidian closed or reloaded before processing finished.',
        segments: null,
        abortController: new AbortController(),
        writes: Promise.resolve(),
        deleted: false,
      })
    }
    this.runs.sort((a, b) => a.startedAt - b.startedAt)
    this.render()
  }

  async startRecording(): Promise<void> {
    if (this.recording) return
    const target = this.getActiveTarget()
    if (!target) return

    // The recording is transcribed once it is stopped, with the provider
    // selected then. Checked now so nothing is recorded for a provider that
    // cannot be used.
    try {
      this.deps.transcriptionService.getTarget()
    } catch (error) {
      this.showError(error, `Failed to start recording: ${getMessage(error)}`)
      return
    }

    const run: VoiceNoteRun = {
      ...target,
      id: uuidv4(),
      path: target.file.path,
      phase: 'starting',
      label: 'Starting...',
      startedAt: Date.now(),
      mimeType: '',
      durationMs: 0,
      segments: null,
      transcripts: [],
      transcript: null,
      note: null,
      abortController: new AbortController(),
      writes: Promise.resolve(),
      deleted: false,
    }
    const recorder = new AudioRecorder(SEGMENT_LIMIT, {
      onPart: (segment, part, data) => this.savePart(run, segment, part, data),
      onUnexpectedStop: () => {
        new Notice('The recording was interrupted.')
        void this.stopAndInsert()
      },
      onWarning: (message) => {
        if (this.recording?.run !== run) return
        new Notice(message, 8000)
      },
      onSourcesChanged: (sources) => {
        if (this.recording?.run !== run || run.phase !== 'recording') return
        this.setState(run, 'recording', getRecordingLabel(sources))
      },
    })
    // A notice the user closed shows again for a new recording.
    this.notice?.hide()
    this.notice = null
    this.recording = { run, recorder }
    this.render()

    try {
      await recorder.start()
    } catch (error) {
      if (this.recording?.run !== run) return
      this.recording = null
      this.render()
      this.showError(error, `Failed to start recording: ${getMessage(error)}`)
      return
    }
    if (this.recording?.run !== run) return
    run.startedAt = Date.now()
    this.setState(run, 'recording', getRecordingLabel(recorder.activeSources))
  }

  async stopAndInsert(): Promise<void> {
    if (this.recording?.run.phase !== 'recording') return
    const { run, recorder } = this.recording
    // Before anything that could fail, so the microphone is always released.
    run.durationMs = Date.now() - run.startedAt
    const segments = recorder.stop()
    this.recording = null
    this.runs.push(run)
    this.setState(run, 'processing', 'Transcribing...')
    run.segments = await segments
    if (!this.isActive(run)) return
    this.save(run)
    await this.process(run)
  }

  /**
   * Discards a run, unless it is being written into its note. Prompts for
   * confirmation whenever the run has active or saved audio.
   */
  async cancel(run: VoiceNoteRun): Promise<void> {
    if (run.phase === 'inserting' || !this.isActive(run)) return
    if (run.phase === 'starting') {
      this.performCancel(run)
      return
    }
    if (this.confirmingCancel.has(run)) return
    this.confirmingCancel.add(run)
    try {
      const isFailed = run.phase === 'failed'
      const confirmed = await confirmAsync(this.deps.app, {
        title: isFailed ? 'Discard voice note?' : 'Cancel voice note?',
        message: isFailed
          ? `Discard the voice note for "${getNoteName(run)}"? The saved recording${
              run.transcript !== null ? ' and transcript' : ''
            } will be permanently deleted.`
          : `Cancel the voice note for "${getNoteName(run)}"? The recording will be permanently deleted.`,
        ctaText: isFailed ? 'Discard' : 'Cancel voice note',
      })
      if (!confirmed) return
      this.performCancel(run)
    } finally {
      this.confirmingCancel.delete(run)
    }
  }

  private performCancel(run: VoiceNoteRun): void {
    if (run.phase === 'inserting' || !this.isActive(run)) return
    if (this.recording?.run === run) {
      this.recording.recorder.cancel()
      this.recording = null
    } else {
      this.runs = this.runs.filter((other) => other !== run)
    }
    run.abortController.abort()
    this.delete(run)
    this.render()
  }

  async retry(run: VoiceNoteRun): Promise<void> {
    if (run.phase !== 'failed' || !this.isActive(run)) return
    const target = this.getActiveTarget()
    if (!this.isInVault(run.file) && target) {
      // At the cursor of the open note.
      Object.assign(run, target)
      this.save(run)
    }
    run.error = undefined
    this.setState(run, 'processing', 'Retrying...')
    await this.process(run)
  }

  /** Stops the recording and the runs, which stay stored for the next load. */
  cleanup(): void {
    this.saveRuns.flush()
    const { recording, runs } = this
    this.recording = null
    this.runs = []
    if (recording?.run.phase === 'starting') {
      recording.recorder.cancel()
    } else {
      // Stopped rather than canceled, so its last part is saved too.
      void recording?.recorder.stop()
    }
    runs.forEach((run) => run.abortController.abort())
    this.render()
  }

  insertTranscript(run: VoiceNoteRun): void {
    if (
      run.phase !== 'failed' ||
      run.transcript === null ||
      run.note !== null ||
      !this.isActive(run)
    ) {
      return
    }
    run.error = undefined
    run.note = run.transcript
    this.save(run)
    this.setState(run, 'processing', 'Inserting...')
    void this.process(run)
  }

  private async process(run: VoiceNoteRun): Promise<void> {
    let file: TFile
    try {
      if (run.transcript === null) {
        const transcript = await this.transcribe(run)
        if (!this.isRunValid(run)) return
        run.transcript = transcript
        this.save(run)
      }

      if (run.note === null) {
        this.setState(run, 'processing', 'Formatting note...')
        const note = await this.deps.voiceNoteGenerator.generate(
          run.transcript,
          run.abortController.signal,
        )
        if (!this.isRunValid(run)) return
        run.note = note
        this.save(run)
      }

      file = await this.insert(run, run.note)
    } catch (error) {
      if (!this.isRunValid(run)) return
      const step = getFailedStep(run)
      console.error(`${step} of the voice note failed:`, error)
      run.error = getMessage(error)
      this.setState(run, 'failed', `${step} failed`)
      this.showError(error, run.error)
      return
    }

    // Also when the plugin was unloaded meanwhile, so the note is not inserted
    // again after a reload.
    this.delete(run)
    if (!this.isActive(run)) return
    this.runs = this.runs.filter((other) => other !== run)
    this.render()
    if (this.deps.app.workspace.getActiveFile() !== file) {
      new Notice(`Inserted voice note into "${file.basename}".`)
    }
  }

  private async transcribe(run: VoiceNoteRun): Promise<string> {
    const segments = (run.segments ??= await this.store.readSegments(
      run.id,
      run.mimeType,
    ))
    if (!this.isRunValid(run)) return ''
    // The provider selected now, which the user may have changed after a
    // failure.
    const target = this.deps.transcriptionService.getTarget()
    const { transcripts } = run
    const startIndex = transcripts.length
    if (startIndex < segments.length) {
      const remainingIndices = Array.from(
        { length: segments.length - startIndex },
        (_, offset) => startIndex + offset,
      )
      const completed = new Map<number, string>()
      let completedCount = startIndex

      this.setState(
        run,
        'processing',
        segments.length > 1
          ? `Transcribing ${startIndex + 1}/${segments.length}...`
          : 'Transcribing...',
      )

      await mapWithConcurrency(
        remainingIndices,
        this.transcriptionConcurrency,
        async (segmentIndex) => {
          const text = await this.deps.transcriptionService.transcribe(
            target,
            segments[segmentIndex],
            { segments: segments.length, durationMs: run.durationMs },
          )
          // A request cannot be stopped, and its run may be gone or aborted by now.
          if (!this.isRunValid(run)) return
          completed.set(segmentIndex, text)
          completedCount += 1

          let advanced = false
          while (completed.has(transcripts.length)) {
            const nextText = completed.get(transcripts.length)
            if (nextText === undefined) break
            completed.delete(transcripts.length)
            transcripts.push(nextText)
            advanced = true
          }
          if (advanced) {
            this.save(run)
          }
          if (segments.length > 1 && completedCount < segments.length) {
            this.setState(
              run,
              'processing',
              `Transcribing ${completedCount + 1}/${segments.length}...`,
            )
          }
        },
        { shouldContinue: () => this.isRunValid(run) },
      )
    }
    if (!this.isRunValid(run)) return ''
    const transcript = transcripts
      .map((text) => text.trim())
      .filter(Boolean)
      .join('\n')
    if (!transcript) {
      run.transcripts = []
      this.save(run)
      throw new Error('No speech detected in the recording.')
    }
    return transcript
  }

  private async insert(run: VoiceNoteRun, note: string): Promise<TFile> {
    const { file } = run
    if (!file) throw new Error(`"${run.path}" no longer exists.`)

    // Include the offset updates in the queue. The next insertion must read
    // its position only after the previous write to this file has succeeded.
    const previous = this.insertions.get(file) ?? Promise.resolve()
    const result = previous.then(() => this.insertIntoFile(file, run, note))
    this.insertions.set(
      file,
      result.catch(() => {}),
    )
    await result
    return file
  }

  private async insertIntoFile(
    file: TFile,
    run: VoiceNoteRun,
    note: string,
  ): Promise<void> {
    const { app } = this.deps
    if (!this.isActive(run)) throw new Error('The recording was canceled.')
    if (!this.isInVault(file)) {
      throw new Error(`"${file.path}" no longer exists.`)
    }
    const insertion = {
      offset: run.offset,
      text: neutralizeExecutableCodeBlocks(note),
    }

    const openView = app.workspace
      .getLeavesOfType('markdown')
      .map((leaf) => leaf.view)
      .find(
        (view): view is MarkdownView =>
          view instanceof MarkdownView &&
          view.file === file &&
          view.getMode() === 'source',
      )
    if (openView) {
      const { editor } = openView
      const { offset, text } = resolveTextInsertion(
        editor.getValue(),
        insertion,
      )
      editor.replaceRange(text, editor.offsetToPos(offset))
      return
    }

    let inserted = insertion
    await app.vault.process(file, (content) => {
      // Canceled while the file was read.
      if (!this.isActive(run)) throw new Error('The recording was canceled.')
      this.setState(run, 'inserting', 'Inserting...')
      inserted = resolveTextInsertion(content.replace(/\r\n/g, '\n'), insertion)
      return insertTextIntoFileContent(content, insertion)
    })
    // No editor maps the positions of the other voice notes in the note.
    this.getRuns().forEach((other) => {
      if (other !== run && other.file === file) {
        if (other.offset >= inserted.offset) {
          other.offset += inserted.text.length
        }
      }
    })
    this.saveRuns()
  }

  private savePart(
    run: VoiceNoteRun,
    segment: number,
    part: number,
    data: Blob,
  ): void {
    run.mimeType = data.type
    if (run.phase === 'recording') {
      run.durationMs = Date.now() - run.startedAt
    }
    // An interrupted recording goes on from its last saved part.
    this.save(run)
    this.persist(run, () => this.store.savePart(run.id, segment, part, data))
  }

  private save(run: VoiceNoteRun): void {
    const transcriptsSnapshot = [...run.transcripts]
    this.persist(run, () =>
      this.store.save({
        id: run.id,
        path: run.file?.path ?? run.path,
        offset: run.offset,
        startedAt: run.startedAt,
        mimeType: run.mimeType,
        durationMs: run.durationMs,
        transcripts: transcriptsSnapshot,
        transcript: run.transcript,
        note: run.note,
      }),
    )
  }

  private delete(run: VoiceNoteRun): void {
    this.persist(run, () => this.store.delete(run.id))
    run.deleted = true
  }

  private persist(run: VoiceNoteRun, write: () => Promise<void>): void {
    if (run.deleted) return
    run.writes = run.writes.then(write).catch((error) => {
      console.error('Failed to save the voice note:', error)
    })
  }

  private getActions(run: VoiceNoteRun): VoiceNoteActions {
    return {
      onStop: () => void this.stopAndInsert(),
      onCancel: () => void this.cancel(run),
      onRetry: () => void this.retry(run),
      onInsertTranscript:
        run.phase === 'failed' && run.transcript !== null && run.note === null
          ? () => this.insertTranscript(run)
          : undefined,
    }
  }

  private showError(error: unknown, notice: string): void {
    if (
      error instanceof LLMAPIKeyNotSetException ||
      error instanceof LLMAPIKeyInvalidException ||
      error instanceof LLMBaseUrlNotSetException
    ) {
      new ErrorModal(
        this.deps.app,
        'Error',
        error.message,
        error.rawError?.message,
        { showSettingsButton: true },
      ).open()
    } else {
      new Notice(notice)
    }
  }

  private getActiveTarget(): { file: TFile; offset: number } | null {
    const view = this.deps.app.workspace.getActiveViewOfType(MarkdownView)
    if (!view?.file || view.getMode() !== 'source') return null
    const { editor, file } = view
    return { file, offset: editor.posToOffset(editor.getCursor('to')) }
  }

  private getRuns(): VoiceNoteRun[] {
    return this.recording ? [...this.runs, this.recording.run] : this.runs
  }

  private isActive(run: VoiceNoteRun): boolean {
    return this.recording?.run === run || this.runs.includes(run)
  }

  private isRunValid(run: VoiceNoteRun): boolean {
    return !run.abortController.signal.aborted && this.isActive(run)
  }

  // The one in the active note if there is one, else the latest.
  private pickRun(runs: VoiceNoteRun[]): VoiceNoteRun | undefined {
    const activeFile = this.deps.app.workspace.getActiveFile()
    const inActiveNote = runs.filter(
      (run) => activeFile !== null && run.file === activeFile,
    )
    const candidates = inActiveNote.length > 0 ? inActiveNote : runs
    return candidates[candidates.length - 1]
  }

  private isInVault(file: TFile | null): boolean {
    return (
      file !== null &&
      this.deps.app.vault.getAbstractFileByPath(file.path) === file
    )
  }

  private setState(
    run: VoiceNoteRun,
    phase: VoiceNote['phase'],
    label: string,
  ): void {
    run.phase = phase
    run.label = label
    this.render()
  }

  private render(): void {
    const { statusBarEl } = this.deps
    if (statusBarEl) {
      statusBarEl.empty()
      statusBarEl.toggle(this.getRuns().length > 0)
      for (const run of this.getRuns()) {
        statusBarEl.appendChild(
          createVoiceNoteElement(
            statusBarEl.ownerDocument,
            'smtcmp-voice-note--statusbar',
            { ...run, label: `${run.label} (${getNoteName(run)})` },
            this.getActions(run),
          ),
        )
      }
    } else {
      this.renderNotice()
    }
    this.refreshEditors()
  }

  private isNoticeDetached(notice: Notice): boolean {
    const containerEl = notice.containerEl as
      | { isConnected?: boolean }
      | undefined
    const messageEl = notice.messageEl as { isConnected?: boolean } | undefined
    return (
      containerEl?.isConnected === false || messageEl?.isConnected === false
    )
  }

  private renderNotice(): void {
    const runs = this.getRuns()
    if (runs.length === 0) {
      this.notice?.hide()
      this.notice = null
      return
    }
    if (this.notice && this.isNoticeDetached(this.notice)) {
      this.notice.hide()
      this.notice = null
    }
    this.notice ??= new Notice('', 0)
    const doc =
      this.notice.messageEl?.ownerDocument ??
      (typeof document !== 'undefined' ? document : null)
    if (!doc) return
    const fragment = doc.createDocumentFragment()
    for (const run of runs) {
      fragment.appendChild(
        createVoiceNoteElement(
          doc,
          'smtcmp-voice-note--notice',
          { ...run, label: `${run.label} (${getNoteName(run)})` },
          this.getActions(run),
          { showError: true },
        ),
      )
    }
    this.notice.setMessage(fragment)
  }
}
