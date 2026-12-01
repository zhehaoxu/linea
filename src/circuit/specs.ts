import type { CircuitNode, ConstRadix, DisplayInputMode, MergeInput, ModuleDefinition, NodeSlice, NodeType, Vec } from '../types'
import { defaultSlices, parseSliceText, sliceLabel } from './slices'

export interface Port {
  id: string
  x: number
  y: number
  label?: string
  width?: number
}

export interface NodeSpec {
  width: number
  height: number
  ins: Port[]
  outs: Port[]
  name?: string
}

const TWO_INPUTS: Port[] = [
  { id: 'a', x: -10, y: 14 },
  { id: 'b', x: -10, y: 34 },
]
const ONE_INPUT: Port[] = [{ id: 'a', x: -10, y: 24 }]
const GATE_OUT: Port[] = [{ id: 'out', x: 66, y: 24 }]
const DISPLAY_INPUTS: Port[] = [
  { id: 'd', x: -10, y: 20, label: '[3]' },
  { id: 'c', x: -10, y: 48, label: '[2]' },
  { id: 'b', x: -10, y: 76, label: '[1]' },
  { id: 'a', x: -10, y: 104, label: '[0]' },
]

export const NODE_SPECS: Record<NodeType, NodeSpec> = {
  switch: { width: 44, height: 34, ins: [], outs: [{ id: 'out', x: 54, y: 17 }] },
  clock: { width: 48, height: 36, ins: [], outs: [{ id: 'out', x: 58, y: 18 }] },
  lamp: { width: 48, height: 48, ins: ONE_INPUT, outs: [] },
  display: { width: 96, height: 128, ins: DISPLAY_INPUTS, outs: [] },
  text: { width: 60, height: 18, ins: [], outs: [] },
  dff: {
    width: 60,
    height: 52,
    ins: [
      { id: 'd', x: -10, y: 14 },
      { id: 'clk', x: -10, y: 38 },
    ],
    outs: [
      { id: 'q', x: 70, y: 16 },
      { id: 'qbar', x: 70, y: 40 },
    ],
  },
  mux: {
    width: 44,
    height: 60,
    ins: [
      { id: 'a', x: -10, y: 10 },
      { id: 'b', x: -10, y: 30 },
      { id: 's', x: -10, y: 50 },
    ],
    outs: [{ id: 'out', x: 60, y: 30 }],
  },
  dec2to4: {
    width: 60,
    height: 72,
    ins: [
      { id: 'a1', x: -10, y: 18, label: 'A1' },
      { id: 'a0', x: -10, y: 54, label: 'A0' },
    ],
    outs: Array.from({ length: 4 }, (_, index) => ({
      id: `y${index}`,
      x: 70,
      y: 12 + index * 16,
      label: `Y${index}`,
    })),
  },
  dec3to8: {
    width: 60,
    height: 128,
    ins: [
      { id: 'a2', x: -10, y: 24, label: 'A2' },
      { id: 'a1', x: -10, y: 64, label: 'A1' },
      { id: 'a0', x: -10, y: 104, label: 'A0' },
    ],
    outs: Array.from({ length: 8 }, (_, index) => ({
      id: `y${index}`,
      x: 70,
      y: 8 + index * 16,
      label: `Y${index}`,
    })),
  },
  jkff: {
    width: 60,
    height: 64,
    ins: [
      { id: 'j', x: -10, y: 16 },
      { id: 'k', x: -10, y: 34 },
      { id: 'clk', x: -10, y: 52 },
    ],
    outs: [
      { id: 'q', x: 70, y: 18 },
      { id: 'qbar', x: 70, y: 46 },
    ],
  },
  tff: {
    width: 60,
    height: 52,
    ins: [
      { id: 't', x: -10, y: 14 },
      { id: 'clk', x: -10, y: 38 },
    ],
    outs: [
      { id: 'q', x: 70, y: 16 },
      { id: 'qbar', x: 70, y: 40 },
    ],
  },
  srlatch: {
    width: 60,
    height: 64,
    ins: [
      { id: 's', x: -10, y: 16 },
      { id: 'r', x: -10, y: 34 },
      { id: 'clk', x: -10, y: 52 },
    ],
    outs: [
      { id: 'q', x: 70, y: 18 },
      { id: 'qbar', x: 70, y: 46 },
    ],
  },
  and: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  or: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  not: { width: 56, height: 48, ins: ONE_INPUT, outs: GATE_OUT },
  xor: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  nand: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  nor: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  xnor: { width: 56, height: 48, ins: TWO_INPUTS, outs: GATE_OUT },
  adder: {
    width: 76,
    height: 64,
    ins: [
      { id: 'a', x: -10, y: 14, width: 4 },
      { id: 'b', x: -10, y: 32, width: 4 },
      { id: 'cin', x: -10, y: 50 },
    ],
    outs: [
      { id: 'sum', x: 86, y: 23, width: 4 },
      { id: 'cout', x: 86, y: 50 },
    ],
  },
  const: { width: 56, height: 34, ins: [], outs: [{ id: 'out', x: 66, y: 17, width: 4 }] },
  module: { width: 128, height: 56, ins: [], outs: [] },
  split: {
    width: 52,
    height: 72,
    ins: [{ id: 'in', x: -10, y: 36, width: 4 }],
    outs: [
      { id: 'y0', x: 62, y: 18 },
      { id: 'y1', x: 62, y: 30 },
      { id: 'y2', x: 62, y: 42 },
      { id: 'y3', x: 62, y: 54 },
    ],
  },
  merge: {
    width: 52,
    height: 72,
    ins: [
      { id: 'x0', x: -10, y: 18 },
      { id: 'x1', x: -10, y: 30 },
      { id: 'x2', x: -10, y: 42 },
      { id: 'x3', x: -10, y: 54 },
    ],
    outs: [{ id: 'out', x: 62, y: 36, width: 4 }],
  },
}

