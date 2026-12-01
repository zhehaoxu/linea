import type { Bit, CircuitNode, ModuleDefinition, NodeType, Signal, Wire } from '../types'
import { computeMergeLayout, maskOf, mergeInputs, nodeSlices, nodeSpec, nodeWidth, type NodeSpec } from './specs'
import { flattenCircuit, hasModuleInstances, projectSimulation, type FlattenedCircuit } from './modules'
import { parseSliceText } from './slices'

export interface Simulation {
  ins: Map<string, Signal>
  outs: Map<string, Signal>
  wires: Map<string, Signal>
}

export interface Runtime {
  ffQ: Record<string, Bit>
  jkQ: Record<string, Bit>
  tQ: Record<string, Bit>
  srQ: Record<string, Bit>
  prevClk: Record<string, Bit>
  lastOuts: Record<string, Signal>
  topology?: RuntimeTopology
}

export function createRuntime(): Runtime {
  return {
    ffQ: Object.create(null) as Record<string, Bit>,
    jkQ: Object.create(null) as Record<string, Bit>,
    tQ: Object.create(null) as Record<string, Bit>,
    srQ: Object.create(null) as Record<string, Bit>,
    prevClk: Object.create(null) as Record<string, Bit>,
    lastOuts: Object.create(null) as Record<string, Signal>,
  }
}

const SEQUENTIAL_TYPES: ReadonlySet<NodeType> = new Set(['dff', 'jkff', 'tff', 'srlatch'])

function gateValue(type: NodeType, a: Signal, b: Signal): Signal {
  const left = a === 0n ? 0 : 1
  const right = b === 0n ? 0 : 1
  switch (type) {
    case 'and':
      return BigInt(left & right)
    case 'or':
      return BigInt(left | right)
    case 'not':
      return BigInt(left ^ 1)
    case 'xor':
      return BigInt(left ^ right)
    case 'nand':
      return BigInt(left & right ? 0 : 1)
    case 'nor':
      return BigInt(left | right ? 0 : 1)
    case 'xnor':
      return BigInt(left ^ right ? 0 : 1)
    default:
      return 0n
  }
}

interface SimulationGraph {
  nodeById: Map<string, CircuitNode>
  incoming: Map<string, Wire>
  outgoing: Map<string, Wire[]>
  specs: Map<string, NodeSpec>
}

interface RuntimeTopology {
  key: string
  nodes: CircuitNode[]
  wires: Wire[]
  graph: SimulationGraph
  flattened?: FlattenedCircuit
}

function nodeTopologyKey(node: CircuitNode): string {
  return JSON.stringify([node.id, node.type, node.value, node.freq ?? 1, node.moduleId ?? null, node.params ?? null])
}

function wireTopologyKey(wire: Wire): string {
  return JSON.stringify([wire.id, wire.from, wire.to])
}

function topologyKey(nodes: CircuitNode[], wires: Wire[], modules: ModuleDefinition[]): string {
  const rootNodes = nodes.map(nodeTopologyKey)
  const rootWires = wires.map(wireTopologyKey)
  const moduleBodies = hasModuleInstances(nodes)
    ? modules.map(module => JSON.stringify([
        module.id,
        module.ports.map(port => port.dir === 'in'
          ? [port.id, port.dir, port.width, port.targets]
          : [port.id, port.dir, port.width, port.source]),
        module.body.nodes.map(nodeTopologyKey),
        module.body.wires.map(wireTopologyKey),
      ]))
    : []
  return JSON.stringify([rootNodes, rootWires, moduleBodies])
}

function runtimeTopology(
  nodes: CircuitNode[],
  wires: Wire[],
  modules: ModuleDefinition[],
  runtime: Runtime,
): RuntimeTopology {
  const key = topologyKey(nodes, wires, modules)
  if (runtime.topology?.key === key) return runtime.topology
  const flattened = hasModuleInstances(nodes) ? flattenCircuit(nodes, wires, modules) : undefined
  const flatNodes = flattened?.nodes ?? nodes
  const flatWires = flattened?.wires ?? wires
  runtime.topology = {
    key,
    nodes: flatNodes,
    wires: flatWires,
    graph: buildGraph(flatNodes, flatWires),
    flattened,
  }
  return runtime.topology
}

