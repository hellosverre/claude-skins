import type { On, RenderElement } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Plugin } from 'claude-code/testing'

import { DESIGN_TOOL } from '../hooks/designer'
import { widthOf } from '../hooks/markdown'
import { mermaidArt } from '../hooks/mermaid-art'
import { literal } from '../hooks/rows'
import { contextPercent } from '../hooks/register'
import { cardWidth } from '../hooks/svg-kit'
import gruvbox from '../hooks/themes/gruvbox'
import noir from '../hooks/themes/noir'

const SURFACES = ['terminal', 'desktop'] as const

const SITE = { plugin: 'skins', viewport: { columns: 100, rows: 30 } } as const

// Stands for what Claude Code would draw wherever the skin hands a row back.
const STOCK: RenderElement = { type: 'Text', props: {}, children: ['stock row'] }

const PANE = {
  ...SITE,
  component: 'Pane',
  requestId: 'skins-settings',
  props: {
    title: 'Skins',
    isFocused: true,
    bodyColumns: 80,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const call = (tool: string, input: unknown, state: object = {}) => ({
  tool_use_id: 'tu1',
  tool,
  input,
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
  ...state,
})

// Claude Code 2.1.3xx asks a band for this; the pinned build's types do not know it, and a spread passes both.
const NEWER_BAND = { isCollapsed: false }

type Found = { props: Record<string, unknown>; children?: readonly unknown[] } | undefined

// `find` matches text anywhere in a row, so a span's colour is read from its children.
function spanColor(row: Found, text: string): unknown {
  for (const child of row?.children ?? []) {
    const element = child as { props?: { color?: unknown }; children?: readonly unknown[] }

    if (element.children?.[0] === text) {
      return element.props?.color
    }

    const inner = spanColor(element as Found, text)

    if (inner !== undefined) {
      return inner
    }
  }

  return undefined
}

const runSkin = ($: Engine, args: string) =>
  $.command.run({
    command: 'skin',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })

// The engine's own answers, so a hook can mount without a session. A test answering
// the environment or the store itself leaves them out.
function stubEngine(on: On, own: { env?: boolean; store?: boolean; toast?: boolean; usage?: boolean; log?: boolean } = {}) {
  const clock = mock.clock(on, { now: 10_000 })
  on('session.cwd', () => ({ value: '/work' }))
  if (!own.env) {
    on('env.get', () => ({ value: undefined }))
  }
  if (!own.store) {
    on('store.get', () => ({ value: undefined }))
    on('store.set', () => ({ value: undefined }))
  }
  if (!own.toast) {
    on('ui.toast', () => ({ value: undefined }))
  }
  on('ui.open', () => ({ value: { isPlaced: true } }))
  if (!own.log) {
    on('ui.log', () => ({ value: undefined }))
  }
  if (!own.usage) {
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } }))
  }
  // The dialog must hold Claude Code's own drawing, which a real engine hands back by reference.
  on('ui.render', ($, e) => (e.component === 'AskUserQuestion' ? { type: 'engine', ref: 0 } : STOCK))

  return clock
}

async function startDesktop($: Engine, on: On) {
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))
  on('config.list', () => ({ value: [] }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
}

// Every drawing in the mount: the usage band draws one per meter.
const svgSource = async (ui: { findAll: (q: { type: string }) => Promise<unknown> }) =>
  ((await ui.findAll({ type: 'Svg' })) as { props: { source: string } }[]).map(el => el.props.source).join('')

const isSettled = (source: string) => source.includes('animation:none!important')

const tableReply = (surface: (typeof SURFACES)[number] | 'mobile', requestId = 'm1') =>
  ({ ...SITE, surface, component: 'AssistantMessage', requestId, props: { text: '| a | b |\n|---|---|\n| 1 | 2 |', isFirstOfReply: true } }) as const

function writesOf(on: On, wanted: readonly string[]): string[] {
  const keys: string[] = []
  on('state.set', ($, e, next) => {
    if (wanted.includes(e.key)) {
      keys.push(e.key)
    }

    return next(e)
  })

  return keys
}

function readsOf(on: On, wanted: readonly string[]): string[] {
  const keys: string[] = []
  on('state.get', ($, e, next) => {
    if (wanted.includes(e.key)) {
      keys.push(e.key)
    }

    return next(e)
  })

  return keys
}

const COUNTDOWN: Plugin = {
  name: 'countdown',
  register(on) {
    on('session.start', async ($, e, next) => {
      const started = await next(e)
      $.clock.every(1000, () => $.ui.invalidate('ui.render'))

      return started
    })
    on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => next(e))
    on('ui.render', { component: 'Pane' }, async ($, e, next) => next(e))
  },
}

const toolUse = (props: ReturnType<typeof call>, surface: (typeof SURFACES)[number] = 'terminal') =>
  ({ ...SITE, surface, component: 'ToolUse', requestId: props.tool_use_id, props }) as const

// A failed call's row opens by itself and draws the answer there; closed, the answer is
// its ToolResult's again.
async function closeRow($: Engine, id: string, tool = 'Bash') {
  const row = await $.ui.mount(toolUse(call(tool, { command: '' }, { tool_use_id: id, isErrored: true })))
  await row.press({ key: 'disclose' })
  await row.unmount()
}

test('the terminal skin paints rows in the terminal\u2019s ANSI colours and bands in Claude Code\u2019s theme', async ($, on) => {
  stubEngine(on)
  await runSkin($, 'terminal')

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' }), 'terminal'))
  expect(spanColor((await row.find({ type: 'Text', text: /Bash/ })) as Found, 'Bash')).toBe('ansi256(3)')
  await row.unmount()

  const table = await $.ui.mount(tableReply('terminal'))
  const bands = ((await table.findAll({ type: 'Box' })) as { props: { backgroundColor?: unknown } }[]).map(box => box.props.backgroundColor)
  expect(bands).toContain('userMessageBackground')
  await table.unmount()

  const desktop = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' }), 'desktop'))
  expect(spanColor((await desktop.find({ type: 'Text', text: /Bash/ })) as Found, 'Bash')).toMatch(/^#[0-9a-f]{6}$/)
  await desktop.unmount()
})

test('a Bash call is a node on the terminal\u2019s rail and an icon row on the desktop', async ($, on) => {
  stubEngine(on)

  const terminal = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' }), 'terminal'))
  expect(await terminal.find({ type: 'Text', text: '┃' })).toBeDefined()
  expect(await terminal.find({ type: 'Text', text: /●─ Bash {2}pnpm test/ })).toBeDefined()
  await terminal.unmount()

  const desktop = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' }), 'desktop'))
  const icon = (await desktop.find({ type: 'Svg' })) as { props: { source: string } } | undefined
  expect(icon?.props.source).toContain('M5 7l5 5-5 5')
  expect(await desktop.find({ type: 'Text', text: /Bash {2}pnpm test/ })).toBeDefined()
  expect(await desktop.find({ type: 'Text', text: '┃' })).toBeUndefined()
  await desktop.unmount()

  const running = await $.ui.mount(toolUse(call('Bash', { command: 'sleep 9' }, { tool_use_id: 'tu3', isRunning: true }), 'desktop'))
  const spinning = (await running.find({ type: 'Svg' })) as { props: { source: string } } | undefined
  expect(spinning?.props.source).toContain('class="spin"')
})

test('an edit shows its added and removed lines', async ($, on) => {
  stubEngine(on)

  const output = { structuredPatch: [{ lines: ['+a', '+b', '-c'] }] }
  const ui = await $.ui.mount(toolUse(call('Edit', { file_path: '/work/a.ts' }, { output })))

  expect(await ui.find({ type: 'Text', text: '+2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' −1' })).toBeDefined()
})

test('a failed call shows the error mark, a running one the running mark', async ($, on) => {
  stubEngine(on)

  const failed = await $.ui.mount(toolUse(call('Read', { file_path: '/work/a.ts' }, { isErrored: true })))
  expect(await failed.find({ type: 'Text', text: /✕─ Read/ })).toBeDefined()

  const running = await $.ui.mount(toolUse(call('Bash', { command: 'sleep 9' }, { tool_use_id: 'tu2', isRunning: true })))
  expect(await running.find({ type: 'Text', text: /○─ Bash/ })).toBeDefined()
})

test('tools a skin cannot redraw faithfully keep their own row', async ($, on) => {
  stubEngine(on)

  const ui = await $.ui.mount(toolUse(call('Task', { description: 'dig' })))

  expect(await ui.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('a folded group is one node, an expanded one keeps its rows', async ($, on) => {
  stubEngine(on)

  const calls = [call('Read', {}), call('Read', {}), call('Grep', { pattern: 'x' })]
  const group = (isExpanded: boolean) =>
    ({ ...SITE, surface: 'terminal', component: 'ToolGroup', requestId: 'g1', props: { calls, isActive: false, isExpanded } }) as const

  const folded = await $.ui.mount(group(false))
  expect(await folded.find({ type: 'Text', text: /Read 2 · Search 1/ })).toBeDefined()
  await folded.unmount()

  const expanded = await $.ui.mount(group(true))
  expect(await expanded.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('a folded group ends in a ▸ that says a click opens it, > with ascii icons', async ($, on) => {
  stubEngine(on)

  const calls = [call('Read', {}), call('Read', {}), call('Grep', { pattern: 'x' })]
  const ends = async (mark: string) => {
    const row = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'ToolGroup', requestId: 'g-marker', props: { calls, isActive: false, isExpanded: false } })
    const found = (await row.find({ type: 'Text', text: new RegExp(`Read 2 · Search 1 +${mark}$`) })) !== undefined
    const button = (await row.find({ type: 'Button' })) !== undefined
    await row.unmount()

    return { found, button }
  }

  expect((await ends('▸')).found, 'the line ends in ▸').toBe(true)
  expect((await ends('▸')).button, 'a text, not a button: the click still reaches Claude Code').toBe(false)

  await runSkin($, 'icons ascii')
  expect((await ends('>')).found, 'ascii icons: a > instead').toBe(true)
  expect((await ends('▸')).found, 'and no ▸').toBe(false)
})

test('/skin expand on hands a folded group to Claude Code opened, /skin expand off draws the one-line group again', async ($, on) => {
  // What Claude Code is asked to draw, with the flag the skin left on it. It answers before
  // the stub, which draws every row that reaches it.
  const asked: boolean[] = []
  on('ui.render', { component: 'ToolGroup' }, ($, e) => {
    asked.push(e.props.isExpanded)

    return STOCK
  })
  stubEngine(on)

  const calls = [call('Read', {}), call('Read', {}), call('Grep', { pattern: 'x' })]
  const isLine = async () => {
    const row = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'ToolGroup', requestId: 'g1', props: { calls, isActive: false, isExpanded: false } })
    const found = (await row.find({ type: 'Text', text: /Read 2 · Search 1/ })) !== undefined
    await row.unmount()

    return found
  }

  expect(await isLine(), 'a folded group is one line by default').toBe(true)
  expect(asked, 'and Claude Code is not asked').toEqual([])

  await runSkin($, 'expand on')
  expect(await isLine(), 'expand on: the skin stops drawing the line').toBe(false)
  expect(asked, 'and Claude Code is asked for the group opened').toEqual([true])

  await runSkin($, 'expand off')
  expect(await isLine(), 'expand off: the line is back').toBe(true)
})

test('/skin expand on: a click on the group’s line folds it to one line, a second click opens it again', async ($, on) => {
  stubEngine(on)
  await runSkin($, 'expand on')

  const calls = [call('Read', {}), call('Read', {}), call('Grep', { pattern: 'x' })]
  // Claude Code flips its flag on each click: it began false, a click makes it true.
  const isLine = async (isExpanded: boolean) => {
    const row = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'ToolGroup', requestId: 'g-click', props: { calls, isActive: false, isExpanded } })
    const found = (await row.find({ type: 'Text', text: /Read 2 · Search 1/ })) !== undefined
    await row.unmount()

    return found
  }

  expect(await isLine(false), 'drawn open as it began').toBe(false)
  expect(await isLine(true), 'one click: folded to the line').toBe(true)
  expect(await isLine(false), 'two clicks: open again').toBe(false)

  await runSkin($, 'expand off')
  expect(await isLine(false), 'expand off: the flag rules again, false is the line').toBe(true)
  expect(await isLine(true), 'and true is Claude Code’s open group').toBe(false)
})

test('a typed prompt sits in an outline sized to its text, other senders keep their row', async ($, on) => {
  stubEngine(on)

  const prompt = (kind: 'composer' | 'task-notification') =>
    ({ ...SITE, surface: 'terminal', component: 'UserMessage', requestId: 'm1', props: { text: 'fix the build', origin: { kind }, isExpanded: false } }) as const

  const typed = await $.ui.mount(prompt('composer'))
  const column = (await typed.find({ type: 'Box' })) as { props: { alignItems?: string }; children?: readonly { props?: { borderStyle?: string } }[] } | undefined
  // The outline hugs the text: its column does not stretch it to the full width.
  expect(column?.props.alignItems).toBe('flex-start')
  expect(column?.children?.[0]?.props?.borderStyle).toBe('round')
  expect(await typed.find({ type: 'Text', text: 'fix the build' })).toBeDefined()
  await typed.unmount()

  const notice = await $.ui.mount(prompt('task-notification'))
  expect(await notice.find({ type: 'Text', text: 'stock row' })).toBeDefined()
  await notice.unmount()
})

test('the prompt outline follows muted until a skin sets border', async ($, on) => {
  stubEngine(on)

  const outline = async () => {
    const typed = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'UserMessage', requestId: 'm1', props: { text: 'fix the build', origin: { kind: 'composer' }, isExpanded: false } })
    const column = (await typed.find({ type: 'Box' })) as { children?: readonly { props?: { borderColor?: string } }[] } | undefined
    await typed.unmount()

    return column?.children?.[0]?.props?.borderColor
  }

  await runSkin($, 'gruvbox')
  expect(await outline(), 'a skin that sets no border keeps the outline in muted').toBe(gruvbox.palette.muted)

  await $.tool.call({ tool: 'mcp__skins__design', action: 'save', name: 'sunset', base: 'gruvbox', palette: { border: '#ff8800' } })
  expect(await outline(), 'a skin that sets border draws the outline in it').toBe('#ff8800')
})

test('a prompt in Markdown shows its marks as typed, and brackets and parentheses never open math', () => {
  expect(literal('a *b* `c` #d')).toBe('a \\*b\\* \\`c\\` \\#d')
  // `\(…\)` and `\[…\]` are inline and display math in the desktop app's Markdown, and `\,` a thin space.
  expect(literal('== Receipt rule set g3dk-inbound (new, made active)')).toBe('\\=\\= Receipt rule set g3dk\\-inbound &#40;new\\, made active&#41;')
  expect(literal('see [x] here')).toBe('see &#91;x&#93; here')
  // A backslash typed before a bracket stays an escaped backslash, not a math opener.
  expect(literal('\\(x\\) and \\[y\\]')).toBe('\\\\&#40;x\\\\&#41; and \\\\&#91;y\\\\&#93;')
  // A link typed out shows as typed, and a digit with `)` does not open an ordered list.
  expect(literal('[a](b)')).toBe('&#91;a&#93;&#40;b&#41;')
  expect(literal('1) first')).toBe('1&#41; first')
})

test('on the desktop every prompt keeps the app message, with its copy and rewind buttons', async ($, on) => {
  stubEngine(on)

  for (const mode of ['left', 'right', 'plain']) {
    await runSkin($, `prompt ${mode}`)
    const typed = await $.ui.mount({ ...SITE, surface: 'desktop', component: 'UserMessage', requestId: 'm1', props: { text: 'fix the build', origin: { kind: 'composer' }, isExpanded: false } })
    expect(await typed.find({ type: 'Text', text: 'stock row' }), mode).toBeDefined()
    await typed.unmount()
  }
})

test('/skin prompt right moves the outline to the right, and the settings pane moves it back', async ($, on) => {
  stubEngine(on)
  const alignOf = async () => {
    const typed = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'UserMessage', requestId: 'm1', props: { text: 'fix the build', origin: { kind: 'composer' }, isExpanded: false } })
    const column = (await typed.find({ type: 'Box' })) as { props: { alignItems?: string } } | undefined
    await typed.unmount()

    return column?.props.alignItems
  }

  await runSkin($, 'prompt right')
  expect(await alignOf()).toBe('flex-end')

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ key: 'prompt' }))?.props.label).toBe('prompt right')
  await pane.press({ key: 'prompt' })
  await pane.unmount()
  expect(await alignOf()).toBe('flex-start')
})

