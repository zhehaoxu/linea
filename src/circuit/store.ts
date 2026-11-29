import { reactive } from 'vue'
import type {
  BasicNodeType,
  CircuitFold,
  CircuitGroup,
  CircuitNode,
  NodeSlice,
  Selection,
  Tool,
  ViewState,
  Wire,
  WireEnd,
} from '../types'
import type { CircuitData } from './persist'
import { loadStoredCircuit, saveStoredCircuit } from './persist'
import {
  DEFAULT_WIDTH,
  canSetMergeStart,
  clampWidth,
  computeMergeLayout,
  defaultMergeInputs,
  displayInputMode,
  isParametric,
  maskOf,
  mergeInputs,
  nodeFrame,
  nodeSlices,
  nodeSpec,
  nodeWidth,
  normalizeRadix,
  parseMergeStart,
  portWidth,
  portsMatch,
} from './specs'
import { MAX_PORTS, defaultSlices, findSliceError, nextPortId, normalizeSliceText } from './slices'
import { hasWidthCycle, sliceLimit, syncWidths } from './widths'

let nodeSeq = 0
let wireSeq = 0
let groupSeq = 0
let foldSeq = 0

interface Snapshot {
  nodes: CircuitNode[]
  wires: Wire[]
  groups: CircuitGroup[]
  folds: CircuitFold[]
  selection: Selection | null
}

const HISTORY_LIMIT = 60

export const historyState = reactive({ canUndo: false, canRedo: false })

let past: Snapshot[] = []
let future: Snapshot[] = []
let committed: Snapshot = { nodes: [], wires: [], groups: [], folds: [], selection: null }
let committedKey = ''
let nudgeBase: Snapshot | null = null
let nudgeTimer: number | undefined

function cloneNode(node: CircuitNode): CircuitNode {
  return {
    ...node,
    ...(node.params
      ? {
          params: {
            ...node.params,
            ...(node.params.slices
              ? { slices: node.params.slices.map(slice => ({ ...slice })) }
              : {}),
          },
        }
      : {}),
  }
}

function cloneNodes(nodes: CircuitNode[]): CircuitNode[] {
  return nodes.map(cloneNode)
}

function cloneWires(wires: Wire[]): Wire[] {
  return wires.map(wire => ({ ...wire, from: { ...wire.from }, to: { ...wire.to } }))
}

function cloneGroups(groups: CircuitGroup[]): CircuitGroup[] {
  return groups.map(group => ({ id: group.id, nodes: [...group.nodes] }))
}

function cloneFolds(folds: CircuitFold[]): CircuitFold[] {
  return folds.map(fold => ({
    id: fold.id,
    nodes: [...fold.nodes],
    ...(fold.collapsed ? { collapsed: true } : {}),
    ...(fold.label ? { label: fold.label } : {}),
  }))
}

function cloneSelection(selection: Selection): Selection {
  return { nodes: [...selection.nodes], wires: [...selection.wires] }
}

function takeSnapshot(): Snapshot {
  return {
    nodes: cloneNodes(circuit.nodes),
    wires: cloneWires(circuit.wires),
    groups: cloneGroups(circuit.groups),
    folds: cloneFolds(circuit.folds),
    selection: circuit.selection ? cloneSelection(circuit.selection) : null,
  }
}

function snapshotKey(snapshot: Snapshot): string {
  return JSON.stringify({
    nodes: snapshot.nodes,
    wires: snapshot.wires,
    groups: snapshot.groups,
    folds: snapshot.folds,
  })
}

function syncHistoryFlags() {
  historyState.canUndo = past.length > 0
  historyState.canRedo = future.length > 0
}

let persistTimer: number | undefined
let persistDirty = false

function persistCircuit() {
  if (!persistDirty) return
  if (saveStoredCircuit(circuit.nodes, circuit.wires, circuit.groups, circuit.folds)) {
    persistDirty = false
  }
}

function schedulePersist() {
  if (typeof window === 'undefined') return
  persistDirty = true
  if (persistTimer !== undefined) window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    persistTimer = undefined
    persistCircuit()
  }, 250)
}

export function flushPersist() {
  if (typeof window === 'undefined') return
  flushNudge()
  if (persistTimer !== undefined) window.clearTimeout(persistTimer)
  persistTimer = undefined
  persistCircuit()
}

