import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flattenCircuit } from '../../src/circuit/modules'
import { parseCircuit, serializeCircuit } from '../../src/circuit/persist'
import { nodeSpec, portWidth, portsMatch } from '../../src/circuit/specs'
import { advance, createRuntime, simulate } from '../../src/circuit/simulate'
import type { CircuitNode, ModuleDefinition, Signal, Wire } from '../../src/types'
import { createMemoryStorage } from './storage'

function node(id: string, type: CircuitNode['type'], value: 0 | 1 = 0): CircuitNode {
  return { id, type, x: 0, y: 0, value }
}

function wire(id: string, fromId: string, fromPort: string, toId: string, toPort: string): Wire {
  return { id, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: toPort } }
}

function fullAdderModule(): ModuleDefinition {
  return {
    id: 'full-adder',
    name: 'FullAdder',
    ports: [
      { id: 'a', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'x1', port: 'a' }, { nodeId: 'a1', port: 'a' }] },
      { id: 'b', name: 'B', dir: 'in', width: 1, targets: [{ nodeId: 'x1', port: 'b' }, { nodeId: 'a1', port: 'b' }] },
      { id: 'cin', name: 'CIN', dir: 'in', width: 1, targets: [{ nodeId: 'x2', port: 'b' }, { nodeId: 'a2', port: 'b' }] },
      { id: 'sum', name: 'SUM', dir: 'out', width: 1, source: { nodeId: 'x2', port: 'out' } },
      { id: 'cout', name: 'COUT', dir: 'out', width: 1, source: { nodeId: 'or', port: 'out' } },
    ],
    body: {
      nodes: [node('x1', 'xor'), node('x2', 'xor'), node('a1', 'and'), node('a2', 'and'), node('or', 'or')],
      wires: [
        wire('w1', 'x1', 'out', 'x2', 'a'),
        wire('w2', 'x1', 'out', 'a2', 'a'),
        wire('w3', 'a1', 'out', 'or', 'a'),
        wire('w4', 'a2', 'out', 'or', 'b'),
      ],
      groups: [],
      folds: [],
    },
  }
}

function dffModule(): ModuleDefinition {
  return {
    id: 'register-bit',
    name: 'RegisterBit',
    ports: [
      { id: 'd', name: 'D', dir: 'in', width: 1, targets: [{ nodeId: 'ff', port: 'd' }] },
      { id: 'clk', name: 'CLK', dir: 'in', width: 1, targets: [{ nodeId: 'ff', port: 'clk' }] },
      { id: 'q', name: 'Q', dir: 'out', width: 1, source: { nodeId: 'ff', port: 'q' } },
    ],
    body: { nodes: [node('ff', 'dff')], wires: [], groups: [], folds: [] },
  }
}