test('/skin prompt plain draws the prompt without an outline, and the settings pane cycles left, right, plain', async ($, on) => {
  stubEngine(on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const press = async () => {
    await pane.press({ key: 'prompt' })

    return (await pane.find({ key: 'prompt' }))?.props.label
  }

  await runSkin($, 'prompt left')
  expect(await press()).toBe('prompt right')
  expect(await press()).toBe('prompt plain')

  const typed = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'UserMessage', requestId: 'm1', props: { text: 'fix the build', origin: { kind: 'composer' }, isExpanded: false } })
  const column = (await typed.find({ type: 'Box' })) as { props: { alignItems?: string }; children?: readonly { props?: { borderStyle?: string } }[] } | undefined
  expect(column?.props.alignItems).toBe('flex-start')
  expect(column?.children?.[0]?.props?.borderStyle).toBeUndefined()
  expect(await typed.find({ type: 'Text', text: '▍ ' })).toBeDefined()
  expect(await typed.find({ type: 'Text', text: 'fix the build' })).toBeDefined()
  await typed.unmount()

  expect(await press()).toBe('prompt left')
  await pane.unmount()
})

test('the settings pane switches inline code between the skin’s colour and the accent red', async ($, on) => {
  stubEngine(on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const press = async () => {
    await pane.press({ key: 'code' })

    return (await pane.find({ key: 'code' }))?.props.label
  }

  expect((await pane.find({ key: 'code' }))?.props.label).toBe('code skin')
  expect(await press()).toBe('code accent')
  expect(await press()).toBe('code skin')
  await pane.unmount()
})

test('a reply with a table draws the table, a reply without one keeps its own drawing', async ($, on) => {
  stubEngine(on)

  const reply = (text: string) =>
    ({ ...SITE, surface: 'terminal', component: 'AssistantMessage', requestId: 'r1', props: { text, isFirstOfReply: true } }) as const

  const withTable = await $.ui.mount(reply('Limits:\n\n| Route | Limit |\n|---|--:|\n| /chat | 60 |\n| /up | 10 |'))
  expect(await withTable.find({ type: 'Text', text: 'Limits:' })).toBeDefined()
  expect(await withTable.find({ type: 'Text', text: 'Route' })).toBeDefined()
  expect(await withTable.find({ type: 'Text', text: '10' })).toBeDefined()
  await withTable.unmount()

  const plain = await $.ui.mount(reply('No table | here, just a pipe.'))
  expect(await plain.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('the markdown pack draws alerts and task lists everywhere, headings and paragraphs on the terminal', async ($, on) => {
  stubEngine(on)

  const text = '## Plan\n\nRan 54 tests in 3.2s.\n\n> [!WARNING]\n> This deletes the cache.\n\n- [x] parse\n- [ ] draw'
  const reply = (surface: (typeof SURFACES)[number]) =>
    ({ ...SITE, surface, component: 'AssistantMessage', requestId: `md-${surface}`, props: { text, isFirstOfReply: true } }) as const

  const terminal = await $.ui.mount(reply('terminal'))
  expect(await terminal.find({ type: 'Text', text: '▍ Plan' })).toBeDefined()
  expect(spanColor((await terminal.find({ type: 'Text', text: /Ran 54 tests/ })) as Found, '3.2s')).toBe('#f5f5f5')
  expect(await terminal.find({ type: 'Text', text: '▲ Warning' })).toBeDefined()
  expect(JSON.stringify(await terminal.find({ type: 'Box' }))).toContain('"borderStyle":"round"')
  expect(await terminal.find({ type: 'Text', text: '☑ ' })).toBeDefined()
  expect(await terminal.find({ type: 'Text', text: '1/2 done' })).toBeDefined()
  await terminal.unmount()

  const desktop = await $.ui.mount(reply('desktop'))
  expect(await desktop.find({ type: 'Text', text: '▲ Warning' })).toBeDefined()
  // The desktop's own markdown sets headings and paragraphs.
  expect(((await desktop.find({ type: 'Markdown' })) as Found)?.props.text).toBe('## Plan\n\nRan 54 tests in 3.2s.')
  await desktop.unmount()

  await runSkin($, 'markdown off')
  const off = await $.ui.mount(reply('terminal'))
  expect(await off.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('a desktop reply keeps the line breaks it was written with, inside a paragraph and in an alert', async ($, on) => {
  stubEngine(on)

  // The table is what brings the skin in on the desktop; the prose beside it is the point.
  const text = '`\u2605 Insight`\nThe vacation lands inside the chain.\n\n> [!NOTE]\n> One line.\n> And the next.\n\n| Route | Limit |\n|---|--:|\n| /chat | 60 |'
  const desktop = await $.ui.mount({ ...SITE, surface: 'desktop', component: 'AssistantMessage', requestId: 'breaks', props: { text, isFirstOfReply: true } })

  const blocks = (await desktop.findAll({ type: 'Markdown' })) as readonly Found[]
  const prose = blocks.map(block => block?.props.text as string)
  expect(prose.some(block => block.includes('`\u2605 Insight`  \nThe vacation lands inside the chain.'))).toBe(true)
  expect(prose.some(block => block.includes('One line.  \nAnd the next.'))).toBe(true)
  await desktop.unmount()
})

test('a terminal table sizes Korean, Chinese, Japanese and emoji cells to their full width', async ($, on) => {
  stubEngine(on)

  const cells = ['레일, 스피너', '中文字符', 'カタカナ', '🚀 ship']
  const text = `| Slot | Use |\n|---|---|\n${cells.map((cell, i) => `| s${i} | ${cell} |`).join('\n')}`
  const ui = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'AssistantMessage', requestId: 'cjk', props: { text, isFirstOfReply: true } })

  type Node = { type?: string; props?: { width?: unknown }; children?: readonly (Node | string)[] }
  // The box a cell's Text sits in, found by the cell's text.
  const boxOf = (node: Node | string | undefined, cell: string): Node | undefined => {
    if (node === undefined || typeof node === 'string') {
      return undefined
    }
    const holds = node.children?.some(child => typeof child !== 'string' && child.type === 'Text' && child.children?.join('') === cell)
    return holds ? node : node.children?.map(child => boxOf(child, cell)).find(found => found !== undefined)
  }
  const root = (await ui.find({ type: 'Box' })) as Node

  for (const cell of cells) {
    expect(await ui.find({ type: 'Text', text: cell })).toBeDefined()
    // Each cell's box holds its terminal width plus padding, so nothing is cut with an ellipsis.
    expect(boxOf(root, cell)?.props?.width).toBe(widthOf('레일, 스피너') + 2)
  }

  expect(await ui.find({ type: 'Text', text: /…$/ })).toBeUndefined()
  await ui.unmount()
})

test('a terminal table that spans its row keeps each column at its own width', async ($, on) => {
  stubEngine(on)

  type Node = { type?: string; props?: Record<string, unknown>; children?: readonly (Node | string)[] }
  const all = (node: Node | string | undefined): Node[] =>
    node === undefined || typeof node === 'string' ? [] : [node, ...(node.children ?? []).flatMap(all)]
  const holds = (node: Node | string | undefined, text: string) =>
    typeof node !== 'string' && node?.children?.some(child => typeof child !== 'string' && child.type === 'Text' && child.children?.join('') === text) === true
  // A spanning table's cells grow from nothing, so flex hands each column the row's inner
  // width in proportion to its grow factor. The header row, found by its first cell.
  const shares = (root: Node, first: string, inner: number): number[] => {
    const row = all(root).find(node => node.props?.flexDirection === 'row' && holds(node.children?.[0], first))
    const grows = (row?.children ?? []).map(cell => (typeof cell === 'string' ? 0 : Number(cell.props?.flexGrow)))
    const total = grows.reduce((sum, grow) => sum + grow, 0)

    return grows.map(grow => (inner * grow) / total)
  }

  // Wide enough to span the 100 columns: the one-cell `#` column still needs its padding.
  const step = 'Install the plugin from the marketplace, then restart Claude Code so the hooks module loads and the skin draws'
  const wide = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'AssistantMessage', requestId: 'span', props: { text: `| # | Step |\n|---|---|\n| 1 | ${step} |`, isFirstOfReply: true } })
  const [number = 0] = shares((await wide.find({ type: 'Box' })) as Node, '#', 100 - 2)
  expect(number).toBeGreaterThanOrEqual(widthOf('#') + 2)
  await wide.unmount()

  // Beside a diagram a table gets its natural width, which also makes it span.
  const text = '| Name | Description |\n|---|---|\n| left | short note here |\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```'
  const beside = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'AssistantMessage', requestId: 'beside', props: { text, isFirstOfReply: true } })
  const root = (await beside.find({ type: 'Box' })) as Node
  const placed = all(root).find(node => node.props?.columnGap === 2)?.children?.[0] as Node | undefined
  const [name = 0, description = 0] = shares(root, 'Name', Number(placed?.props?.width) - 2)
  expect(name).toBeGreaterThanOrEqual(widthOf('Name') + 2)
  expect(description).toBeGreaterThanOrEqual(widthOf('short note here') + 2)
})

test('the terminal spinner shimmers, the desktop one is an animated icon beside its step', async ($, on) => {
  stubEngine(on)

  const spinner = (surface: (typeof SURFACES)[number]) =>
    ({ ...SITE, surface, component: 'Spinner', requestId: 'main', props: { word: 'Sauteing', message: null, suffix: '…', mode: 'responding' } }) as const

  const terminal = await $.ui.mount(spinner('terminal'))
  expect(await terminal.find({ type: 'Text', text: /^⠋ .+…/ })).toBeDefined()
  await terminal.unmount()

  const desktop = await $.ui.mount(spinner('desktop'))
  const icon = (await desktop.find({ type: 'Svg' })) as { props: { source: string } } | undefined
  expect(icon?.props.source).toContain('class="bar')
  expect(await desktop.find({ type: 'Text', text: 'Sauteing' })).toBeDefined()
})

test('the turn footer names the time in the skin’s words', async ($, on) => {
  stubEngine(on)

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'terminal',
    component: 'TurnDuration',
    requestId: 'f1',
    props: { word: 'Baked', durationMs: 64000 },
  })

  expect(await ui.find({ type: 'Text', text: /^◆ .+ in 1m 4s$/ })).toBeDefined()
})