function buildGraph(nodes: CircuitNode[], wires: Wire[]): SimulationGraph {
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const incoming = new Map<string, Wire>()
  const outgoing = new Map<string, Wire[]>()
  for (const wire of wires) {
    incoming.set(`${wire.to.nodeId}:${wire.to.port}`, wire)
    const list = outgoing.get(wire.from.nodeId)
    if (list) list.push(wire)
    else outgoing.set(wire.from.nodeId, [wire])
  }
  const specs = new Map(nodes.map(node => [node.id, nodeSpec(node)]))
  return { nodeById, incoming, outgoing, specs }
}

function applySequentialOutputs(node: CircuitNode, outs: Map<string, Signal>, runtime: Runtime): void {
  const state =
    node.type === 'jkff'
      ? runtime.jkQ
      : node.type === 'tff'
        ? runtime.tQ
        : node.type === 'srlatch'
          ? runtime.srQ
          : runtime.ffQ
  const q: Bit = state[node.id] ?? 0
  outs.set(`${node.id}:q`, BigInt(q))
  outs.set(`${node.id}:qbar`, q ? 0n : 1n)
}

function applyNode(
  node: CircuitNode,
  spec: NodeSpec,
  ins: Map<string, Signal>,
  outs: Map<string, Signal>,
  runtime: Runtime,
): void {
  const inputs = spec.ins.map(port => ins.get(`${node.id}:${port.id}`) ?? 0n)
  if (node.type === 'lamp' || node.type === 'display') {
    return
  } else if (node.type === 'adder') {
    const width = nodeWidth(node)
    const total = (inputs[0] ?? 0n) + (inputs[1] ?? 0n) + (inputs[2] ?? 0n)
    outs.set(`${node.id}:sum`, total & maskOf(width))
    outs.set(`${node.id}:cout`, (total >> BigInt(width)) & 1n)
  } else if (node.type === 'split') {
    const value = inputs[0] ?? 0n
    const width = nodeWidth(node)
    for (const slice of nodeSlices(node)) {
      const parsed = parseSliceText(slice.text, width)
      if (!parsed.ok) continue
      let out = 0n
      parsed.bits.forEach((bit, wireBit) => {
        if ((value >> BigInt(bit)) & 1n) out |= 1n << BigInt(wireBit)
      })
      outs.set(`${node.id}:${slice.id}`, out)
    }
  } else if (node.type === 'merge') {
    let value = 0n
    const list = mergeInputs(node)
    computeMergeLayout(list, true)?.starts.forEach((start, index) => {
      const part = (ins.get(`${node.id}:${list[index].id}`) ?? 0n) & maskOf(list[index].width)
      value |= part << BigInt(start)
    })
    outs.set(`${node.id}:out`, value & maskOf(nodeWidth(node)))
  } else if (node.type === 'mux') {
    outs.set(`${node.id}:out`, (inputs[2] ?? 0n) !== 0n ? (inputs[1] ?? 0n) : (inputs[0] ?? 0n))
  } else if (node.type === 'dec2to4' || node.type === 'dec3to8') {
    const inputCount = node.type === 'dec3to8' ? 3 : 2
    const outputCount = node.type === 'dec3to8' ? 8 : 4
    let selected = 0
    for (let bit = 0; bit < inputCount; bit += 1) {
      if ((ins.get(`${node.id}:a${bit}`) ?? 0n) !== 0n) selected |= 1 << bit
    }
    for (let index = 0; index < outputCount; index += 1) {
      outs.set(`${node.id}:y${index}`, index === selected ? 1n : 0n)
    }
  } else if (SEQUENTIAL_TYPES.has(node.type)) {
    applySequentialOutputs(node, outs, runtime)
  } else {
    outs.set(`${node.id}:out`, gateValue(node.type, inputs[0] ?? 0n, inputs[1] ?? 0n))
  }
}