export function persistCircuitState() {
  if (typeof window === 'undefined') return
  persistDirty = true
  persistCircuit()
}

function applySnapshot(snapshot: Snapshot) {
  circuit.nodes = cloneNodes(snapshot.nodes)
  circuit.wires = cloneWires(snapshot.wires)
  circuit.groups = cloneGroups(snapshot.groups)
  circuit.folds = cloneFolds(snapshot.folds)
  circuit.selection = snapshot.selection ? cloneSelection(snapshot.selection) : null
}

export function recordHistory() {
  const snapshot = takeSnapshot()
  const key = snapshotKey(snapshot)
  if (key === committedKey) return
  past.push(committed)
  if (past.length > HISTORY_LIMIT) past.shift()
  committed = snapshot
  committedKey = key
  future = []
  syncHistoryFlags()
  schedulePersist()
}

function commitNudge() {
  if (nudgeTimer !== undefined) {
    window.clearTimeout(nudgeTimer)
    nudgeTimer = undefined
  }
  const base = nudgeBase
  nudgeBase = null
  if (!base) return
  const snapshot = takeSnapshot()
  const key = snapshotKey(snapshot)
  if (key === committedKey) return
  past.push(base)
  if (past.length > HISTORY_LIMIT) past.shift()
  committed = snapshot
  committedKey = key
  future = []
  syncHistoryFlags()
  schedulePersist()
}

export function flushNudge() {
  if (nudgeBase) commitNudge()
}

export function nudgeSelection(dx: number, dy: number) {
  const selection = circuit.selection
  if (!selection || !selection.nodes.length) return
  const ids = new Set(selection.nodes)
  let moved = false
  for (const node of circuit.nodes) {
    if (!ids.has(node.id)) continue
    node.x += dx
    node.y += dy
    moved = true
  }
  if (!moved) return
  if (!nudgeBase) {
    nudgeBase = {
      nodes: cloneNodes(committed.nodes),
      wires: cloneWires(committed.wires),
      groups: cloneGroups(committed.groups),
      folds: cloneFolds(committed.folds),
      selection: circuit.selection ? cloneSelection(circuit.selection) : null,
    }
  }
  if (nudgeTimer !== undefined) window.clearTimeout(nudgeTimer)
  nudgeTimer = window.setTimeout(() => {
    nudgeTimer = undefined
    commitNudge()
  }, 250)
}

export function undo() {
  flushNudge()
  const previous = past.pop()
  if (!previous) return
  future.push(committed)
  committed = previous
  committedKey = snapshotKey(previous)
  applySnapshot(previous)
  syncHistoryFlags()
  schedulePersist()
}

export function redo() {
  flushNudge()
  const next = future.pop()
  if (!next) return
  past.push(committed)
  committed = next
  committedKey = snapshotKey(next)
  applySnapshot(next)
  syncHistoryFlags()
  schedulePersist()
}

export const circuit = reactive({
  nodes: [] as CircuitNode[],
  wires: [] as Wire[],
  groups: [] as CircuitGroup[],
  folds: [] as CircuitFold[],
  selection: null as Selection | null,
  tool: 'select' as Tool,
  running: false,
  time: 0,
  view: { x: 0, y: 0, zoom: 1 } as ViewState,
})

export const CLOCK_RATES = [0.5, 1, 2, 4]

export function addNode(type: BasicNodeType, x: number, y: number): CircuitNode {
  flushNudge()
  const node: CircuitNode = { id: `n${++nodeSeq}`, type, x: Math.round(x), y: Math.round(y), value: 0 }
  if (type === 'clock') node.freq = 1
  if (isParametric(type)) {
    node.params = {
      width: DEFAULT_WIDTH,
      ...(type === 'const' ? { value: '0' } : {}),
      ...(type === 'split' ? { slices: defaultSlices('split', DEFAULT_WIDTH) } : {}),
      ...(type === 'merge' ? { inputs: defaultMergeInputs(DEFAULT_WIDTH) } : {}),
    }
  }
  circuit.nodes.push(node)
  circuit.selection = { nodes: [node.id], wires: [] }
  recordHistory()
  return node
}