test('/skin words claude hands Claude Code’s own spinner and footer words through, /skin words skin takes the skin’s back', async ($, on) => {
  stubEngine(on)

  const spinner = () =>
    $.ui.mount({ ...SITE, surface: 'terminal', component: 'Spinner', requestId: 'main', props: { word: 'Sauteing', message: null, suffix: '…', mode: 'responding' } })
  const footer = () =>
    $.ui.mount({ ...SITE, surface: 'terminal', component: 'TurnDuration', requestId: 'f1', props: { word: 'Baked', durationMs: 64000 } })
  const seen = async () => {
    const row = await spinner()
    const turn = await footer()
    const words = {
      spinner: (await row.find({ type: 'Text', text: /^⠋ Sauteing…/ })) !== undefined,
      footer: (await turn.find({ type: 'Text', text: /^◆ Baked in 1m 4s$/ })) !== undefined,
    }
    await row.unmount()
    await turn.unmount()

    return words
  }

  expect(await seen(), 'noir draws its own words by default').toEqual({ spinner: false, footer: false })

  await runSkin($, 'words claude')
  expect(await seen(), 'noir is a built-in skin, and its words step aside').toEqual({ spinner: true, footer: true })

  await runSkin($, 'words skin')
  expect(await seen()).toEqual({ spinner: false, footer: false })
})

test('the question dialog keeps Claude Code’s drawing under a band naming its topics', async ($, on) => {
  stubEngine(on)

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'terminal',
    component: 'AskUserQuestion',
    requestId: 'q1',
    props: { tool: 'AskUserQuestion', questions: [{ header: 'Approach' }, { header: 'Store' }] },
  })

  expect(await ui.find({ type: 'Text', text: /Approach {2}· {2}Store/ })).toBeDefined()
})

test('the settings pane picks a skin, switches the rail and paints a slot', async ($, on) => {
  stubEngine(on)

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'skin-dracula' })
  await pane.press({ key: 'toggle-rail' })
  await pane.unmount()

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  const found = await row.find({ type: 'Text', text: /Bash/ })
  expect(spanColor(found, 'Bash')).toBe('#f1fa8c')
  expect(await row.find({ type: 'Text', text: '┃' })).toBeUndefined()
  await row.unmount()

  const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await again.input({ key: 'hex', text: '#ff0000' })
  await again.unmount()

  expect((await runSkin($, 'list')).text).toMatch(/\| my-dracula \(current\) +\| yours +\|/)
})

test('the agent’s design tool saves a skin and it applies at once', async ($, on) => {
  stubEngine(on)

  const out = await $.tool.call({
    tool: 'mcp__skins__design',
    action: 'save',
    name: 'sunset',
    base: 'gruvbox',
    palette: { run: '#ff8800' },
  })
  expect(out.deny).toBeUndefined()

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await row.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#ff8800')

  const refused = await $.tool.call({ tool: 'mcp__skins__design', action: 'save', name: 'dracula' })
  expect(refused.deny).toContain('built-in')
})

test('/skin with no argument opens the settings pane', async ($, on) => {
  stubEngine(on)

  const answer = await runSkin($, '')

  expect(answer.text).toBeUndefined()
})

test('a table wider than its share spans the column instead of running off it', async ($, on) => {
  stubEngine(on)

  const wide = `| File | What changed |\n|---|---|\n| server.ts | ${'a long description '.repeat(6)} |`

  for (const surface of ['terminal'] as const) {
    const ui = await $.ui.mount({
      ...SITE,
      surface,
      component: 'AssistantMessage',
      requestId: 'r2',
      props: { text: wide, isFirstOfReply: true },
    })
    type Node = { props?: { width?: unknown; position?: unknown; top?: unknown; borderStyle?: unknown }; children?: readonly Node[] }
    const reply = (await ui.find({ type: 'Box' })) as Node
    const frame = reply.children?.[0]
    // Copy sits on the bordered box's top row, laid over it from the plain Box around it:
    // inside the bordered box, Windows Terminal drew the border over it (#54).
    const bordered = frame?.children?.[0]
    const control = frame?.children?.at(-1)

    expect(frame?.props?.width).toBe('100%')
    expect(bordered?.props?.borderStyle).toBe('round')
    expect(bordered?.children?.some(child => child.props?.position === 'absolute')).toBe(false)
    expect(control?.props?.position).toBe('absolute')
    expect(control?.props?.top).toBe(0)
    // The long cell wraps onto more lines instead of being cut.
    expect(await ui.find({ type: 'Text', text: /…$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^a long description/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a terminal table wraps long cells within their column in full, with no … (#59)', async ($, on) => {
  stubEngine(on)

  const sentence = 'They run in the background and report back when they are done'
  const endless = 'word '.repeat(400).trim()
  const text = `| | Option A | Option B |\n|---|---|---|\n| What happens to the sessions? | ${sentence} | ${sentence} |\n| Cap | ${endless} | x |`
  const ui = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'AssistantMessage', requestId: 'wrap', props: { text, isFirstOfReply: true } })
  type Node = { type?: string; children?: readonly (Node | string)[] }
  const texts = (node: Node | string | undefined): string[] =>
    node === undefined || typeof node === 'string' ? [] : node.type === 'Text' ? [node.children?.join('') ?? ''] : (node.children ?? []).flatMap(texts)
  const shown = texts((await ui.find({ type: 'Box' })) as Node)

  // Every word of the wrapped cell is drawn, split over lines of its column.
  expect(shown.filter(line => sentence.includes(line) && line !== '').join(' ')).toContain(sentence)
  // The terminal has no tooltip to read a cut cell by, so a long cell keeps every word.
  expect(shown.filter(line => line.startsWith('word')).join(' ')).toBe(endless)
  expect(shown.filter(line => line.endsWith('…'))).toHaveLength(0)
  await ui.unmount()
})

test('the desktop draws a table as an animated vector card, with a tooltip on a cut cell', async ($, on) => {
  stubEngine(on)

  const text = `| Skin | Accent | Note |
|---|---|---|
| dracula | #bd93f9 | ${'a very long note '.repeat(30)} |
| x<y | +18 −3 | ok |`
  const ui = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'r3',
    props: { text, isFirstOfReply: true },
  })
  const svg = (await ui.find({ type: 'Svg' })) as { props: { source: string; isInteractive?: boolean; alt: string } } | undefined

  expect(svg?.props.isInteractive).toBeUndefined()
  expect(svg?.props.source).toContain('class="row"')
  expect(svg?.props.source).toContain('<circle')
  expect(svg?.props.source).toContain('x&lt;y')
  expect(svg?.props.alt).toContain('Skin | Accent | Note')
})

test('a desktop card with a Copy button leaves its size to its markup, so one wider than the reply is scaled to fit', async ($, on) => {
  stubEngine(on)

  const ui = await $.ui.mount({ ...SITE, surface: 'desktop', component: 'AssistantMessage', requestId: 'r4', props: { text: '| a | b |\n|---|---|\n| 1 | 2 |', isFirstOfReply: true } })
  const svg = (await ui.find({ type: 'Svg' })) as { props: { width?: number; height?: number } } | undefined

  expect(svg).toBeDefined()
  expect(svg?.props.width).toBeUndefined()
  expect(svg?.props.height).toBeUndefined()
})

test('a card spans the reply column the desktop reports, within its range', async () => {
  expect(cardWidth(106)).toBe(763)
  expect(cardWidth(10)).toBe(480)
  expect(cardWidth(400)).toBe(1600)
})

test('a card animates on its first draw only, so a streaming reply does not flicker', async ($, on) => {
  stubEngine(on)

  const reply = (requestId: string, text: string) =>
    ({ ...SITE, surface: 'desktop', component: 'AssistantMessage', requestId, props: { text, isFirstOfReply: true } }) as const
  const sourceOf = async (requestId: string, text: string) => {
    const ui = await $.ui.mount(reply(requestId, text))
    const source = ((await ui.find({ type: 'Svg' })) as { props: { source: string } } | undefined)?.props.source ?? ''

    await ui.unmount()

    return source
  }
  const table = '| a | b |\n|---|---|\n| 1 | 2 |'

  const first = await sourceOf('s1', table)
  const streamed = await sourceOf('s1', `${table}\n| 3 | 4 |`)
  const other = await sourceOf('s2', table)

  expect(first).not.toContain('animation:none!important')
  expect(streamed).toContain('animation:none!important')
  expect(streamed).toContain('>3<')
  expect(other).not.toContain('animation:none!important')
})

test('on the desktop a shell fence keeps the app’s own block, for its Run button', async ($, on) => {
  stubEngine(on)

  const reply = (requestId: string, text: string) =>
    ({ ...SITE, surface: 'desktop', component: 'AssistantMessage', requestId, props: { text, isFirstOfReply: true } }) as const

  const alone = await $.ui.mount(reply('sh1', 'Run:\n\n```bash\npnpm test\n```'))
  expect(await alone.find({ type: 'Text', text: 'stock row' })).toBeDefined()
  await alone.unmount()

  const mixed = await $.ui.mount(reply('sh2', '| a | b |\n|---|---|\n| 1 | 2 |\n\n```bash\npnpm test\n```'))
  const markdown = (await mixed.find({ type: 'Markdown', text: 'pnpm test' })) as { props: { text: string } } | undefined
  expect(markdown?.props.text).toContain('```bash')
  expect(await mixed.find({ type: 'Svg' })).toBeDefined()
})

test('with tables as text the desktop gets a text grid and the app’s own code block, both selectable', async ($, on) => {
  stubEngine(on)

  await runSkin($, 'tables text')

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'tx1',
    props: { text: '| Route | Limit |\n|---|---|\n| /chat | 60 |\n\n```ts\nconst a = 1\n```', isFirstOfReply: true },
  })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\/chat/ })).toBeDefined()
  const code = (await ui.find({ type: 'Markdown', text: 'const a' })) as { props: { text: string } } | undefined
  expect(code?.props.text).toContain('```ts')
  await ui.unmount()

  await runSkin($, 'tables off')

  const stock = await $.ui.mount({ ...SITE, surface: 'desktop', component: 'AssistantMessage', requestId: 'tx2', props: { text: '| a |\n|---|\n| 1 |', isFirstOfReply: true } })
  expect(await stock.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('with tables as text a long desktop cell is drawn whole for the app to wrap, never cut with … (#105)', async ($, on) => {
  stubEngine(on)
  await runSkin($, 'tables text')

  const long = 'This cell has enough text to go past the column width and needs to wrap onto several lines up to its last word, which is: end.'
  const ui = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'tx3',
    props: { text: `| Item | Description |
|---|---|
| Short | ok |
| Long | ${long} |`, isFirstOfReply: true },
  })
  const cell = (await ui.find({ type: 'Text', text: long })) as { props: { wrap?: string } } | undefined

  expect(cell?.props.wrap).toBe('wrap')
  const texts = (await ui.findAll({ type: 'Text' })) as { children?: unknown[] }[]
  expect(texts.some(node => node.children?.some(child => typeof child === 'string' && child.endsWith('…')))).toBe(false)
  await ui.unmount()
})

test('on the desktop an edit is a diff card and a shell command a terminal card', async ($, on) => {
  stubEngine(on)

  const result = (tool: string, output: unknown, isErrored = false) =>
    ({ ...SITE, surface: 'desktop', component: 'ToolResult', requestId: 'tr1', props: { tool_use_id: 'tr1', tool, output, isErrored } }) as const
  const sourceOf = async (ui: { find: (q: { type: string }) => Promise<unknown> }) =>
    ((await ui.find({ type: 'Svg' })) as { props: { source: string } } | undefined)?.props.source ?? ''

  const edit = await $.ui.mount(result('Edit', { filePath: '/work/src/a.ts', structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }] }))
  expect(await sourceOf(edit)).toContain('src/a.ts')
  await edit.unmount()

  const shell = await $.ui.mount(result('Bash', { stdout: 'built', stderr: '', interrupted: false }))
  expect(await sourceOf(shell)).toContain('built')
  await shell.unmount()

  const terminal = await $.ui.mount({ ...result('Bash', { stdout: 'built', stderr: '', interrupted: false }), surface: 'terminal' })
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  expect(await terminal.find({ type: 'Text', text: 'built' })).toBeDefined()
})

test('a code fence is a card on the desktop, highlighted rows in the terminal, markdown with highlight off', async ($, on) => {
  stubEngine(on)

  const reply = (surface: (typeof SURFACES)[number]) =>
    ({ ...SITE, surface, component: 'AssistantMessage', requestId: 'c1', props: { text: 'Run:\n\n```ts\nconst a = 1\n```', isFirstOfReply: true } }) as const

  const desktop = await $.ui.mount(reply('desktop'))
  expect(((await desktop.find({ type: 'Svg' })) as { props: { source: string } } | undefined)?.props.source).toContain('const')
  await desktop.unmount()

  const terminal = await $.ui.mount(reply('terminal'))
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  expect(spanColor((await terminal.find({ type: 'Text', text: 'const a = 1' })) as Found, 'const')).toBe(noir.palette.web)
  await terminal.unmount()

  await runSkin($, 'highlight off')
  const plain = await $.ui.mount(reply('terminal'))
  expect(await plain.find({ type: 'Markdown' })).toBeDefined()
})

