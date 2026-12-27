import { Extension } from '@codemirror/state'
import debounce from 'lodash.debounce'
import { App, MarkdownView, Notice, TFile, WorkspaceLeaf } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { ApplyViewAppliedResult, ApplyViewState } from '../../ApplyView'
import { confirmAsync } from '../../components/modals/ConfirmModal'
import { ErrorModal } from '../../components/modals/ErrorModal'
import { APPLY_VIEW_TYPE } from '../../constants'
import {
  clampConcurrency,
  mapWithConcurrency,
} from '../../utils/common/bounded-concurrency'
import { neutralizeExecutableCodeBlocks } from '../../utils/markdown/neutralize-executable-blocks'
import {
  insertTextIntoFileContent,
  readTFileContent,
  resolveTextInsertion,
} from '../../utils/obsidian'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from '../llm/exception'

import { AudioRecorder } from './audioUtils'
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
  private readonly reviewLeaves = new WeakMap<VoiceNoteRun, WorkspaceLeaf>()
  private readonly openingReviews = new WeakMap<VoiceNoteRun, Promise<void>>()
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

  /** The ready run to review: the one in the active note, else the latest. */
  getRunToReview(): VoiceNoteRun | undefined {
    return this.pickRun(this.runs.filter((run) => run.phase === 'ready'))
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

  /** Brings back the voice notes of earlier sessions. */
  async restore(): Promise<void> {
    for (const stored of await this.store.list()) {
      if (this.getRuns().some((run) => run.id === stored.id)) continue
      const file = this.deps.app.vault.getFileByPath(stored.path)
      if (stored.note !== null && file !== null) {
        this.runs.push({
          ...stored,
          file,
          phase: 'ready',
          label: 'Ready to review',
          segments: null,
          abortController: new AbortController(),
          writes: Promise.resolve(),
          deleted: false,
        })
      } else {
        this.runs.push({
          ...stored,
          file,
          phase: 'failed',
          label: `${getFailedStep(stored)} failed`,
          error:
            stored.note !== null
              ? `"${stored.path}" no longer exists.`
              : 'Obsidian closed or reloaded before processing finished.',
          segments: null,
          abortController: new AbortController(),
          writes: Promise.resolve(),
          deleted: false,
        })
      }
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
    this.setState(run, 'recording', 'Voice note')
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
      const isDiscard = run.phase === 'failed' || run.phase === 'ready'
      const confirmed = await confirmAsync(this.deps.app, {
        title: isDiscard ? 'Discard voice note?' : 'Cancel voice note?',
        message: isDiscard
          ? `Discard the voice note for "${getNoteName(run)}"? The saved recording${
              run.transcript !== null ? ' and transcript' : ''
            } will be permanently deleted.`
          : `Cancel the voice note for "${getNoteName(run)}"? The recording will be permanently deleted.`,
        ctaText: isDiscard ? 'Discard' : 'Cancel voice note',
      })
      if (!confirmed) return
      this.performCancel(run)
    } finally {
      this.confirmingCancel.delete(run)
    }
  }

  private performCancel(run: VoiceNoteRun): void {
    if (run.phase === 'inserting' || !this.isActive(run)) return
    const reviewLeaf = this.getOpenReviewLeaf(run)
    this.reviewLeaves.delete(run)
    if (this.recording?.run === run) {
      this.recording.recorder.cancel()
      this.recording = null
    } else {
      this.runs = this.runs.filter((other) => other !== run)
    }
    run.abortController.abort()
    this.delete(run)
    this.render()
    reviewLeaf?.detach()
  }

  async review(run: VoiceNoteRun): Promise<void> {
    if (run.phase !== 'ready' || run.note === null || !this.isActive(run)) {
      return
    }
    const inFlight = this.openingReviews.get(run)
    if (inFlight) {
      await inFlight.catch(() => undefined)
      return
    }
    try {
      await this.openReviewForRun(run)
    } catch (error) {
      if (!this.isRunValid(run)) return
      const step = getFailedStep(run)
      console.error(`${step} of the voice note failed:`, error)
      run.error = getMessage(error)
      this.setState(run, 'failed', `${step} failed`)
      this.showError(error, run.error)
    }
  }

  async retry(run: VoiceNoteRun): Promise<void> {
    if (run.phase !== 'failed' || !this.isActive(run)) return
    if (!this.isInVault(run.file)) {
      const target = this.getActiveTarget()
      if (target) {
        // At the cursor of the open note.
        Object.assign(run, target, { path: target.file.path })
        this.save(run)
      }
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
    if (!this.isInVault(run.file)) {
      const target = this.getActiveTarget()
      if (target) {
        Object.assign(run, target, { path: target.file.path })
      }
    }
    run.error = undefined
    run.note = run.transcript
    this.save(run)
    this.setState(run, 'processing', 'Preparing review...')
    void this.process(run)
  }

  private async process(run: VoiceNoteRun): Promise<void> {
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

      await this.openReviewForRun(run)
    } catch (error) {
      if (!this.isRunValid(run)) return
      const step = getFailedStep(run)
      console.error(`${step} of the voice note failed:`, error)
      run.error = getMessage(error)
      this.setState(run, 'failed', `${step} failed`)
      this.showError(error, run.error)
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

  private getOpenReviewLeaf(run: VoiceNoteRun): WorkspaceLeaf | null {
    const leaf = this.reviewLeaves.get(run)
    if (!leaf) return null
    const openLeaves = this.deps.app.workspace.getLeavesOfType(APPLY_VIEW_TYPE)
    if (openLeaves.includes(leaf)) {
      return leaf
    }
    this.reviewLeaves.delete(run)
    return null
  }

  private openReviewForRun(run: VoiceNoteRun): Promise<void> {
    const inFlight = this.openingReviews.get(run)
    if (inFlight) {
      return inFlight
    }

    const request: Promise<void> = this.doOpenReviewForRun(run).finally(() => {
      if (this.openingReviews.get(run) === request) {
        this.openingReviews.delete(run)
      }
    })
    this.openingReviews.set(run, request)
    return request
  }

  private async doOpenReviewForRun(run: VoiceNoteRun): Promise<void> {
    const { app } = this.deps
    const { file, note } = run
    if (!this.isRunValid(run)) return
    if (!file || !this.isInVault(file)) {
      throw new Error(`"${run.path}" no longer exists.`)
    }
    if (note === null) {
      throw new Error('Voice note content is not ready.')
    }

    const existingLeaf = this.getOpenReviewLeaf(run)
    if (existingLeaf) {
      app.workspace.setActiveLeaf(existingLeaf, { focus: true })
      this.setState(run, 'ready', 'Ready to review')
      return
    }

    const originalContent = await readTFileContent(file, app)
    if (!this.isRunValid(run)) return

    const insertion = {
      offset: run.offset,
      text: neutralizeExecutableCodeBlocks(note),
    }
    const inserted = resolveTextInsertion(
      originalContent.replace(/\r\n/g, '\n'),
      insertion,
    )
    const newContent = insertTextIntoFileContent(originalContent, insertion)
    const originalMtime = file.stat?.mtime

    this.setState(run, 'ready', 'Ready to review')

    const leaf = app.workspace.getLeaf(true)
    this.reviewLeaves.set(run, leaf)
    try {
      await leaf.setViewState({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: {
          file,
          originalContent,
          originalMtime,
          newContent,
          onApplied: (result) => {
            this.handleReviewApplied(
              run,
              leaf,
              inserted.offset,
              inserted.text.length,
              result,
            )
          },
          onCancel: () => {
            this.handleReviewCanceled(run, leaf)
          },
        } satisfies ApplyViewState,
      })
      if (!this.isRunValid(run)) {
        if (this.reviewLeaves.get(run) === leaf) {
          this.reviewLeaves.delete(run)
        }
        leaf.detach()
      }
    } catch (error) {
      if (this.reviewLeaves.get(run) === leaf) {
        this.reviewLeaves.delete(run)
      }
      throw error
    }
  }

  private handleReviewApplied(
    run: VoiceNoteRun,
    leaf: WorkspaceLeaf,
    insertedOffset: number,
    insertedLength: number,
    result?: ApplyViewAppliedResult,
  ): void {
    if (this.reviewLeaves.get(run) === leaf) {
      this.reviewLeaves.delete(run)
    }
    // Also when the plugin was unloaded meanwhile, so the note is not restored
    // again after a reload.
    this.delete(run)
    if (!this.isActive(run)) return
    this.runs = this.runs.filter((other) => other !== run)

    const targetFile = result?.file ?? run.file
    if (targetFile) {
      const delta = result
        ? result.appliedContent.replace(/\r\n/g, '\n').length -
          result.originalContent.replace(/\r\n/g, '\n').length
        : insertedLength
      if (delta !== 0) {
        this.getRuns().forEach((other) => {
          if (other !== run && other.file === targetFile) {
            if (other.offset >= insertedOffset) {
              other.offset = Math.max(0, other.offset + delta)
            }
          }
        })
        this.saveRuns()
      }
    }

    this.render()
  }

  private handleReviewCanceled(run: VoiceNoteRun, leaf: WorkspaceLeaf): void {
    if (this.reviewLeaves.get(run) === leaf) {
      this.reviewLeaves.delete(run)
    }
    if (!this.isActive(run)) return
    this.setState(run, 'ready', 'Ready to review')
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
      onReview: run.phase === 'ready' ? () => void this.review(run) : undefined,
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