export function addText(x: number, y: number): CircuitNode {
  flushNudge()
  const node: CircuitNode = {
    id: `n${++nodeSeq}`,
    type: 'text',
    x: Math.round(x),
    y: Math.round(y),
    value: 0,
    text: '',
  }
  circuit.nodes.push(node)
  circuit.selection = { nodes: [node.id], wires: [] }
  return node
}

function pruneSelection() {
  const selection = circuit.selection
  if (!selection) return
  const nodes = selection.nodes.filter(id => circuit.nodes.some(node => node.id === id))
  const wires = selection.wires.filter(id => circuit.wires.some(wire => wire.id === id))
  circuit.selection = nodes.length || wires.length ? { nodes, wires } : null
}

function pruneGroups() {
  const existing = new Set(circuit.nodes.map(node => node.id))
  circuit.groups = circuit.groups
    .map(group => ({ ...group, nodes: group.nodes.filter(id => existing.has(id)) }))
    .filter(group => group.nodes.length >= 2)
}

function pruneFolds() {
  const existing = new Set(circuit.nodes.map(node => node.id))
  circuit.folds = circuit.folds
    .map(fold => ({ ...fold, nodes: fold.nodes.filter(id => existing.has(id)) }))
    .filter(fold => fold.nodes.length >= 2)
}

export function removeNode(id: string) {
  flushNudge()
  circuit.nodes = circuit.nodes.filter(node => node.id !== id)
  circuit.wires = circuit.wires.filter(wire => wire.from.nodeId !== id && wire.to.nodeId !== id)
  normalizeWidths()
  pruneGroups()
  pruneFolds()
  pruneSelection()
  recordHistory()
}

export function removeWire(id: string) {
  flushNudge()
  circuit.wires = circuit.wires.filter(wire => wire.id !== id)
  normalizeWidths()
  pruneSelection()
  recordHistory()
}

export type ConnectIssue = 'width' | 'slice' | null

function operandWired(nodeId: string, ignore?: WireEnd): boolean {
  return circuit.wires.some(
    wire =>
      wire.to.nodeId === nodeId &&
      (wire.to.port === 'a' || wire.to.port === 'b') &&
      !(ignore && wire.to.nodeId === ignore.nodeId && wire.to.port === ignore.port),
  )
}

function isUnanchored(node: CircuitNode, port: string, ignore?: WireEnd): boolean {
  const replaced = (wire: Wire) =>
    Boolean(ignore && wire.to.nodeId === ignore.nodeId && wire.to.port === ignore.port)
  if (node.type === 'adder') {
    // 操作数优先：输出侧连线不锁定输入位宽，接上操作数后由 syncWidths 清理不匹配的 sum 线
    if (port === 'a' || port === 'b') return !operandWired(node.id, ignore)
    if (port === 'sum') {
      return (
        !operandWired(node.id) &&
        !circuit.wires.some(
          wire => wire.from.nodeId === node.id && wire.from.port === 'sum' && !replaced(wire),
        )
      )
    }
    return false
  }
  if (node.type === 'split' && port === 'in') {
    return !circuit.wires.some(
      wire => wire.to.nodeId === node.id && wire.to.port === 'in' && !replaced(wire),
    )
  }
  return false
}

export function connectIssue(from: WireEnd, to: WireEnd): ConnectIssue {
  if (from.nodeId === to.nodeId) return 'width'
  const fromNode = circuit.nodes.find(node => node.id === from.nodeId)
  const toNode = circuit.nodes.find(node => node.id === to.nodeId)
  if (!fromNode || !toNode) return 'width'
  if (!nodeSpec(fromNode).outs.some(port => port.id === from.port)) return 'width'
  if (!nodeSpec(toNode).ins.some(port => port.id === to.port)) return 'width'
  const nextWires = circuit.wires.filter(
    wire => !(wire.to.nodeId === to.nodeId && wire.to.port === to.port),
  )
  nextWires.push({ id: '', from: { ...from }, to: { ...to } })
  if (hasWidthCycle(circuit.nodes, nextWires)) return 'width'
  if (portsMatch(fromNode, from.port, toNode, to.port)) return null
  if (toNode.type === 'merge') {
    const inputs = mergeInputs(toNode)
    const index = inputs.findIndex(input => input.id === to.port)
    if (index < 0) return 'width'
    const next = inputs.map((input, current) =>
      current === index ? { ...input, width: portWidth(fromNode, from.port) } : input,
    )
    return computeMergeLayout(next) ? null : 'width'
  }
  if (isUnanchored(toNode, to.port, to)) {
    if (toNode.type === 'split') {
      const width = portWidth(fromNode, from.port)
      if (findSliceError(nodeSlices(toNode), 'split', width)) return 'slice'
    }
    return null
  }
  if (isUnanchored(fromNode, from.port)) return null
  return 'width'
}