const FLOW = 'Steps:\n\n```mermaid\nflowchart TD\n  A[Plan] --> B[Build]\n  B -->|ship| C[Live]\n```'

const chartReply = (surface: (typeof SURFACES)[number], text = FLOW) =>
  ({ ...SITE, surface, component: 'AssistantMessage', requestId: 'm1', props: { text, isFirstOfReply: true } }) as const

test('a Mermaid fence is a chart card on the desktop and a laid-out diagram in the terminal', async ($, on) => {
  stubEngine(on)

  const desktop = await $.ui.mount(chartReply('desktop'))
  const card = (await desktop.find({ type: 'Svg' })) as { props: { source: string; alt: string } } | undefined
  expect(card?.props.source).toContain('FLOWCHART')
  expect(card?.props.alt).toContain('Build → Live (ship)')
  await desktop.unmount()

  // Boxes drawn in cells, each in a colour of its own, the links quiet.
  const terminal = await $.ui.mount(chartReply('terminal'))
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  expect(await terminal.find({ type: 'Text', text: 'FLOWCHART' })).toBeDefined()
  const art = (await terminal.findAll({ type: 'Text' })).map(text => JSON.stringify(text.children ?? []))
  expect(art.some(row => row.includes('┌') && row.includes('┐'))).toBe(true)
  expect(art.some(row => row.includes('▼'))).toBe(true)
  const plan = await terminal.find({ type: 'Text', text: 'Plan' })
  const build = await terminal.find({ type: 'Text', text: 'Build' })
  expect(spanColor(plan, '│')).toBeDefined()
  expect(spanColor(plan, '│')).not.toBe(spanColor(build, '│'))
  await terminal.unmount()

  const sequence = await $.ui.mount(chartReply('terminal', '```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Yo\n```'))
  expect(await sequence.find({ type: 'Text', text: 'SEQUENCE' })).toBeDefined()
  expect(await sequence.find({ type: 'Text', text: 'Alice' })).toBeDefined()
  await sequence.unmount()

  const bars = await $.ui.mount(chartReply('terminal', '```mermaid\nxychart-beta\n  x-axis [a, b, c]\n  bar [3, 7, 5]\n```'))
  const chartRows = (await bars.findAll({ type: 'Text' })).map(text => JSON.stringify(text.children ?? []))
  expect(chartRows.some(row => row.includes('█'))).toBe(true)
  await bars.unmount()

  // Pies stay ours: a bar per slice with its share.
  const pie = await $.ui.mount(chartReply('terminal', '```mermaid\npie title Pets\n  "Dogs" : 3\n  "Cats" : 1\n```'))
  expect(await pie.find({ type: 'Text', text: '3  75%' })).toBeDefined()
  await pie.unmount()

  const shares = await $.ui.mount(chartReply('terminal', '```mermaid\npie\n  "a" : 91\n  "b" : 9\n```'))
  expect(await shares.find({ type: 'Text', text: '9%' })).toBeDefined()
  await shares.unmount()
})

const GANTT = '```mermaid\ngantt\n  title Launch\n  dateFormat YYYY-MM-DD\n  section Build\n  Parser :done, p1, 2026-10-01, 4d\n  Cards :after p1, 3d\n```'
const GIT = '```mermaid\ngitGraph\n  commit id: "init"\n  branch dev\n  commit\n  checkout main\n  merge dev tag: "v1"\n```'

test('the new chart kinds draw as cards on the desktop and as cell art in the terminal', async ($, on) => {
  stubEngine(on)

  const desktop = await $.ui.mount(chartReply('desktop', GANTT))
  const card = (await desktop.find({ type: 'Svg' })) as { props: { source: string; alt: string } } | undefined
  expect(card?.props.source).toContain('Parser')
  expect(card?.props.alt).toContain('Cards: 2026-10-05 to 2026-10-08')
  await desktop.unmount()

  const gantt = await $.ui.mount(chartReply('terminal', GANTT))
  expect(await gantt.find({ type: 'Svg' })).toBeUndefined()
  expect(await gantt.find({ type: 'Text', text: 'GANTT' })).toBeDefined()
  const bars = (await gantt.findAll({ type: 'Text' })).map(text => JSON.stringify(text.children ?? []))
  expect(bars.some(row => row.includes('█'))).toBe(true)
  await gantt.unmount()

  const git = await $.ui.mount(chartReply('terminal', GIT))
  expect(await git.find({ type: 'Text', text: 'GIT GRAPH' })).toBeDefined()
  const lanes = (await git.findAll({ type: 'Text' })).map(text => JSON.stringify(text.children ?? []))
  expect(lanes.some(row => row.includes('◉'))).toBe(true)
  await git.unmount()
})

const textOf = (node: unknown): string =>
  typeof node === 'string' ? node : ((node as { children?: readonly unknown[] }).children ?? []).map(textOf).join('')

test('a terminal diagram keeps every link joined to its box', async ($, on) => {
  stubEngine(on)

  // A retry loop: the renderer alone leaves a junction out from the Pass? box, a stray
  // one inside Wait, and the retry link short of Test with no arrowhead.
  const source = [
    'flowchart TD',
    '  T[Test] --> P{Pass?}',
    '  P -->|yes| K[Package]',
    '  P -->|no| R{Retries?}',
    '  R -->|yes| W[Wait]',
    '  R -->|no| F[Failed]',
    '  W -->|retry| T',
    '  K --> M{Main?}',
    '  M -->|no| D[Done]',
  ].join('\n')
  const terminal = await $.ui.mount(chartReply('terminal', `\`\`\`mermaid\n${source}\n\`\`\``))
  const rows = (await terminal.findAll({ type: 'Text' })).map(textOf)

  expect(rows.some(row => row.includes('Pass?  ├────'))).toBe(true)
  expect(rows.some(row => row.includes('Test  │◄──retry┐'))).toBe(true)
  expect(rows.some(row => /│ {1,3}[├┤]|[├┤] {1,3}│|│ +┴ +│/.test(row))).toBe(false)
  await terminal.unmount()
})

const artRows = (source: string, ascii = false): string[] | null =>
  mermaidArt(source, 100, ascii)?.rows.map(row => row.map(run => run.text).join('')) ?? null

test('a terminal diagram gives wide characters the two cells they take', () => {
  const flow = artRows('flowchart LR\n  A[요청 받기] -->|예| B{성공?}\n  B --> C[처리]') ?? []
  const top = flow.find(row => row.startsWith('┌')) ?? ''
  const label = flow.find(row => row.includes('요청 받기')) ?? ''

  // The first box's label row ends in the same cell as its border rows.
  expect(widthOf(top.slice(0, top.indexOf('┐') + 1))).toBe(widthOf(label.slice(0, label.indexOf('├') + 1)))
  expect(flow.every(row => !row.includes('\ue000'))).toBe(true)

  const sequence = artRows('sequenceDiagram\n  사용자->>서버: 로그인 요청\n  서버-->>사용자: 완료') ?? []
  expect(sequence.some(row => row.includes('로그인 요청'))).toBe(true)
  // The participants' name row is as wide as the border row above it.
  expect(widthOf(sequence[1] ?? '')).toBe(widthOf(sequence[0] ?? ''))
  expect(sequence.every(row => !row.includes('\ue000'))).toBe(true)
})

test('a diagram the renderer cannot lay out with wide characters falls back to code', () => {
  // The renderer drops a node whose id is wide: only the first box would be drawn.
  expect(artRows('flowchart TD\n  A[開始] --> 請求\n  請求 --> B[End]')).toBeNull()
  expect(artRows('stateDiagram-v2\n  [*] --> 대기\n  대기 --> 진행')).toBeNull()
})

test('a diagram of narrow characters is drawn as the renderer lays it out', () => {
  expect(artRows('flowchart LR\n  A[Go] --> B[Stop]')?.[2]).toBe('│ Go ├───►│ Stop │')
})

test('a diagram too wide for the terminal falls back to rows, one nothing can read to its code', async ($, on) => {
  stubEngine(on)

  // Too wide even top to bottom: our own rows draw it.
  const label = 'A step whose name runs on well past forty cells'
  const fallback = await $.ui.mount({ ...chartReply('terminal', `\`\`\`mermaid\nflowchart LR\n  A[${label}] --> B[Done]\n\`\`\``), viewport: { columns: 40, rows: 30 } })
  const borders = (await fallback.findAll({ type: 'Box' })).map(box => box.props.borderStyle)
  expect(borders).toContain('single')
  await fallback.unmount()

  const broken = await $.ui.mount(chartReply('terminal', '```mermaid\nsequenceDiagram\n  ->>: ???\n```'))
  expect(await broken.find({ type: 'Text', text: 'SEQUENCE' })).toBeUndefined()
  await broken.unmount()
})

test('with charts off, or Mermaid the parser cannot read, the fence keeps its code drawing', async ($, on) => {
  stubEngine(on)

  const unread = await $.ui.mount(chartReply('desktop', '```mermaid\nsequenceDiagram\n  A->>B: hi\n```'))
  expect(((await unread.find({ type: 'Svg' })) as { props: { source: string } } | undefined)?.props.source).toContain('sequenceDiagram')
  await unread.unmount()

  await runSkin($, 'tables off')
  const tablesOff = await $.ui.mount(chartReply('terminal'))
  expect(await tablesOff.find({ type: 'Text', text: 'Plan' })).toBeDefined()
  await tablesOff.unmount()

  await runSkin($, 'charts off')
  const off = await $.ui.mount(chartReply('desktop'))
  expect(await off.find({ type: 'Svg' })).toBeUndefined()
})

test('while charts are on, the system prompt tells Claude it can answer with one', async ($, on) => {
  stubEngine(on)
  on('prompt.compose', () => ({ sections: [{ id: 'base', text: 'You are Claude.', scope: 'shared' as const }] }))

  const compose = (traits: readonly string[] = []) =>
    $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: traits as never })

  expect((await compose()).sections.map(section => section.id)).toEqual(['base', 'skins:charts'])
  expect((await compose(['print'])).sections.map(section => section.id)).toEqual(['base'])

  await runSkin($, 'hints off')
  expect((await compose()).sections.map(section => section.id)).toEqual(['base'])
  await runSkin($, 'hints on')
  await runSkin($, 'charts off')
  expect((await compose()).sections.map(section => section.id)).toEqual(['base'])
})

const BAND = (surface: (typeof SURFACES)[number], isWorking: boolean) =>
  ({
    ...SITE,
    surface,
    component: 'AbovePrompt',
    requestId: 'band',
    props: { ...NEWER_BAND, hasSurvey: false, isWorking, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} },
  }) as const

test('the band offers Compact, nudges at 70% context, and compacts on a press', async ($, on) => {
  let compacted = 0
  const toasts: string[] = []
  const clock = mock.clock(on, { now: 10_000 })
  on('session.cwd', () => ({ value: '/work' }))
  on('store.get', () => ({ value: undefined }))
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.render', () => STOCK)
  on('command.run', ($, e) => {
    if (e.command === 'compact') {
      compacted += 1
    }

    return {}
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 85 }, rateLimits: [] } }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

  const band = await $.ui.mount(BAND('desktop', false))
  expect(await band.find({ type: 'Text', text: 'Context is 85% full' })).toBeDefined()
  // A digit hotkey reaches it from an empty prompt where the terminal reports no clicks.
  expect(((await band.find({ key: 'compact' })) as { props: { hotkey?: string } } | undefined)?.props.hotkey).toBe('0')
  await band.press({ key: 'compact' })
  // It starts on a timer, outside the press, so the press ending cannot cancel it.
  expect(compacted).toBe(0)
  // Hidden until that run ends, so more presses cannot queue more runs.
  expect(await band.find({ key: 'compact' })).toBeUndefined()
  await clock.advance(1)
  expect(compacted).toBe(1)
  expect(await band.find({ key: 'compact' })).toBeDefined()
  expect(toasts).toEqual([])
  await band.unmount()

  const busy = await $.ui.mount(BAND('terminal', true))
  expect(await busy.find({ key: 'compact' })).toBeUndefined()
})

test('the context ring reads against the auto-compact window, not the model window', async ($, on) => {
  stubEngine(on, { usage: true })
  // Opus with a 1M window and auto-compact at 400k: 218k in use is 55%, not 22%.
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1_000_000, tokens: 218_300, percent: 22, breakdown: { rawMaxTokens: 400_000 } } as never, rateLimits: [] },
  }))
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  const source = await svgSource(band)
  expect(source).toContain('55%')
  expect(source).not.toContain('22%')
})

