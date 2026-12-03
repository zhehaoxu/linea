import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nodeFrame, nodeSlices, nodeSpec, portWidth } from '../../src/circuit/specs'
import { createRuntime, simulate } from '../../src/circuit/simulate'
import { hasWidthCycle, syncWidths } from '../../src/circuit/widths'
import type { CircuitNode, Wire } from '../../src/types'
import { createMemoryStorage } from './storage'

const STORAGE_KEY = 'linea.circuit.v1'
const EMPTY_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [],
  wires: [],
  groups: [],
  folds: [],
})

async function loadStore() {
  return import('../../src/circuit/store')
}

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('localStorage', createMemoryStorage({ [STORAGE_KEY]: EMPTY_CIRCUIT }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('persistence flushing', () => {
  it('does not overwrite externally changed storage when the circuit is clean', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const store = await loadStore()
    const external = 'external-seed'
    localStorage.setItem(STORAGE_KEY, external)
    const write = vi.spyOn(localStorage, 'setItem')

    store.flushPersist()

    expect(write).not.toHaveBeenCalled()
    expect(localStorage.getItem(STORAGE_KEY)).toBe(external)
  })

  it('flushes pending changes before unload', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const store = await loadStore()
    const node = store.addNode('switch', 0, 0)

    store.flushPersist()

    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      nodes: Array<{ id: string }>
    }
    expect(saved.nodes.map(item => item.id)).toEqual([node.id])
  })
})