export const MIN_WIDTH = 1
export const MAX_WIDTH = 64
export const DEFAULT_WIDTH = 4

export const PARAMETRIC_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  'adder',
  'split',
  'merge',
  'const',
])

export function isParametric(type: NodeType): boolean {
  return PARAMETRIC_TYPES.has(type)
}

export function clampWidth(value: unknown): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : DEFAULT_WIDTH
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed))
}

export function nodeWidth(node: CircuitNode): number {
  return clampWidth(node.params?.width ?? DEFAULT_WIDTH)
}

export function displayInputMode(node: CircuitNode): DisplayInputMode {
  return node.params?.inputMode === 'bus' ? 'bus' : 'bits'
}

export function maskOf(width: number): bigint {
  return (1n << BigInt(width)) - 1n
}

export function normalizeRadix(value: unknown): ConstRadix {
  return value === 'hex' || value === 'bin' ? value : 'dec'
}

export function constRadix(node: CircuitNode): ConstRadix {
  return normalizeRadix(node.params?.radix)
}

export function formatConstValue(value: string, radix: ConstRadix): string {
  if (radix === 'dec') return value
  let number = 0n
  try {
    number = BigInt(value)
  } catch {
    return value
  }
  return radix === 'hex'
    ? `0x${number.toString(16).toUpperCase()}`
    : `0b${number.toString(2)}`
}

export function defaultMergeInputs(count = DEFAULT_WIDTH): MergeInput[] {
  return Array.from({ length: count }, (_, index) => ({ id: `x${index}`, width: 1 }))
}

export function mergeInputs(node: CircuitNode): MergeInput[] {
  const inputs = node.params?.inputs
  return Array.isArray(inputs) && inputs.length ? inputs : defaultMergeInputs()
}

export interface MergeLayout {
  starts: number[]
  width: number
  honored: boolean[]
}

export function computeMergeLayout(inputs: MergeInput[], repair = false): MergeLayout | null {
  const count = inputs.length
  const starts = new Array<number>(count).fill(0)
  const honored = new Array<boolean>(count).fill(false)
  let occupied = 0n
  let total = 0
  let explicitEnd = 0
  for (let index = 0; index < count; index += 1) {
    const { width } = inputs[index]
    total += width
    const start = inputs[index].start
    if (typeof start !== 'number') continue
    if (start < 0 || start + width > MAX_WIDTH) {
      if (!repair) return null
      continue
    }
    const span = maskOf(width) << BigInt(start)
    if ((occupied & span) !== 0n) {
      if (!repair) return null
      continue
    }
    starts[index] = start
    honored[index] = true
    occupied |= span
    explicitEnd = Math.max(explicitEnd, start + width)
  }
  if (total > MAX_WIDTH) return null
  const width = Math.max(1, total, explicitEnd)
  // 未填起点的端口从最高位往下自动落位；固定起点优先占位
  for (let index = 0; index < count; index += 1) {
    if (honored[index]) continue
    const size = inputs[index].width
    let placed = -1
    for (let start = width - size; start >= 0; start -= 1) {
      if ((occupied & (maskOf(size) << BigInt(start))) === 0n) {
        placed = start
        break
      }
    }
    if (placed < 0) {
      if (!repair) return null
      // 固定起点把空位打散到放不下时，整列回到自动排列
      return computeMergeLayout(
        inputs.map(input => ({ id: input.id, width: input.width })),
        false,
      )
    }
    starts[index] = placed
    occupied |= maskOf(size) << BigInt(placed)
  }
  return { starts, width, honored }
}