test('the context ring keeps the plain figure when no smaller compaction window is set', () => {
  expect(contextPercent({ window: 200_000, tokens: 84_000, percent: 42, breakdown: { rawMaxTokens: 200_000 } } as never)).toBe(42)
  expect(contextPercent({ window: 200_000, percent: 42 })).toBe(42)
  expect(contextPercent({ window: 200_000 })).toBe(null)
  expect(contextPercent({ window: 1_000_000, tokens: 450_000, breakdown: { rawMaxTokens: 400_000 } } as never)).toBe(100)
})

// Three meters, the context full enough for the nudge.
const bandEngine = (on: On) => {
  stubEngine(on, { usage: true })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200000, percent: 85 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 36 },
        { kind: 'seven_day', percentUsed: 28 },
      ],
    },
  }))
}

const spreadsEvenly = async (ui: { findAll: (q: { type: string }) => Promise<unknown> }) =>
  ((await ui.findAll({ type: 'Box' })) as { props: { justifyContent?: string; flexGrow?: number } }[]).some(
    el => el.props.justifyContent === 'space-evenly' && el.props.flexGrow === 1,
  )

test('the band draws each meter on its own, sized to its words, spread evenly beside Compact', async ($, on) => {
  bandEngine(on)
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  const meters = (await band.findAll({ type: 'Svg' })) as unknown as { props: { alt: string; width: number } }[]
  expect(meters.map(el => el.props.alt)).toEqual([expect.stringContaining('context'), expect.stringContaining('5h'), expect.stringContaining('7d')])
  // Each as wide as its ring and words, not a fixed 132px slot, so the gaps between them are what spreads.
  for (const meter of meters) expect(meter.props.width).toBeLessThan(132)
  expect(await spreadsEvenly(band)).toBe(true)
  expect(await band.find({ key: 'compact' })).toBeDefined()
  await band.unmount()

  const line = await $.ui.mount(BAND('terminal', false))
  expect(await spreadsEvenly(line)).toBe(true)
})

test('/skin compact off leaves the band to the meters, compact on brings the button back', async ($, on) => {
  bandEngine(on)
  await startDesktop($, on)

  await runSkin($, 'compact off')
  for (const surface of SURFACES) {
    const band = await $.ui.mount(BAND(surface, false))
    expect(await band.find({ key: 'compact' }), `${surface}: no button`).toBeUndefined()
    expect(await band.find({ type: 'Text', text: 'Context is 85% full' }), `${surface}: no nudge`).toBeUndefined()
    expect(await spreadsEvenly(band), `${surface}: the meters still spread`).toBe(true)
    await band.unmount()
  }

  await runSkin($, 'compact on')
  const band = await $.ui.mount(BAND('desktop', false))
  expect(await band.find({ key: 'compact' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: 'Context is 85% full' })).toBeDefined()
})

test('cards draw no background of their own', async ($, on) => {
  stubEngine(on)

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'bg',
    props: { text: '| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```', isFirstOfReply: true },
  })
  const svg = (await ui.find({ type: 'Svg' })) as { props: { source: string } } | undefined

  expect(svg?.props.source).not.toContain('background:')
})

test('/skin gallery opens a pane with every element, numbered, on both surfaces', async ($, on) => {
  stubEngine(on)

  expect((await runSkin($, 'gallery')).text).toBeUndefined()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, requestId: 'skins-gallery', surface })

    expect(await ui.find({ type: 'Text', text: /^1  Your prompt/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^11  Turn footer/ })).toBeDefined()
    await ui.unmount()
  }
})

test('on a light Claude Code theme the skin draws dark text for a light background', async ($, on) => {
  stubEngine(on)
  on('config.list', () => ({ value: [{ key: 'theme', label: 'Theme', kind: 'enum', value: 'light', provider: { kind: 'engine' }, isLocked: false }] as never }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await row.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#111111')
})

test('code blocks, tables and shell output get a Copy button that copies their text', async ($, on) => {
  stubEngine(on)
  const copied: string[] = []
  on('ui.copy', ($, e) => {
    copied.push(e.text)
    return { value: { isCopied: true } }
  })

  const text = 'Run:\n\n```ts\nconst a = 1\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |'

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...SITE, surface, component: 'AssistantMessage', requestId: `cp-${surface}`, props: { text, isFirstOfReply: true } })
    await ui.press({ key: 'copy-1' })
    await ui.press({ key: 'copy-2' })
    await ui.unmount()
  }

  const shell = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'ToolResult',
    requestId: 'cp-sh',
    props: { tool_use_id: 'cp-sh', tool: 'Bash', output: { stdout: 'built ok', stderr: '', interrupted: false }, isErrored: false },
  })
  await shell.press({ key: 'copy-output' })

  expect(copied).toEqual(['const a = 1', '| A | B |\n| --- | --- |\n| 1 | 2 |', 'const a = 1', '| A | B |\n| --- | --- |\n| 1 | 2 |', 'built ok'])
})

test('on the desktop the Copy button is laid over the card, in the corner the card leaves free', async ($, on) => {
  stubEngine(on)
  on('ui.copy', () => ({ value: { isCopied: true } }))

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'ov',
    props: { text: '```ts\nconst a = 1\n```', isFirstOfReply: true },
  })
  type Node = { type?: string; props?: Record<string, unknown>; children?: readonly Node[] }
  const reply = (await ui.find({ type: 'Box' })) as Node
  const card = reply.children?.[0]
  const overlay = card?.children?.[1]

  expect(card?.props?.alignSelf).toBe('flex-start')
  expect(overlay?.props?.position).toBe('absolute')
  expect(overlay?.children?.[0]?.type).toBe('Button')
})

const THEME_AUTO = [{ key: 'theme', label: 'Theme', kind: 'enum', value: 'auto', provider: { kind: 'engine' }, isLocked: false }]

test('an auto theme follows the system, and SKINS_THEME overrides the setting', async ($, on) => {
  let override: string | undefined
  stubEngine(on, { env: true })
  on('env.get', ($, e) => ({ value: e.name === 'SKINS_THEME' ? override : undefined }))
  on('config.list', () => ({ value: THEME_AUTO as never }))
  // macOS answers "does not exist" when the system is light.
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'The domain/default pair does not exist' } as never }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  const light = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await light.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#111111')

  override = 'dark'
  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  const dark = await $.ui.mount({ ...toolUse(call('Bash', { command: 'ls' })), requestId: 'again' })
  expect(spanColor(await dark.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#ededed')
})

test('SKINS_THEME still decides when an organization policy keeps the theme setting out of reach (#107)', async ($, on) => {
  stubEngine(on, { env: true })
  on('env.get', ($, e) => ({ value: e.name === 'SKINS_THEME' ? 'light' : undefined }))
  on('config.list', () => {
    throw new Error('settings are not available to this plugin')
  })
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  const row = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await row.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#111111')
})

test('a theme set mid-session is drawn at once, though the settings list still holds the old one', async ($, on) => {
  stubEngine(on)
  // Inside the config.set hook the engine still lists the previous value.
  on('config.list', () => ({ value: [{ ...THEME_AUTO[0], value: 'light' }] as never }))
  on('config.set', ($, e) => ({ value: e.value }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  await $.config.set({ key: 'theme', value: 'dark' } as never)

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await row.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#ededed')
})

test('an auto theme follows the system when it changes mid-session', async ($, on) => {
  let isDark = false
  const clock = stubEngine(on)
  on('config.list', () => ({ value: THEME_AUTO as never }))
  on('process.run', () => ({
    value: (isDark
      ? { exitCode: 0, stdout: 'Dark\n', stderr: '' }
      : { exitCode: 1, stdout: '', stderr: 'The domain/default pair does not exist' }) as never,
  }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))

  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })
  const before = await $.ui.mount(toolUse(call('Bash', { command: 'ls' })))
  expect(spanColor(await before.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#111111')

  isDark = true
  await clock.advance(5000)

  const after = await $.ui.mount({ ...toolUse(call('Bash', { command: 'ls' })), requestId: 'after' })
  expect(spanColor(await after.find({ type: 'Text', text: /Bash/ }), 'Bash')).toBe('#ededed')
})

test('/skin pin keeps a look to this folder, /skin unpin returns to the default', async ($, on) => {
  const store: Record<string, unknown> = {}
  stubEngine(on, { store: true })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))
  on('config.list', () => ({ value: [] }))

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await runSkin($, 'pin')
  await runSkin($, 'nord')

  expect((store.folders as Record<string, { skin: string }>)['/work']?.skin).toBe('nord')
  expect(store.prefs).toBeUndefined()

  await runSkin($, 'unpin')
  await runSkin($, 'dracula')

  expect(store.folders).toEqual({})
  expect((store.prefs as { skin: string }).skin).toBe('dracula')
})

// On a Team or Enterprise plan the built-in guard holds classic.SessionStart back from
// user-tier mods, so /clear reaches skins only as the new session's first appended row.
test('the first row of a new session loads the saved prefs again, without classic.SessionStart', async ($, on) => {
  const store: Record<string, unknown> = {}
  let session = 's1'
  stubEngine(on, { store: true })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('session.id', () => ({ value: session }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))
  on('config.list', () => ({ value: [] }))
  const note = { message: { type: 'user', content: [{ type: 'text', text: 'hi' }] } } as never

  // An older kit (the pinned CI build) cannot append a row at all: nothing to check there.
  if (!(await $.session.append(note).then(() => true, () => false))) {
    return
  }

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const colorNow = async (id: string) =>
    spanColor((await (await $.ui.mount(toolUse(call('Bash', { command: 'ls' }, { tool_use_id: id })))).find({ type: 'Text', text: /Bash/ })) as Found, 'Bash')
  const before = await colorNow('b1')

  // Saved by another session: the same session's rows leave the loaded prefs alone.
  store.prefs = { skin: 'dracula' }
  await $.session.append(note)
  expect(await colorNow('b2')).toBe(before)

  session = 's2'
  await $.session.append(note)
  expect(await colorNow('b3')).not.toBe(before)
})

// A scheduled task's session, resumed in the desktop app, can start before Claude Code binds it (#64).
test('a resume before the session is bound shows no error, and the next row loads it', async ($, on) => {
  const logs: string[] = []
  let isBound = false
  let themeReads = 0
  stubEngine(on, { log: true })
  on('ui.log', ($, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('session.id', () => ({ value: 's1' }))
  on('config.list', () => {
    if (!isBound) {
      throw new Error('$.config.list is not available in this mode: no session is bound in this process')
    }
    themeReads += 1
    return { value: [] }
  })
  on('classic.SessionStart', () => ({}) as never)
  const note = { message: { type: 'user', content: [{ type: 'text', text: 'hi' }] } } as never

  await $.classic.SessionStart({ source: 'resume' } as never)
  expect(logs.filter(text => text.startsWith('not loaded yet:')), 'the prefs load without the theme').toHaveLength(0)
  expect(logs.filter(text => text.startsWith('theme not read yet:'))).toHaveLength(1)

  // An older kit (the pinned CI build) cannot append a row at all: nothing more to check there.
  isBound = true
  if (!(await $.session.append(note).then(() => true, () => false))) {
    return
  }
  expect(themeReads, 'the row after the bind reads the theme').toBeGreaterThan(0)
})

// A terminal /resume appends no row until the next prompt, and $.session.id() can still answer
// the old session there: the hook's own session_id loads the prefs for the history (#77).
test('/resume loads the saved prefs from the hook session id, before any row is appended', async ($, on) => {
  const store: Record<string, unknown> = {}
  stubEngine(on, { store: true })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('session.id', () => ({ value: 's1' }))
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))
  on('config.list', () => ({ value: [] }))
  on('classic.SessionStart', () => ({}) as never)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const colorNow = async (id: string) =>
    spanColor((await (await $.ui.mount(toolUse(call('Bash', { command: 'ls' }, { tool_use_id: id })))).find({ type: 'Text', text: /Bash/ })) as Found, 'Bash')
  const before = await colorNow('r1')

  store.prefs = { skin: 'dracula' }
  await $.classic.SessionStart({ source: 'resume', session_id: 's2' } as never)
  expect(await colorNow('r2')).not.toBe(before)
})

test('quiet output folds a read-only call to its row, a failure to its error line', async ($, on) => {
  stubEngine(on)
  // The kit gives each call its own id; the engine's answer reads it back.
  const ids: string[] = []
  on('tool.call', ($, e) => {
    ids.push(e.tool_use_id)
    return { result: { stdout: 'On branch main', stderr: '', interrupted: false } }
  })

  const result = (id: string, tool: string, output: unknown, isErrored = false) =>
    ({ ...SITE, surface: 'terminal', component: 'ToolResult', requestId: id, props: { tool_use_id: id, tool, output, isErrored } }) as const

  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await $.tool.call({ tool: 'Bash', command: 'pnpm build' })
  const [q1 = '', q2 = ''] = ids

  // Off by default: a read-only call keeps its output.
  const before = await $.ui.mount(result(q1, 'Bash', { stdout: 'On branch main', stderr: '', interrupted: false }))
  expect(await before.find({ type: 'Text', text: 'On branch main' })).toBeDefined()
  await before.unmount()

  await runSkin($, 'quiet on')

  const grep = await $.ui.mount(toolUse(call('Grep', { pattern: 'TODO' })))
  expect(await grep.find({ type: 'Text', text: /Searched/ })).toBeDefined()
  await grep.unmount()

  const quiet = await $.ui.mount(result(q1, 'Bash', { stdout: 'On branch main', stderr: '', interrupted: false }))
  expect(await quiet.find({ type: 'Text', text: 'On branch main' })).toBeUndefined()
  await quiet.unmount()

  await closeRow($, q1)
  const failed = await $.ui.mount(result(q1, 'Bash', { stdout: '', stderr: 'fatal: not a git repository', interrupted: false }, true))
  expect(await failed.find({ type: 'Text', text: '✖ fatal: not a git repository' })).toBeDefined()
  await failed.unmount()

  // A call that might write keeps its output.
  const loud = await $.ui.mount(result(q2, 'Bash', { stdout: 'built', stderr: '', interrupted: false }))
  expect(await loud.find({ type: 'Text', text: 'built' })).toBeDefined()
})

