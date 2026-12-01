import type {
  CircuitNode,
  ModuleDefinition,
  ModuleInputPort,
  ModuleOutputPort,
  Signal,
  Wire,
  WireEnd,
} from '../types'
import type { Simulation } from './simulate'

export interface FlattenedModuleInstance {
  inputs: Map<string, WireEnd>
  inputTargets: Map<string, WireEnd[]>
  outputs: Map<string, WireEnd>
}

export interface FlattenedCircuit {
  nodes: CircuitNode[]
  wires: Wire[]
  rootNodes: Map<string, string>
  modules: Map<string, FlattenedModuleInstance>
  rootWireSources: Map<string, WireEnd>
}

function endKey(end: WireEnd): string {
  return `${end.nodeId}:${end.port}`
}

function cloneNodeWithId(node: CircuitNode, id: string): CircuitNode {
  return {
    ...node,
    id,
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

/**
 * 把一层模块实例展开成现有仿真器可直接消费的原始器件图。
 * 所有展开 ID 都重新分配，避免不同实例与根画布之间的 ID 冲突。
 */
export function flattenCircuit(
  nodes: CircuitNode[],
  wires: Wire[],
  modules: ModuleDefinition[],
): FlattenedCircuit {
  const definitions = new Map(modules.map(definition => [definition.id, definition]))
  const rootNodeById = new Map(nodes.map(node => [node.id, node]))
  const flatNodes: CircuitNode[] = []
  const flatWires: Wire[] = []
  const rootNodes = new Map<string, string>()
  const moduleInstances = new Map<string, FlattenedModuleInstance>()
  const rootWireSources = new Map<string, WireEnd>()
  let wireSeq = 0

  const freshWireId = () => `flat-w${++wireSeq}`
  // 根器件保留原 ID，避免增删首个模块时切换 runtime 命名空间；模块体 ID 使用持久化节点 ID 不允许的冒号隔离。
  const rootFlatId = (id: string) => id
  const bodyFlatId = (instanceId: string, id: string) =>
    `m:${instanceId.length}_${instanceId}:${id.length}_${id}`
  const inputPorts = (definition: ModuleDefinition) =>
    definition.ports.filter((port): port is ModuleInputPort => port.dir === 'in')
  const outputPorts = (definition: ModuleDefinition) =>
    definition.ports.filter((port): port is ModuleOutputPort => port.dir === 'out')

  for (const node of nodes) {
    if (node.type !== 'module') {
      const id = rootFlatId(node.id)
      rootNodes.set(node.id, id)
      flatNodes.push(cloneNodeWithId(node, id))
      continue
    }

    const definition = node.moduleId ? definitions.get(node.moduleId) : undefined
    if (!definition) continue
    const bodyIds = new Map<string, string>()
    for (const bodyNode of definition.body.nodes) {
      const id = bodyFlatId(node.id, bodyNode.id)
      bodyIds.set(bodyNode.id, id)
      flatNodes.push(cloneNodeWithId(bodyNode, id))
    }
    for (const wire of definition.body.wires) {
      const from = bodyIds.get(wire.from.nodeId)
      const to = bodyIds.get(wire.to.nodeId)
      if (!from || !to) continue
      flatWires.push({
        id: freshWireId(),
        from: { nodeId: from, port: wire.from.port },
        to: { nodeId: to, port: wire.to.port },
      })
    }

    const inputs = new Map<string, WireEnd>()
    const inputTargets = new Map<string, WireEnd[]>()
    const outputs = new Map<string, WireEnd>()
    for (const port of inputPorts(definition)) {
      const targets = port.targets
        .map(target => {
          const nodeId = bodyIds.get(target.nodeId)
          return nodeId ? { nodeId, port: target.port } : null
        })
        .filter((target): target is WireEnd => target !== null)
      if (targets.length) inputs.set(port.id, targets[0])
      inputTargets.set(port.id, targets)
    }
    for (const port of outputPorts(definition)) {
      const nodeId = bodyIds.get(port.source.nodeId)
      if (nodeId) outputs.set(port.id, { nodeId, port: port.source.port })
    }
    moduleInstances.set(node.id, { inputs, inputTargets, outputs })
  }

  const definitionFor = (node: CircuitNode) =>
    node.moduleId ? definitions.get(node.moduleId) : undefined

  const inputTargets = (node: CircuitNode, portId: string): WireEnd[] => {
    const definition = definitionFor(node)
    const port = definition?.ports.find(item => item.id === portId && item.dir === 'in')
    if (!port || port.dir !== 'in') return []
    const instance = moduleInstances.get(node.id)
    return instance?.inputTargets.get(portId) ?? []
  }

  const outputSource = (node: CircuitNode, portId: string): WireEnd | null => {
    if (node.type !== 'module') {
      const id = rootNodes.get(node.id)
      return id ? { nodeId: id, port: portId } : null
    }
    return moduleInstances.get(node.id)?.outputs.get(portId) ?? null
  }

  const inputDestinations = (node: CircuitNode, portId: string): WireEnd[] => {
    if (node.type !== 'module') {
      const id = rootNodes.get(node.id)
      return id ? [{ nodeId: id, port: portId }] : []
    }
    return inputTargets(node, portId)
  }

  for (const wire of wires) {
    const fromNode = rootNodeById.get(wire.from.nodeId)
    const toNode = rootNodeById.get(wire.to.nodeId)
    if (!fromNode || !toNode) continue
    const source = outputSource(fromNode, wire.from.port)
    if (!source) continue
    rootWireSources.set(wire.id, source)
    for (const target of inputDestinations(toNode, wire.to.port)) {
      flatWires.push({
        id: freshWireId(),
        from: { ...source },
        to: { ...target },
      })
    }
  }

  return { nodes: flatNodes, wires: flatWires, rootNodes, modules: moduleInstances, rootWireSources }
}

function valueAt(result: Simulation, end: WireEnd | undefined): Signal {
  return end ? (result.outs.get(`${end.nodeId}:${end.port}`) ?? 0n) : 0n
}

function inputValueAt(result: Simulation, end: WireEnd | undefined): Signal {
  return end ? (result.ins.get(`${end.nodeId}:${end.port}`) ?? 0n) : 0n
}

function signalsByNode(signals: Map<string, Signal>): Map<string, [string, Signal][]> {
  const indexed = new Map<string, [string, Signal][]>()
  for (const [key, value] of signals) {
    const separator = key.lastIndexOf(':')
    if (separator < 0) continue
    const nodeId = key.slice(0, separator)
    const list = indexed.get(nodeId)
    if (list) list.push([key.slice(separator + 1), value])
    else indexed.set(nodeId, [[key.slice(separator + 1), value]])
  }
  return indexed
}

function copySignals(
  source: [string, Signal][],
  originalNodeId: string,
  target: Map<string, Signal>,
): void {
  for (const [port, value] of source) target.set(`${originalNodeId}:${port}`, value)
}

export function projectSimulation(
  result: Simulation,
  flattened: FlattenedCircuit,
  nodes: CircuitNode[],
  wires: Wire[],
): Simulation {
  const ins = new Map<string, Signal>()
  const outs = new Map<string, Signal>()
  const insByNode = signalsByNode(result.ins)
  const outsByNode = signalsByNode(result.outs)
  for (const node of nodes) {
    if (node.type !== 'module') {
      const flatId = flattened.rootNodes.get(node.id)
      if (!flatId) continue
      copySignals(insByNode.get(flatId) ?? [], node.id, ins)
      copySignals(outsByNode.get(flatId) ?? [], node.id, outs)
      continue
    }
    const instance = flattened.modules.get(node.id)
    if (!instance) continue
    for (const [port, source] of instance.inputs) ins.set(`${node.id}:${port}`, inputValueAt(result, source))
    for (const [port, source] of instance.outputs) outs.set(`${node.id}:${port}`, valueAt(result, source))
  }
  const wireValues = new Map<string, Signal>()
  for (const wire of wires) wireValues.set(wire.id, valueAt(result, flattened.rootWireSources.get(wire.id)))
  return { ins, outs, wires: wireValues }
}

export function hasModuleInstances(nodes: CircuitNode[]): boolean {
  return nodes.some(node => node.type === 'module')
}

export function modulePortKey(port: { id: string; dir: 'in' | 'out' }): string {
  return `${port.dir}:${port.id}`
}

export { endKey }