export function canConnect(from: WireEnd, to: WireEnd): boolean {
  return connectIssue(from, to) === null
}

function adoptWidth(node: CircuitNode, width: number) {
  node.params = { ...node.params, width }
}

function normalizeWidths() {
  if (syncWidths(circuit.nodes, circuit.wires)) pruneSelection()
}

export function connect(from: WireEnd, to: WireEnd): boolean {
  if (connectIssue(from, to) !== null) return false
  const fromNode = circuit.nodes.find(node => node.id === from.nodeId)
  const toNode = circuit.nodes.find(node => node.id === to.nodeId)
  if (!fromNode || !toNode) return false
  flushNudge()
  const existing = circuit.wires.find(
    wire => wire.to.nodeId === to.nodeId && wire.to.port === to.port,
  )
  if (existing && existing.from.nodeId === from.nodeId && existing.from.port === from.port) return false
  circuit.wires = circuit.wires.filter(wire => wire !== existing)
  if (!portsMatch(fromNode, from.port, toNode, to.port)) {
    if (toNode.type === 'merge') {
      // 合线器端口宽度由连线推导，syncWidths 会更新输入宽度与输出位宽
    } else if (isUnanchored(toNode, to.port)) {
      adoptWidth(toNode, portWidth(fromNode, from.port))
    } else if (isUnanchored(fromNode, from.port)) {
      adoptWidth(fromNode, portWidth(toNode, to.port))
    }
  }
  circuit.wires.push({ id: `w${++wireSeq}`, from: { ...from }, to: { ...to } })
  normalizeWidths()
  pruneSelection()
  recordHistory()
  return true
}

export function setNodeWidth(id: string, width: unknown) {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'const') return
  const next = clampWidth(width)
  const previous = nodeWidth(node)
  if (previous === next) return
  flushNudge()
  node.params = { ...node.params, width: next }
  let value = 0n
  try {
    value = BigInt(node.params.value ?? '0')
  } catch {
    value = 0n
  }
  node.params.value = (value & maskOf(next)).toString()
  normalizeWidths()
  recordHistory()
}

export function setDisplayInputMode(id: string, mode: unknown): boolean {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'display' || (mode !== 'bits' && mode !== 'bus')) return false
  if (displayInputMode(node) === mode) return true
  flushNudge()
  node.params = { ...node.params, inputMode: mode }
  normalizeWidths()
  pruneSelection()
  recordHistory()
  return true
}

export function setNodeSlices(id: string, slices: NodeSlice[]): boolean {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'split') return false
  if (!Array.isArray(slices)) return false
  const limit = sliceLimit(node, circuit.wires)
  if (findSliceError(slices, 'split', limit)) return false
  const next = slices.map(slice => ({
    id: slice.id,
    text: normalizeSliceText(slice.text, limit) ?? slice.text,
  }))
  const current = nodeSlices(node)
  if (
    current.length === next.length &&
    current.every((slice, index) => slice.id === next[index].id && slice.text === next[index].text)
  ) {
    return true
  }
  flushNudge()
  node.params = { ...node.params, slices: next }
  normalizeWidths()
  recordHistory()
  return true
}

export function addMergeInput(id: string): boolean {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'merge') return false
  const inputs = mergeInputs(node)
  const next = [...inputs, { id: nextPortId('merge', inputs), width: 1 }]
  if (inputs.length >= MAX_PORTS || !computeMergeLayout(next)) return false
  flushNudge()
  node.params = { ...node.params, inputs: next }
  normalizeWidths()
  recordHistory()
  return true
}