test('/skin copy copies the last reply and says so, or says there is nothing yet', async ($, on) => {
  stubEngine(on, { toast: true })
  const copied: string[] = []
  const toasts: string[] = []
  on('ui.copy', ($, e) => {
    copied.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })

  on('turn.complete', ($, e) => ({ text: e.answer }))

  const reply = 'Run:\n\n```bash\npnpm build\n```'
  const turn = { durationMs: 1000, isAborted: false, reason: 'answer' } as const

  await runSkin($, 'copy')
  await $.turn.complete({ ...turn, turnId: 't1', answer: reply })
  // A subagent's answer is not the reply on screen.
  await $.turn.complete({ ...turn, turnId: 't2', answer: 'subagent notes', agentId: 'a1' })
  await runSkin($, 'copy')
  await runSkin($, 'copy code')

  expect(toasts).toEqual(['Nothing to copy yet', 'Copied the reply', 'Copied the code'])
  expect(copied).toEqual([reply, 'pnpm build'])
})

// The update check runs unawaited off session.start; a macrotask lets it finish.
const unawaited = () =>
  new Promise<void>(resolve => (globalThis as unknown as { setTimeout: (run: () => void, ms: number) => void }).setTimeout(resolve, 0))

test('a session start says when a newer release is out, at most once a day', async ($, on) => {
  const store: Record<string, unknown> = {}
  const toasts: string[] = []
  let latest = '0.1.3'
  let fetches = 0
  stubEngine(on, { store: true, toast: true })
  on('store.get', ($, e) => ({ value: store[e.key] }))
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  // The engine hands the path back in the platform's own separators.
  on('fs.read', ($, e) => ({ value: /\.claude-plugin[\\/]plugin\.json$/.test(e.path) ? '{ "version": "0.1.2" }' : '' }))
  on('http.fetch', () => {
    fetches += 1
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ version: latest }) } as never }
  })
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__skins__design' } }))
  on('config.list', () => ({ value: [] }))

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await unawaited()
  expect(toasts.filter(text => text.startsWith('skins 0.1.3 is out'))).toHaveLength(1)

  latest = '0.1.4'
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await unawaited()
  expect(fetches).toBe(1)
  expect(toasts.some(text => text.includes('0.1.4'))).toBe(false)
})

test('a session start waits for the design tool to be listed, so the first turn lists it', async ($, on) => {
  const clock = stubEngine(on)
  const order: string[] = []
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', async () => {
    await clock.sleep(200)
    order.push('listed')

    return { value: { tool: 'mcp__skins__design' } }
  })
  on('config.list', () => ({ value: [] }))

  const started = $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' }).then(() => {
    order.push('started')
  })
  await clock.settle()
  expect(order, 'the start waits while the tool is not listed yet').toEqual([])
  await clock.advance(200)
  expect(order, 'the start settles as soon as the tool is listed').toEqual(['listed', 'started'])
  await started
})

test('a session start waits at most a second for a design tool that is never listed, and still registers it', async ($, on) => {
  const clock = stubEngine(on)
  const registered: unknown[] = []
  let listed = () => {}
  let isStarted = false
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', ($, e) => {
    registered.push(e)

    return new Promise<{ value: { tool: string } }>(resolve => {
      listed = () => resolve({ value: { tool: 'mcp__skins__design' } })
    })
  })
  on('config.list', () => ({ value: [] }))

  const started = $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' }).then(() => {
    isStarted = true
  })
  await clock.settle()
  expect(isStarted, 'the start waits while the tool is not listed yet').toBe(false)
  await clock.advance(1000)
  expect(isStarted, 'a second on, the start goes on without the tool').toBe(true)
  listed()
  await started

  expect(registered).toEqual([{ name: DESIGN_TOOL.name, description: DESIGN_TOOL.description, inputSchema: DESIGN_TOOL.inputSchema }])
})

test('a design tool that fails to register is logged to the debug log, and the rest of the start still runs', async ($, on) => {
  const logs: { text: string; to: unknown }[] = []
  let themeReads = 0
  stubEngine(on, { log: true })
  on('ui.log', ($, e) => {
    logs.push({ text: e.text, to: e.to })

    return { value: undefined }
  })
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', () => ({ value: { command: 'skin' } }))
  on('tool.register', () => ({ deny: 'refused in a test' }))
  on('config.list', () => {
    themeReads += 1

    return { value: [] }
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await unawaited()

  expect(logs.filter(log => log.text.startsWith('design tool:') && log.text.includes('refused in a test') && log.to === 'debug')).toHaveLength(1)
  expect(themeReads, 'the theme probe after the refused registration still asks for the config').toBeGreaterThan(0)
})

test('a card settles by itself once its entrance ends, so a repaint of the stored drawing cannot replay it', async ($, on) => {
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'm1',
    props: { text: '| a | b |\n|---|---|\n| 1 | 2 |', isFirstOfReply: true },
  })
  const spinner = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'Spinner',
    requestId: 'main',
    props: { word: 'Sauteing', message: null, suffix: '…', mode: 'responding' },
  })

  expect(isSettled(await svgSource(reply)), 'a new table plays its entrance').toBe(false)

  await clock.advance(700)
  expect(isSettled(await svgSource(reply)), 'the entrance plays until its last frame').toBe(false)

  await clock.advance(150)
  expect(isSettled(await svgSource(reply)), 'the stored table is settled by the end of its 850 ms entrance, without a new prop').toBe(true)
  expect(await svgSource(spinner), 'the spinner keeps spinning').toContain('infinite')
  expect(isSettled(await svgSource(spinner))).toBe(false)
})

test('the band holds its rings still while the numbers stay and fills them once when they change', async ($, on) => {
  let percent = 42
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  expect(isSettled(await svgSource(band)), 'the first rings fill in').toBe(false)

  await band.redraw()
  expect(isSettled(await svgSource(band)), 'the same numbers drawn again stay still').toBe(true)

  percent = 55
  await $.session.measure({ context: { window: 200000, percent }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } as never)
  const changed = await svgSource(band)
  expect(changed).toContain('55%')
  expect(isSettled(changed), 'new numbers fill in once').toBe(false)

  await clock.advance(1200)
  expect(isSettled(await svgSource(band)), 'and then stay still').toBe(true)
})

// The stub clock starts at 10 s; this 5h window resets 100 minutes after that.
const resetting = { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 18, resetsAt: new Date(10_000 + 100 * 60_000).toISOString() }] }

test('with countdown on, the band says when each limit resets, on both surfaces', async ($, on) => {
  on('session.usage', () => ({ value: resetting }))
  stubEngine(on, { usage: true })
  await startDesktop($, on)

  const desktop = await $.ui.mount(BAND('desktop', false))
  expect(await svgSource(desktop), 'off by default').not.toContain('1h40')
  await desktop.unmount()

  await runSkin($, 'countdown on')
  const band = await $.ui.mount(BAND('desktop', false))
  expect(await svgSource(band)).toContain('5h · 1h40')
  expect(((await band.findAll({ type: 'Svg' })) as unknown as { props: { alt: string } }[]).map(el => el.props.alt).join(', ')).toContain('5h 18%, resets in 1h40')

  const line = await $.ui.mount(BAND('terminal', false))
  expect(await line.find({ type: 'Text', text: ' 18% 5h · 1h40' })).toBeDefined()
})

test('a countdown ticking down redraws the band without filling its rings again', async ($, on) => {
  on('session.usage', () => ({ value: resetting }))
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)
  await runSkin($, 'countdown on')

  const band = await $.ui.mount(BAND('desktop', false))
  expect(isSettled(await svgSource(band)), 'the first rings fill in').toBe(false)

  await clock.advance(60_000)
  const ticked = await svgSource(band)
  expect(ticked).toContain('5h · 1h39')
  expect(isSettled(ticked), 'the new minute keeps the rings still').toBe(true)
})

test('another mod redrawing the band every second replays neither the rings nor the tables', { plugins: [COUNTDOWN] }, async ($, on) => {
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'm1',
    props: { text: 'Limits:\n\n| Route | Limit |\n|---|--:|\n| /chat | 60 |', isFirstOfReply: true },
  })
  const band = await $.ui.mount(BAND('desktop', false))
  const rings: boolean[] = [isSettled(await svgSource(band))]
  const tables: boolean[] = [isSettled(await svgSource(reply))]

  for (let second = 1; second <= 5; second += 1) {
    await clock.advance(1000)
    rings.push(isSettled(await svgSource(band)))
    tables.push(isSettled(await svgSource(reply)))
  }

  expect(rings).toEqual([false, true, true, true, true, true])
  expect(tables).toEqual([false, true, true, true, true, true])
})

test('more cards than the skin remembers still settle once instead of animating forever', { timeoutMs: 120_000 }, async ($, on) => {
  const writes: number[] = []
  on('state.set', ($, e, next) => {
    if (e.key === 'settle') {
      writes.push(e.value as number)
    }

    return next(e)
  })
  const clock = stubEngine(on)
  await startDesktop($, on)

  const shells = []

  for (let i = 0; i < 2100; i += 1) {
    shells.push(
      await $.ui.mount({
        ...SITE,
        surface: 'desktop',
        component: 'ToolResult',
        requestId: `c${i}`,
        props: { tool_use_id: `c${i}`, tool: 'Bash', output: { stdout: `ran ${i}`, stderr: '', interrupted: false }, isErrored: false },
      }),
    )
  }

  const perRound: number[] = []

  for (let round = 0; round < 3; round += 1) {
    const before = writes.length
    await clock.advance(1500)
    perRound.push(writes.length - before)
  }

  expect(perRound, 'one write settles every card in the first round and none is scheduled again').toEqual([1, 0, 0])
  expect(isSettled(await svgSource(shells[0] ?? { findAll: async () => [] })), 'the oldest card is settled').toBe(true)
})

test('a refused settle write is logged instead of left unhandled', async ($, on) => {
  const logs: string[] = []
  on('ui.log', ($, e) => {
    logs.push(e.text)

    return { value: undefined }
  })
  on('state.set', ($, e, next) => (e.key === 'settle' ? { deny: 'refused in a test' } : next(e)))
  const clock = stubEngine(on, { log: true })
  await startDesktop($, on)

  await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'm1',
    props: { text: '| a | b |\n|---|---|\n| 1 | 2 |', isFirstOfReply: true },
  })
  await clock.advance(1500)

  expect(logs.some(text => text.startsWith('settle:') && text.includes('refused in a test'))).toBe(true)
})

test('cards waiting to settle are settled by one write, so the desktop redraws once and no card replays another', async ($, on) => {
  const writes: number[] = []
  on('state.set', ($, e, next) => {
    if (e.key === 'settle') {
      writes.push(e.value as number)
    }

    return next(e)
  })
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'AssistantMessage',
    requestId: 'm1',
    props: { text: '| a | b |\n|---|---|\n| 1 | 2 |', isFirstOfReply: true },
  })
  const edit = await $.ui.mount({
    ...SITE,
    surface: 'desktop',
    component: 'ToolResult',
    requestId: 'e1',
    props: { tool_use_id: 'e1', tool: 'Edit', output: { filePath: '/work/a.ts', structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }] }, isErrored: false },
  })

  await clock.advance(400)
  expect(isSettled(await svgSource(reply))).toBe(false)
  expect(isSettled(await svgSource(edit))).toBe(false)

  await clock.advance(300)
  expect(isSettled(await svgSource(edit)), 'the diff settles when its entrance ends').toBe(true)
  expect(isSettled(await svgSource(reply)), 'and the table still waiting settles with it').toBe(true)
  expect(writes, 'in a single write').toHaveLength(1)

  await clock.advance(2000)
  expect(writes, 'and nothing settles again').toHaveLength(1)
})

test('a reply drawn on the desktop and on a phone plays and settles on both', async ($, on) => {
  const writes = writesOf(on, ['settle'])
  const clock = stubEngine(on)
  await startDesktop($, on)

  const desktop = await $.ui.mount(tableReply('desktop'))
  const phone = await $.ui.mount(tableReply('mobile'))
  expect(isSettled(await svgSource(desktop)), 'the desktop plays its entrance').toBe(false)
  expect(isSettled(await svgSource(phone)), 'and so does the phone').toBe(false)

  await clock.advance(3000)
  expect(isSettled(await svgSource(desktop)), 'the desktop card settles').toBe(true)
  expect(isSettled(await svgSource(phone)), 'the phone card settles').toBe(true)
  expect(writes, 'both in one write').toHaveLength(1)
})