describe('circuit history', () => {
  it('starts empty with no undo or redo available', async () => {
    const store = await loadStore()

    expect(store.circuit.nodes).toEqual([])
    expect(store.circuit.wires).toEqual([])
    expect(store.historyState).toMatchObject({ canUndo: false, canRedo: false })
  })

  it('undoes and redoes node creation', async () => {
    const store = await loadStore()
    const node = store.addNode('switch', 12.4, 20.6)

    expect(node).toMatchObject({ type: 'switch', x: 12, y: 21, value: 0 })
    expect(store.circuit.selection).toEqual({ nodes: [node.id], wires: [] })
    expect(store.historyState).toMatchObject({ canUndo: true, canRedo: false })

    store.undo()

    expect(store.circuit.nodes).toEqual([])
    expect(store.circuit.selection).toBeNull()
    expect(store.historyState).toMatchObject({ canUndo: false, canRedo: true })

    store.redo()

    expect(store.circuit.nodes).toEqual([node])
    expect(store.circuit.selection).toEqual({ nodes: [node.id], wires: [] })
    expect(store.historyState).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('selects every node and wire', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const lamp = store.addNode('lamp', 160, 0)

    store.connect(
      { nodeId: source.id, port: 'out' },
      { nodeId: lamp.id, port: 'a' },
    )
    store.selectAll()

    expect(store.circuit.selection).toEqual({
      nodes: [source.id, lamp.id],
      wires: [store.circuit.wires[0].id],
    })
  })

  it('keeps the same wire when reconnecting identical endpoints', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const lamp = store.addNode('lamp', 160, 0)
    const from = { nodeId: source.id, port: 'out' }
    const to = { nodeId: lamp.id, port: 'a' }
    store.connect(from, to)
    const original = store.circuit.wires[0]
    store.circuit.selection = { nodes: [], wires: [original.id] }

    store.connect(from, to)

    expect(store.circuit.wires).toEqual([original])
    expect(store.circuit.selection).toEqual({ nodes: [], wires: [original.id] })
  })

  it('drops a stale wire selection when its source is reconnected', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('switch', 80, 0)
    const lamp = store.addNode('lamp', 160, 0)
    const to = { nodeId: lamp.id, port: 'a' }
    store.connect({ nodeId: first.id, port: 'out' }, to)
    const original = store.circuit.wires[0]
    store.circuit.selection = { nodes: [], wires: [original.id] }

    store.connect({ nodeId: second.id, port: 'out' }, to)

    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0].from.nodeId).toBe(second.id)
    expect(store.circuit.selection).toBeNull()
  })

  it('pastes only internal wires and remaps their endpoints', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const gate = store.addNode('and', 120, 0)
    const lamp = store.addNode('lamp', 260, 0)

    store.connect(
      { nodeId: source.id, port: 'out' },
      { nodeId: gate.id, port: 'a' },
    )
    store.connect(
      { nodeId: gate.id, port: 'out' },
      { nodeId: lamp.id, port: 'a' },
    )
    const internalWireId = store.circuit.wires[0].id

    store.circuit.selection = { nodes: [source.id, gate.id], wires: [] }
    store.copySelection()
    store.pasteClipboard()

    const pasted = store.circuit.nodes.slice(3)
    const pastedWire = store.circuit.wires[2]
    expect(store.circuit.nodes).toHaveLength(5)
    expect(store.circuit.wires).toHaveLength(3)
    expect(new Set(store.circuit.nodes.map(node => node.id)).size).toBe(5)
    expect(pasted[0]).toMatchObject({ type: 'switch', x: source.x + 24, y: source.y + 24 })
    expect(pasted[1]).toMatchObject({ type: 'and', x: gate.x + 24, y: gate.y + 24 })
    expect(pastedWire.id).not.toBe(internalWireId)
    expect(pastedWire.from).toEqual({ nodeId: pasted[0].id, port: 'out' })
    expect(pastedWire.to).toEqual({ nodeId: pasted[1].id, port: 'a' })
    expect(store.circuit.selection).toEqual({
      nodes: pasted.map(node => node.id),
      wires: [pastedWire.id],
    })

    store.undo()

    expect(store.circuit.nodes).toHaveLength(3)
    expect(store.circuit.wires).toHaveLength(2)

    store.redo()

    expect(store.circuit.nodes).toHaveLength(5)
    expect(store.circuit.wires).toHaveLength(3)
  })

  it('offsets repeated pastes and duplicates the current selection', async () => {
    const store = await loadStore()
    store.addNode('switch', 10, 20)

    store.copySelection()
    store.pasteClipboard()
    store.pasteClipboard()

    expect(store.circuit.nodes).toHaveLength(3)
    expect(store.circuit.nodes[1]).toMatchObject({ x: 34, y: 44 })
    expect(store.circuit.nodes[2]).toMatchObject({ x: 58, y: 68 })

    store.duplicateSelection()

    expect(store.circuit.nodes).toHaveLength(4)
    expect(store.circuit.nodes[3]).toMatchObject({ x: 82, y: 92 })
    expect(new Set(store.circuit.nodes.map(node => node.id)).size).toBe(4)

    store.undo()

    expect(store.circuit.nodes).toHaveLength(3)
  })

  it('cuts the selection to the clipboard and restores it with undo', async () => {
    const store = await loadStore()
    const node = store.addNode('switch', 10, 20)

    expect(store.clipboardState.hasData).toBe(false)

    store.cutSelection()

    expect(store.circuit.nodes).toEqual([])
    expect(store.circuit.selection).toBeNull()
    expect(store.clipboardState.hasData).toBe(true)

    store.pasteClipboard()

    expect(store.circuit.nodes).toHaveLength(1)
    expect(store.circuit.nodes[0]).toMatchObject({
      type: 'switch',
      x: node.x + 24,
      y: node.y + 24,
    })

    store.undo()
    expect(store.circuit.nodes).toEqual([])

    store.undo()
    expect(store.circuit.nodes.map(item => item.id)).toEqual([node.id])
  })

  it('restores deleted nodes and their wires on undo', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const gate = store.addNode('and', 120, 0)

    store.connect(
      { nodeId: source.id, port: 'out' },
      { nodeId: gate.id, port: 'a' },
    )
    store.circuit.selection = { nodes: [source.id], wires: [] }
    store.deleteSelection()

    expect(store.circuit.nodes.map(node => node.id)).toEqual([gate.id])
    expect(store.circuit.wires).toEqual([])

    store.undo()

    expect(store.circuit.nodes.map(node => node.id)).toEqual([source.id, gate.id])
    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0]).toMatchObject({
      from: { nodeId: source.id, port: 'out' },
      to: { nodeId: gate.id, port: 'a' },
    })

    store.redo()

    expect(store.circuit.nodes.map(node => node.id)).toEqual([gate.id])
    expect(store.circuit.wires).toEqual([])
  })

  it('undoes and redoes grouping', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('switch', 0, 80)
    const third = store.addNode('lamp', 180, 30)

    store.circuit.selection = { nodes: [first.id, second.id, third.id], wires: [] }
    store.groupSelection()

    expect(store.circuit.groups).toHaveLength(1)
    expect(store.circuit.groups[0].nodes).toEqual([first.id, second.id, third.id])

    store.undo()

    expect(store.circuit.groups).toEqual([])
    expect(store.circuit.nodes.map(node => node.id)).toEqual([first.id, second.id, third.id])

    store.redo()

    expect(store.circuit.groups).toHaveLength(1)
    expect(store.circuit.groups[0].nodes).toEqual([first.id, second.id, third.id])

    store.ungroupSelection()

    expect(store.circuit.groups).toEqual([])

    store.undo()

    expect(store.circuit.groups).toHaveLength(1)

    store.redo()

    expect(store.circuit.groups).toEqual([])
  })

  it('frames a plain multi-selection without creating a group', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 180, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    expect(store.collapseMode()).toBe('collapse')

    store.toggleSelectionCollapse()

    expect(store.circuit.groups).toEqual([])
    expect(store.circuit.folds).toHaveLength(1)
    expect(store.circuit.folds[0]).toMatchObject({ nodes: [first.id, second.id] })
    expect(store.circuit.folds[0].collapsed).toBeUndefined()
    expect(store.circuit.folds[0].label).toBeUndefined()
    expect(store.collapseMode()).toBe('expand')

    store.undo()

    expect(store.circuit.folds).toEqual([])

    store.redo()

    expect(store.circuit.folds[0].nodes).toEqual([first.id, second.id])
    expect(store.circuit.folds[0].collapsed).toBeUndefined()

    const foldId = store.circuit.folds[0].id
    store.collapseFold(foldId)

    expect(store.circuit.folds[0].collapsed).toBe(true)
    expect(store.circuit.selection).toEqual({ nodes: [first.id, second.id], wires: [] })
    expect(store.collapseMode()).toBe('expand')

    store.expandFold(foldId)

    expect(store.circuit.groups).toEqual([])
    expect(store.circuit.folds).toHaveLength(1)
    expect(store.circuit.folds[0].collapsed).toBeUndefined()
    expect(store.circuit.folds[0].nodes).toEqual([first.id, second.id])
    expect(store.circuit.nodes.map(node => node.id)).toEqual([first.id, second.id])
    expect(store.circuit.selection).toEqual({ nodes: [first.id, second.id], wires: [] })
  })

  it('unfolds a selected fold back to a plain multi-selection', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 180, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.toggleSelectionCollapse()
    const foldId = store.circuit.folds[0].id
    store.collapseFold(foldId)
    expect(store.circuit.folds[0].collapsed).toBe(true)

    store.toggleSelectionCollapse()

    expect(store.circuit.folds).toEqual([])
    expect(store.circuit.groups).toEqual([])
    expect(store.circuit.selection).toEqual({ nodes: [first.id, second.id], wires: [] })
    expect(store.collapseMode()).toBe('collapse')

    store.undo()

    expect(store.circuit.folds).toHaveLength(1)
    expect(store.circuit.folds[0].id).toBe(foldId)
    expect(store.circuit.folds[0].collapsed).toBe(true)
  })

  it('folds an explicit group without changing the group', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 180, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.groupSelection()
    expect(store.collapseMode()).toBe('collapse')

    store.toggleSelectionCollapse()

    expect(store.circuit.groups).toHaveLength(1)
    expect(store.circuit.folds[0]).toMatchObject({ nodes: [first.id, second.id] })
    expect(store.circuit.folds[0].collapsed).toBeUndefined()
    expect(store.collapseMode()).toBe('expand')

    store.collapseFold(store.circuit.folds[0].id)
    expect(store.circuit.folds[0].collapsed).toBe(true)

    store.toggleSelectionCollapse()

    expect(store.circuit.groups).toHaveLength(1)
    expect(store.circuit.groups[0].nodes).toEqual([first.id, second.id])
    expect(store.circuit.folds).toEqual([])
    expect(store.circuit.selection).toEqual({ nodes: [first.id, second.id], wires: [] })

    store.undo()

    expect(store.circuit.folds).toHaveLength(1)
    expect(store.circuit.folds[0].collapsed).toBe(true)
    expect(store.circuit.groups).toHaveLength(1)
  })

  it('keeps the folded state when copying and pasting a fold', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 180, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.toggleSelectionCollapse()
    store.collapseFold(store.circuit.folds[0].id)
    store.renameFold(store.circuit.folds[0].id, '核心')
    store.copySelection()
    store.pasteClipboard()

    expect(store.circuit.groups).toEqual([])
    expect(store.circuit.folds).toHaveLength(2)
    expect(store.circuit.folds[0].collapsed).toBe(true)
    expect(store.circuit.folds[1].collapsed).toBe(true)
    expect(store.circuit.folds[1].nodes).toHaveLength(2)
    expect(store.circuit.folds[1].label).toBe('核心')
  })

  it('renames a fold and restores the default caption when cleared', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 180, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.toggleSelectionCollapse()
    store.collapseFold(store.circuit.folds[0].id)
    const foldId = store.circuit.folds[0].id

    store.renameFold(foldId, '加法器')

    expect(store.circuit.folds[0].label).toBe('加法器')

    store.undo()

    expect(store.circuit.folds[0].label).toBeUndefined()

    store.redo()

    expect(store.circuit.folds[0].label).toBe('加法器')

    store.renameFold(foldId, '   ')

    expect(store.circuit.folds[0].label).toBeUndefined()
  })

  it('merges overlapping groups into one group', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('switch', 0, 80)
    const third = store.addNode('lamp', 180, 30)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.groupSelection()
    store.circuit.selection = { nodes: [second.id, third.id], wires: [] }
    store.groupSelection()

    expect(store.circuit.groups).toHaveLength(1)
    expect(new Set(store.circuit.groups[0].nodes)).toEqual(
      new Set([first.id, second.id, third.id]),
    )
  })

  it('restores the circuit after clearing it', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 10, 10)
    const lamp = store.addNode('lamp', 200, 10)

    store.connect(
      { nodeId: source.id, port: 'out' },
      { nodeId: lamp.id, port: 'a' },
    )
    store.toggleRunning()
    store.clearCircuit()

    expect(store.circuit.nodes).toEqual([])
    expect(store.circuit.wires).toEqual([])
    expect(store.circuit.running).toBe(false)

    store.undo()

    expect(store.circuit.nodes.map(node => node.id)).toEqual([source.id, lamp.id])
    expect(store.circuit.wires).toHaveLength(1)
  })
})

