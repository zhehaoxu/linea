import type { CircuitNode, MergeInput, ModuleDefinition, NodeSlice, Wire } from '../types'
import {
  MAX_WIDTH,
  computeMergeLayout,
  mergeInputs,
  nodeSlices,
  nodeSpec,
  nodeWidth,
  portWidth,
} from './specs'
import { parseSliceText, trimSlices } from './slices'

function maxSliceBit(slices: NodeSlice[]): number {
  let max = -1
  for (const slice of slices) {
    const parsed = parseSliceText(slice.text, MAX_WIDTH)
    if (!parsed.ok) continue
    for (const bit of parsed.bits) max = Math.max(max, bit)
  }
  return max
}

export function sliceNeed(node: CircuitNode): number {
  return Math.min(MAX_WIDTH, Math.max(1, maxSliceBit(nodeSlices(node)) + 1))
}

export function sliceLimit(node: CircuitNode, wires: Wire[]): number {
  if (node.type !== 'split') return MAX_WIDTH
  const connected = wires.some(wire => wire.to.nodeId === node.id && wire.to.port === 'in')
  return connected ? nodeWidth(node) : MAX_WIDTH
}

function portWidthAt(node: CircuitNode, portId: string, modules: ModuleDefinition[]): number | null {
  const spec = nodeSpec(node, modules)
  const port = [...spec.outs, ...spec.ins].find(item => item.id === portId)
  return port ? (port.width ?? 1) : null
}

function pruneMismatchedWires(
  nodes: CircuitNode[],
  wires: Wire[],
  modules: ModuleDefinition[],
): boolean {
  const nodesById = new Map(nodes.map(node => [node.id, node]))
  const kept = wires.filter(wire => {
    const from = nodesById.get(wire.from.nodeId)
    const to = nodesById.get(wire.to.nodeId)
    if (!from || !to) return false
    const fromWidth = portWidthAt(from, wire.from.port, modules)
    const toWidth = portWidthAt(to, wire.to.port, modules)
    return fromWidth !== null && toWidth !== null && fromWidth === toWidth
  })
  if (kept.length === wires.length) return false
  wires.splice(0, wires.length, ...kept)
  return true
}

export function hasWidthCycle(nodes: CircuitNode[], wires: Wire[]): boolean {
  const nodesById = new Map(nodes.map(node => [node.id, node]))
  const derived = new Set(
    nodes.filter(node => node.type === 'adder' || node.type === 'split' || node.type === 'merge')
      .map(node => node.id),
  )
  const edges = new Map<string, string[]>()
  const addEdge = (from: string, to: string) => {
    if (!derived.has(from) || !derived.has(to)) return
    const targets = edges.get(from)
    if (targets) targets.push(to)
    else edges.set(from, [to])
  }
  for (const wire of wires) {
    const from = nodesById.get(wire.from.nodeId)
    const to = nodesById.get(wire.to.nodeId)
    if (!from || !to) continue
    if (
      to.type === 'merge' ||
      (to.type === 'split' && wire.to.port === 'in') ||
      (to.type === 'adder' && (wire.to.port === 'a' || wire.to.port === 'b'))
    ) {
      addEdge(from.id, to.id)
    }
  }

  const done = new Set<string>()
  const path: string[] = []
  const pathIndex = new Map<string, number>()
  for (const start of derived) {
    if (done.has(start)) continue
    const stack: { id: string; next: number }[] = [{ id: start, next: 0 }]
    path.push(start)
    pathIndex.set(start, 0)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const targets = edges.get(frame.id) ?? []
      if (frame.next >= targets.length) {
        done.add(frame.id)
        pathIndex.delete(frame.id)
        path.pop()
        stack.pop()
        continue
      }
      const target = targets[frame.next++]
      const cycleStart = pathIndex.get(target)
      if (cycleStart !== undefined) {
        if (path.slice(cycleStart).some(id => nodesById.get(id)?.type === 'merge')) return true
      } else if (!done.has(target)) {
        pathIndex.set(target, path.length)
        path.push(target)
        stack.push({ id: target, next: 0 })
      }
    }
  }
  return false
}

