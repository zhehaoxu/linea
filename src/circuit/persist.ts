import type { CircuitFold, CircuitGroup, CircuitNode, MergeInput, ModuleDefinition, ModulePort, NodeSlice, NodeType, Wire } from '../types'
import {
  DEFAULT_WIDTH,
  MAX_WIDTH,
  NODE_SPECS,
  clampWidth,
  computeMergeLayout,
  defaultMergeInputs,
  isParametric,
  maskOf,
  nodeSpec,
  normalizeRadix,
  portsMatch,
} from './specs'
import { MAX_PORTS, ascendingSlices, defaultSlices, findSliceError, isValidPortId, normalizeSliceText, parseSliceText } from './slices'

export interface CircuitData {
  nodes: CircuitNode[]
  wires: Wire[]
  groups?: CircuitGroup[]
  folds?: CircuitFold[]
  modules?: ModuleDefinition[]
}

export const STORAGE_KEY = 'linea.circuit.v1'
export const STORAGE_BACKUP_KEY = 'linea.circuit.backup.v1'
export const SCHEMA_VERSION = 2

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseNodeSlices(
  raw: unknown,
  type: NodeType,
  width: number,
  limit = width,
  legacyOrder = false,
): NodeSlice[] {
  if (raw === undefined) {
    if (!legacyOrder) return defaultSlices(type, width)
    const slices = ascendingSlices(type, width)
    return type === 'split' ? slices.reverse() : slices
  }
  if (!Array.isArray(raw) || !raw.length) throw new Error('invalid slices')
  const slices: NodeSlice[] = raw.map(entry => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new Error('invalid slices')
    }
    const text = normalizeSliceText(entry.text, limit)
    if (text === null) throw new Error('invalid slices')
    return { id: entry.id, text }
  })
  // v1 的端口是低位在上，加载时整列翻转为高位在上
  if (legacyOrder && type === 'split') slices.reverse()
  if (findSliceError(slices, type, limit)) throw new Error('invalid slices')
  return slices
}

function parseMergeInputs(raw: unknown, legacySlices: unknown): MergeInput[] {
  if (Array.isArray(raw) && raw.length) {
    const inputs: MergeInput[] = []
    const ids = new Set<string>()
    for (const entry of raw) {
      if (
        !isRecord(entry) ||
        typeof entry.id !== 'string' ||
        !entry.id.trim() ||
        !isValidPortId(entry.id, 'merge') ||
        ids.has(entry.id)
      ) {
        throw new Error('invalid inputs')
      }
      const width = entry.width
      if (
        typeof width !== 'number' ||
        !Number.isInteger(width) ||
        width < 1 ||
        width > MAX_WIDTH
      ) {
        throw new Error('invalid inputs')
      }
      let start: number | undefined
      if (entry.start !== undefined) {
        if (
          typeof entry.start !== 'number' ||
          !Number.isInteger(entry.start) ||
          entry.start < 0 ||
          entry.start >= MAX_WIDTH
        ) {
          throw new Error('invalid inputs')
        }
        start = entry.start
      }
      ids.add(entry.id)
      if (inputs.length >= MAX_PORTS) throw new Error('invalid inputs')
      inputs.push({ id: entry.id, width, ...(start === undefined ? {} : { start }) })
    }
    if (!computeMergeLayout(inputs)) throw new Error('invalid inputs')
    return inputs
  }
  if (Array.isArray(legacySlices) && legacySlices.length) {
    const slices = parseNodeSlices(legacySlices, 'merge', MAX_WIDTH, MAX_WIDTH)
    const inputs: MergeInput[] = slices.map(slice => {
      const parsed = parseSliceText(slice.text, MAX_WIDTH)
      if (!parsed.ok) throw new Error('invalid inputs')
      const bits = parsed.bits
      const contiguous = bits.every((bit, index) => bit === bits[0] + index)
      // start 只能表达连续区间；非连续切片无法安全保留原位映射，拒绝迁移。
      if (!contiguous) throw new Error('invalid inputs')
      return { id: slice.id, width: bits.length, start: bits[0] }
    })
    if (!computeMergeLayout(inputs)) throw new Error('invalid inputs')
    return inputs
  }
  return defaultMergeInputs()
}

function readEnd(value: unknown): { nodeId: string; port: string } {
  if (
    !isRecord(value) ||
    typeof value.nodeId !== 'string' ||
    typeof value.port !== 'string' ||
    value.nodeId.includes(':') ||
    value.port.includes(':')
  ) {
    throw new Error('invalid wire end')
  }
  return { nodeId: value.nodeId, port: value.port }
}