function value(result: { outs: Map<string, Signal> }, key: string): bigint {
  return result.outs.get(key) ?? -1n
}

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('localStorage', createMemoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('module specs and flattening', () => {
  it('derives ordered ports, dimensions, labels, and widths from the definition', () => {
    const definition = fullAdderModule()
    const instance: CircuitNode = { id: 'fa', type: 'module', moduleId: definition.id, x: 0, y: 0, value: 0 }

    const spec = nodeSpec(instance, [definition])

    expect(spec.name).toBe('FullAdder')
    expect(spec.width).toBe(128)
    expect(spec.height).toBe(76)
    expect(spec.ins.map(port => port.id)).toEqual(['a', 'b', 'cin'])
    expect(spec.outs.map(port => port.id)).toEqual(['sum', 'cout'])
    expect(spec.ins.map(port => port.label)).toEqual(['A', 'B', 'CIN'])
    expect(portWidth(instance, 'sum', [definition])).toBe(1)
    expect(portsMatch(instance, 'cout', node('lamp', 'lamp'), 'a', [definition])).toBe(true)
  })

  it('fans one module input out to every internal target', () => {
    const definition = fullAdderModule()
    const instance: CircuitNode = { id: 'fa', type: 'module', moduleId: definition.id, x: 200, y: 0, value: 0 }
    const flattened = flattenCircuit(
      [node('a', 'switch', 1), instance],
      [wire('wa', 'a', 'out', 'fa', 'a')],
      [definition],
    )

    expect(flattened.nodes).toHaveLength(6)
    expect(flattened.wires).toHaveLength(6)
    const source = flattened.rootWireSources.get('wa')!
    const fanout = flattened.wires.filter(item => item.from.nodeId === source.nodeId && item.from.port === source.port)
    expect(fanout).toHaveLength(2)
    expect(new Set(fanout.map(item => item.to.nodeId)).size).toBe(2)
  })
})

describe('hierarchical simulation', () => {
  it('simulates a full adder and projects root input/output signals', () => {
    const definition = fullAdderModule()
    const instance: CircuitNode = { id: 'fa', type: 'module', moduleId: definition.id, x: 200, y: 0, value: 0 }
    const nodes = [node('a', 'switch', 1), node('b', 'switch'), node('cin', 'switch', 1), instance]
    const wires = [
      wire('wa', 'a', 'out', 'fa', 'a'),
      wire('wb', 'b', 'out', 'fa', 'b'),
      wire('wc', 'cin', 'out', 'fa', 'cin'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0, [definition])

    expect(result.ins.get('fa:a')).toBe(1n)
    expect(result.ins.get('fa:b')).toBe(0n)
    expect(result.ins.get('fa:cin')).toBe(1n)
    expect(value(result, 'fa:sum')).toBe(0n)
    expect(value(result, 'fa:cout')).toBe(1n)
    expect(result.wires.get('wa')).toBe(1n)
  })

  it('keeps cached module topology in sync with body switch values', () => {
    const definition: ModuleDefinition = {
      id: 'constant-bit',
      name: 'ConstantBit',
      ports: [
        { id: 'out', name: 'OUT', dir: 'out', width: 1, source: { nodeId: 'source', port: 'out' } },
      ],
      body: { nodes: [node('source', 'switch')], wires: [], groups: [], folds: [] },
    }
    const instance: CircuitNode = { id: 'bit', type: 'module', moduleId: definition.id, x: 0, y: 0, value: 0 }
    const runtime = createRuntime()

    expect(value(simulate([instance], [], runtime, 0, [definition]), 'bit:out')).toBe(0n)
    definition.body.nodes[0].value = 1
    expect(value(simulate([instance], [], runtime, 1, [definition]), 'bit:out')).toBe(1n)
    definition.body.nodes[0].x = 500
    expect(value(simulate([instance], [], runtime, 2, [definition]), 'bit:out')).toBe(1n)
  })

  it('keeps two module instances electrically independent', () => {
    const definition = fullAdderModule()
    const first: CircuitNode = { id: 'fa1', type: 'module', moduleId: definition.id, x: 200, y: 0, value: 0 }
    const second: CircuitNode = { id: 'fa2', type: 'module', moduleId: definition.id, x: 400, y: 0, value: 0 }
    const nodes = [
      node('a1', 'switch', 1), node('b1', 'switch', 1), node('c1', 'switch'),
      node('a2', 'switch'), node('b2', 'switch', 1), node('c2', 'switch'), first, second,
    ]
    const wires = [
      wire('w1', 'a1', 'out', 'fa1', 'a'), wire('w2', 'b1', 'out', 'fa1', 'b'), wire('w3', 'c1', 'out', 'fa1', 'cin'),
      wire('w4', 'a2', 'out', 'fa2', 'a'), wire('w5', 'b2', 'out', 'fa2', 'b'), wire('w6', 'c2', 'out', 'fa2', 'cin'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0, [definition])

    expect(value(result, 'fa1:sum')).toBe(0n)
    expect(value(result, 'fa1:cout')).toBe(1n)
    expect(value(result, 'fa2:sum')).toBe(1n)
    expect(value(result, 'fa2:cout')).toBe(0n)
  })

  it('isolates sequential state per module instance', () => {
    const definition = dffModule()
    const first: CircuitNode = { id: 'r1', type: 'module', moduleId: definition.id, x: 200, y: 0, value: 0 }
    const second: CircuitNode = { id: 'r2', type: 'module', moduleId: definition.id, x: 400, y: 0, value: 0 }
    const d1 = node('d1', 'switch', 1)
    const d2 = node('d2', 'switch')
    const clk = node('clk', 'clock')
    const nodes = [d1, d2, clk, first, second]
    const wires = [
      wire('w1', 'd1', 'out', 'r1', 'd'), wire('w2', 'clk', 'out', 'r1', 'clk'),
      wire('w3', 'd2', 'out', 'r2', 'd'), wire('w4', 'clk', 'out', 'r2', 'clk'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0, [definition])
    expect(value(result, 'r1:q')).toBe(0n)
    expect(value(result, 'r2:q')).toBe(0n)

    result = advance(nodes, wires, runtime, 500, [definition])
    expect(value(result, 'r1:q')).toBe(1n)
    expect(value(result, 'r2:q')).toBe(0n)

    nodes.unshift(node('unrelated', 'lamp'))
    result = advance(nodes, wires, runtime, 700, [definition])
    expect(value(result, 'r1:q')).toBe(1n)
    expect(value(result, 'r2:q')).toBe(0n)

    d1.value = 0
    d2.value = 1
    advance(nodes, wires, runtime, 1000, [definition])
    result = advance(nodes, wires, runtime, 1500, [definition])
    expect(value(result, 'r1:q')).toBe(0n)
    expect(value(result, 'r2:q')).toBe(1n)
  })

  it('keeps root sequential state when module instances are added or removed', () => {
    const d = node('d', 'switch', 1)
    const clk = node('clk', 'clock')
    const ff = node('ff', 'dff')
    const nodes = [d, clk, ff]
    const wires = [wire('wd', 'd', 'out', 'ff', 'd'), wire('wc', 'clk', 'out', 'ff', 'clk')]
    const runtime = createRuntime()

    expect(value(advance(nodes, wires, runtime, 0), 'ff:q')).toBe(0n)
    expect(value(advance(nodes, wires, runtime, 500), 'ff:q')).toBe(1n)

    d.value = 0
    nodes.push({ id: 'fa', type: 'module', moduleId: 'full-adder', x: 200, y: 0, value: 0 })
    expect(value(advance(nodes, wires, runtime, 700, [fullAdderModule()]), 'ff:q')).toBe(1n)

    nodes.pop()
    expect(value(advance(nodes, wires, runtime, 1000), 'ff:q')).toBe(1n)
    expect(runtime.ffQ.ff).toBe(1)
  })

  it('builds a four-bit adder from four one-bit full-adder instances', () => {
    const definition = fullAdderModule()
    const instances: CircuitNode[] = Array.from({ length: 4 }, (_, index) => ({
      id: `fa${index}`, type: 'module', moduleId: definition.id, x: 200 + index * 180, y: 0, value: 0,
    }))
    const a = Array.from({ length: 4 }, (_, index) => node(`a${index}`, 'switch', index < 2 ? 1 : 0))
    const b = Array.from({ length: 4 }, (_, index) => node(`b${index}`, 'switch', index === 0 ? 1 : 0))
    const cin: CircuitNode = { ...node('cin', 'const'), params: { width: 1, value: '0' } }
    const nodes = [...a, ...b, cin, ...instances]
    const wires: Wire[] = []
    for (let index = 0; index < 4; index += 1) {
      wires.push(wire(`wa${index}`, `a${index}`, 'out', `fa${index}`, 'a'))
      wires.push(wire(`wb${index}`, `b${index}`, 'out', `fa${index}`, 'b'))
      if (index === 0) wires.push(wire('cin', 'cin', 'out', 'fa0', 'cin'))
      else wires.push(wire(`carry${index}`, `fa${index - 1}`, 'cout', `fa${index}`, 'cin'))
    }

    const result = simulate(nodes, wires, createRuntime(), 0, [definition])

    // 0011 + 0001 = 0100
    expect([0, 1, 2, 3].map(index => value(result, `fa${index}:sum`))).toEqual([0n, 0n, 1n, 0n])
    expect(value(result, 'fa3:cout')).toBe(0n)
  })
})

describe('module persistence', () => {
  it('round-trips module definitions and root instances', () => {
    const definition = fullAdderModule()
    const instance: CircuitNode = { id: 'fa', type: 'module', moduleId: definition.id, x: 120, y: 40, value: 0 }
    const parsed = parseCircuit(serializeCircuit([instance], [], [], [], [definition]))

    expect(parsed.modules).toEqual([definition])
    expect(parsed.nodes).toEqual([instance])
  })

  it('rejects root instances whose module is missing', () => {
    const text = JSON.stringify({
      nodes: [{ id: 'fa', type: 'module', moduleId: 'missing', x: 0, y: 0, value: 0 }],
      wires: [],
    })

    expect(() => parseCircuit(text)).toThrow('missing module')
  })

  it('rejects nested module instances', () => {
    const definition = fullAdderModule()
    definition.body.nodes.push({ id: 'nested', type: 'module', moduleId: 'full-adder', x: 0, y: 0, value: 0 })

    expect(() => parseCircuit(serializeCircuit([], [], [], [], [definition]))).toThrow('nested module')
  })

  it('rejects module ports that target a missing body input', () => {
    const definition = fullAdderModule()
    definition.ports[0] = { id: 'a', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'missing', port: 'a' }] }

    expect(() => parseCircuit(serializeCircuit([], [], [], [], [definition]))).toThrow('invalid module port targets')
  })

  it('rejects internal wires that drive a module input target', () => {
    const definition = fullAdderModule()
    definition.body.wires.push(wire('bad', 'x2', 'out', 'x1', 'a'))

    expect(() => parseCircuit(serializeCircuit([], [], [], [], [definition]))).toThrow('invalid module port targets')
  })
})

describe('module store workflow', () => {
  async function loadStore() {
    return import('../../src/circuit/store')
  }

  async function createHalfAdderSelection() {
    const store = await loadStore()
    const a = store.addNode('switch', 0, 0)
    const b = store.addNode('switch', 0, 80)
    const xor = store.addNode('xor', 120, 0)
    const and = store.addNode('and', 120, 80)
    const sum = store.addNode('lamp', 260, 0)
    const carry = store.addNode('lamp', 260, 80)
    store.connect({ nodeId: a.id, port: 'out' }, { nodeId: xor.id, port: 'a' })
    store.connect({ nodeId: a.id, port: 'out' }, { nodeId: and.id, port: 'a' })
    store.connect({ nodeId: b.id, port: 'out' }, { nodeId: xor.id, port: 'b' })
    store.connect({ nodeId: b.id, port: 'out' }, { nodeId: and.id, port: 'b' })
    store.connect({ nodeId: xor.id, port: 'out' }, { nodeId: sum.id, port: 'a' })
    store.connect({ nodeId: and.id, port: 'out' }, { nodeId: carry.id, port: 'a' })
    store.circuit.selection = { nodes: [xor.id, and.id], wires: [] }
    return { store, a, b, xor, and, sum, carry }
  }

  it('encapsulates a selection, infers fan-in ports, and rewires the root', async () => {
    const { store, xor, and } = await createHalfAdderSelection()

    const definition = store.encapsulateSelection('HalfAdder')

    expect(definition).not.toBeNull()
    expect(store.circuit.modules).toHaveLength(1)
    expect(store.circuit.nodes).toHaveLength(5)
    expect(store.circuit.nodes.some(item => item.id === xor.id || item.id === and.id)).toBe(false)
    expect(store.circuit.wires).toHaveLength(4)
    expect(definition?.body.nodes.map(item => item.type)).toEqual(['xor', 'and'])
    expect(definition?.ports.filter(port => port.dir === 'in').map(port => port.targets.length)).toEqual([2, 2])
    expect(definition?.ports.filter(port => port.dir === 'out').map(port => port.name)).toEqual(['OUT', 'OUT2'])

    store.circuit.nodes[0].value = 1
    const rootB = store.circuit.nodes[1]
    rootB.value = 1
    const result = simulate(store.circuit.nodes, store.circuit.wires, createRuntime(), 0, store.circuit.modules)
    const instance = store.circuit.nodes.find(item => item.type === 'module')!
    expect(value(result, `${instance.id}:out0`)).toBe(0n)
    expect(value(result, `${instance.id}:out1`)).toBe(1n)
  })

  it('undoes and redoes module creation as one history step', async () => {
    const { store, xor, and } = await createHalfAdderSelection()
    store.encapsulateSelection('HalfAdder')

    store.undo()

    expect(store.circuit.modules).toEqual([])
    expect(store.circuit.nodes.some(item => item.id === xor.id || item.id === and.id)).toBe(true)
    expect(store.circuit.wires).toHaveLength(6)

    store.redo()

    expect(store.circuit.modules).toHaveLength(1)
    expect(store.circuit.nodes).toHaveLength(5)
    expect(store.circuit.wires).toHaveLength(4)
  })

  it('drills into a module, protects boundary ports, and edits only its body', async () => {
    const { store } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!
    const rootNodes = store.circuit.nodes.length

    expect(store.enterModule(definition.id)).toBe(true)
    expect(store.isModuleScope()).toBe(true)
    expect(store.circuit.nodes).toHaveLength(2)
    expect(store.isBoundaryNode(store.circuit.nodes[0].id)).toBe(true)
    store.removeNode(store.circuit.nodes[0].id)
    expect(store.circuit.nodes).toHaveLength(2)
    expect(store.connect(
      { nodeId: store.circuit.nodes[0].id, port: 'out' },
      { nodeId: store.circuit.nodes[1].id, port: 'a' },
    )).toBe(false)
    expect(store.circuit.wires).toHaveLength(0)

    store.addNode('lamp', 300, 0)
    expect(store.circuit.nodes).toHaveLength(3)
    expect(store.activeModule()?.body.nodes).toHaveLength(3)

    expect(store.exitModule()).toBe(true)
    expect(store.circuit.nodes).toHaveLength(rootNodes)
    expect(store.circuit.modules[0].body.nodes).toHaveLength(3)
  })

  it('does not cut protected boundary nodes or replace the clipboard', async () => {
    const { store } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!
    const instance = store.circuit.nodes.find(node => node.type === 'module')!
    store.circuit.selection = { nodes: [instance.id], wires: [] }
    store.copySelection()
    expect(store.clipboardState.hasData).toBe(true)

    expect(store.enterModule(definition.id)).toBe(true)
    const boundary = store.circuit.nodes[0]
    store.circuit.selection = { nodes: [boundary.id], wires: [] }
    store.cutSelection()
    store.deleteSelection()
    expect(store.circuit.nodes.map(node => node.id)).toContain(boundary.id)
    expect(store.clipboardState.hasData).toBe(true)

    expect(store.exitModule()).toBe(true)
    const rootNodeCount = store.circuit.nodes.length
    store.pasteClipboard()
    expect(store.circuit.nodes).toHaveLength(rootNodeCount + 1)
  })

  it('renames a shared module and its ports across instances with undo and persistence', async () => {
    const { store } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!
    const second = store.addModuleInstance(definition.id, 400, 0)!

    expect(store.setModuleName(definition.id, 'AdderCore')).toBe(true)
    store.undo()
    expect(store.circuit.modules[0].name).toBe('HalfAdder')
    store.redo()
    expect(store.circuit.modules[0].name).toBe('AdderCore')
    expect(store.setModulePortName(definition.id, 'in0', 'A_IN')).toBe(true)
    expect(store.setModulePortName(definition.id, 'in1', 'B_IN')).toBe(true)
    expect(store.setModulePortName(definition.id, 'out0', 'SUM')).toBe(true)
    expect(store.setModulePortName(definition.id, 'out1', 'CARRY')).toBe(true)

    for (const instance of store.circuit.nodes.filter(item => item.type === 'module')) {
      const spec = nodeSpec(instance, store.circuit.modules)
      expect(spec.name).toBe('AdderCore')
      expect(spec.ins.map(port => port.label)).toEqual(['A_IN', 'B_IN'])
      expect(spec.outs.map(port => port.label)).toEqual(['SUM', 'CARRY'])
    }
    expect(second.moduleId).toBe(definition.id)

    store.undo()
    expect(store.circuit.modules[0].ports.find(port => port.id === 'out1')?.name).toBe('OUT2')
    store.undo()
    expect(store.circuit.modules[0].ports.find(port => port.id === 'out0')?.name).toBe('OUT')
    store.redo()
    expect(store.circuit.modules[0].ports.find(port => port.id === 'out0')?.name).toBe('SUM')
    store.redo()
    expect(store.circuit.modules[0].ports.find(port => port.id === 'out1')?.name).toBe('CARRY')

    expect(store.setModuleName(definition.id, '   ')).toBe(false)
    expect(store.setModulePortName(definition.id, 'in0', '')).toBe(false)
    expect(store.setModulePortName(definition.id, 'missing', 'X')).toBe(false)
    expect(store.circuit.modules[0].name).toBe('AdderCore')
    expect(store.circuit.modules[0].ports.find(port => port.id === 'in0')?.name).toBe('A_IN')

    const data = store.exportCircuitData()
    const parsed = parseCircuit(serializeCircuit(data.nodes, data.wires, data.groups ?? [], data.folds ?? [], data.modules ?? []))
    expect(parsed.modules?.[0].name).toBe('AdderCore')
    expect(parsed.modules?.[0].ports.map(port => port.name)).toEqual(['A_IN', 'B_IN', 'SUM', 'CARRY'])
    expect(parsed.nodes.filter(item => item.type === 'module')).toHaveLength(2)
  })

  it('previews encapsulation without mutating the circuit', async () => {
    const { store } = await createHalfAdderSelection()
    const before = JSON.stringify(store.exportCircuitData())

    const preview = store.previewEncapsulation('HalfAdder')

    expect(preview).toMatchObject({
      nodeCount: 2,
      internalWireCount: 0,
      boundaryWireCount: 6,
      inputCount: 2,
      outputCount: 2,
    })
    expect(preview?.ports.map(port => port.name)).toEqual(['A', 'B', 'OUT', 'OUT2'])
    expect(JSON.stringify(store.exportCircuitData())).toBe(before)

    const definition = store.encapsulateSelection('HalfAdder')
    expect(preview?.ports).toEqual(definition?.ports)
  })

  it('rejects encapsulation when inferred ports exceed the persisted limit', async () => {
    const store = await loadStore()
    const selected: string[] = []
    for (let index = 0; index < 65; index += 1) {
      const source = store.addNode('switch', 0, index * 80)
      const gate = store.addNode('not', 120, index * 80)
      expect(store.connect({ nodeId: source.id, port: 'out' }, { nodeId: gate.id, port: 'a' })).toBe(true)
      selected.push(gate.id)
    }
    store.circuit.selection = { nodes: selected, wires: [] }
    const before = JSON.stringify(store.exportCircuitData())

    expect(store.canEncapsulateSelection()).toBe(false)
    expect(store.previewEncapsulation('TooWide')).toBeNull()
    expect(store.encapsulateSelection('TooWide')).toBeNull()
    expect(JSON.stringify(store.exportCircuitData())).toBe(before)
  })

  it('rejects encapsulation when remapped groups would overlap', async () => {
    const { store, a, b, xor, and, sum, carry } = await createHalfAdderSelection()
    store.circuit.groups = [
      { id: 'g1', nodes: [a.id, b.id, xor.id] },
      { id: 'g2', nodes: [and.id, sum.id, carry.id] },
    ]
    store.circuit.selection = { nodes: [b.id, xor.id, and.id, sum.id], wires: [] }
    const before = JSON.stringify(store.exportCircuitData())

    expect(store.canEncapsulateSelection()).toBe(false)
    expect(store.previewEncapsulation('HalfAdder')).toBeNull()
    expect(store.encapsulateSelection('HalfAdder')).toBeNull()
    expect(JSON.stringify(store.exportCircuitData())).toBe(before)
  })

  it('rejects encapsulation when remapped folds would overlap', async () => {
    const { store, a, b, xor, and, sum, carry } = await createHalfAdderSelection()
    store.circuit.folds = [
      { id: 'f1', nodes: [a.id, b.id, xor.id] },
      { id: 'f2', nodes: [and.id, sum.id, carry.id] },
    ]
    store.circuit.selection = { nodes: [b.id, xor.id, and.id, sum.id], wires: [] }
    const before = JSON.stringify(store.exportCircuitData())

    expect(store.canEncapsulateSelection()).toBe(false)
    expect(store.previewEncapsulation('HalfAdder')).toBeNull()
    expect(store.encapsulateSelection('HalfAdder')).toBeNull()
    expect(JSON.stringify(store.exportCircuitData())).toBe(before)
  })

  it('preserves partially selected groups and folds across encapsulation', async () => {
    const { store, xor, and, sum } = await createHalfAdderSelection()
    store.circuit.groups = [{ id: 'g1', nodes: [xor.id, and.id, sum.id] }]
    store.circuit.folds = [{ id: 'f1', nodes: [xor.id, sum.id] }]

    const definition = store.encapsulateSelection('HalfAdder')!
    const instance = store.circuit.nodes.find(node => node.type === 'module')!

    expect(store.circuit.groups).toEqual([{ id: 'g1', nodes: [instance.id, sum.id] }])
    expect(store.circuit.folds).toEqual([{ id: 'f1', nodes: [instance.id, sum.id] }])
    expect(definition.body.groups).toEqual([])
    expect(definition.body.folds).toEqual([])
  })

  it('applies editable encapsulation port names and keeps them unique', async () => {
    const { store } = await createHalfAdderSelection()

    const definition = store.encapsulateSelection('HalfAdder', {
      in0: 'LEFT',
      in1: 'LEFT',
      out0: ' ',
      out1: 'OUT',
    })!

    expect(definition.ports.map(port => port.name)).toEqual(['LEFT', 'LEFT 2', 'OUT', 'OUT 2'])
    expect(definition.ports.map(port => port.id)).toEqual(['in0', 'in1', 'out0', 'out1'])
  })

  it('duplicates and deletes module definitions with history and instance cleanup', async () => {
    const { store, a } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!

    const copy = store.duplicateModule(definition.id)!
    expect(copy.id).not.toBe(definition.id)
    expect(copy.name).toBe('HalfAdder copy')
    expect(copy.body.nodes).not.toBe(definition.body.nodes)
    expect(copy.body.nodes).toEqual(definition.body.nodes)
    expect(store.moduleInstanceCount(copy.id)).toBe(0)

    store.undo()
    expect(store.circuit.modules).toHaveLength(1)
    store.redo()
    expect(store.circuit.modules).toHaveLength(2)

    const instance = store.addModuleInstance(copy.id, 400, 0)!
    expect(store.connect({ nodeId: a.id, port: 'out' }, { nodeId: instance.id, port: 'in0' })).toBe(true)
    expect(store.moduleInstanceCount(copy.id)).toBe(1)
    expect(store.deleteModule(copy.id)).toBe(false)

    store.circuit.selection = { nodes: [instance.id], wires: [] }
    store.copySelection()
    expect(store.clipboardState.hasData).toBe(true)
    expect(store.deleteModule(copy.id, true)).toBe(true)
    expect(store.clipboardState.hasData).toBe(false)
    const nodeCount = store.circuit.nodes.length
    store.pasteClipboard()
    expect(store.circuit.nodes).toHaveLength(nodeCount)
    expect(store.circuit.modules.map(module => module.id)).toEqual([definition.id])
    expect(store.circuit.nodes.some(node => node.id === instance.id)).toBe(false)
    expect(store.circuit.wires.some(wire => wire.from.nodeId === instance.id || wire.to.nodeId === instance.id)).toBe(false)

    store.undo()
    expect(store.circuit.modules).toHaveLength(2)
    expect(store.circuit.nodes.some(node => node.id === instance.id)).toBe(true)
    expect(store.circuit.wires.some(wire => wire.to.nodeId === instance.id)).toBe(true)
    store.redo()
    expect(store.circuit.modules).toHaveLength(1)

    const data = store.exportCircuitData()
    const parsed = parseCircuit(serializeCircuit(data.nodes, data.wires, data.groups ?? [], data.folds ?? [], data.modules ?? []))
    expect(parsed.modules?.map(module => module.id)).toEqual([definition.id])
  })

  it('clears stale clipboard wiring when another circuit is imported', async () => {
    const { store } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!
    const first = store.circuit.nodes.find(node => node.type === 'module')!
    const second = store.addModuleInstance(definition.id, 400, 0)!
    expect(store.connect(
      { nodeId: first.id, port: 'out0' },
      { nodeId: second.id, port: 'in0' },
    )).toBe(true)
    store.circuit.selection = { nodes: [first.id, second.id], wires: [] }
    store.copySelection()
    expect(store.clipboardState.hasData).toBe(true)

    const replacement: ModuleDefinition = {
      ...definition,
      ports: definition.ports.map(port => port.id === 'out0' ? { ...port, id: 'renamedOut' } : port),
    }
    store.importCircuit({
      nodes: [],
      wires: [],
      groups: [],
      folds: [],
      modules: [replacement],
    })

    expect(store.clipboardState.hasData).toBe(false)
    store.pasteClipboard()
    expect(store.circuit.nodes).toEqual([])
    expect(store.circuit.wires).toEqual([])
    const data = store.exportCircuitData()
    expect(() => parseCircuit(serializeCircuit(
      data.nodes,
      data.wires,
      data.groups ?? [],
      data.folds ?? [],
      data.modules ?? [],
    ))).not.toThrow()
  })

  it('adds root-only module instances and exports the full hierarchy', async () => {
    const { store } = await createHalfAdderSelection()
    const definition = store.encapsulateSelection('HalfAdder')!

    const second = store.addModuleInstance(definition.id, 400, 0)
    expect(second).toMatchObject({ type: 'module', moduleId: definition.id })

    store.enterModule(definition.id)
    expect(store.addModuleInstance(definition.id, 400, 0)).toBeNull()
    store.exitModule()

    const data = store.exportCircuitData()
    const parsed = parseCircuit(serializeCircuit(data.nodes, data.wires, data.groups ?? [], data.folds ?? [], data.modules ?? []))
    expect(parsed.modules).toEqual([definition])
    expect(parsed.nodes.filter(item => item.type === 'module')).toHaveLength(2)
  })
})