export function setMergeInputStart(id: string, index: number, text: unknown): boolean {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'merge') return false
  const inputs = mergeInputs(node)
  const input = inputs[index]
  if (!input) return false
  const parsed = parseMergeStart(text)
  if (!parsed.ok) return false
  if (parsed.start !== null && !canSetMergeStart(node, index, parsed.start)) return false
  const next = inputs.map((item, current) => {
    if (current !== index) return item
    return parsed.start === null
      ? { id: item.id, width: item.width }
      : { id: item.id, width: item.width, start: parsed.start }
  })
  if (
    next.length === inputs.length &&
    next.every(
      (item, current) =>
        item.id === inputs[current].id &&
        item.width === inputs[current].width &&
        item.start === inputs[current].start,
    )
  ) {
    return true
  }
  flushNudge()
  node.params = { ...node.params, inputs: next }
  normalizeWidths()
  pruneSelection()
  recordHistory()
  return true
}

export function removeMergeInput(id: string, index: number): boolean {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'merge') return false
  const inputs = mergeInputs(node)
  if (inputs.length <= 1 || index < 0 || index >= inputs.length) return false
  const removed = inputs[index]
  flushNudge()
  circuit.wires = circuit.wires.filter(
    wire => !(wire.to.nodeId === id && wire.to.port === removed.id),
  )
  node.params = { ...node.params, inputs: inputs.filter((_, current) => current !== index) }
  normalizeWidths()
  pruneSelection()
  recordHistory()
  return true
}

function parseConstValue(raw: unknown): bigint | null {
  const text = String(raw ?? '').trim()
  if (!text) return 0n
  try {
    if (/^0[xX][0-9a-fA-F]+$/.test(text)) return BigInt(text)
    if (/^0[bB][01]+$/.test(text)) return BigInt(text)
    if (/^[+-]?\d+$/.test(text)) return BigInt(text)
  } catch {
    return null
  }
  return null
}

export function setConstantValue(id: string, raw: unknown) {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'const') return
  const value = parseConstValue(raw)
  if (value === null) return
  const masked = value < 0n ? 0n : value & maskOf(nodeWidth(node))
  const text = masked.toString()
  if ((node.params?.value ?? '0') === text) return
  flushNudge()
  node.params = { ...node.params, value: text }
  recordHistory()
}

export function setConstRadix(id: string, raw: unknown) {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node || node.type !== 'const') return
  const radix = normalizeRadix(raw)
  if (normalizeRadix(node.params?.radix) === radix) return
  flushNudge()
  node.params = { ...node.params, radix }
  recordHistory()
}

export function selectAll() {
  if (!circuit.nodes.length && !circuit.wires.length) {
    circuit.selection = null
    return
  }
  circuit.selection = {
    nodes: circuit.nodes.map(node => node.id),
    wires: circuit.wires.map(wire => wire.id),
  }
}

export function deleteSelection() {
  const selection = circuit.selection
  if (!selection || (!selection.nodes.length && !selection.wires.length)) return
  flushNudge()
  const nodeIds = new Set(selection.nodes)
  const wireIds = new Set(selection.wires)
  circuit.nodes = circuit.nodes.filter(node => !nodeIds.has(node.id))
  circuit.wires = circuit.wires.filter(
    wire =>
      !wireIds.has(wire.id) && !nodeIds.has(wire.from.nodeId) && !nodeIds.has(wire.to.nodeId),
  )
  normalizeWidths()
  pruneGroups()
  pruneFolds()
  circuit.selection = null
  recordHistory()
}

export function groupSelection() {
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return
  flushNudge()
  const nodes = new Set(selection.nodes)
  let expanded = true
  while (expanded) {
    expanded = false
    for (const group of circuit.groups) {
      if (!group.nodes.some(id => nodes.has(id))) continue
      for (const id of group.nodes) {
        if (nodes.has(id)) continue
        nodes.add(id)
        expanded = true
      }
    }
  }
  if (nodes.size < 2) return
  circuit.groups = circuit.groups.filter(group => !group.nodes.some(id => nodes.has(id)))
  circuit.groups.push({ id: `g${++groupSeq}`, nodes: [...nodes] })
  circuit.selection = { nodes: [...nodes], wires: [] }
  recordHistory()
}