export function mergeLayout(node: CircuitNode, repair = false): MergeLayout | null {
  return computeMergeLayout(mergeInputs(node), repair)
}

export function mergeWidth(node: CircuitNode): number {
  const layout = computeMergeLayout(mergeInputs(node), true)
  if (layout) return layout.width
  const total = mergeInputs(node).reduce((sum, input) => sum + input.width, 0)
  return Math.min(MAX_WIDTH, total)
}

export function canSetMergeStart(node: CircuitNode, index: number, start: number): boolean {
  const inputs = mergeInputs(node)
  const input = inputs[index]
  if (!input || start < 0 || start + input.width > MAX_WIDTH) return false
  const next = inputs.map((item, current) =>
    current === index ? { ...item, start } : item,
  )
  return computeMergeLayout(next) !== null
}

export function parseMergeStart(raw: unknown): { ok: true; start: number | null } | { ok: false } {
  if (typeof raw !== 'string') return { ok: false }
  const text = raw.trim()
  if (!text) return { ok: true, start: null }
  const parsed = parseSliceText(text, MAX_WIDTH)
  if (!parsed.ok) return { ok: false }
  const bits = parsed.bits
  if (!bits.every((bit, index) => bit === bits[0] + index)) return { ok: false }
  return { ok: true, start: bits[0] }
}

export function nodeSlices(node: CircuitNode): NodeSlice[] {
  if (node.type !== 'split') return []
  const slices = node.params?.slices
  const resolved = Array.isArray(slices) && slices.length
    ? slices
    : defaultSlices(node.type, nodeWidth(node))
  const width = nodeWidth(node)
  const highestBit = (slice: NodeSlice) => {
    const parsed = parseSliceText(slice.text, width)
    return parsed.ok ? Math.max(...parsed.bits) : -1
  }
  return [...resolved].sort((a, b) => highestBit(b) - highestBit(a))
}

export function nodeSpec(node: CircuitNode, modules: ModuleDefinition[] = []): NodeSpec {
  const base = NODE_SPECS[node.type]
  if (node.type === 'module') {
    const definition = modules.find(item => item.id === node.moduleId)
    if (!definition) return base
    const inputs = definition.ports.filter(port => port.dir === 'in')
    const outputs = definition.ports.filter(port => port.dir === 'out')
    const height = Math.max(56, Math.max(inputs.length, outputs.length) * 20 + 16)
    return {
      width: base.width,
      height,
      name: definition.name,
      ins: inputs.map((port, index) => ({
        id: port.id,
        x: -10,
        y: 18 + index * 20,
        label: port.name,
        width: port.width,
      })),
      outs: outputs.map((port, index) => ({
        id: port.id,
        x: base.width + 10,
        y: 18 + index * 20,
        label: port.name,
        width: port.width,
      })),
    }
  }
  if (node.type === 'display') {
    return displayInputMode(node) === 'bus'
      ? {
          ...base,
          ins: [{ id: 'in', x: -10, y: 64, label: '[3:0]', width: 4 }],
        }
      : base
  }
  if (!PARAMETRIC_TYPES.has(node.type)) return base
  const width = nodeWidth(node)
  if (node.type === 'adder') {
    return {
      width: base.width,
      height: base.height,
      ins: [
        { id: 'a', x: -10, y: 14, width },
        { id: 'b', x: -10, y: 32, width },
        { id: 'cin', x: -10, y: 50 },
      ],
      outs: [
        { id: 'sum', x: 86, y: 23, width },
        { id: 'cout', x: 86, y: 50 },
      ],
    }
  }
  if (node.type === 'const') {
    return {
      width: base.width,
      height: base.height,
      ins: [],
      outs: [{ id: 'out', x: 66, y: 17, width }],
    }
  }
  if (node.type === 'merge') {
    const inputs = mergeInputs(node)
    const height = 12 * inputs.length + 24
    const layout = computeMergeLayout(inputs, true)
    const total = layout?.width ?? mergeWidth(node)
    const ports = inputs.map((input, index) => {
      const start = layout?.starts[index] ?? 0
      return {
        input,
        index,
        start,
        label: layout
          ? input.width > 1
            ? `[${start + input.width - 1}:${start}]`
            : `[${start}]`
          : undefined,
      }
    })
    if (layout) {
      ports.sort((a, b) => {
        const top = b.start + b.input.width - 1 - (a.start + a.input.width - 1)
        return top || b.start - a.start || a.index - b.index
      })
    }
    return {
      width: base.width,
      height,
      ins: ports.map(({ input, label }, index) => ({
        id: input.id,
        x: -10,
        y: 18 + index * 12,
        width: input.width,
        label,
      })),
      outs: [{ id: 'out', x: 62, y: height / 2, width: total }],
    }
  }
  const slices = nodeSlices(node)
  const height = 12 * slices.length + 24
  const ports = slices.map((slice, index) => {
    const parsed = parseSliceText(slice.text, width)
    return {
      id: slice.id,
      x: 62,
      y: 18 + index * 12,
      width: parsed.ok ? parsed.bits.length : 1,
      label: sliceLabel(slice.text),
    }
  })
  return {
    width: base.width,
    height,
    ins: [{ id: 'in', x: -10, y: height / 2, width }],
    outs: ports,
  }
}