export function serializeCircuit(
  nodes: CircuitNode[],
  wires: Wire[],
  groups: CircuitGroup[],
  folds: CircuitFold[],
  modules: ModuleDefinition[] = [],
): string {
  return JSON.stringify(
    {
      type: 'linea-circuit',
      version: SCHEMA_VERSION,
      nodes,
      wires,
      groups,
      folds,
      ...(modules.length ? { modules } : {}),
    },
    null,
    2,
  )
}

function parseNodes(rawNodes: unknown, legacyOrder: boolean, allowModules = true): CircuitNode[] {
  const nodes: CircuitNode[] = []
  const nodeIds = new Set<string>()
  for (const item of rawNodes as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || item.id.includes(':')) {
      throw new Error('invalid node')
    }
    if (nodeIds.has(item.id)) throw new Error('duplicate node id')
    const type = item.type
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(NODE_SPECS, type)) {
      throw new Error('invalid node type')
    }
    if (type === 'module' && !allowModules) throw new Error('nested module')
    if (
      typeof item.x !== 'number' ||
      !Number.isFinite(item.x) ||
      typeof item.y !== 'number' ||
      !Number.isFinite(item.y)
    ) {
      throw new Error('invalid node position')
    }
    const nodeType = type as NodeType
    const node: CircuitNode = {
      id: item.id,
      type: nodeType,
      x: Math.round(item.x),
      y: Math.round(item.y),
      value: item.value === 1 ? 1 : 0,
    }
    if (nodeType === 'clock') {
      node.freq =
        typeof item.freq === 'number' && Number.isFinite(item.freq) && item.freq > 0 && item.freq <= 64
          ? item.freq
          : 1
    }
    if (nodeType === 'text') {
      node.text = typeof item.text === 'string' ? item.text : ''
    }
    if (nodeType === 'module') {
      if (typeof item.moduleId !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(item.moduleId)) {
        throw new Error('invalid module reference')
      }
      node.moduleId = item.moduleId
    } else if (item.moduleId !== undefined) {
      throw new Error('invalid module reference')
    }
    if (nodeType === 'display') {
      const rawMode = isRecord(item.params) ? item.params.inputMode : undefined
      if (rawMode === 'bits' || rawMode === 'bus') node.params = { inputMode: rawMode }
    }
    if (isParametric(nodeType)) {
      const width = clampWidth(item.params && isRecord(item.params) ? item.params.width : DEFAULT_WIDTH)
      node.params = { width }
      if (nodeType === 'const') {
        let value = 0n
        const rawValue = isRecord(item.params) ? item.params.value : undefined
        try {
          if (typeof rawValue === 'string') value = BigInt(rawValue.trim() || '0')
        } catch {
          value = 0n
        }
        node.params.value = (value < 0n ? 0n : value & maskOf(width)).toString()
        const radix = normalizeRadix(isRecord(item.params) ? item.params.radix : undefined)
        if (radix !== 'dec') node.params.radix = radix
      }
      if (nodeType === 'split') {
        node.params.slices = parseNodeSlices(
          isRecord(item.params) ? item.params.slices : undefined,
          nodeType,
          width,
          width,
          legacyOrder,
        )
      }
      if (nodeType === 'merge') {
        const inputs = parseMergeInputs(
          isRecord(item.params) ? item.params.inputs : undefined,
          isRecord(item.params) ? item.params.slices : undefined,
        )
        const layout = computeMergeLayout(inputs)
        if (!layout) throw new Error('invalid inputs')
        node.params = { width: layout.width, inputs }
      }
    }
    nodes.push(node)
    nodeIds.add(node.id)
  }
  return nodes
}

function parseWires(rawWires: unknown, nodes: CircuitNode[], modules: ModuleDefinition[] = []): Wire[] {
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const wires: Wire[] = []
  const wireIds = new Set<string>()
  const occupiedInputs = new Set<string>()
  for (const item of rawWires as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id) {
      throw new Error('invalid wire')
    }
    if (wireIds.has(item.id)) throw new Error('duplicate wire id')
    const from = readEnd(item.from)
    const to = readEnd(item.to)
    const fromNode = nodeById.get(from.nodeId)
    const toNode = nodeById.get(to.nodeId)
    if (!fromNode || !toNode || fromNode.id === toNode.id) throw new Error('invalid wire node')
    if (!nodeSpec(fromNode, modules).outs.some(port => port.id === from.port)) {
      throw new Error('invalid output port')
    }
    if (!nodeSpec(toNode, modules).ins.some(port => port.id === to.port)) {
      throw new Error('invalid input port')
    }
    if (!portsMatch(fromNode, from.port, toNode, to.port, modules)) {
      throw new Error('wire width mismatch')
    }
    const inputKey = `${to.nodeId}:${to.port}`
    if (occupiedInputs.has(inputKey)) throw new Error('duplicate input connection')
    occupiedInputs.add(inputKey)
    wires.push({ id: item.id, from, to })
    wireIds.add(item.id)
  }
  return wires
}

function readLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

interface FoldSeed {
  nodes: string[]
  collapsed?: boolean
  label?: string
}

function parseGroups(
  rawGroups: unknown,
  nodes: CircuitNode[],
): { groups: CircuitGroup[]; legacyFolds: FoldSeed[] } {
  if (rawGroups === undefined) return { groups: [], legacyFolds: [] }
  if (!Array.isArray(rawGroups)) throw new Error('invalid groups')
  const nodeIds = new Set(nodes.map(node => node.id))
  const usedNodes = new Set<string>()
  const groupIds = new Set<string>()
  const groups: CircuitGroup[] = []
  const legacyFolds: FoldSeed[] = []
  for (const item of rawGroups) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || !Array.isArray(item.nodes)) {
      throw new Error('invalid group')
    }
    if (groupIds.has(item.id)) throw new Error('duplicate group id')
    const uniqueIds = [...new Set(item.nodes)]
    if (uniqueIds.length < 2 || uniqueIds.some(id => typeof id !== 'string')) {
      throw new Error('invalid group nodes')
    }
    const ids = uniqueIds as string[]
    if (ids.some(id => !nodeIds.has(id) || usedNodes.has(id))) {
      throw new Error('invalid group nodes')
    }
    groupIds.add(item.id)
    for (const id of ids) usedNodes.add(id)
    // 旧版本把折叠存在 group 上：auto 组整体迁移为折叠，折叠的显式组保留分组并另建折叠
    const auto = item.auto === true
    const folded = item.collapsed === true
    if (!auto) groups.push({ id: item.id, nodes: ids })
    if (auto || folded) {
      const label = readLabel(item.label)
      legacyFolds.push({
        nodes: ids,
        ...(folded || auto ? { collapsed: true } : {}),
        ...(label ? { label } : {}),
      })
    }
  }
  return { groups, legacyFolds }
}

function parseFolds(
  rawFolds: unknown,
  nodes: CircuitNode[],
  legacyFolds: FoldSeed[],
): CircuitFold[] {
  if (rawFolds !== undefined && !Array.isArray(rawFolds)) throw new Error('invalid folds')
  const nodeIds = new Set(nodes.map(node => node.id))
  const usedNodes = new Set<string>()
  const foldIds = new Set<string>()
  const folds: CircuitFold[] = []
  const add = (fold: CircuitFold) => {
    const ids = fold.nodes
    if (ids.length < 2 || ids.some(id => !nodeIds.has(id) || usedNodes.has(id))) {
      throw new Error('invalid fold nodes')
    }
    if (foldIds.has(fold.id)) throw new Error('duplicate fold id')
    foldIds.add(fold.id)
    for (const id of ids) usedNodes.add(id)
    folds.push(fold)
  }
  let legacyIndex = 0
  for (const seed of legacyFolds) {
    add({
      id: `legacy-${++legacyIndex}`,
      nodes: [...seed.nodes],
      ...(seed.collapsed ? { collapsed: true } : {}),
      ...(seed.label ? { label: seed.label } : {}),
    })
  }
  for (const item of (rawFolds ?? []) as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || !Array.isArray(item.nodes)) {
      throw new Error('invalid fold')
    }
    const uniqueIds = [...new Set(item.nodes)]
    if (uniqueIds.length < 2 || uniqueIds.some(id => typeof id !== 'string')) {
      throw new Error('invalid fold nodes')
    }
    const label = readLabel(item.label)
    add({
      id: item.id,
      nodes: uniqueIds as string[],
      ...(item.collapsed === true ? { collapsed: true } : {}),
      ...(label ? { label } : {}),
    })
  }
  return folds
}

