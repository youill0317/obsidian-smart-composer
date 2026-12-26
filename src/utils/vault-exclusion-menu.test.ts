import { Menu, Notice, TFile, TFolder, Vault } from 'obsidian'

import {
  SettingsUpdate,
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../settings/schema/setting.types'

import {
  populateFileExclusionMenu,
  populateFilesExclusionMenu,
} from './vault-exclusion-menu'

type RecordedMenuItem = {
  title: string
  icon: string
  section: string
  onClick?: () => unknown
}

function createMockMenu() {
  const items: RecordedMenuItem[] = []
  const menu = {
    addItem: jest.fn((cb: (item: unknown) => void) => {
      const record: RecordedMenuItem = { title: '', icon: '', section: '' }
      const itemApi = {
        setTitle: (title: string) => {
          record.title = title
          return itemApi
        },
        setIcon: (icon: string) => {
          record.icon = icon
          return itemApi
        },
        setSection: (section: string) => {
          record.section = section
          return itemApi
        },
        onClick: (handler: () => unknown) => {
          record.onClick = handler
          return itemApi
        },
      }
      cb(itemApi)
      items.push(record)
      return menu
    }),
  } as unknown as Menu

  return { menu, items }
}

function createFile(path: string): TFile {
  return Object.assign(new TFile(), { path })
}

function createFolder(path: string): TFolder {
  return Object.assign(new TFolder(), { path })
}

function createVault(): Vault {
  return {} as unknown as Vault
}

describe('vault-exclusion-menu', () => {
  const noticeMock = Notice as unknown as jest.Mock

  beforeEach(() => {
    noticeMock.mockClear()
  })

  it('adds escaped folder rule and shows confirmation Notice when excluding a folder', async () => {
    let settings: SmartComposerSettings = smartComposerSettingsSchema.parse({})
    const setSettings = jest.fn(async (update: SettingsUpdate) => {
      settings = typeof update === 'function' ? update(settings) : update
    })

    const folder = createFolder('Private [2025]/Journal (A+B)')
    const { menu, items } = createMockMenu()

    populateFileExclusionMenu({
      menu,
      file: folder,
      vault: createVault(),
      settings,
      setSettings,
    })

    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('Exclude from Smart Composer')

    await items[0].onClick?.()

    expect(settings.ragOptions.excludePatterns).toEqual([
      'Private \\[2025\\]/Journal \\(A\\+B\\)/**',
    ])
    expect(noticeMock).toHaveBeenCalledWith(
      'Excluded Private [2025]/Journal (A+B) from Smart Composer',
    )
  })

  it('offers Remove Smart Composer exclusion when an exact rule exists and removes it on click', async () => {
    let settings: SmartComposerSettings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['Private/Journal/**', 'notes/secret.md'],
      },
    })
    const setSettings = jest.fn(async (update: SettingsUpdate) => {
      settings = typeof update === 'function' ? update(settings) : update
    })

    const file = createFile('notes/secret.md')
    const { menu, items } = createMockMenu()

    populateFileExclusionMenu({
      menu,
      file,
      vault: createVault(),
      settings,
      setSettings,
    })

    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('Remove Smart Composer exclusion')

    await items[0].onClick?.()

    expect(settings.ragOptions.excludePatterns).toEqual(['Private/Journal/**'])
    expect(noticeMock).toHaveBeenCalledWith(
      'Removed Smart Composer exclusion for notes/secret.md',
    )
  })

  it('does not offer Exclude from Smart Composer for a file already excluded by a parent rule', () => {
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['Private/**'],
      },
    })
    const { menu, items } = createMockMenu()

    populateFileExclusionMenu({
      menu,
      file: createFile('Private/note.md'),
      vault: createVault(),
      settings,
      setSettings: jest.fn(),
    })

    expect(items).toHaveLength(0)
  })

  it('handles multi-selection exclude and remove actions in files-menu', async () => {
    let settings: SmartComposerSettings = smartComposerSettingsSchema.parse({
      ragOptions: {
        excludePatterns: ['notes/already.md'],
      },
    })
    const setSettings = jest.fn(async (update: SettingsUpdate) => {
      settings = typeof update === 'function' ? update(settings) : update
    })

    const { menu, items } = createMockMenu()

    populateFilesExclusionMenu({
      menu,
      files: [
        createFile('notes/already.md'),
        createFile('notes/#draft.md'),
        createFolder('Private'),
      ],
      vault: createVault(),
      settings,
      setSettings,
    })

    expect(items.map((item) => item.title)).toEqual([
      'Exclude 2 items from Smart Composer',
      'Remove Smart Composer exclusion',
    ])

    await items[0].onClick?.()
    expect(settings.ragOptions.excludePatterns).toEqual([
      'notes/already.md',
      'notes/#draft.md',
      'Private/**',
    ])
    expect(noticeMock).toHaveBeenCalledWith(
      'Excluded 2 items from Smart Composer',
    )

    await items[1].onClick?.()
    expect(settings.ragOptions.excludePatterns).toEqual([
      'notes/#draft.md',
      'Private/**',
    ])
    expect(noticeMock).toHaveBeenCalledWith(
      'Removed Smart Composer exclusion for notes/already.md',
    )
  })
})