test('a terminal drawing of a reply never waits on another surface settling', async ($, on) => {
  const reads = readsOf(on, ['settle'])
  stubEngine(on)
  await startDesktop($, on)

  await $.ui.mount(tableReply('mobile'))
  const afterPhone = reads.length
  await $.ui.mount(tableReply('terminal'))

  expect(reads.length - afterPhone, 'settle reads by the terminal drawing').toBe(0)
})

test('a band hidden while its rings fill still fills new numbers when it shows again', async ($, on) => {
  let percent = 42
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  expect(isSettled(await svgSource(band)), 'the first rings fill in').toBe(false)
  await band.redraw({ ...BAND('desktop', false).props, hasSurvey: true })
  await clock.advance(1500)

  percent = 55
  await $.session.measure({ context: { window: 200000, percent }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } as never)
  await band.redraw(BAND('desktop', false).props)
  const source = await svgSource(band)

  expect(source).toContain('55%')
  expect(isSettled(source), 'the new numbers fill in').toBe(false)
})

test('a reply still entering when the session is cleared ends settled, with at most one settle write', async ($, on) => {
  const writes = writesOf(on, ['settle'])
  on('classic.SessionStart', () => ({}) as never)
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  await $.classic.SessionStart({ source: 'clear' } as never)
  await clock.advance(1500)

  expect(isSettled(await svgSource(reply)), 'the card ends settled').toBe(true)
  expect(writes.length, 'settle writes').toBeLessThanOrEqual(1)
})

test('a refused settle write is tried again until it lands', async ($, on) => {
  let isRefused = true
  on('state.set', ($, e, next) => (e.key === 'settle' && isRefused ? { deny: 'refused once' } : next(e)))
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(1500)
  expect(isSettled(await svgSource(reply)), 'still animated while refused').toBe(false)

  isRefused = false
  await clock.advance(300)
  expect(isSettled(await svgSource(reply)), 'settled once the refusal clears').toBe(true)
})

test('another mod redrawing mid-entrance settles the card first, so its redraw cannot replay it', { plugins: [COUNTDOWN] }, async ($, on) => {
  const writes = writesOf(on, ['settle'])
  const clock = stubEngine(on)
  await startDesktop($, on)

  await clock.advance(450)
  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(540)
  expect(writes, 'the card is still entering').toHaveLength(0)
  expect(isSettled(await svgSource(reply))).toBe(false)

  await clock.advance(20)
  expect(writes, 'the redraw at one second settled it first').toHaveLength(1)
  expect(isSettled(await svgSource(reply))).toBe(true)
})

test('a running tool row does not wait on its duration, so the tool finishing redraws nothing else', async ($, on) => {
  const reads = readsOf(on, ['duration'])
  stubEngine(on)

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'sleep 9' }, { tool_use_id: 'tu9', isRunning: true }), 'desktop'))
  expect(reads, 'a running row reads no duration').toHaveLength(0)

  await row.redraw(call('Bash', { command: 'sleep 9' }, { tool_use_id: 'tu9' }) as never)
  expect(reads.length, 'a finished row reads its duration').toBeGreaterThan(0)
})

test('new usage numbers settle the cards still entering before the band redraws', async ($, on) => {
  const writes = writesOf(on, ['settle', 'usage'])
  let percent = 42
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent }, rateLimits: [] } }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  writes.length = 0
  percent = 55
  await $.session.measure({ context: { window: 200000, percent }, rateLimits: [] } as never)

  expect(writes, 'the settle lands before the new numbers').toEqual(['settle', 'usage'])
  expect(isSettled(await svgSource(reply))).toBe(true)
})

test('a turn ending with the same usage numbers lets a card still entering finish its entrance', async ($, on) => {
  const writes = writesOf(on, ['settle', 'usage', 'turns'])
  on('turn.complete', () => ({ text: '' }))
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  writes.length = 0
  await $.turn.complete({ answer: '', durationMs: 4200, isAborted: false, turnId: 't1', reason: 'answer' })

  expect(writes, 'the turn footers are drawn in the terminal only, so nothing settles for them').toEqual(['turns'])
  expect(isSettled(await svgSource(reply)), 'the card keeps entering').toBe(false)

  await clock.advance(1500)
  expect(isSettled(await svgSource(reply)), 'and settles as its entrance ends').toBe(true)
})

test('the same usage numbers again write nothing, so the desktop is not asked to redraw', async ($, on) => {
  const writes = writesOf(on, ['settle', 'usage'])
  on('session.measure', () => ({ changed: [] }) as never)
  stubEngine(on)
  await startDesktop($, on)

  await $.ui.mount(tableReply('desktop'))
  writes.length = 0
  await $.session.measure({ context: { window: 200000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } as never)

  expect(writes, 'writes for unchanged numbers').toEqual([])
})

test('a settle write that is always refused backs off to about once a second', async ($, on) => {
  let attempts = 0
  const logs: string[] = []
  on('ui.log', ($, e) => {
    logs.push(e.text)

    return { value: undefined }
  })
  on('state.set', ($, e, next) => {
    if (e.key === 'settle') {
      attempts += 1

      return { deny: 'always refused' }
    }

    return next(e)
  })
  const clock = stubEngine(on, { log: true })
  await startDesktop($, on)

  await $.ui.mount(tableReply('desktop'))
  await clock.advance(5000)
  const early = attempts
  await clock.advance(5000)

  expect(attempts, 'attempts in ten seconds').toBeLessThanOrEqual(20)
  expect(attempts - early, 'attempts in the last five seconds').toBeLessThanOrEqual(6)
  expect(logs.filter(text => text.startsWith('settle:')).length, 'one debug line per attempt').toBe(attempts)
})

const BAND_INVALIDATOR: Plugin = {
  name: 'band-invalidator',
  register(on) {
    let hasInvalidated = false

    on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
      const drawn = await next(e)

      if (!hasInvalidated) {
        hasInvalidated = true
        $.ui.invalidate('ui.render')
      }

      return drawn
    })
  },
}

test('a mod beneath the band invalidating while it draws still settles the entering cards first', { plugins: [BAND_INVALIDATOR] }, async ($, on) => {
  const order: string[] = []
  on('ui.log', ($, e) => {
    if (e.text.startsWith('settle:')) {
      order.push('refused')
    }

    return { value: undefined }
  })
  on('state.set', async ($, e, next) => {
    const result = await next(e)

    if (e.key === 'settle') {
      order.push('settled')
    }

    return result
  })
  on('ui.invalidate', ($, e, next) => {
    order.push('invalidate')

    return next(e)
  })
  const clock = stubEngine(on, { log: true })
  await startDesktop($, on)

  await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  await $.ui.mount(BAND('desktop', false))
  await clock.advance(40)

  expect(order, 'the write refused inside the band drawing is retried and lands before the invalidate goes on').toEqual(['refused', 'settled', 'invalidate'])
})

const CLOCK_STEP: Plugin = {
  name: 'clock-step',
  register(on) {
    on('clock.now', async ($, e, next) => {
      const answer = (await next(e)) as { value: number }

      return { value: answer.value - Number((await $.env.get('CLOCK_STEP_MS')) ?? '0') }
    })
  },
}

test('a card entering when the wall clock steps back an hour still settles within seconds', { plugins: [CLOCK_STEP] }, async ($, on) => {
  let step = 0
  on('env.get', ($, e) => ({ value: e.name === 'CLOCK_STEP_MS' ? String(step) : undefined }))
  const clock = stubEngine(on, { env: true })
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  step = 3_600_000
  await clock.advance(3000)

  expect(isSettled(await svgSource(reply)), 'settled three seconds after the step').toBe(true)
})

test('a settle refused for seconds lands before the next redraw by another mod once the refusal lifts', { plugins: [COUNTDOWN] }, async ($, on) => {
  let isRefused = true
  on('state.set', ($, e, next) => (e.key === 'settle' && isRefused ? { deny: 'refused for seconds' } : next(e)))
  const clock = stubEngine(on)
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(4600)
  expect(isSettled(await svgSource(reply)), 'still animated while refused').toBe(false)

  isRefused = false
  await clock.advance(420)
  expect(isSettled(await svgSource(reply)), 'settled by the redraw at five seconds').toBe(true)
})

test('a settle refused for seconds lands before new usage numbers once the refusal lifts', async ($, on) => {
  let isRefused = true
  let percent = 42
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent }, rateLimits: [] } }))
  on('session.measure', () => ({ changed: [] }) as never)
  on('state.set', ($, e, next) => (e.key === 'settle' && isRefused ? { deny: 'refused for seconds' } : next(e)))
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(4600)
  expect(isSettled(await svgSource(reply)), 'still animated while refused').toBe(false)

  isRefused = false
  percent = 55
  await $.session.measure({ context: { window: 200000, percent }, rateLimits: [] } as never)

  expect(isSettled(await svgSource(reply)), 'settled before the band redraws the new numbers').toBe(true)
})

const usageOf = (context: number, fiveHour: number) => ({ startedAt: 0, context: { window: 200000, percent: context }, rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour }] })

test('a turn end moving the 5h limit inside the drawn percent leaves the band and the entering card alone', async ($, on) => {
  let fiveHour = 18.1
  const writes = writesOf(on, ['settle', 'usage', 'turns'])
  on('session.usage', () => ({ value: usageOf(42, fiveHour) }))
  on('turn.complete', () => ({ text: '' }))
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  await clock.advance(1200)
  const before = await svgSource(band)
  expect(before).toContain('18%')
  expect(isSettled(before), 'the band has settled').toBe(true)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  writes.length = 0
  fiveHour = 18.4
  await $.turn.complete({ answer: '', durationMs: 4200, isAborted: false, turnId: 't1', reason: 'answer' })

  const after = await svgSource(band)
  expect(after, 'the band draws the same rings').toBe(before)
  expect(writes, 'writes at the turn end').toEqual(['turns'])
  expect(isSettled(await svgSource(reply)), 'the card keeps entering').toBe(false)
})

test('a measure moving the 5h limit inside the drawn percent writes nothing', async ($, on) => {
  let fiveHour = 18.1
  const writes = writesOf(on, ['settle', 'usage'])
  on('session.usage', () => ({ value: usageOf(42, fiveHour) }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const reply = await $.ui.mount(tableReply('desktop'))
  await clock.advance(300)
  writes.length = 0
  fiveHour = 18.4
  await $.session.measure(usageOf(42, 18.4) as never)

  expect(writes, 'writes for a move the band cannot show').toEqual([])
  expect(isSettled(await svgSource(reply)), 'the card keeps entering').toBe(false)
})

test('skipped tenths still let a later move across the rounding show, and the band ends exact', async ($, on) => {
  let fiveHour = 18.1
  const writes = writesOf(on, ['settle', 'usage'])
  on('session.usage', () => ({ value: usageOf(42, fiveHour) }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  await clock.advance(1200)
  writes.length = 0

  for (const next of [18.2, 18.3, 18.4, 18.49]) {
    fiveHour = next
    await $.session.measure(usageOf(42, next) as never)
  }

  expect(writes, 'no write while the drawn percent stays 18').toEqual([])
  expect(await svgSource(band)).toContain('18%')

  fiveHour = 18.5
  await $.session.measure(usageOf(42, 18.5) as never)
  expect(writes, 'the move to 19 writes').toEqual(['usage'])
  const moved = await svgSource(band)
  expect(moved).toContain('19%')
  expect(isSettled(moved), 'the new rings fill in once').toBe(false)

  fiveHour = 18.1
  await $.session.measure(usageOf(42, 18.1) as never)
  expect(await svgSource(band), 'back down to 18 is drawn').toContain('18%')
})

test('a limit appearing, leaving or clamping past 100 is still compared by what is drawn', async ($, on) => {
  let usage: object = { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [] }
  const writes = writesOf(on, ['settle', 'usage'])
  on('session.usage', () => ({ value: usage as never }))
  on('session.measure', () => ({ changed: [] }) as never)
  const clock = stubEngine(on, { usage: true })
  await startDesktop($, on)

  const band = await $.ui.mount(BAND('desktop', false))
  await clock.advance(1200)
  writes.length = 0

  usage = { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 101.2 }] }
  await $.session.measure(usage as never)
  expect(writes).toEqual(['usage'])
  expect(await svgSource(band)).toContain('100%')

  writes.length = 0
  usage = { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 104.7 }] }
  await $.session.measure(usage as never)
  expect(writes, 'past 100 draws 100 both times').toEqual([])
  expect(isSettled(await svgSource(band)), 'the 100% rings are still filling').toBe(false)

  await clock.advance(1200)
  writes.length = 0
  usage = { startedAt: 0, context: { window: 200000, percent: 42 }, rateLimits: [] }
  await $.session.measure(usage as never)
  expect(writes, 'the limit leaving writes').toEqual(['usage'])
  expect(await svgSource(band)).not.toContain('spend')
})

