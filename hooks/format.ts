// Plain string helpers behind the row builders.

export const oneLine = (text: string): string =>
  (text.split('\n', 1)[0] ?? '').replace(/\s+/g, ' ').trim()

const slashed = (path: string): string => path.replace(/\\/g, '/')

// A path under the session's directory shows relative to it; any other stays as given.
export function shortenPath(path: string, cwd: string): string {
  const full = slashed(path)
  const root = slashed(cwd).replace(/\/+$/, '')

  if (root === '' || !full.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return path
  }

  return full.slice(root.length + 1)
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)

  if (seconds < 1) {
    return '<1s'
  }

  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

// A tool call's own time: `340ms`, `2.1s`, `1m 4s`.
export function formatMs(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)}ms`
  }

  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms)
}

// A moment in the machine's time zone, `2026-12-22 14:52:11`. Claude Code's `timeFormat` setting
// can ask for a 12-hour clock or UTC; `auto` and its strftime patterns read as 24-hour.
export function formatMoment(ms: number, timeFormat: string): string {
  const at = new Date(ms)
  const isUtc = timeFormat === '24-hour-utc'
  const two = (value: number) => String(value).padStart(2, '0')
  const [year, month, day, hours, minutes, seconds] = isUtc
    ? [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()]
    : [at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes(), at.getSeconds()]
  const date = `${year}-${two(month + 1)}-${two(day)}`
  const rest = `${two(minutes)}:${two(seconds)}`

  return timeFormat === '12-hour'
    ? `${date} ${hours % 12 === 0 ? 12 : hours % 12}:${rest} ${hours < 12 ? 'AM' : 'PM'}`
    : `${date} ${two(hours)}:${rest}${isUtc ? ' UTC' : ''}`
}

// Lines added and removed, read from an Edit or Write record's patch.
export function diffstat(output: unknown): { added: number; removed: number } | null {
  const patch = (output as { structuredPatch?: unknown } | null)?.structuredPatch

  if (!Array.isArray(patch)) {
    return null
  }

  const lines = patch.flatMap(hunk => {
    const hunkLines = (hunk as { lines?: unknown } | null)?.lines

    return Array.isArray(hunkLines) ? hunkLines.filter(line => typeof line === 'string') : []
  }) as string[]

  return {
    added: lines.filter(line => line.startsWith('+')).length,
    removed: lines.filter(line => line.startsWith('-')).length,
  }
}

// The same seed always picks the same item, so a row keeps its word when it redraws.
export function pick<T>(items: readonly T[], seed: string): T | undefined {
  let hash = 5381

  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 33 + seed.charCodeAt(i)) >>> 0
  }

  return items[hash % items.length]
}

// Keeps the first `head` and last `tail` lines of a long text and names how many it hid.
export function clipLines(text: string, head: number, tail: number): string {
  const lines = text.split('\n')
  const hidden = lines.length - head - tail

  if (hidden <= 1) {
    return text
  }

  return [
    ...lines.slice(0, head),
    `… ${hidden} lines hidden`,
    ...lines.slice(lines.length - tail),
  ].join('\n')
}