export function ungroupSelection() {
  const selection = circuit.selection
  if (!selection || !selection.nodes.length) return
  const selected = new Set(selection.nodes)
  const groups = circuit.groups.filter(group => group.nodes.some(id => selected.has(id)))
  if (!groups.length) return
  flushNudge()
  const removed = new Set(groups.map(group => group.id))
  circuit.groups = circuit.groups.filter(group => !removed.has(group.id))
  const nodes = new Set(selection.nodes)
  for (const group of groups) {
    for (const id of group.nodes) nodes.add(id)
  }
  circuit.selection = { nodes: [...nodes], wires: [...selection.wires] }
  recordHistory()
}

export type AlignEdge = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

interface AlignUnit {
  ids: string[]
  x: number
  y: number
  w: number
  h: number
}

function unitBounds(ids: string[], nodes: CircuitNode[]): AlignUnit {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const node of nodes) {
    const frame = nodeFrame(node)
    left = Math.min(left, frame.x)
    top = Math.min(top, frame.y)
    right = Math.max(right, frame.x + frame.w)
    bottom = Math.max(bottom, frame.y + frame.h)
  }
  return { ids, x: left, y: top, w: right - left, h: bottom - top }
}

function collectAlignUnits(selected: Set<string>): AlignUnit[] {
  const nodeById = new Map(circuit.nodes.map(node => [node.id, node]))
  const units: AlignUnit[] = []
  const covered = new Set<string>()
  for (const group of circuit.groups) {
    if (!group.nodes.every(id => selected.has(id))) continue
    const members = group.nodes.map(id => nodeById.get(id))
    if (members.some(node => !node)) continue
    units.push(unitBounds(group.nodes, members as CircuitNode[]))
    for (const id of group.nodes) covered.add(id)
  }
  for (const node of circuit.nodes) {
    if (!selected.has(node.id) || covered.has(node.id)) continue
    units.push(unitBounds([node.id], [node]))
  }
  return units
}

export function canAlignSelection(): boolean {
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return false
  return collectAlignUnits(new Set(selection.nodes)).length >= 2
}

export function alignSelection(edge: AlignEdge) {
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return
  const units = collectAlignUnits(new Set(selection.nodes))
  if (units.length < 2) return
  const left = Math.min(...units.map(unit => unit.x))
  const right = Math.max(...units.map(unit => unit.x + unit.w))
  const top = Math.min(...units.map(unit => unit.y))
  const bottom = Math.max(...units.map(unit => unit.y + unit.h))
  const centerX = (left + right) / 2
  const centerY = (top + bottom) / 2
  const moves: { ids: string[]; dx: number; dy: number }[] = []
  for (const unit of units) {
    let dx = 0
    let dy = 0
    if (edge === 'left') dx = left - unit.x
    else if (edge === 'hcenter') dx = centerX - (unit.x + unit.w / 2)
    else if (edge === 'right') dx = right - (unit.x + unit.w)
    else if (edge === 'top') dy = top - unit.y
    else if (edge === 'vcenter') dy = centerY - (unit.y + unit.h / 2)
    else dy = bottom - (unit.y + unit.h)
    dx = Math.round(dx)
    dy = Math.round(dy)
    if (dx || dy) moves.push({ ids: unit.ids, dx, dy })
  }
  if (!moves.length) return
  flushNudge()
  const nodeById = new Map(circuit.nodes.map(node => [node.id, node]))
  for (const move of moves) {
    for (const id of move.ids) {
      const node = nodeById.get(id)
      if (!node) continue
      node.x += move.dx
      node.y += move.dy
    }
  }
  recordHistory()
}

function selectedFold(): CircuitFold | null {
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return null
  const selected = new Set(selection.nodes)
  return (
    circuit.folds.find(
      fold => fold.nodes.length === selected.size && fold.nodes.every(id => selected.has(id)),
    ) ?? null
  )
}

export function collapseMode(): 'collapse' | 'expand' | null {
  if (selectedFold()) return 'expand'
  return (circuit.selection?.nodes.length ?? 0) >= 2 ? 'collapse' : null
}