describe('selection alignment', () => {
  const edges = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const
  const edgeOf = {
    left: (frame: { x: number; w: number }) => frame.x,
    hcenter: (frame: { x: number; w: number }) => frame.x + frame.w / 2,
    right: (frame: { x: number; w: number }) => frame.x + frame.w,
    top: (frame: { y: number }) => frame.y,
    vcenter: (frame: { y: number; h: number }) => frame.y + frame.h / 2,
    bottom: (frame: { y: number; h: number }) => frame.y + frame.h,
  }

  for (const edge of edges) {
    it(`aligns the selection to the ${edge} edge`, async () => {
      const store = await loadStore()
      const source = store.addNode('switch', 40, 20)
      const screen = store.addNode('display', 260, 140)

      store.circuit.selection = { nodes: [source.id, screen.id], wires: [] }
      store.alignSelection(edge)

      const sourceEdge = edgeOf[edge](nodeFrame(source))
      const screenEdge = edgeOf[edge](nodeFrame(screen))
      expect(Math.abs(sourceEdge - screenEdge)).toBeLessThanOrEqual(1)
      expect(store.circuit.selection).toEqual({ nodes: [source.id, screen.id], wires: [] })
    })
  }

  it('moves a fully selected group as one unit', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('lamp', 100, 0)
    const third = store.addNode('switch', 300, 0)

    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.groupSelection()
    store.circuit.selection = { nodes: [first.id, second.id, third.id], wires: [] }
    store.alignSelection('right')

    expect(first).toMatchObject({ x: 206, y: 0 })
    expect(second).toMatchObject({ x: 306, y: 0 })
    expect(third).toMatchObject({ x: 300, y: 0 })
    expect(second.x - first.x).toBe(100)
  })

  it('aligns members of a partially selected group individually', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('switch', 300, 0)
    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.groupSelection()
    const display = store.addNode('display', 100, 200)

    store.circuit.selection = { nodes: [second.id, display.id], wires: [] }
    store.alignSelection('left')

    expect(second.x).toBe(100)
    expect(display.x).toBe(100)
    expect(first.x).toBe(0)
  })

  it('treats a lone group as a single unit', async () => {
    const store = await loadStore()
    const first = store.addNode('switch', 0, 0)
    const second = store.addNode('switch', 200, 0)
    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.groupSelection()

    expect(store.canAlignSelection()).toBe(false)

    store.alignSelection('right')

    expect(first).toMatchObject({ x: 0, y: 0 })
    expect(second).toMatchObject({ x: 200, y: 0 })
  })

  it('uses one undo step for an alignment', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const lamp = store.addNode('lamp', 200, 100)
    store.circuit.selection = { nodes: [source.id, lamp.id], wires: [] }

    store.alignSelection('right')

    expect(source.x).toBe(194)

    store.undo()

    expect(store.circuit.nodes.find(node => node.id === source.id)).toMatchObject({ x: 0, y: 0 })
    expect(store.circuit.nodes.find(node => node.id === lamp.id)).toMatchObject({ x: 200, y: 100 })

    store.redo()

    expect(store.circuit.nodes.find(node => node.id === source.id)?.x).toBe(194)
  })
})