function parseModulePorts(rawPorts: unknown, nodes: CircuitNode[]): ModulePort[] {
  if (!Array.isArray(rawPorts) || rawPorts.length > MAX_PORTS) throw new Error('invalid module ports')
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const ids = new Set<string>()
  const occupiedTargets = new Set<string>()
  const ports: ModulePort[] = []
  for (const item of rawPorts) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.includes(':') ||
      ids.has(item.id) ||
      (item.dir !== 'in' && item.dir !== 'out') ||
      typeof item.width !== 'number' ||
      !Number.isInteger(item.width) ||
      item.width < 1 ||
      item.width > MAX_WIDTH
    ) {
      throw new Error('invalid module port')
    }
    const id = item.id
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id.toUpperCase()
    ids.add(id)
    if (item.dir === 'in') {
      if (!Array.isArray(item.targets) || !item.targets.length) throw new Error('invalid module port targets')
      const targets = item.targets.map(readEnd)
      const unique = new Set<string>()
      for (const target of targets) {
        const node = nodeById.get(target.nodeId)
        const key = `${target.nodeId}:${target.port}`
        if (!node || unique.has(key) || occupiedTargets.has(key)) throw new Error('invalid module port targets')
        const port = nodeSpec(node).ins.find(entry => entry.id === target.port)
        if (!port || (port.width ?? 1) !== item.width) throw new Error('module port width mismatch')
        unique.add(key)
        occupiedTargets.add(key)
      }
      ports.push({ id, name, dir: 'in', width: item.width, targets })
    } else {
      const source = readEnd(item.source)
      const node = nodeById.get(source.nodeId)
      const port = node ? nodeSpec(node).outs.find(entry => entry.id === source.port) : undefined
      if (!node || !port || (port.width ?? 1) !== item.width) throw new Error('module port width mismatch')
      ports.push({ id, name, dir: 'out', width: item.width, source })
    }
  }
  return ports
}

function parseModules(rawModules: unknown, legacyOrder: boolean): ModuleDefinition[] {
  if (rawModules === undefined) return []
  if (!Array.isArray(rawModules)) throw new Error('invalid modules')
  const modules: ModuleDefinition[] = []
  const ids = new Set<string>()
  for (const item of rawModules) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]*$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      !isRecord(item.body) ||
      !Array.isArray(item.body.nodes) ||
      !Array.isArray(item.body.wires)
    ) {
      throw new Error('invalid module')
    }
    const nodes = parseNodes(item.body.nodes, legacyOrder, false)
    const wires = parseWires(item.body.wires, nodes)
    const { groups, legacyFolds } = parseGroups(item.body.groups, nodes)
    const folds = parseFolds(item.body.folds, nodes, legacyFolds)
    const ports = parseModulePorts(item.ports, nodes)
    const boundaryInputs = new Set(
      ports.flatMap(port =>
        port.dir === 'in' ? port.targets.map(target => `${target.nodeId}:${target.port}`) : [],
      ),
    )
    if (wires.some(wire => boundaryInputs.has(`${wire.to.nodeId}:${wire.to.port}`))) {
      throw new Error('invalid module port targets')
    }
    ids.add(item.id)
    modules.push({ id: item.id, name: item.name.trim(), ports, body: { nodes, wires, groups, folds } })
  }
  return modules
}

function validateModuleReferences(nodes: CircuitNode[], modules: ModuleDefinition[]): void {
  const ids = new Set(modules.map(module => module.id))
  for (const node of nodes) {
    if (node.type === 'module' && (!node.moduleId || !ids.has(node.moduleId))) {
      throw new Error('missing module')
    }
  }
}

export function parseCircuit(text: string): CircuitData {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('invalid json')
  }
  if (!isRecord(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.wires)) {
    throw new Error('invalid circuit')
  }
  if (raw.type !== undefined && raw.type !== 'linea-circuit') {
    throw new Error('unknown file type')
  }
  const legacyOrder =
    typeof raw.version !== 'number' || !Number.isFinite(raw.version) || raw.version < SCHEMA_VERSION

  const modules = parseModules(raw.modules, legacyOrder)
  const nodes = parseNodes(raw.nodes, legacyOrder)
  validateModuleReferences(nodes, modules)
  const wires = parseWires(raw.wires, nodes, modules)
  const { groups, legacyFolds } = parseGroups(raw.groups, nodes)
  const folds = parseFolds(raw.folds, nodes, legacyFolds)
  return { nodes, wires, groups, folds, ...(modules.length ? { modules } : {}) }
}

export function loadStoredCircuit(): CircuitData | null {
  let text: string | null
  try {
    text = localStorage.getItem(STORAGE_KEY)
  } catch (error) {
    console.warn('Linea could not access local storage.', error)
    return null
  }
  if (!text) return null
  try {
    return parseCircuit(text)
  } catch (error) {
    try {
      localStorage.setItem(STORAGE_BACKUP_KEY, text)
    } catch {
      // 备份失败时保留原始存储内容，避免二次写入造成数据损失。
    }
    console.warn('Linea could not parse the saved circuit; the original text was backed up.', error)
    return null
  }
}

export function saveStoredCircuit(
  nodes: CircuitNode[],
  wires: Wire[],
  groups: CircuitGroup[],
  folds: CircuitFold[],
  modules: ModuleDefinition[] = [],
): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, serializeCircuit(nodes, wires, groups, folds, modules))
    return true
  } catch (error) {
    console.warn('Linea could not save the circuit to local storage.', error)
    return false
  }
}
