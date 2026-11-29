import type { Bit, CircuitNode, NodeType, Signal, Wire } from '../types'
import { computeMergeLayout, maskOf, mergeInputs, nodeSlices, nodeSpec, nodeWidth } from './specs'
import { parseSliceText } from './slices'

export interface Simulation {
  ins: Map<string, Signal>
  outs: Map<string, Signal>
  wires: Map<string, Signal>
}

export interface Runtime {
  ffQ: Record<string, Bit>
  prevClk: Record<string, Bit>
  lastOuts: Record<string, Signal>
}

export function createRuntime(): Runtime {
  return {
    ffQ: Object.create(null) as Record<string, Bit>,
    prevClk: Object.create(null) as Record<string, Bit>,
    lastOuts: {},
  }
}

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

export function simulate(nodes: CircuitNode[], wires: Wire[], runtime: Runtime, time: number): Simulation {
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const incoming = new Map<string, Wire>()
  for (const wire of wires) incoming.set(`${wire.to.nodeId}:${wire.to.port}`, wire)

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
      if (node.type === 'dff') {
        const q: Bit = runtime.ffQ[node.id] ?? 0
        outs.set(`${node.id}:q`, BigInt(q))
        outs.set(`${node.id}:qbar`, q ? 0n : 1n)
      }
      stack.push({ node, nextInput: 0 })
    }

    push(root)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const { node } = frame
      const spec = nodeSpec(node)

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

      const inputs = spec.ins.map(port => ins.get(`${node.id}:${port.id}`) ?? 0n)
      if (node.type === 'lamp' || node.type === 'display') {
        // 指示灯与数码管没有输出，只记录输入用于显示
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
      } else if (node.type !== 'dff') {
        outs.set(`${node.id}:out`, gateValue(node.type, inputs[0] ?? 0n, inputs[1] ?? 0n))
      }
      visiting.delete(node.id)
      done.add(node.id)
      stack.pop()
    }
  }

  for (const node of nodes) evaluate(node.id)

  // 组合环路需要迭代到稳定，避免结果依赖器件排列顺序。
  if (sawCycle) {
    for (let pass = 0; pass < nodes.length; pass += 1) {
      const before = new Map<string, Signal>()
      for (const node of nodes) {
        for (const port of nodeSpec(node).outs) {
          const key = `${node.id}:${port.id}`
          before.set(key, outs.get(key) ?? 0n)
        }
      }
      done.clear()
      visiting.clear()
      for (const node of nodes) evaluate(node.id)
      let stable = true
      for (const node of nodes) {
        for (const port of nodeSpec(node).outs) {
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

  const nextOuts: Record<string, Signal> = {}
  for (const node of nodes) {
    for (const port of nodeSpec(node).outs) {
      const value = outs.get(`${node.id}:${port.id}`)
      if (value !== undefined) nextOuts[`${node.id}:${port.id}`] = value
    }
  }
  runtime.lastOuts = nextOuts

  return { ins, outs, wires: wireValues }
}

export function advance(
  nodes: CircuitNode[],
  wires: Wire[],
  runtime: Runtime,
  time: number,
): Simulation {
  const result = simulate(nodes, wires, runtime, time)
  let edgeChanged = false
  for (const node of nodes) {
    if (node.type !== 'dff') continue
    const clock = result.ins.get(`${node.id}:clk`) === 1n ? 1 : 0
    const previous = runtime.prevClk[node.id] ?? 0
    if (previous === 0 && clock === 1) {
      const d: Bit = result.ins.get(`${node.id}:d`) === 1n ? 1 : 0
      if (d !== (runtime.ffQ[node.id] ?? 0)) {
        runtime.ffQ[node.id] = d
        result.outs.set(`${node.id}:q`, BigInt(d))
        result.outs.set(`${node.id}:qbar`, d ? 0n : 1n)
        edgeChanged = true
      }
    }
    runtime.prevClk[node.id] = clock
  }
  return edgeChanged ? simulate(nodes, wires, runtime, time) : result
}