function simulateWithGraph(
  nodes: CircuitNode[],
  wires: Wire[],
  runtime: Runtime,
  time: number,
  graph: SimulationGraph = buildGraph(nodes, wires),
): { result: Simulation; graph: SimulationGraph } {
  const { nodeById, incoming, specs } = graph

  const ins = new Map<string, Signal>()
  const outs = new Map<string, Signal>()
  // Seed from the previous tick so cross-coupled gates (SR latch) keep their state.
  for (const [key, value] of Object.entries(runtime.lastOuts)) outs.set(key, value)
  const visiting = new Set<string>()
  const done = new Set<string>()
  let sawCycle = false

  interface Frame {
    node: CircuitNode
    nextInput: number
  }

  function portValue(nodeId: string, port: string): Signal {
    evaluate(nodeId)
    return outs.get(`${nodeId}:${port}`) ?? 0n
  }

  function evaluate(nodeId: string) {
    if (done.has(nodeId)) return
    const root = nodeById.get(nodeId)
    if (!root) return

    const stack: Frame[] = []
    const push = (node: CircuitNode) => {
      if (done.has(node.id) || visiting.has(node.id)) return
      if (node.type === 'switch') {
        outs.set(`${node.id}:out`, BigInt(node.value))
        done.add(node.id)
        return
      }
      if (node.type === 'clock') {
        const half = 500 / (node.freq ?? 1)
        outs.set(`${node.id}:out`, Math.floor(time / half) % 2 === 0 ? 0n : 1n)
        done.add(node.id)
        return
      }
      if (node.type === 'const') {
        let value = 0n
        try {
          value = BigInt(node.params?.value ?? '0')
        } catch {
          value = 0n
        }
        outs.set(`${node.id}:out`, value & maskOf(nodeWidth(node)))
        done.add(node.id)
        return
      }
      if (node.type === 'text') {
        done.add(node.id)
        return
      }
      visiting.add(node.id)
      if (SEQUENTIAL_TYPES.has(node.type)) applySequentialOutputs(node, outs, runtime)
      stack.push({ node, nextInput: 0 })
    }

    push(root)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const { node } = frame
      const spec = specs.get(node.id)!

      if (frame.nextInput < spec.ins.length) {
        const port = spec.ins[frame.nextInput]
        const wire = incoming.get(`${node.id}:${port.id}`)
        if (wire && !done.has(wire.from.nodeId)) {
          const source = nodeById.get(wire.from.nodeId)
          if (source && !visiting.has(source.id)) {
            push(source)
            continue
          }
          if (source) sawCycle = true
        }
        const value = wire ? (outs.get(`${wire.from.nodeId}:${wire.from.port}`) ?? 0n) : 0n
        ins.set(`${node.id}:${port.id}`, value)
        frame.nextInput += 1
        continue
      }

      applyNode(node, spec, ins, outs, runtime)
      visiting.delete(node.id)
      done.add(node.id)
      stack.pop()
    }
  }

  for (const node of nodes) evaluate(node.id)

  // 组合环路需要迭代到稳定；重复状态说明环路无法收敛，及时停止避免平方级空转。
  if (sawCycle) {
    const seen = new Set<string>()
    for (let pass = 0; pass < nodes.length; pass += 1) {
      const before = new Map<string, Signal>()
      const state: string[] = []
      for (const node of nodes) {
        for (const port of specs.get(node.id)!.outs) {
          const key = `${node.id}:${port.id}`
          const value = outs.get(key) ?? 0n
          before.set(key, value)
          state.push(value.toString())
        }
      }
      const stateKey = state.join(',')
      if (seen.has(stateKey)) break
      seen.add(stateKey)
      done.clear()
      visiting.clear()
      for (const node of nodes) evaluate(node.id)
      let stable = true
      for (const node of nodes) {
        for (const port of specs.get(node.id)!.outs) {
          const key = `${node.id}:${port.id}`
          if ((outs.get(key) ?? 0n) !== before.get(key)) {
            stable = false
            break
          }
        }
        if (!stable) break
      }
      if (stable) break
    }
  }

  const wireValues = new Map<string, Signal>()
  for (const wire of wires) wireValues.set(wire.id, portValue(wire.from.nodeId, wire.from.port))

  const nextOuts = Object.create(null) as Record<string, Signal>
  for (const node of nodes) {
    for (const port of specs.get(node.id)!.outs) {
      const value = outs.get(`${node.id}:${port.id}`)
      if (value !== undefined) nextOuts[`${node.id}:${port.id}`] = value
    }
  }
  runtime.lastOuts = nextOuts

  return {
    result: { ins, outs, wires: wireValues },
    graph,
  }
}