describe('bus widths', () => {
  it('gives parametric nodes default params', async () => {
    const store = await loadStore()

    expect(store.addNode('adder', 0, 0).params).toEqual({ width: 4 })
    expect(store.addNode('split', 0, 80).params).toEqual({
      width: 4,
      slices: [
        { id: 'y0', text: '3' },
        { id: 'y1', text: '2' },
        { id: 'y2', text: '1' },
        { id: 'y3', text: '0' },
      ],
    })
    expect(store.addNode('merge', 0, 160).params).toEqual({
      width: 4,
      inputs: [
        { id: 'x0', width: 1 },
        { id: 'x1', width: 1 },
        { id: 'x2', width: 1 },
        { id: 'x3', width: 1 },
      ],
    })
    expect(store.addNode('const', 0, 240).params).toEqual({ width: 4, value: '0' })
    expect(store.addNode('and', 0, 320).params).toBeUndefined()
  })

  it('rejects connections whose port widths differ', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const bit = store.addNode('switch', 0, 120)
    const gate = store.addNode('and', 200, 0)

    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: gate.id, port: 'a' })).toBe(false)
    expect(store.circuit.wires).toHaveLength(0)

    expect(store.connect({ nodeId: bit.id, port: 'out' }, { nodeId: gate.id, port: 'a' })).toBe(true)
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('rejects a connection that creates a width dependency cycle', async () => {
    const store = await loadStore()
    const first = store.addNode('merge', 0, 0)
    const second = store.addNode('merge', 240, 0)
    const forward = { nodeId: first.id, port: 'out' }
    const backward = { nodeId: second.id, port: 'out' }

    expect(store.connect(forward, { nodeId: second.id, port: 'x0' })).toBe(true)
    expect(store.canConnect(backward, { nodeId: first.id, port: 'x0' })).toBe(false)
    expect(store.connect(backward, { nodeId: first.id, port: 'x0' })).toBe(false)
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('checks deep width dependency graphs without recursive stack growth', () => {
    const adders: CircuitNode[] = Array.from({ length: 2500 }, (_, index) => ({
      id: `adder-${index}`,
      type: 'adder',
      x: index,
      y: 0,
      value: 0,
      params: { width: 1 },
    }))
    const wires: Wire[] = adders.slice(1).map((adder, index) => ({
      id: `w-${index}`,
      from: { nodeId: adders[index].id, port: 'sum' },
      to: { nodeId: adder.id, port: 'a' },
    }))

    expect(hasWidthCycle(adders, wires)).toBe(false)
  })

  it('propagates width through more than 256 dependent devices', () => {
    const source: CircuitNode = {
      id: 'source',
      type: 'const',
      x: 0,
      y: 0,
      value: 0,
      params: { width: 8, value: '0' },
    }
    const adders: CircuitNode[] = Array.from({ length: 300 }, (_, index) => ({
      id: `adder-${index}`,
      type: 'adder',
      x: index * 120,
      y: 0,
      value: 0,
      params: { width: 4 },
    }))
    const wires: Wire[] = [
      { id: 'w-0', from: { nodeId: source.id, port: 'out' }, to: { nodeId: adders[0].id, port: 'a' } },
      ...adders.slice(1).map((adder, index) => ({
        id: `w-${index + 1}`,
        from: { nodeId: adders[index].id, port: 'sum' },
        to: { nodeId: adder.id, port: 'a' },
      })),
    ]

    syncWidths([source, ...adders], wires)

    expect(adders.every(node => node.params?.width === 8)).toBe(true)
    expect(
      wires.every(wire => {
        const from = wire.from.nodeId === source.id ? source : adders.find(node => node.id === wire.from.nodeId)!
        const to = adders.find(node => node.id === wire.to.nodeId)!
        return portWidth(from, wire.from.port) === portWidth(to, wire.to.port)
      }),
    ).toBe(true)
  })

  it('removes mismatched wires when imported width dependencies oscillate', () => {
    const first: CircuitNode = {
      id: 'first',
      type: 'merge',
      x: 0,
      y: 0,
      value: 0,
      params: {
        width: 4,
        inputs: Array.from({ length: 4 }, (_, index) => ({ id: `x${index}`, width: 1 })),
      },
    }
    const second: CircuitNode = {
      ...first,
      id: 'second',
      x: 240,
      params: {
        width: 4,
        inputs: Array.from({ length: 4 }, (_, index) => ({ id: `x${index}`, width: 1 })),
      },
    }
    const nodes = [first, second]
    const wires: Wire[] = [
      { id: 'w-0', from: { nodeId: first.id, port: 'out' }, to: { nodeId: second.id, port: 'x0' } },
      { id: 'w-1', from: { nodeId: second.id, port: 'out' }, to: { nodeId: first.id, port: 'x0' } },
    ]

    syncWidths(nodes, wires)

    expect(wires.length).toBeLessThan(2)
    expect(
      wires.every(wire => {
        const from = nodes.find(node => node.id === wire.from.nodeId)!
        const to = nodes.find(node => node.id === wire.to.nodeId)!
        return portWidth(from, wire.from.port) === portWidth(to, wire.to.port)
      }),
    ).toBe(true)
  })

  it('switches display input modes, prunes wires, and restores them in one undo', async () => {
    const store = await loadStore()
    const bit = store.addNode('switch', 0, 0)
    const bus = store.addNode('const', 0, 120)
    const display = store.addNode('display', 220, 0)
    store.setNodeWidth(bus.id, 4)
    expect(store.connect({ nodeId: bit.id, port: 'out' }, { nodeId: display.id, port: 'a' })).toBe(true)
    expect(store.circuit.wires).toHaveLength(1)

    expect(store.setDisplayInputMode(display.id, 'invalid')).toBe(false)
    expect(store.setDisplayInputMode('missing', 'bus')).toBe(false)
    expect(store.setDisplayInputMode(display.id, 'bus')).toBe(true)

    expect(display.params?.inputMode).toBe('bus')
    expect(nodeSpec(display).ins.map(port => [port.id, portWidth(display, port.id)])).toEqual([
      ['in', 4],
    ])
    expect(store.circuit.wires).toHaveLength(0)
    expect(store.connect({ nodeId: bus.id, port: 'out' }, { nodeId: display.id, port: 'in' })).toBe(true)

    expect(store.setDisplayInputMode(display.id, 'bits')).toBe(true)
    expect(store.circuit.wires).toHaveLength(0)
    expect(nodeSpec(display).ins.map(port => port.id)).toEqual(['d', 'c', 'b', 'a'])

    store.undo()
    const restoredDisplay = store.circuit.nodes.find(node => node.id === display.id)!
    expect(restoredDisplay.params?.inputMode).toBe('bus')
    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0].to.port).toBe('in')

    store.redo()
    const redoneDisplay = store.circuit.nodes.find(node => node.id === display.id)!
    expect(redoneDisplay.params?.inputMode).toBe('bits')
    expect(store.circuit.wires).toHaveLength(0)
  })

  it('copies a bus-mode display with its input mode and wire', async () => {
    const store = await loadStore()
    const source = store.addNode('const', 0, 0)
    store.setNodeWidth(source.id, 4)
    const display = store.addNode('display', 220, 0)
    store.setDisplayInputMode(display.id, 'bus')
    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: display.id, port: 'in' })
    store.circuit.selection = { nodes: [source.id, display.id], wires: [] }

    store.duplicateSelection()

    const copy = store.circuit.nodes.find(node => node.type === 'display' && node.id !== display.id)!
    expect(copy.params?.inputMode).toBe('bus')
    expect(store.circuit.wires.some(wire => wire.to.nodeId === copy.id && wire.to.port === 'in')).toBe(true)
  })

  it('drops mismatched wires and restores them with one undo', async () => {
    const store = await loadStore()
    const left = store.addNode('const', 0, 0)
    const right = store.addNode('const', 0, 120)
    const adder = store.addNode('adder', 220, 0)
    store.connect({ nodeId: left.id, port: 'out' }, { nodeId: adder.id, port: 'a' })
    store.connect({ nodeId: right.id, port: 'out' }, { nodeId: adder.id, port: 'b' })
    expect(store.circuit.wires).toHaveLength(2)

    store.setNodeWidth(left.id, 8)

    expect(left.params?.width).toBe(8)
    expect(adder.params?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0].from.nodeId).toBe(right.id)

    store.undo()

    const restored = store.circuit.nodes.find(node => node.id === adder.id)
    const restoredLeft = store.circuit.nodes.find(node => node.id === left.id)
    expect(restored?.params?.width).toBe(4)
    expect(restoredLeft?.params?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(2)
  })

  it('infers an adder width from its operands and blocks conflicting ones', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const adder = store.addNode('adder', 220, 0)
    const bit = store.addNode('switch', 0, 120)

    store.setNodeWidth(wide.id, 8)
    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: adder.id, port: 'a' })).toBe(true)

    expect(adder.params?.width).toBe(8)
    expect(nodeSpec(adder).ins.map(port => portWidth(adder, port.id))).toEqual([8, 8, 1])
    expect(nodeSpec(adder).outs.find(port => port.id === 'sum')?.width).toBe(8)

    expect(store.canConnect({ nodeId: bit.id, port: 'out' }, { nodeId: adder.id, port: 'b' })).toBe(false)
    expect(store.connect({ nodeId: bit.id, port: 'out' }, { nodeId: adder.id, port: 'b' })).toBe(false)
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('lets a merger derive its input width from a wired adder sum', async () => {
    const store = await loadStore()
    const merge = store.addNode('merge', 240, 0)
    const adder = store.addNode('adder', 0, 0)

    expect(store.connect({ nodeId: adder.id, port: 'sum' }, { nodeId: merge.id, port: 'x0' })).toBe(true)

    expect(merge.params).toEqual({
      width: 7,
      inputs: [
        { id: 'x0', width: 4 },
        { id: 'x1', width: 1 },
        { id: 'x2', width: 1 },
        { id: 'x3', width: 1 },
      ],
    })
    expect(adder.params?.width).toBe(4)
    expect(nodeSpec(merge).outs[0].width).toBe(7)

    store.removeWire(store.circuit.wires[0].id)

    expect(merge.params?.width).toBe(4)
    expect(nodeSpec(merge).outs[0].width).toBe(4)
  })

  it('recomputes bus widths after bulk deletion and restores them on undo', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const bit = store.addNode('const', 0, 120)
    const merge = store.addNode('merge', 240, 0)
    const split = store.addNode('split', 480, 0)
    const width = (id: string) => store.circuit.nodes.find(node => node.id === id)?.params?.width
    const mergeParams = () => store.circuit.nodes.find(node => node.id === merge.id)?.params

    store.setNodeWidth(wide.id, 4)
    store.setNodeWidth(bit.id, 1)
    store.setConstantValue(wide.id, '15')
    store.setConstantValue(bit.id, '1')
    store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: merge.id, port: 'x3' })
    store.connect({ nodeId: bit.id, port: 'out' }, { nodeId: merge.id, port: 'x1' })
    store.connect({ nodeId: merge.id, port: 'out' }, { nodeId: split.id, port: 'in' })
    expect([width(wide.id), width(merge.id), width(split.id)]).toEqual([4, 7, 7])

    const feed = store.circuit.wires.find(wire => wire.from.nodeId === wide.id)!
    store.circuit.selection = { nodes: [], wires: [feed.id] }
    store.deleteSelection()

    expect([width(wide.id), width(merge.id), width(split.id)]).toEqual([4, 4, 4])
    expect(mergeParams()?.inputs?.[3]?.width).toBe(1)
    const shiftedBit = nodeSlices(split).find(slice => slice.text === '2')!.id
    const deleted = simulate(store.circuit.nodes, store.circuit.wires, createRuntime(), 0)
    expect(deleted.outs.get(`${merge.id}:out`)).toBe(4n)
    expect(deleted.outs.get(`${split.id}:${shiftedBit}`)).toBe(1n)

    store.undo()

    expect([width(wide.id), width(merge.id), width(split.id)]).toEqual([4, 7, 7])
    expect(mergeParams()?.inputs?.[3]?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(3)
    const restored = simulate(store.circuit.nodes, store.circuit.wires, createRuntime(), 0)
    expect(restored.outs.get(`${merge.id}:out`)).toBe(47n)

    store.redo()

    expect([width(wide.id), width(merge.id), width(split.id)]).toEqual([4, 4, 4])
    const redone = simulate(store.circuit.nodes, store.circuit.wires, createRuntime(), 0)
    expect(redone.outs.get(`${merge.id}:out`)).toBe(4n)
    expect(redone.outs.get(`${split.id}:${shiftedBit}`)).toBe(1n)
  })

  it('lets an operand widen an adder that already feeds a consumer', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const adder = store.addNode('adder', 220, 0)
    const split = store.addNode('split', 480, 0)

    store.setNodeWidth(wide.id, 8)
    expect(store.connect({ nodeId: adder.id, port: 'sum' }, { nodeId: split.id, port: 'in' })).toBe(true)

    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: adder.id, port: 'a' })).toBe(true)

    expect(adder.params?.width).toBe(8)
    expect(split.params?.width).toBe(8)
    expect(store.circuit.wires).toHaveLength(2)

    store.undo()

    expect(store.circuit.nodes.find(node => node.id === adder.id)?.params?.width).toBe(4)
    expect(store.circuit.nodes.find(node => node.id === split.id)?.params?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('prunes a fixed-width consumer when an operand widens the adder', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const adder = store.addNode('adder', 220, 0)
    const sink = store.addNode('adder', 480, 0)
    const bit = store.addNode('const', 480, 160)

    store.setNodeWidth(wide.id, 8)
    store.connect({ nodeId: bit.id, port: 'out' }, { nodeId: sink.id, port: 'b' })
    expect(store.connect({ nodeId: adder.id, port: 'sum' }, { nodeId: sink.id, port: 'a' })).toBe(true)
    expect(store.circuit.wires).toHaveLength(2)

    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: adder.id, port: 'a' })).toBe(true)

    expect(adder.params?.width).toBe(8)
    expect(store.circuit.wires).toHaveLength(2)
    expect(store.circuit.wires.some(wire => wire.from.nodeId === adder.id)).toBe(false)

    store.undo()

    expect(store.circuit.nodes.find(node => node.id === adder.id)?.params?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(2)
    expect(store.circuit.wires.some(wire => wire.from.nodeId === adder.id)).toBe(true)
  })

  it('ignores manual width changes on auto-derived parts', async () => {
    const store = await loadStore()
    const adder = store.addNode('adder', 0, 0)
    const split = store.addNode('split', 0, 120)

    store.setNodeWidth(adder.id, 8)
    store.setNodeWidth(split.id, 2)

    expect(adder.params?.width).toBe(4)
    expect(split.params?.width).toBe(4)
    expect(nodeSpec(split).outs).toHaveLength(4)
  })

  it('follows a splitter source width and trims its slices', async () => {
    const store = await loadStore()
    const source = store.addNode('const', 0, 0)
    const split = store.addNode('split', 180, 0)
    const merge = store.addNode('merge', 360, 0)

    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: split.id, port: 'in' })
    store.setNodeWidth(source.id, 2)

    expect(split.params?.width).toBe(2)
    expect(nodeFrame(split).h).toBe(12 * 2 + 24 + 16)

    expect(store.connect({ nodeId: split.id, port: 'y2' }, { nodeId: merge.id, port: 'x2' })).toBe(true)
    expect(store.circuit.wires).toHaveLength(2)

    store.setNodeWidth(source.id, 1)

    expect(split.params?.width).toBe(1)
    expect(split.params?.slices?.map(slice => slice.text)).toEqual(['0'])
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('edits slices, resizes ports and prunes wires in one undo', async () => {
    const store = await loadStore()
    const split = store.addNode('split', 0, 0)
    const lamp = store.addNode('lamp', 300, 0)

    store.connect({ nodeId: split.id, port: 'y0' }, { nodeId: lamp.id, port: 'a' })
    expect(store.circuit.wires).toHaveLength(1)

    expect(
      store.setNodeSlices(split.id, [
        { id: 'y0', text: '2:0' },
        { id: 'y1', text: '3' },
      ]),
    ).toBe(true)

    expect(nodeSpec(split).outs.map(port => port.id)).toEqual(['y1', 'y0'])
    expect(nodeSpec(split).outs.map(port => port.width)).toEqual([1, 3])
    expect(nodeSpec(split).outs.map(port => port.label)).toEqual(['[3]', '[2:0]'])
    expect(store.circuit.wires).toHaveLength(0)

    store.undo()

    const restored = store.circuit.nodes.find(node => node.id === split.id)
    expect(nodeSpec(restored!).outs.map(port => port.width)).toEqual([1, 1, 1, 1])
    expect(store.circuit.wires).toHaveLength(1)
  })

  it('adds and removes merger inputs with one undo per edit', async () => {
    const store = await loadStore()
    const merge = store.addNode('merge', 0, 0)

    expect(store.addMergeInput(merge.id)).toBe(true)
    expect(merge.params?.inputs?.map(input => input.id)).toEqual(['x0', 'x1', 'x2', 'x3', 'x4'])
    expect(merge.params?.width).toBe(5)

    expect(store.removeMergeInput(merge.id, 2)).toBe(true)
    expect(merge.params?.inputs?.map(input => input.id)).toEqual(['x0', 'x1', 'x3', 'x4'])
    expect(merge.params?.width).toBe(4)

    store.undo()

    const restored = () => store.circuit.nodes.find(node => node.id === merge.id)!
    expect(restored().params?.inputs?.map(input => input.id)).toEqual(['x0', 'x1', 'x2', 'x3', 'x4'])

    for (let index = 0; index < 4; index += 1) {
      expect(store.removeMergeInput(merge.id, 0)).toBe(true)
    }
    expect(restored().params?.inputs).toHaveLength(1)
    expect(store.removeMergeInput(merge.id, 0)).toBe(false)
  })

  it('prunes a fixed-width consumer when a merger input narrows', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const seven = store.addNode('const', 0, 160)
    const merge = store.addNode('merge', 240, 0)
    const sink = store.addNode('adder', 480, 0)

    store.setNodeWidth(wide.id, 4)
    store.setNodeWidth(seven.id, 7)
    expect(store.connect({ nodeId: seven.id, port: 'out' }, { nodeId: sink.id, port: 'a' })).toBe(true)
    expect(sink.params?.width).toBe(7)
    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: merge.id, port: 'x0' })).toBe(true)
    expect(store.connect({ nodeId: merge.id, port: 'out' }, { nodeId: sink.id, port: 'b' })).toBe(true)
    expect(merge.params?.width).toBe(7)
    expect(store.circuit.wires).toHaveLength(3)

    const feed = store.circuit.wires.find(wire => wire.from.nodeId === wide.id)
    store.removeWire(feed!.id)

    expect(merge.params?.width).toBe(4)
    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0].from.nodeId).toBe(seven.id)

    store.undo()

    const restoredMerge = store.circuit.nodes.find(node => node.id === merge.id)
    expect(restoredMerge?.params?.width).toBe(7)
    expect(store.circuit.wires).toHaveLength(3)
  })

  it('places merger inputs at explicit start bits and keeps them across width changes', async () => {
    const store = await loadStore()
    const merge = store.addNode('merge', 0, 0)
    const source = store.addNode('const', 0, 160)

    expect(store.setMergeInputStart(merge.id, 0, '3')).toBe(true)
    expect(merge.params).toEqual({
      width: 4,
      inputs: [
        { id: 'x0', width: 1, start: 3 },
        { id: 'x1', width: 1 },
        { id: 'x2', width: 1 },
        { id: 'x3', width: 1 },
      ],
    })
    expect(nodeSpec(merge).ins[0].label).toBe('[3]')
    expect(nodeSpec(merge).outs[0].width).toBe(4)

    store.setNodeWidth(source.id, 2)
    expect(store.connect({ nodeId: source.id, port: 'out' }, { nodeId: merge.id, port: 'x0' })).toBe(true)

    expect(merge.params?.inputs?.[0]).toEqual({ id: 'x0', width: 2, start: 3 })
    expect(merge.params?.width).toBe(5)
    expect(nodeSpec(merge).ins[0].label).toBe('[4:3]')

    expect(store.setMergeInputStart(merge.id, 0, '')).toBe(true)
    expect(merge.params).toEqual({
      width: 5,
      inputs: [
        { id: 'x0', width: 2 },
        { id: 'x1', width: 1 },
        { id: 'x2', width: 1 },
        { id: 'x3', width: 1 },
      ],
    })
  })

  it('keeps a merger consumer when an upstream widens and drops conflicting starts', async () => {
    const store = await loadStore()
    const source = store.addNode('const', 0, 0)
    const merge = store.addNode('merge', 240, 0)
    const split = store.addNode('split', 480, 0)

    store.removeMergeInput(merge.id, 3)
    store.removeMergeInput(merge.id, 2)
    store.setNodeWidth(source.id, 3)
    expect(store.connect({ nodeId: source.id, port: 'out' }, { nodeId: merge.id, port: 'x0' })).toBe(true)
    expect(store.setMergeInputStart(merge.id, 0, '4')).toBe(true)
    expect(store.setMergeInputStart(merge.id, 1, '8')).toBe(true)
    expect(store.connect({ nodeId: merge.id, port: 'out' }, { nodeId: split.id, port: 'in' })).toBe(true)

    expect(merge.params?.width).toBe(9)
    expect(split.params?.width).toBe(9)
    expect(store.circuit.wires).toHaveLength(2)

    store.setNodeWidth(source.id, 6)

    expect(merge.params?.inputs?.[0]).toEqual({ id: 'x0', width: 6, start: 4 })
    expect(merge.params?.inputs?.[1]?.start).toBeUndefined()
    expect(merge.params?.width).toBe(10)
    expect(split.params?.width).toBe(10)
    expect(store.circuit.wires).toHaveLength(2)
    expect(store.circuit.wires.some(wire => wire.from.nodeId === merge.id)).toBe(true)

    store.undo()

    const restoredMerge = store.circuit.nodes.find(node => node.id === merge.id)!
    expect(restoredMerge.params?.inputs?.[1]).toEqual({ id: 'x1', width: 1, start: 8 })
    expect(restoredMerge.params?.width).toBe(9)
    expect(store.circuit.nodes.find(node => node.id === split.id)?.params?.width).toBe(9)
    expect(store.circuit.wires).toHaveLength(2)
  })

  it('rejects overlapping or overflowing merger start bits in one undo', async () => {
    const store = await loadStore()
    const merge = store.addNode('merge', 0, 0)

    expect(store.setMergeInputStart(merge.id, 0, '2')).toBe(true)
    expect(store.setMergeInputStart(merge.id, 1, '2')).toBe(false)
    expect(store.setMergeInputStart(merge.id, 1, '0')).toBe(true)
    expect(merge.params?.width).toBe(4)
    expect(store.setMergeInputStart(merge.id, 1, '64')).toBe(false)
    expect(store.setMergeInputStart(merge.id, 0, '[0:2]')).toBe(false)

    store.undo()

    expect(store.circuit.nodes[0].params?.inputs?.map(input => input.start)).toEqual([
      2,
      undefined,
      undefined,
      undefined,
    ])
  })

  it('rejects a merger connection that would exceed 64 bits', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)
    const merge = store.addNode('merge', 240, 0)

    store.setNodeWidth(wide.id, 64)

    expect(store.canConnect({ nodeId: wide.id, port: 'out' }, { nodeId: merge.id, port: 'x0' })).toBe(false)
    expect(store.connect({ nodeId: wide.id, port: 'out' }, { nodeId: merge.id, port: 'x0' })).toBe(false)
    expect(store.circuit.wires).toHaveLength(0)
  })

  it('trims slices when an upstream width shrinks', async () => {
    const store = await loadStore()
    const source = store.addNode('const', 0, 0)
    const split = store.addNode('split', 180, 0)

    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: split.id, port: 'in' })
    store.setNodeSlices(split.id, [
      { id: 'y0', text: '3:0' },
      { id: 'y1', text: '3' },
    ])
    store.setNodeWidth(source.id, 2)

    const slices = split.params?.slices
    expect(split.params?.width).toBe(2)
    expect(slices?.map(slice => slice.text)).toEqual(['1:0'])
    expect(nodeSpec(split).outs.map(port => port.width)).toEqual([2])
  })

  it('drops wires when a width shrink replaces every splitter port', async () => {
    const store = await loadStore()
    const source = store.addNode('const', 0, 0)
    const split = store.addNode('split', 180, 0)
    const lamp = store.addNode('lamp', 360, 0)

    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: split.id, port: 'in' })
    store.setNodeSlices(split.id, [{ id: 'y0', text: '1' }])
    store.connect({ nodeId: split.id, port: 'y0' }, { nodeId: lamp.id, port: 'a' })
    store.setNodeWidth(source.id, 1)

    expect(store.circuit.wires).toHaveLength(1)
    expect(store.circuit.wires[0]).toMatchObject({
      from: { nodeId: source.id, port: 'out' },
      to: { nodeId: split.id, port: 'in' },
    })
    expect(store.circuit.wires.some(wire => wire.from.nodeId === split.id)).toBe(false)
    expect(split.params?.slices?.map(slice => slice.id)).not.toContain('y0')
    expect(nodeSpec(split).outs).toHaveLength(1)
  })

  it('clamps widths and masks constant values', async () => {
    const store = await loadStore()
    const wide = store.addNode('const', 0, 0)

    store.setNodeWidth(wide.id, 100)
    expect(wide.params?.width).toBe(64)

    store.setConstantValue(wide.id, '18446744073709551615')
    expect(wide.params?.value).toBe('18446744073709551615')

    store.setConstantValue(wide.id, '18446744073709551616')
    expect(wide.params?.value).toBe('0')

    store.setConstantValue(wide.id, 'not-a-number')
    expect(wide.params?.value).toBe('0')

    store.setConstantValue(wide.id, '31')
    store.setNodeWidth(wide.id, 4)
    expect(wide.params?.value).toBe('15')
  })

  it('parses 0x/0b constants, ignores invalid text, and switches radix', async () => {
    const store = await loadStore()
    const node = store.addNode('const', 0, 0)

    store.setNodeWidth(node.id, 8)
    store.setConstantValue(node.id, '0xFF')
    expect(node.params?.value).toBe('255')
    store.setConstantValue(node.id, '0b1010')
    expect(node.params?.value).toBe('10')
    store.setConstantValue(node.id, '0xZZ')
    expect(node.params?.value).toBe('10')

    expect(node.params?.radix).toBeUndefined()
    store.setConstRadix(node.id, 'hex')
    expect(node.params?.radix).toBe('hex')
    store.undo()
    const restored = store.circuit.nodes.find(item => item.id === node.id)
    expect(restored?.params?.radix).toBeUndefined()
  })

  it('copies params independently when duplicating', async () => {
    const store = await loadStore()
    const original = store.addNode('const', 0, 0)
    store.setConstantValue(original.id, '9')

    store.duplicateSelection()
    const duplicate = store.circuit.nodes[1]
    expect(duplicate.params).toEqual({ width: 4, value: '9' })

    duplicate.params!.value = '3'
    expect(original.params?.value).toBe('9')
  })
})

