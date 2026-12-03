import { computed, reactive } from 'vue'
import type {
  BasicNodeType,
  CircuitFold,
  CircuitGroup,
  CircuitNode,
  ModuleDefinition,
  ModuleInputPort,
  ModuleOutputPort,
  ModulePort,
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
import { checkCircuit } from './checks'

let nodeSeq = 0
let wireSeq = 0
let groupSeq = 0
let foldSeq = 0

interface RootState {
  nodes: CircuitNode[]
  wires: Wire[]
  groups: CircuitGroup[]
  folds: CircuitFold[]
}

interface Snapshot {
  root: RootState
  modules: ModuleDefinition[]
  scopePath: string[]
  selection: Selection | null
}

export interface EncapsulationPreview {
  nodeCount: number
  internalWireCount: number
  boundaryWireCount: number
  inputCount: number
  outputCount: number
  ports: ModulePort[]
}

interface EncapsulationPlan {
  module: ModuleDefinition
  selectedIds: Set<string>
  inputGroups: Map<string, { source: WireEnd; targets: WireEnd[] }>
  outputGroups: Map<string, { source: WireEnd; destinations: WireEnd[] }>
  outsideWires: Wire[]
}

const HISTORY_LIMIT = 60

export const historyState = reactive({ canUndo: false, canRedo: false })

let past: Snapshot[] = []
let future: Snapshot[] = []
let committed: Snapshot = {
  root: { nodes: [], wires: [], groups: [], folds: [] },
  modules: [],
  scopePath: [],
  selection: null,
}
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
            ...(node.params.inputs
              ? { inputs: node.params.inputs.map(input => ({ ...input })) }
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

function cloneRoot(root: RootState): RootState {
  return {
    nodes: cloneNodes(root.nodes),
    wires: cloneWires(root.wires),
    groups: cloneGroups(root.groups),
    folds: cloneFolds(root.folds),
  }
}

function cloneModules(modules: ModuleDefinition[]): ModuleDefinition[] {
  return modules.map(module => ({
    id: module.id,
    name: module.name,
    ports: module.ports.map(port =>
      port.dir === 'in'
        ? {
            ...port,
            targets: port.targets.map(target => ({ ...target })),
          }
        : { ...port, source: { ...port.source } },
    ),
    body: {
      nodes: cloneNodes(module.body.nodes),
      wires: cloneWires(module.body.wires),
      groups: cloneGroups(module.body.groups),
      folds: cloneFolds(module.body.folds),
    },
  }))
}

function cloneSelection(selection: Selection): Selection {
  return { nodes: [...selection.nodes], wires: [...selection.wires] }
}

function activeModuleDefinition(): ModuleDefinition | undefined {
  if (circuit.scopePath.length !== 1) return undefined
  const id = circuit.scopePath[0]
  return circuit.modules.find(module => module.id === id)
}

function syncActiveBody() {
  const module = activeModuleDefinition()
  if (!module) {
    circuit.root.nodes = circuit.nodes
    circuit.root.wires = circuit.wires
    circuit.root.groups = circuit.groups
    circuit.root.folds = circuit.folds
    return
  }
  module.body.nodes = circuit.nodes
  module.body.wires = circuit.wires
  module.body.groups = circuit.groups
  module.body.folds = circuit.folds
}

function activateScope(path: string[]) {
  circuit.scopePath = [...path]
  const module = activeModuleDefinition()
  if (module) {
    circuit.nodes = module.body.nodes
    circuit.wires = module.body.wires
    circuit.groups = module.body.groups
    circuit.folds = module.body.folds
  } else {
    circuit.scopePath = []
    circuit.nodes = circuit.root.nodes
    circuit.wires = circuit.root.wires
    circuit.groups = circuit.root.groups
    circuit.folds = circuit.root.folds
  }
}

function takeSnapshot(): Snapshot {
  syncActiveBody()
  return {
    root: cloneRoot(circuit.root),
    modules: cloneModules(circuit.modules),
    scopePath: [...circuit.scopePath],
    selection: circuit.selection ? cloneSelection(circuit.selection) : null,
  }
}

function snapshotKey(snapshot: Snapshot): string {
  return JSON.stringify({
    root: snapshot.root,
    modules: snapshot.modules,
    scopePath: snapshot.scopePath,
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
  syncActiveBody()
  if (saveStoredCircuit(
    circuit.root.nodes,
    circuit.root.wires,
    circuit.root.groups,
    circuit.root.folds,
    circuit.modules,
  )) {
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
  circuit.root = cloneRoot(snapshot.root)
  circuit.modules = cloneModules(snapshot.modules)
  circuit.selection = snapshot.selection ? cloneSelection(snapshot.selection) : null
  activateScope(snapshot.scopePath)
  if (!activeModuleDefinition() && snapshot.scopePath.length) circuit.selection = null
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
      root: cloneRoot(committed.root),
      modules: cloneModules(committed.modules),
      scopePath: [...committed.scopePath],
      selection: committed.selection ? cloneSelection(committed.selection) : null,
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
  root: { nodes: [] as CircuitNode[], wires: [] as Wire[], groups: [] as CircuitGroup[], folds: [] as CircuitFold[] },
  nodes: [] as CircuitNode[],
  wires: [] as Wire[],
  groups: [] as CircuitGroup[],
  folds: [] as CircuitFold[],
  modules: [] as ModuleDefinition[],
  scopePath: [] as string[],
  selection: null as Selection | null,
  tool: 'select' as Tool,
  running: false,
  time: 0,
  view: { x: 0, y: 0, zoom: 1 } as ViewState,
})

export const CLOCK_RATES = [0.5, 1, 2, 4]

/**
 * 浮动面板的开关状态，供跨组件同步：属性面板用于让出画布右侧空间，
 * 检查面板用于决定画布是否标注问题（关闭时不打扰正在搭电路的画布）。
 */
export const panelState = reactive({ props: false, check: false })

/**
 * 电路检查结果。直接读取当前作用域的响应式数组，避免在模块内编辑时读到
 * 尚未同步回模块定义的旧副本。
 */
export const checks = computed(() => {
  const scopeId = circuit.scopePath[0]
  const inModule = Boolean(scopeId)
  const modules = inModule
    ? circuit.modules.map(module =>
        module.id === scopeId
          ? { ...module, body: { ...module.body, nodes: circuit.nodes, wires: circuit.wires } }
          : module,
      )
    : circuit.modules
  return checkCircuit({
    nodes: inModule ? circuit.root.nodes : circuit.nodes,
    wires: inModule ? circuit.root.wires : circuit.wires,
    modules,
  })
})

export function isModuleScope(): boolean {
  return circuit.scopePath.length > 0
}

export function activeModule(): ModuleDefinition | undefined {
  return activeModuleDefinition()
}

function boundaryNodeIds(module: ModuleDefinition | undefined): Set<string> {
  const ids = new Set<string>()
  if (!module) return ids
  for (const port of module.ports) {
    if (port.dir === 'in') for (const target of port.targets) ids.add(target.nodeId)
    else ids.add(port.source.nodeId)
  }
  return ids
}

export function isBoundaryNode(id: string): boolean {
  return boundaryNodeIds(activeModuleDefinition()).has(id)
}

function isBoundaryInput(nodeId: string, port: string): boolean {
  const module = activeModuleDefinition()
  if (!module) return false
  return module.ports.some(
    item =>
      item.dir === 'in' &&
      item.targets.some(target => target.nodeId === nodeId && target.port === port),
  )
}

function rememberNavigationContext() {
  committed = takeSnapshot()
  committedKey = snapshotKey(committed)
}

export function enterModule(moduleId: string): boolean {
  if (circuit.scopePath.length || !circuit.modules.some(module => module.id === moduleId)) return false
  flushNudge()
  circuit.running = false
  syncActiveBody()
  activateScope([moduleId])
  circuit.selection = null
  rememberNavigationContext()
  return true
}

export function exitModule(): boolean {
  if (!circuit.scopePath.length) return false
  flushNudge()
  circuit.running = false
  syncActiveBody()
  activateScope([])
  circuit.selection = null
  rememberNavigationContext()
  return true
}

export function returnToRoot() {
  if (circuit.scopePath.length) exitModule()
}

export function addModuleInstance(moduleId: string, x: number, y: number): CircuitNode | null {
  if (circuit.scopePath.length || !circuit.modules.some(module => module.id === moduleId)) return null
  flushNudge()
  const node: CircuitNode = {
    id: `n${++nodeSeq}`,
    type: 'module',
    moduleId,
    x: Math.round(x),
    y: Math.round(y),
    value: 0,
  }
  circuit.nodes.push(node)
  circuit.selection = { nodes: [node.id], wires: [] }
  recordHistory()
  return node
}

export function setModuleName(moduleId: string, name: string): boolean {
  const module = circuit.modules.find(item => item.id === moduleId)
  const next = name.trim().slice(0, 48)
  if (!module || !next || module.name === next) return false
  flushNudge()
  module.name = next
  recordHistory()
  return true
}

export function setModulePortName(moduleId: string, portId: string, name: string): boolean {
  const module = circuit.modules.find(item => item.id === moduleId)
  const port = module?.ports.find(item => item.id === portId)
  const next = name.trim().slice(0, 48)
  if (!port || !next || port.name === next) return false
  flushNudge()
  port.name = next
  recordHistory()
  return true
}

export function moduleInstanceCount(moduleId: string): number {
  return circuit.nodes.filter(node => node.type === 'module' && node.moduleId === moduleId).length
}

function uniqueModuleName(raw: string): string {
  let name = raw
  let suffix = 2
  while (circuit.modules.some(module => module.name === name)) name = `${raw} ${suffix++}`
  return name
}

export function duplicateModule(moduleId: string, nameSuffix = 'copy'): ModuleDefinition | null {
  if (circuit.scopePath.length) return null
  const source = circuit.modules.find(module => module.id === moduleId)
  if (!source) return null
  const copy = cloneModules([source])[0]
  copy.id = moduleIdFromName(`${source.name} ${nameSuffix}`)
  copy.name = uniqueModuleName(`${source.name} ${nameSuffix}`)
  flushNudge()
  circuit.modules.push(copy)
  recordHistory()
  return copy
}

export function deleteModule(moduleId: string, removeInstances = false): boolean {
  if (circuit.scopePath.length) return false
  const index = circuit.modules.findIndex(module => module.id === moduleId)
  if (index < 0) return false
  const instanceIds = new Set(
    circuit.nodes
      .filter(node => node.type === 'module' && node.moduleId === moduleId)
      .map(node => node.id),
  )
  if (instanceIds.size && !removeInstances) return false
  flushNudge()
  circuit.modules.splice(index, 1)
  if (instanceIds.size) {
    circuit.nodes = circuit.nodes.filter(node => !instanceIds.has(node.id))
    circuit.wires = circuit.wires.filter(
      wire => !instanceIds.has(wire.from.nodeId) && !instanceIds.has(wire.to.nodeId),
    )
    pruneSelection()
    pruneGroups()
    pruneFolds()
  }
  pruneClipboardModules()
  recordHistory()
  return true
}

function moduleIdFromName(name: string): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'module'
  let id = base
  let suffix = 2
  while (circuit.modules.some(module => module.id === id)) id = `${base}-${suffix++}`
  return id
}

function uniquePortName(raw: string, used: Set<string>, fallback: string): string {
  const cleaned = raw.replace(/[\[\]]/g, '').trim().toUpperCase() || fallback
  let name = cleaned
  let suffix = 2
  while (used.has(name)) name = `${cleaned}${suffix++}`
  used.add(name)
  return name
}

function encapsulationSelection(): Set<string> | null {
  if (circuit.scopePath.length) return null
  const selection = circuit.selection
  if (!selection?.nodes.length) return null
  const selected = new Set(selection.nodes)
  const nodes = circuit.nodes.filter(node => selected.has(node.id))
  return nodes.length > 0 && nodes.every(node => node.type !== 'module') ? selected : null
}

function encapsulationPortCount(selected: Set<string>): number {
  const sources = new Set<string>()
  for (const wire of circuit.wires) {
    if (selected.has(wire.from.nodeId) !== selected.has(wire.to.nodeId)) {
      sources.add(`${wire.from.nodeId}:${wire.from.port}`)
    }
  }
  return sources.size
}

function canRemapStructures(structures: { nodes: string[] }[], selected: Set<string>): boolean {
  const used = new Set<string | symbol>()
  const replacement = Symbol()
  for (const item of structures) {
    if (item.nodes.every(id => selected.has(id))) continue
    const nodes = new Set(item.nodes.map(id => selected.has(id) ? replacement : id))
    if (nodes.size < 2) continue
    for (const id of nodes) {
      if (used.has(id)) return false
      used.add(id)
    }
  }
  return true
}

export function canEncapsulateSelection(): boolean {
  const selected = encapsulationSelection()
  return Boolean(
    selected
    && encapsulationPortCount(selected) <= MAX_PORTS
    && canRemapStructures(circuit.groups, selected)
    && canRemapStructures(circuit.folds, selected),
  )
}

function buildEncapsulationPlan(name: string): EncapsulationPlan | null {
  const selected = encapsulationSelection()
  if (
    !selected
    || encapsulationPortCount(selected) > MAX_PORTS
    || !canRemapStructures(circuit.groups, selected)
    || !canRemapStructures(circuit.folds, selected)
  ) return null
  const selectedNodes = circuit.nodes.filter(node => selected.has(node.id))
  const nodeById = new Map(circuit.nodes.map(node => [node.id, node]))
  const internalWires = circuit.wires.filter(
    wire => selected.has(wire.from.nodeId) && selected.has(wire.to.nodeId),
  )
  const boundaryWires = circuit.wires.filter(
    wire => selected.has(wire.from.nodeId) !== selected.has(wire.to.nodeId),
  )
  const outsideWires = circuit.wires.filter(
    wire => !selected.has(wire.from.nodeId) && !selected.has(wire.to.nodeId),
  )

  const inputGroups = new Map<string, { source: WireEnd; targets: WireEnd[] }>()
  const outputGroups = new Map<string, { source: WireEnd; destinations: WireEnd[] }>()
  for (const wire of boundaryWires) {
    if (selected.has(wire.to.nodeId)) {
      const key = `${wire.from.nodeId}:${wire.from.port}`
      const group = inputGroups.get(key)
      if (group) group.targets.push({ ...wire.to })
      else inputGroups.set(key, { source: { ...wire.from }, targets: [{ ...wire.to }] })
    } else {
      const key = `${wire.from.nodeId}:${wire.from.port}`
      const group = outputGroups.get(key)
      if (group) group.destinations.push({ ...wire.to })
      else outputGroups.set(key, { source: { ...wire.from }, destinations: [{ ...wire.to }] })
    }
  }

  const ports: ModulePort[] = []
  const usedNames = new Set<string>()
  let inputIndex = 0
  for (const group of inputGroups.values()) {
    const target = group.targets[0]
    const node = nodeById.get(target.nodeId)!
    const label = nodeSpec(node, circuit.modules).ins.find(port => port.id === target.port)?.label
    const id = `in${inputIndex++}`
    const port: ModuleInputPort = {
      id,
      name: uniquePortName(label ?? target.port, usedNames, id.toUpperCase()),
      dir: 'in',
      width: portWidth(node, target.port, circuit.modules),
      targets: group.targets,
    }
    ports.push(port)
  }
  let outputIndex = 0
  for (const group of outputGroups.values()) {
    const node = nodeById.get(group.source.nodeId)!
    const label = nodeSpec(node, circuit.modules).outs.find(port => port.id === group.source.port)?.label
    const id = `out${outputIndex++}`
    const port: ModuleOutputPort = {
      id,
      name: uniquePortName(label ?? group.source.port, usedNames, id.toUpperCase()),
      dir: 'out',
      width: portWidth(node, group.source.port, circuit.modules),
      source: group.source,
    }
    ports.push(port)
  }

  const module: ModuleDefinition = {
    id: moduleIdFromName(name),
    name: name.trim() || 'Module',
    ports,
    body: {
      nodes: cloneNodes(selectedNodes),
      wires: cloneWires(internalWires),
      groups: cloneGroups(circuit.groups.filter(group => group.nodes.every(id => selected.has(id)))),
      folds: cloneFolds(circuit.folds.filter(fold => fold.nodes.every(id => selected.has(id)))),
    },
  }
  return { module, selectedIds: selected, inputGroups, outputGroups, outsideWires }
}

export function previewEncapsulation(name = 'Module'): EncapsulationPreview | null {
  const plan = buildEncapsulationPlan(name)
  if (!plan) return null
  const inputCount = plan.module.ports.filter(port => port.dir === 'in').length
  const outputCount = plan.module.ports.filter(port => port.dir === 'out').length
  const boundaryWireCount = [...plan.inputGroups.values()].reduce((sum, group) => sum + group.targets.length, 0)
    + [...plan.outputGroups.values()].reduce((sum, group) => sum + group.destinations.length, 0)
  return {
    nodeCount: plan.module.body.nodes.length,
    internalWireCount: plan.module.body.wires.length,
    boundaryWireCount,
    inputCount,
    outputCount,
    ports: plan.module.ports,
  }
}

function applyEncapsulationPortNames(module: ModuleDefinition, portNames: Record<string, string>) {
  const names = module.ports.map(port => portNames[port.id]?.trim().slice(0, 48) || port.name)
  const used = new Set<string>()
  module.ports.forEach((port, index) => {
    let name = names[index]
    let suffix = 2
    while (used.has(name)) name = `${names[index]} ${suffix++}`
    port.name = name
    used.add(name)
  })
}

export function encapsulateSelection(
  name: string,
  portNames: Record<string, string> = {},
): ModuleDefinition | null {
  const plan = buildEncapsulationPlan(name)
  if (!plan) return null
  const { module, selectedIds: selected, inputGroups, outputGroups, outsideWires } = plan
  applyEncapsulationPortNames(module, portNames)
  flushNudge()
  const minX = Math.min(...module.body.nodes.map(node => node.x))
  const minY = Math.min(...module.body.nodes.map(node => node.y))
  const instance: CircuitNode = {
    id: `n${++nodeSeq}`,
    type: 'module',
    moduleId: module.id,
    x: minX,
    y: minY,
    value: 0,
  }
  const inputIdBySource = new Map<string, string>()
  let inputIdIndex = 0
  for (const key of inputGroups.keys()) inputIdBySource.set(key, `in${inputIdIndex++}`)
  const outputIdBySource = new Map<string, string>()
  let outputIdIndex = 0
  for (const key of outputGroups.keys()) outputIdBySource.set(key, `out${outputIdIndex++}`)

  const rewired: Wire[] = outsideWires.map(wire => cloneWires([wire])[0])
  for (const [key, group] of inputGroups) {
    rewired.push({
      id: `w${++wireSeq}`,
      from: { ...group.source },
      to: { nodeId: instance.id, port: inputIdBySource.get(key)! },
    })
  }
  for (const [key, group] of outputGroups) {
    for (const destination of group.destinations) {
      rewired.push({
        id: `w${++wireSeq}`,
        from: { nodeId: instance.id, port: outputIdBySource.get(key)! },
        to: { ...destination },
      })
    }
  }

  circuit.modules.push(module)
  circuit.nodes = [...circuit.nodes.filter(node => !selected.has(node.id)), instance]
  circuit.wires = rewired
  const remapStructure = <T extends { nodes: string[] }>(item: T): T | null => {
    if (item.nodes.every(id => selected.has(id))) return null
    const nodes = [...new Set(item.nodes.map(id => selected.has(id) ? instance.id : id))]
    return nodes.length >= 2 ? { ...item, nodes } : null
  }
  circuit.groups = circuit.groups.flatMap(group => {
    const next = remapStructure(group)
    return next ? [next] : []
  })
  circuit.folds = circuit.folds.flatMap(fold => {
    const next = remapStructure(fold)
    return next ? [next] : []
  })
  circuit.selection = { nodes: [instance.id], wires: [] }
  recordHistory()
  return module
}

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
  if (isBoundaryNode(id)) return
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
  if (!nodeSpec(fromNode, circuit.modules).outs.some(port => port.id === from.port)) return 'width'
  if (!nodeSpec(toNode, circuit.modules).ins.some(port => port.id === to.port)) return 'width'
  if (isBoundaryInput(toNode.id, to.port)) return 'width'
  const nextWires = circuit.wires.filter(
    wire => !(wire.to.nodeId === to.nodeId && wire.to.port === to.port),
  )
  nextWires.push({ id: '', from: { ...from }, to: { ...to } })
  if (hasWidthCycle(circuit.nodes, nextWires)) return 'width'
  if (portsMatch(fromNode, from.port, toNode, to.port, circuit.modules)) return null
  if (isBoundaryNode(fromNode.id) || isBoundaryNode(toNode.id)) return 'width'
  if (toNode.type === 'merge') {
    const inputs = mergeInputs(toNode)
    const index = inputs.findIndex(input => input.id === to.port)
    if (index < 0) return 'width'
    const next = inputs.map((input, current) =>
      current === index ? { ...input, width: portWidth(fromNode, from.port, circuit.modules) } : input,
    )
    return computeMergeLayout(next) ? null : 'width'
  }
  if (isUnanchored(toNode, to.port, to)) {
    if (toNode.type === 'split') {
      const width = portWidth(fromNode, from.port, circuit.modules)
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
  const locked = boundaryNodeIds(activeModuleDefinition())
  if (syncWidths(circuit.nodes, circuit.wires, circuit.modules, locked)) pruneSelection()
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
  if (!portsMatch(fromNode, from.port, toNode, to.port, circuit.modules)) {
    if (toNode.type === 'merge') {
      // 合线器端口宽度由连线推导，syncWidths 会更新输入宽度与输出位宽
    } else if (isUnanchored(toNode, to.port)) {
      adoptWidth(toNode, portWidth(fromNode, from.port, circuit.modules))
    } else if (isUnanchored(fromNode, from.port)) {
      adoptWidth(fromNode, portWidth(toNode, to.port, circuit.modules))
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
  if (!node || node.type !== 'const' || isBoundaryNode(id)) return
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
  if (!node || node.type !== 'display' || isBoundaryNode(id) || (mode !== 'bits' && mode !== 'bus')) return false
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
  if (!node || node.type !== 'split' || isBoundaryNode(id)) return false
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
  if (!node || node.type !== 'merge' || isBoundaryNode(id)) return false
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
  if (!node || node.type !== 'merge' || isBoundaryNode(id)) return false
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
  if (!node || node.type !== 'merge' || isBoundaryNode(id)) return false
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
  const nodeIds = new Set(selection.nodes.filter(id => !isBoundaryNode(id)))
  const wireIds = new Set(selection.wires)
  if (!nodeIds.size && !wireIds.size) return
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
    const frame = nodeFrame(node, circuit.modules)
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

function pruneClipboardModules() {
  if (!clipboard) return
  const moduleIds = new Set(circuit.modules.map(module => module.id))
  clipboard.nodes = clipboard.nodes.filter(node =>
    node.type !== 'module' || Boolean(node.moduleId && moduleIds.has(node.moduleId)),
  )
  const nodeIds = new Set(clipboard.nodes.map(node => node.id))
  clipboard.wires = clipboard.wires.filter(wire => nodeIds.has(wire.from.nodeId) && nodeIds.has(wire.to.nodeId))
  clipboard.groups = clipboard.groups
    .map(group => ({ ...group, nodes: group.nodes.filter(id => nodeIds.has(id)) }))
    .filter(group => group.nodes.length >= 2)
  clipboard.folds = clipboard.folds
    .map(fold => ({ ...fold, nodes: fold.nodes.filter(id => nodeIds.has(id)) }))
    .filter(fold => fold.nodes.length >= 2)
  if (!clipboard.nodes.length) {
    clipboard = null
    clipboardState.hasData = false
    pasteCount = 0
  }
}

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
  if (!selection || !selection.nodes.some(id => !isBoundaryNode(id))) return
  copySelection()
  deleteSelection()
}

export function pasteClipboard() {
  const data = clipboard
  if (!data || !data.nodes.length) return
  if (data.nodes.some(node =>
    node.type === 'module' && (!node.moduleId || !circuit.modules.some(module => module.id === node.moduleId)),
  )) return
  if (circuit.scopePath.length && data.nodes.some(node => node.type === 'module')) return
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
  syncActiveBody()
  activateScope([])
  circuit.root.nodes = []
  circuit.root.wires = []
  circuit.root.groups = []
  circuit.root.folds = []
  circuit.nodes = []
  circuit.wires = []
  circuit.groups = []
  circuit.folds = []
  circuit.modules = []
  circuit.selection = null
  circuit.running = false
  pruneClipboardModules()
  recordHistory()
}

function syncSequences() {
  let maxNode = nodeSeq
  let maxWire = wireSeq
  let maxGroup = groupSeq
  let maxFold = foldSeq
  const scopes = [circuit.root, ...circuit.modules.map(module => module.body)]
  for (const scope of scopes) {
    for (const node of scope.nodes) {
      const match = /^n(\d+)$/.exec(node.id)
      if (match) maxNode = Math.max(maxNode, Number(match[1]))
    }
    for (const wire of scope.wires) {
      const match = /^w(\d+)$/.exec(wire.id)
      if (match) maxWire = Math.max(maxWire, Number(match[1]))
    }
    for (const group of scope.groups) {
      const match = /^g(\d+)$/.exec(group.id)
      if (match) maxGroup = Math.max(maxGroup, Number(match[1]))
    }
    for (const fold of scope.folds) {
      const match = /^f(\d+)$/.exec(fold.id)
      if (match) maxFold = Math.max(maxFold, Number(match[1]))
    }
  }
  nodeSeq = maxNode
  wireSeq = maxWire
  groupSeq = maxGroup
  foldSeq = maxFold
}

function normalizeModuleBodies() {
  for (const module of circuit.modules) {
    const locked = boundaryNodeIds(module)
    syncWidths(module.body.nodes, module.body.wires, [], locked)
    const existing = new Set(module.body.nodes.map(node => node.id))
    module.body.groups = module.body.groups
      .map(group => ({ ...group, nodes: group.nodes.filter(id => existing.has(id)) }))
      .filter(group => group.nodes.length >= 2)
    module.body.folds = module.body.folds
      .map(fold => ({ ...fold, nodes: fold.nodes.filter(id => existing.has(id)) }))
      .filter(fold => fold.nodes.length >= 2)
  }
}

export function exportCircuitData(): CircuitData {
  syncActiveBody()
  return {
    nodes: cloneNodes(circuit.root.nodes),
    wires: cloneWires(circuit.root.wires),
    groups: cloneGroups(circuit.root.groups),
    folds: cloneFolds(circuit.root.folds),
    modules: cloneModules(circuit.modules),
  }
}

export function importCircuit(data: CircuitData) {
  flushNudge()
  syncActiveBody()
  activateScope([])
  circuit.root = {
    nodes: cloneNodes(data.nodes),
    wires: cloneWires(data.wires),
    groups: cloneGroups(data.groups ?? []),
    folds: cloneFolds(data.folds ?? []),
  }
  circuit.modules = cloneModules(data.modules ?? [])
  activateScope([])
  clipboard = null
  clipboardState.hasData = false
  pasteCount = 0
  pruneGroups()
  pruneFolds()
  normalizeWidths()
  normalizeModuleBodies()
  circuit.selection = null
  circuit.running = false
  circuit.time = 0
  syncSequences()
  recordHistory()
}

export function toggleRunning() {
  returnToRoot()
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
  circuit.root = {
    nodes: cloneNodes(stored.nodes),
    wires: cloneWires(stored.wires),
    groups: cloneGroups(stored.groups ?? []),
    folds: cloneFolds(stored.folds ?? []),
  }
  circuit.modules = cloneModules(stored.modules ?? [])
  activateScope([])
  pruneGroups()
  pruneFolds()
  syncSequences()
  normalizeWidths()
  normalizeModuleBodies()
} else {
  activateScope([])
}
past = []
future = []
committed = takeSnapshot()
committedKey = snapshotKey(committed)
syncHistoryFlags()