export function simulate(
  nodes: CircuitNode[],
  wires: Wire[],
  runtime: Runtime,
  time: number,
  modules: ModuleDefinition[] = [],
): Simulation {
  const topology = runtimeTopology(nodes, wires, modules, runtime)
  const result = simulateWithGraph(topology.nodes, topology.wires, runtime, time, topology.graph).result
  return topology.flattened
    ? projectSimulation(result, topology.flattened, nodes, wires)
    : result
}

function updateSequentialNode(node: CircuitNode, runtime: Runtime, result: Simulation): boolean {
  if (node.type === 'dff' || node.type === 'jkff' || node.type === 'tff') {
    const clock: Bit = result.ins.get(`${node.id}:clk`) === 1n ? 1 : 0
    const previous = runtime.prevClk[node.id]
    const state =
      node.type === 'jkff'
        ? runtime.jkQ
        : node.type === 'tff'
          ? runtime.tQ
          : runtime.ffQ
    const current: Bit = state[node.id] ?? 0
    runtime.prevClk[node.id] = clock
    if (previous === undefined || previous !== 0 || clock !== 1) return false
    let next = current
    if (node.type === 'dff') {
      next = result.ins.get(`${node.id}:d`) === 1n ? 1 : 0
    } else if (node.type === 'jkff') {
      const j: Bit = result.ins.get(`${node.id}:j`) === 1n ? 1 : 0
      const k: Bit = result.ins.get(`${node.id}:k`) === 1n ? 1 : 0
      next = j && k ? (current ? 0 : 1) : j ? 1 : k ? 0 : current
    } else {
      next = result.ins.get(`${node.id}:t`) === 1n ? (current ? 0 : 1) : current
    }
    if (next === current) return false
    state[node.id] = next
    result.outs.set(`${node.id}:q`, BigInt(next))
    result.outs.set(`${node.id}:qbar`, next ? 0n : 1n)
    return true
  }
  if (node.type === 'srlatch') {
    if (result.ins.get(`${node.id}:clk`) !== 1n) return false
    const s: Bit = result.ins.get(`${node.id}:s`) === 1n ? 1 : 0
    const r: Bit = result.ins.get(`${node.id}:r`) === 1n ? 1 : 0
    const current: Bit = runtime.srQ[node.id] ?? 0
    const next: Bit = r ? 0 : s ? 1 : current
    if (next === current) return false
    runtime.srQ[node.id] = next
    result.outs.set(`${node.id}:q`, BigInt(next))
    result.outs.set(`${node.id}:qbar`, next ? 0n : 1n)
    return true
  }
  return false
}