export function portWidth(node: CircuitNode, portId: string, modules: ModuleDefinition[] = []): number {
  const spec = nodeSpec(node, modules)
  const port = [...spec.outs, ...spec.ins].find(item => item.id === portId)
  return port?.width ?? 1
}

export function portsMatch(
  fromNode: CircuitNode,
  fromPort: string,
  toNode: CircuitNode,
  toPort: string,
  modules: ModuleDefinition[] = [],
): boolean {
  return portWidth(fromNode, fromPort, modules) === portWidth(toNode, toPort, modules)
}

let measureContext: CanvasRenderingContext2D | null | undefined
let measureFont = ''

function fallbackLineWidth(line: string): number {
  let width = 0
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0
    width += code >= 0x2e80 ? 13 : 7.4
  }
  return width
}

function measureLineWidth(line: string): number {
  if (measureContext === undefined) {
    measureContext =
      typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  }
  if (!measureContext) return fallbackLineWidth(line)
  if (!measureFont) {
    measureFont = `13px ${getComputedStyle(document.documentElement).fontFamily || 'sans-serif'}`
    measureContext.font = measureFont
  }
  return measureContext.measureText(line).width
}

interface TextSize {
  width: number
  height: number
}

const textSizeCache = new Map<string, TextSize>()

export function textMetrics(text: string) {
  const lines = text.split('\n')
  let size = textSizeCache.get(text)
  if (!size) {
    let widest = 0
    for (const line of lines) widest = Math.max(widest, measureLineWidth(line))
    size = { width: Math.max(48, widest), height: Math.max(18, lines.length * 18) }
    if (textSizeCache.size > 2000) textSizeCache.clear()
    textSizeCache.set(text, size)
  }
  return { lines, width: size.width, height: size.height }
}

export function portPointOf(
  node: CircuitNode | undefined,
  port: string,
  modules: ModuleDefinition[] = [],
): Vec | null {
  if (!node) return null
  const spec = nodeSpec(node, modules)
  const point = [...spec.outs, ...spec.ins].find(item => item.id === port)
  if (!point) return null
  return { x: node.x + point.x, y: node.y + point.y }
}

export function frameFromSpec(
  node: CircuitNode,
  spec: NodeSpec,
): { x: number; y: number; w: number; h: number } {
  const left = -16
  const rightX = spec.outs.length ? Math.max(...spec.outs.map(port => port.x)) : spec.width
  const right = rightX + 12
  return { x: node.x + left, y: node.y - 8, w: right - left, h: spec.height + 16 }
}

export function nodeFrame(
  node: CircuitNode,
  modules: ModuleDefinition[] = [],
): { x: number; y: number; w: number; h: number } {
  if (node.type === 'text') {
    const metrics = textMetrics(node.text ?? '')
    return { x: node.x - 8, y: node.y - 5, w: metrics.width + 14, h: metrics.height + 10 }
  }
  return frameFromSpec(node, nodeSpec(node, modules))
}

export function wirePath(a: Vec, b: Vec): string {
  const dx = Math.max(30, Math.abs(b.x - a.x) * 0.45)
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`
}