describe('device settings', () => {
  it('only accepts standard clock rates and keeps undo history', async () => {
    const store = await loadStore()
    const clock = store.addNode('clock', 0, 0)
    expect(clock.freq).toBe(1)

    store.setClockFreq(clock.id, '2')
    expect(clock.freq).toBe(2)

    store.setClockFreq(clock.id, 3)
    expect(clock.freq).toBe(2)

    const gate = store.addNode('and', 0, 0)
    store.setClockFreq(gate.id, 4)
    expect(gate.freq).toBeUndefined()

    store.undo()
    store.undo()
    const restored = store.circuit.nodes.find(node => node.id === clock.id)
    expect(restored?.freq).toBe(1)
  })
})

describe('circuit checks', () => {
  it('keeps check results in step with canvas edits', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const gate = store.addNode('and', 200, 0)
    const lamp = store.addNode('lamp', 400, 0)

    expect(store.checks.value.filter(issue => issue.code === 'undriven-input')).toHaveLength(3)

    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: gate.id, port: 'a' })
    expect(store.checks.value.map(issue => issue.code).sort()).toEqual([
      'dangling-output',
      'undriven-input',
      'undriven-input',
    ])

    store.connect({ nodeId: gate.id, port: 'out' }, { nodeId: lamp.id, port: 'a' })
    const remaining = store.checks.value
    expect(remaining).toHaveLength(1)
    expect(remaining[0]).toMatchObject({
      code: 'undriven-input',
      nodeIds: [gate.id],
      port: 'b',
    })

    store.undo()
    expect(store.checks.value).toHaveLength(3)
  })

  it('reports issues inside a module scope after encapsulation', async () => {
    const store = await loadStore()
    const source = store.addNode('switch', 0, 0)
    const gate = store.addNode('and', 200, 0)
    const lamp = store.addNode('lamp', 400, 0)
    store.connect({ nodeId: source.id, port: 'out' }, { nodeId: gate.id, port: 'a' })
    store.connect({ nodeId: gate.id, port: 'out' }, { nodeId: lamp.id, port: 'a' })

    store.circuit.selection = { nodes: [gate.id], wires: [] }
    const module = store.encapsulateSelection('HalfGate')

    expect(module).not.toBeNull()
    const scoped = store.checks.value.filter(issue => issue.scope[0] === module!.id)
    expect(scoped).toHaveLength(1)
    expect(scoped[0]).toMatchObject({
      code: 'undriven-input',
      port: 'b',
      scopeName: 'HalfGate',
    })

    store.enterModule(module!.id)
    expect(store.checks.value.filter(issue => issue.scope.length === 0)).toHaveLength(0)
  })
})