export function syncWidths(
  nodes: CircuitNode[],
  wires: Wire[],
  modules: ModuleDefinition[] = [],
  lockedNodeIds: ReadonlySet<string> = new Set(),
): boolean {
  const nodesById = new Map(nodes.map(node => [node.id, node]))
  const incoming = new Map<string, Wire[]>()
  const outgoing = new Map<string, Wire[]>()
  const indexWires = () => {
    incoming.clear()
    outgoing.clear()
    for (const wire of wires) {
      const inputs = incoming.get(wire.to.nodeId)
      if (inputs) inputs.push(wire)
      else incoming.set(wire.to.nodeId, [wire])
      const outputs = outgoing.get(wire.from.nodeId)
      if (outputs) outputs.push(wire)
      else outgoing.set(wire.from.nodeId, [wire])
    }
  }
  indexWires()

  const automatic = nodes.filter(
    node =>
      !lockedNodeIds.has(node.id) &&
      (node.type === 'adder' || node.type === 'split' || node.type === 'merge'),
  )
  const automaticIds = new Set(automatic.map(node => node.id))
  const maxUpdates = Math.max(256, (nodes.length + wires.length + 1) * 8)
  let changed = false
  let updates = 0

  while (true) {
    const queue = automatic.map(node => node.id)
    const queued = new Set(queue)
    let head = 0
    let limited = false
    const enqueue = (id: string) => {
      if (!automaticIds.has(id) || queued.has(id)) return
      queued.add(id)
      queue.push(id)
    }

    while (head < queue.length && updates < maxUpdates) {
      const node = nodesById.get(queue[head++])!
      queued.delete(node.id)
      const inputsForNode = incoming.get(node.id) ?? []
      const outputsFromNode = outgoing.get(node.id) ?? []
      const currentWidth = nodeWidth(node)
      let nextWidth = currentWidth
      let inputs: MergeInput[] | undefined

      if (node.type === 'merge') {
        const derivedInputs = mergeInputs(node).map(input => {
          const wire = inputsForNode.find(item => item.to.port === input.id)
          const source = wire ? nodesById.get(wire.from.nodeId) : undefined
          const width = source ? portWidth(source, wire!.from.port, modules) : 1
          return width === input.width ? input : { ...input, width }
        })
        const layout = computeMergeLayout(derivedInputs, true)
        if (!layout) continue
        inputs = derivedInputs.map((input, index) => {
          const next: MergeInput = { id: input.id, width: input.width }
          if (layout.honored[index]) next.start = input.start
          return next
        })
        const currentInputs = mergeInputs(node)
        const inputsChanged = inputs.some(
          (input, index) =>
            input.width !== currentInputs[index]?.width ||
            input.id !== currentInputs[index]?.id ||
            input.start !== currentInputs[index]?.start,
        )
        if (layout.width === currentWidth && !inputsChanged) continue
        nextWidth = layout.width
      } else if (node.type === 'split') {
        const wire = inputsForNode.find(item => item.to.port === 'in')
        if (!wire) {
          nextWidth = Math.max(currentWidth, sliceNeed(node))
        } else {
          const source = nodesById.get(wire.from.nodeId)
          if (!source) continue
          nextWidth = portWidth(source, wire.from.port, modules)
        }
      } else {
        const operands: number[] = []
        const consumers: number[] = []
        for (const wire of inputsForNode) {
          if (wire.to.port !== 'a' && wire.to.port !== 'b') continue
          const source = nodesById.get(wire.from.nodeId)
          if (source) operands.push(portWidth(source, wire.from.port, modules))
        }
        for (const wire of outputsFromNode) {
          if (wire.from.port !== 'sum') continue
          const target = nodesById.get(wire.to.nodeId)
          // 合线器端口位宽由连线推导，不能反过来当加法器的位宽依据
          if (target && target.type !== 'merge') consumers.push(portWidth(target, wire.to.port, modules))
        }
        const candidates = operands.length ? operands : consumers
        if (!candidates.length || candidates.includes(currentWidth)) continue
        nextWidth = candidates[0]
      }

      if (nextWidth === currentWidth && node.type !== 'merge') continue
      const previous = currentWidth
      const slices = node.type === 'split' ? nodeSlices(node) : null
      node.params = inputs
        ? { ...node.params, width: nextWidth, inputs }
        : { ...node.params, width: nextWidth }
      if (node.type === 'split' && nextWidth < previous && slices) {
        node.params.slices = trimSlices(slices, 'split', previous, nextWidth)
      }
      changed = true
      updates++
      if (updates >= maxUpdates) {
        limited = true
        break
      }

      for (const wire of outputsFromNode) enqueue(wire.to.nodeId)
      for (const wire of inputsForNode) {
        const source = nodesById.get(wire.from.nodeId)
        if (source?.type === 'adder') enqueue(source.id)
      }
    }

    if (pruneMismatchedWires(nodes, wires, modules)) {
      changed = true
      updates = 0
      indexWires()
      continue
    }
    if (limited) break
    break
  }
  return changed
}
