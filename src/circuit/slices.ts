import type { NodeSlice, NodeType } from '../types'

export const MAX_PORTS = 64

export type SliceReason = 'syntax' | 'order' | 'range' | 'duplicate'

export type SliceParse = { ok: true; bits: number[] } | { ok: false; reason: SliceReason }

export type SliceErrorKind = SliceReason | 'empty' | 'tooMany' | 'overlap'

export interface SliceError {
  index: number
  kind: SliceErrorKind
  bit?: number
}

const TOKEN = /^(\d+)(?:\s*:\s*(\d+))?$/

// 切片按线的位序返回：bits[0] 是端口线的最低位。
// 区间写作 [高:低]（Chisel/Verilog 风格），列表按书写顺序，如 [0,3]。
export function parseSliceText(raw: unknown, width: number): SliceParse {
  if (typeof raw !== 'string') return { ok: false, reason: 'syntax' }
  let text = raw.trim()
  if (text.startsWith('[') || text.endsWith(']')) {
    if (!text.startsWith('[') || !text.endsWith(']')) return { ok: false, reason: 'syntax' }
    text = text.slice(1, -1).trim()
  }
  if (!text) return { ok: false, reason: 'syntax' }
  const bits: number[] = []
  for (const part of text.split(',')) {
    const match = TOKEN.exec(part.trim())
    if (!match) return { ok: false, reason: 'syntax' }
    const hi = Number(match[1])
    if (match[2] === undefined) {
      if (hi >= width) return { ok: false, reason: 'range' }
      bits.push(hi)
      continue
    }
    const lo = Number(match[2])
    if (hi < lo) return { ok: false, reason: 'order' }
    if (hi >= width) return { ok: false, reason: 'range' }
    for (let bit = lo; bit <= hi; bit += 1) bits.push(bit)
  }
  if (!bits.length) return { ok: false, reason: 'syntax' }
  if (new Set(bits).size !== bits.length) return { ok: false, reason: 'duplicate' }
  return { ok: true, bits }
}

export function normalizeSliceText(raw: unknown, width: number): string | null {
  const parsed = parseSliceText(raw, width)
  if (!parsed.ok) return null
  let text = String(raw).trim()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  return text
    .split(',')
    .map(part => part.trim().replace(/\s*:\s*/g, ':'))
    .join(',')
}

export function formatSliceText(bits: number[]): string {
  if (!bits.length) return ''
  if (bits.length === 1) return String(bits[0])
  const ascending = bits.every((bit, index) => bit === bits[0] + index)
  if (ascending) return `${bits[bits.length - 1]}:${bits[0]}`
  return bits.join(',')
}

export function sliceBits(text: string, width: number): number[] {
  const parsed = parseSliceText(text, width)
  return parsed.ok ? parsed.bits : []
}

export function sliceLabel(text: string): string {
  const short = text.length > 7 ? `${text.slice(0, 6)}…` : text
  return `[${short}]`
}

export function defaultSlices(type: NodeType, width: number): NodeSlice[] {
  if (type !== 'split' && type !== 'merge') return []
  const prefix = type === 'split' ? 'y' : 'x'
  // 端口自上而下从高位排到低位
  return Array.from({ length: width }, (_, index) => ({
    id: `${prefix}${index}`,
    text: type === 'split' ? String(width - 1 - index) : String(index),
  }))
}

export function ascendingSlices(type: NodeType, width: number): NodeSlice[] {
  const prefix = type === 'split' ? 'y' : 'x'
  return Array.from({ length: width }, (_, index) => ({ id: `${prefix}${index}`, text: String(index) }))
}

export function nextPortId(type: NodeType, ports: Array<{ id: string }>): string {
  const prefix = type === 'split' ? 'y' : 'x'
  let max = -1
  for (const port of ports) {
    const match = /^[xy](\d+)$/.exec(port.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `${prefix}${max + 1}`
}

export function isValidPortId(id: string, type: NodeType): boolean {
  if (id.includes(':')) return false
  if (type === 'split' && id === 'in') return false
  if (type === 'merge' && id === 'out') return false
  return true
}

export function findSliceError(slices: NodeSlice[], type: NodeType, width: number): SliceError | null {
  if (!Array.isArray(slices) || !slices.length) return { index: -1, kind: 'empty' }
  if (slices.length > MAX_PORTS) return { index: -1, kind: 'tooMany' }
  const ids = new Set<string>()
  const used = new Map<number, number>()
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index]
    if (
      !slice ||
      typeof slice.id !== 'string' ||
      !slice.id ||
      !isValidPortId(slice.id, type) ||
      typeof slice.text !== 'string'
    ) {
      return { index, kind: 'syntax' }
    }
    if (ids.has(slice.id)) return { index, kind: 'syntax' }
    ids.add(slice.id)
    const parsed = parseSliceText(slice.text, width)
    if (!parsed.ok) return { index, kind: parsed.reason }
    if (type === 'merge') {
      for (const bit of parsed.bits) {
        if (used.has(bit)) return { index, kind: 'overlap', bit }
        used.set(bit, index)
      }
    }
  }
  return null
}

// 位宽变化时裁剪超出范围的位；空端口移除，全部为空时回到逐位切片。
export function trimSlices(
  slices: NodeSlice[],
  type: NodeType,
  oldWidth: number,
  nextWidth: number,
): NodeSlice[] {
  const kept: NodeSlice[] = []
  for (const slice of slices) {
    const parsed = parseSliceText(slice.text, oldWidth)
    if (!parsed.ok) continue
    const bits = parsed.bits.filter(bit => bit < nextWidth)
    if (bits.length) kept.push({ id: slice.id, text: formatSliceText(bits) })
  }
  if (kept.length) return kept
  const used = new Set(slices.map(slice => slice.id))
  const prefix = type === 'split' ? 'y' : 'x'
  let candidate = 0
  return defaultSlices(type, nextWidth).map(slice => {
    let id = slice.id
    while (used.has(id)) id = `${prefix}${candidate++}`
    used.add(id)
    return { ...slice, id }
  })
}