test('a display formula is stacked art in the terminal and a vector card on the desktop', async ($, on) => {
  stubEngine(on)

  const text = 'The mean:\n\n$$\n\\bar{x} = \\frac{1}{n} \\sum_{i=1}^{n} x_i\n$$\n\nwhere $x_i$ is a sample.'
  const reply = (surface: (typeof SURFACES)[number]) =>
    ({ ...SITE, surface, component: 'AssistantMessage', requestId: `math-${surface}`, props: { text, isFirstOfReply: true } }) as const

  const terminal = await $.ui.mount(reply('terminal'))
  expect(await terminal.find({ type: 'Text', text: 'MATH' })).toBeDefined()
  expect(await terminal.find({ type: 'Text', text: '∑' })).toBeDefined()
  expect((await terminal.find({ type: 'Text', text: 'where xᵢ is a sample.' })) ?? (await terminal.find({ type: 'Markdown', text: 'where xᵢ is a sample.' }))).toBeDefined()
  await terminal.unmount()

  const desktop = await $.ui.mount(reply('desktop'))
  const svg = (await desktop.find({ type: 'Svg' })) as { props: { source: string; alt: string } } | undefined
  expect(svg?.props.source).toContain('MATH')
  expect(svg?.props.alt.startsWith('math:\n')).toBe(true)
  await desktop.unmount()

  await runSkin($, 'math off')
  const off = await $.ui.mount(reply('terminal'))
  // Off, the formula stays as written for the markdown pack to draw.
  expect(await off.find({ type: 'Text', text: 'MATH' })).toBeUndefined()
  expect(await off.find({ type: 'Text', text: 'where $x_i$ is a sample.' })).toBeDefined()
})

test('slash-command output with key: value lines is a table, prose keeps its row', async ($, on) => {
  stubEngine(on)

  const output = (text: string, surface: (typeof SURFACES)[number] = 'terminal') =>
    ({ ...SITE, surface, component: 'CommandOutput', requestId: `cmd-${surface}-${text.length}`, props: { command: 'cost', args: '', text, isErrored: false } }) as const
  const cost = 'Total cost:            $0.42\nTotal duration (API):  1m 3s\nTotal code changes:    12 lines'

  const terminal = await $.ui.mount(output(cost))
  expect(await terminal.find({ type: 'Text', text: 'Total duration (API)' })).toBeDefined()
  expect(await terminal.find({ type: 'Text', text: '$0.42' })).toBeDefined()
  await terminal.unmount()

  const desktop = await $.ui.mount(output(cost, 'desktop'))
  expect(await desktop.find({ type: 'Svg' })).toBeDefined()
  await desktop.unmount()

  const prose = await $.ui.mount(output('Compacted the conversation.'))
  expect(await prose.find({ type: 'Text', text: 'stock row' })).toBeDefined()
  await prose.unmount()

  await runSkin($, 'commands off')
  const off = await $.ui.mount(output(cost))
  expect(await off.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

// Runs shell calls through the engine so the skin records each one's command, and hands
// back the ids the kit gave them, in order.
async function ranShells($: Engine, on: On, commands: readonly string[]): Promise<string[]> {
  const ids: string[] = []
  on('tool.call', ($, e) => {
    ids.push(e.tool_use_id)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })

  for (const command of commands) {
    await $.tool.call({ tool: 'Bash', command })
  }

  return ids
}

const shellResult = (id: string, output: unknown, isErrored = false, surface: (typeof SURFACES)[number] = 'terminal') =>
  ({ ...SITE, surface, component: 'ToolResult', requestId: id, props: { tool_use_id: id, tool: 'Bash', output, isErrored } }) as const

test('the terminal draws shell output as a card: the command and a tick, nothing of the stock row', async ($, on) => {
  stubEngine(on)
  const [id = ''] = await ranShells($, on, ['pnpm test --filter hub'])

  const ui = await $.ui.mount(shellResult(id, { stdout: 'Tests  148 passed (148)', stderr: '', interrupted: false }))
  expect(await ui.find({ type: 'Text', text: '$ pnpm test --filter hub' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Tests  148 passed (148)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'stock row' })).toBeUndefined()
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
})

test('a failed shell call shows its exit code, and stderr under its own label in the error colour', async ($, on) => {
  stubEngine(on)
  const [id = '', other = ''] = await ranShells($, on, ['pnpm tsc', 'pnpm lint'])
  const palette = noir.palette

  await closeRow($, id)
  await closeRow($, other)
  const record = await $.ui.mount(shellResult(id, { stdout: 'src/server.ts', stderr: 'error TS2322: Type string is not assignable to number', interrupted: false }, true))
  expect(await record.find({ type: 'Text', text: '✗ failed' })).toBeDefined()
  expect(await record.find({ type: 'Text', text: 'stderr' })).toBeDefined()
  const err = (await record.find({ type: 'Text', text: 'error TS2322: Type string is not assignable to number' })) as Found
  expect(err?.props.color).toBe(palette.err)
  // stdout is drawn in colour: the path in the path colour.
  const out = (await record.find({ type: 'Text', text: 'src/server.ts' })) as Found
  expect(spanColor(out, 'src/server.ts')).toBe(palette.read)
  await record.unmount()

  // The error text Claude Code hands back in place of the record names the exit code.
  const text = await $.ui.mount(shellResult(other, 'Exit code 2\nerror: 3 problems', true))
  expect(await text.find({ type: 'Text', text: '$ pnpm lint' })).toBeDefined()
  expect(await text.find({ type: 'Text', text: '✗ exit 2' })).toBeDefined()
  expect(await text.find({ type: 'Text', text: 'error: 3 problems' })).toBeDefined()
  expect(await text.find({ type: 'Text', text: /Exit code/ })).toBeUndefined()
})

test('long shell output folds to its head and tail on the terminal, each stream on its own', async ($, on) => {
  stubEngine(on)
  const [id = ''] = await ranShells($, on, ['seq 40'])
  const stdout = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')

  const ui = await $.ui.mount(shellResult(id, { stdout, stderr: 'warn: slow disk', interrupted: false }))
  expect(await ui.find({ type: 'Text', text: 'line 8' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'line 9' })).toBeUndefined()
  // The hidden run is a control that opens it, and `less` folds it again.
  const fold = async () => ((await ui.find({ key: 'fold-output' })) as { props: { label: string } } | undefined)?.props.label
  expect(await fold()).toBe('▾ 28 more')
  expect(await ui.find({ type: 'Text', text: 'line 37' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'line 40' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'warn: slow disk' })).toBeDefined()
  await ui.press({ key: 'fold-output' })
  expect(await ui.find({ type: 'Text', text: 'line 20' })).toBeDefined()
  expect(await fold()).toBe('▴ less')
  await ui.press({ key: 'fold-output' })
  expect(await ui.find({ type: 'Text', text: 'line 20' })).toBeUndefined()

  // With folding off nothing is hidden and there is no control.
  await ui.unmount()
  await runSkin($, 'fold off')
  const whole = await $.ui.mount(shellResult(id, { stdout, stderr: '', interrupted: false }))
  expect(await whole.find({ type: 'Text', text: 'line 20' })).toBeDefined()
  expect(await whole.find({ key: 'fold-output' })).toBeUndefined()
})

test('/skin shell off gives shell output back to Claude Code on both surfaces', async ($, on) => {
  stubEngine(on)
  const [id = ''] = await ranShells($, on, ['pnpm build'])
  const output = { stdout: 'built', stderr: '', interrupted: false }

  await runSkin($, 'shell off')

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(shellResult(id, output, false, surface))
    expect(await ui.find({ type: 'Text', text: 'stock row' })).toBeDefined()
    expect(await ui.find({ type: 'Svg' })).toBeUndefined()
    await ui.unmount()
  }

  await runSkin($, 'shell on')
  const back = await $.ui.mount(shellResult(id, output))
  expect(await back.find({ type: 'Text', text: '$ pnpm build' })).toBeDefined()
  await back.unmount()

  // A command sent to the background has no output yet: Claude Code's row says where it went.
  const background = await $.ui.mount(shellResult(id, { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' }))
  expect(await background.find({ type: 'Text', text: 'stock row' })).toBeDefined()
})

test('/skin calm stills the spinner, drops the rail, folds read-only output and keeps failures whole', async ($, on) => {
  stubEngine(on)
  const [look = '', loud = ''] = await ranShells($, on, ['git status', 'pnpm build'])

  await runSkin($, 'calm')

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' })))
  expect(await row.find({ type: 'Text', text: '┃' })).toBeUndefined()
  await row.unmount()

  const spinner = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'Spinner', requestId: 'sp', props: { mode: 'thinking', word: 'Thinking', message: null, suffix: '…' } })
  expect(await spinner.find({ type: 'Text', text: 'stock row' })).toBeDefined()
  await spinner.unmount()

  const quiet = await $.ui.mount(shellResult(look, { stdout: 'On branch main', stderr: '', interrupted: false }))
  expect(await quiet.find({ type: 'Text', text: 'On branch main' })).toBeUndefined()
  await quiet.unmount()

  // A failure is drawn whole: every stderr line, not quiet's one line or the fold.
  const stderr = Array.from({ length: 30 }, (_, i) => `error ${i + 1}`).join('\n')
  await closeRow($, look)
  const failed = await $.ui.mount(shellResult(look, { stdout: '', stderr, interrupted: false }, true))
  expect(await failed.find({ type: 'Text', text: '✗ failed' })).toBeDefined()
  expect(await failed.find({ type: 'Text', text: 'error 15' })).toBeDefined()
  expect(await failed.find({ type: 'Text', text: /lines hidden/ })).toBeUndefined()
  await failed.unmount()

  const built = await $.ui.mount(shellResult(loud, { stdout: 'built', stderr: '', interrupted: false }))
  expect(await built.find({ type: 'Text', text: 'built' })).toBeDefined()
})

test('/skin calm off puts back the settings it changed, and keeps changes made meanwhile', async ($, on) => {
  stubEngine(on)
  const [look = ''] = await ranShells($, on, ['git status'])

  await runSkin($, 'calm on')
  await runSkin($, 'nord')
  await runSkin($, 'calm off')

  const row = await $.ui.mount(toolUse(call('Bash', { command: 'pnpm test' })))
  expect(await row.find({ type: 'Text', text: '┃' })).toBeDefined()
  await row.unmount()

  const spinner = await $.ui.mount({ ...SITE, surface: 'terminal', component: 'Spinner', requestId: 'sp', props: { mode: 'thinking', word: 'Thinking', message: null, suffix: '…' } })
  expect(await spinner.find({ type: 'Text', text: 'stock row' })).toBeUndefined()
  await spinner.unmount()

  const output = await $.ui.mount(shellResult(look, { stdout: 'On branch main', stderr: '', interrupted: false }))
  expect(await output.find({ type: 'Text', text: 'On branch main' })).toBeDefined()
  await output.unmount()

  const listed = await runSkin($, 'list')
  expect(JSON.stringify(listed)).toContain('nord (current)')
  expect(JSON.stringify(listed)).toMatch(/\| calm +\| off +\|/)
})

test('with time on, the footer and the prompt say when they were stored; rows never seen say nothing', async ($, on) => {
  const clock = stubEngine(on)
  const append = (door: string, uuid: string, message: object) => $.session.append({ door, uuid, message } as never).then(() => true, () => false)
  const prompt = (requestId: string) =>
    ({ ...SITE, surface: 'terminal', component: 'UserMessage', requestId, props: { text: 'fix the build', origin: { kind: 'composer' }, isExpanded: false } }) as const
  const footer = (requestId: string) => ({ ...SITE, surface: 'terminal', component: 'TurnDuration', requestId, props: { word: 'Baked', durationMs: 64000 } }) as const
  const DATED = /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/

  // An older kit (the pinned CI build) cannot append a row at all: nothing to check there.
  if (!(await append('prompt', 'p1', { type: 'user', content: [{ type: 'text', text: 'fix the build' }] }))) {
    return
  }

  await clock.advance(64_000)
  await append('notice', 'f1', { type: 'system', name: 'turn_duration', content: [] })

  const off = await $.ui.mount(footer('f1'))
  expect(await off.find({ type: 'Text', text: DATED }), 'off by default').toBeUndefined()
  await off.unmount()

  await runSkin($, 'time on')
  const seen = async (row: ReturnType<typeof prompt> | ReturnType<typeof footer>) => {
    const ui = await $.ui.mount(row as never)
    const found = await ui.find({ type: 'Text', text: DATED })
    await ui.unmount()

    return found !== undefined
  }

  expect(await seen(prompt('p1'))).toBe(true)
  expect(await seen(footer('f1')), 'a turn that ended before the switch').toBe(true)
  expect(await seen(prompt('p0')), 'a prompt from before the mod loaded').toBe(false)
  expect(await seen(footer('f0'))).toBe(false)
})

test('a script in the shell card header takes one line', async ($, on) => {
  stubEngine(on)
  on('tool.call', () => ({ result: { stdout: '1', stderr: '', interrupted: false } }) as never)
  await $.tool.call({ tool: 'Bash', tool_use_id: 'sh1', command: "python - <<'EOF'\nprint(1)\nEOF" } as never)

  const ui = await $.ui.mount({
    ...SITE,
    surface: 'terminal',
    component: 'ToolResult',
    requestId: 'sh1',
    props: { tool_use_id: 'sh1', tool: 'Bash', output: { stdout: '1', stderr: '', interrupted: false }, isErrored: false },
  })

  expect(await ui.find({ type: 'Text', text: "python - <<'EOF' …" })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /print\(1\)/ })).toBeUndefined()
})