export function toggleSelectionCollapse() {
  const fold = selectedFold()
  if (fold) {
    unfoldFold(fold.id)
    return
  }
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return
  flushNudge()
  const nodes = new Set(selection.nodes)
  let grew = true
  while (grew) {
    grew = false
    for (const item of circuit.folds) {
      if (!item.nodes.some(id => nodes.has(id))) continue
      for (const id of item.nodes) {
        if (nodes.has(id)) continue
        nodes.add(id)
        grew = true
      }
    }
  }
  const absorbed = circuit.folds.filter(item => item.nodes.some(id => nodes.has(id)))
  const label = absorbed.length === 1 ? absorbed[0].label : undefined
  circuit.folds = circuit.folds.filter(item => !item.nodes.some(id => nodes.has(id)))
  circuit.folds.push({
    id: `f${++foldSeq}`,
    nodes: [...nodes],
    ...(label ? { label } : {}),
  })
  circuit.selection = { nodes: [...nodes], wires: [] }
  recordHistory()
}

export function collapseFold(foldId: string) {
  const fold = circuit.folds.find(item => item.id === foldId)
  if (!fold || fold.collapsed) return
  flushNudge()
  fold.collapsed = true
  circuit.selection = { nodes: [...fold.nodes], wires: [] }
  recordHistory()
}

export function expandFold(foldId: string) {
  const fold = circuit.folds.find(item => item.id === foldId)
  if (!fold?.collapsed) return
  flushNudge()
  delete fold.collapsed
  circuit.selection = { nodes: [...fold.nodes], wires: [] }
  recordHistory()
}

export function unfoldFold(foldId: string) {
  const fold = circuit.folds.find(item => item.id === foldId)
  if (!fold) return
  flushNudge()
  circuit.folds = circuit.folds.filter(item => item.id !== foldId)
  circuit.selection = { nodes: [...fold.nodes], wires: [] }
  recordHistory()
}

export function renameFold(foldId: string, label: string) {
  const fold = circuit.folds.find(item => item.id === foldId)
  if (!fold) return
  const next = label.trim()
  if ((fold.label ?? '') === next) return
  flushNudge()
  if (next) fold.label = next
  else delete fold.label
  recordHistory()
}

interface ClipboardData {
  nodes: CircuitNode[]
  wires: Wire[]
  groups: CircuitGroup[]
  folds: CircuitFold[]
}

let clipboard: ClipboardData | null = null
let pasteCount = 0

export const clipboardState = reactive({ hasData: false })

export function copySelection() {
  const selection = circuit.selection
  if (!selection || !selection.nodes.length) return
  const ids = new Set(selection.nodes)
  clipboard = {
    nodes: circuit.nodes.filter(node => ids.has(node.id)).map(cloneNode),
    wires: cloneWires(
      circuit.wires.filter(wire => ids.has(wire.from.nodeId) && ids.has(wire.to.nodeId)),
    ),
    groups: circuit.groups
      .filter(group => group.nodes.every(id => ids.has(id)))
      .map(group => ({ id: group.id, nodes: [...group.nodes] })),
    folds: circuit.folds
      .filter(fold => fold.nodes.every(id => ids.has(id)))
      .map(fold => ({
        id: fold.id,
        nodes: [...fold.nodes],
        ...(fold.collapsed ? { collapsed: true } : {}),
        ...(fold.label ? { label: fold.label } : {}),
      })),
  }
  clipboardState.hasData = clipboard.nodes.length > 0
  pasteCount = 0
}

export function cutSelection() {
  const selection = circuit.selection
  if (!selection || !selection.nodes.length) return
  copySelection()
  deleteSelection()
}

export function pasteClipboard() {
  const data = clipboard
  if (!data || !data.nodes.length) return
  flushNudge()
  pasteCount += 1
  const offset = 24 * pasteCount
  const idMap = new Map<string, string>()
  const nodes = data.nodes.map(node => {
    const id = `n${++nodeSeq}`
    idMap.set(node.id, id)
    return { ...cloneNode(node), id, x: node.x + offset, y: node.y + offset }
  })
  const wires: Wire[] = data.wires.map(wire => ({
    id: `w${++wireSeq}`,
    from: { nodeId: idMap.get(wire.from.nodeId)!, port: wire.from.port },
    to: { nodeId: idMap.get(wire.to.nodeId)!, port: wire.to.port },
  }))
  const groups: CircuitGroup[] = data.groups
    .map(group => ({
      id: `g${++groupSeq}`,
      nodes: group.nodes.map(id => idMap.get(id)).filter((id): id is string => Boolean(id)),
    }))
    .filter(group => group.nodes.length >= 2)
  const folds: CircuitFold[] = data.folds
    .map(fold => ({
      id: `f${++foldSeq}`,
      nodes: fold.nodes.map(id => idMap.get(id)).filter((id): id is string => Boolean(id)),
      ...(fold.collapsed ? { collapsed: true } : {}),
      ...(fold.label ? { label: fold.label } : {}),
    }))
    .filter(fold => fold.nodes.length >= 2)
  circuit.nodes.push(...nodes)
  circuit.wires.push(...wires)
  circuit.groups.push(...groups)
  circuit.folds.push(...folds)
  circuit.selection = {
    nodes: nodes.map(node => node.id),
    wires: wires.map(wire => wire.id),
  }
  recordHistory()
}