function refreshInputs(node: CircuitNode, spec: NodeSpec, graph: SimulationGraph, result: Simulation): boolean {
  let changed = false
  for (const port of spec.ins) {
    const wire = graph.incoming.get(`${node.id}:${port.id}`)
    const value = wire ? (result.outs.get(`${wire.from.nodeId}:${wire.from.port}`) ?? 0n) : 0n
    const key = `${node.id}:${port.id}`
    if (result.ins.get(key) === value) continue
    result.ins.set(key, value)
    changed = true
  }
  return changed
}

function syncOutputs(nodeId: string, graph: SimulationGraph, result: Simulation, runtime: Runtime): void {
  if (!graph.nodeById.has(nodeId)) return
  for (const port of graph.specs.get(nodeId)!.outs) {
    const key = `${nodeId}:${port.id}`
    const value = result.outs.get(key)
    if (value !== undefined) runtime.lastOuts[key] = value
  }
  for (const wire of graph.outgoing.get(nodeId) ?? []) {
    const value = result.outs.get(`${nodeId}:${wire.from.port}`)
    if (value !== undefined) result.wires.set(wire.id, value)
  }
}

function advanceFlat(
  nodes: CircuitNode[],
  wires: Wire[],
  runtime: Runtime,
  time: number,
  graph: SimulationGraph,
): Simulation {
  const { result } = simulateWithGraph(nodes, wires, runtime, time, graph)
  const sequential = nodes.filter(node => SEQUENTIAL_TYPES.has(node.type))
  if (!sequential.length) return result

  const queue: string[] = []
  const queued = new Set<string>()
  const maxSteps = Math.max(256, wires.length * 8 + nodes.length * 2)
  let steps = 0

  const enqueueDestinations = (nodeId: string) => {
    for (const wire of graph.outgoing.get(nodeId) ?? []) {
      if (queued.has(wire.to.nodeId)) continue
      queued.add(wire.to.nodeId)
      queue.push(wire.to.nodeId)
    }
  }

  const propagate = (): Set<string> | null => {
    const affectedSequential = new Set<string>()
    let index = 0
    while (index < queue.length) {
      if (steps >= maxSteps) {
        queue.length = 0
        queued.clear()
        return null
      }
      steps += 1
      const nodeId = queue[index++]
      queued.delete(nodeId)
      const node = graph.nodeById.get(nodeId)
      if (!node || !refreshInputs(node, graph.specs.get(nodeId)!, graph, result)) continue
      if (SEQUENTIAL_TYPES.has(node.type)) {
        affectedSequential.add(nodeId)
        continue
      }
      const spec = graph.specs.get(nodeId)!
      const before = spec.outs.map(port => result.outs.get(`${nodeId}:${port.id}`) ?? 0n)
      applyNode(node, spec, result.ins, result.outs, runtime)
      if (spec.outs.some((port, portIndex) => (result.outs.get(`${nodeId}:${port.id}`) ?? 0n) !== before[portIndex])) {
        syncOutputs(nodeId, graph, result, runtime)
        enqueueDestinations(nodeId)
      }
    }
    queue.length = 0
    queued.clear()
    return affectedSequential
  }

  let affected = new Set(sequential.map(node => node.id))
  const maxPasses = Math.max(1, sequential.length * 2)
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false
    for (const nodeId of affected) {
      if (!updateSequentialNode(graph.nodeById.get(nodeId)!, runtime, result)) continue
      syncOutputs(nodeId, graph, result, runtime)
      enqueueDestinations(nodeId)
      changed = true
    }
    if (!changed) return result
    const nextAffected = propagate()
    if (!nextAffected) return result
    affected = nextAffected
  }
  return result
}

export function advance(
  nodes: CircuitNode[],
  wires: Wire[],
  runtime: Runtime,
  time: number,
  modules: ModuleDefinition[] = [],
): Simulation {
  const topology = runtimeTopology(nodes, wires, modules, runtime)
  const result = advanceFlat(topology.nodes, topology.wires, runtime, time, topology.graph)
  return topology.flattened
    ? projectSimulation(result, topology.flattened, nodes, wires)
    : result
}