export function duplicateSelection() {
  copySelection()
  pasteClipboard()
}

export function clearCircuit() {
  flushNudge()
  circuit.nodes = []
  circuit.wires = []
  circuit.groups = []
  circuit.folds = []
  circuit.selection = null
  circuit.running = false
  recordHistory()
}

function syncSequences() {
  let maxNode = nodeSeq
  let maxWire = wireSeq
  let maxGroup = groupSeq
  let maxFold = foldSeq
  for (const node of circuit.nodes) {
    const match = /^n(\d+)$/.exec(node.id)
    if (match) maxNode = Math.max(maxNode, Number(match[1]))
  }
  for (const wire of circuit.wires) {
    const match = /^w(\d+)$/.exec(wire.id)
    if (match) maxWire = Math.max(maxWire, Number(match[1]))
  }
  for (const group of circuit.groups) {
    const match = /^g(\d+)$/.exec(group.id)
    if (match) maxGroup = Math.max(maxGroup, Number(match[1]))
  }
  for (const fold of circuit.folds) {
    const match = /^f(\d+)$/.exec(fold.id)
    if (match) maxFold = Math.max(maxFold, Number(match[1]))
  }
  nodeSeq = maxNode
  wireSeq = maxWire
  groupSeq = maxGroup
  foldSeq = maxFold
}

export function importCircuit(data: CircuitData) {
  flushNudge()
  circuit.nodes = cloneNodes(data.nodes)
  circuit.wires = cloneWires(data.wires)
  circuit.groups = cloneGroups(data.groups ?? [])
  circuit.folds = cloneFolds(data.folds ?? [])
  pruneGroups()
  pruneFolds()
  circuit.selection = null
  circuit.running = false
  circuit.time = 0
  syncSequences()
  normalizeWidths()
  recordHistory()
}

export function toggleRunning() {
  circuit.running = !circuit.running
}

export function toggleNode(id: string) {
  const node = circuit.nodes.find(item => item.id === id)
  if (node?.type === 'switch') {
    flushNudge()
    node.value = node.value === 1 ? 0 : 1
    recordHistory()
  }
}

export function cycleClockFreq(id: string) {
  const node = circuit.nodes.find(item => item.id === id)
  if (node?.type !== 'clock') return
  flushNudge()
  const freq = node.freq ?? 1
  const index = CLOCK_RATES.indexOf(freq)
  if (index === -1) {
    // 导入的数据可能带有非标准频率，先归到下一个更大的标准档位
    node.freq = CLOCK_RATES.find(rate => rate > freq) ?? CLOCK_RATES[0]
  } else {
    node.freq = CLOCK_RATES[(index + 1) % CLOCK_RATES.length]
  }
  recordHistory()
}

export function setClockFreq(id: string, rate: unknown) {
  const node = circuit.nodes.find(item => item.id === id)
  if (node?.type !== 'clock') return
  const next = typeof rate === 'number' ? rate : Number(rate)
  if (!CLOCK_RATES.includes(next) || (node.freq ?? 1) === next) return
  flushNudge()
  node.freq = next
  recordHistory()
}

const stored = loadStoredCircuit()
if (stored) {
  circuit.nodes = cloneNodes(stored.nodes)
  circuit.wires = cloneWires(stored.wires)
  circuit.groups = cloneGroups(stored.groups ?? [])
  circuit.folds = cloneFolds(stored.folds ?? [])
  pruneGroups()
  pruneFolds()
  syncSequences()
  normalizeWidths()
}
past = []
future = []
committed = takeSnapshot()
committedKey = snapshotKey(committed)
syncHistoryFlags()
