import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkCircuit, countIssues, type CheckIssue } from '../../src/circuit/checks'
import { parseCircuit } from '../../src/circuit/persist'
import type { CircuitNode, ModuleDefinition, NodeParams, NodeType, Wire } from '../../src/types'

function node(id: string, type: NodeType, params?: NodeParams): CircuitNode {
  return { id, type, x: 0, y: 0, value: 0, ...(params ? { params } : {}) }
}

function wire(id: string, fromId: string, fromPort: string, toId: string, toPort: string): Wire {
  return { id, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: toPort } }
}

function codes(issues: CheckIssue[]): string[] {
  return issues.map(issue => issue.code)
}

function halfAdderCircuit() {
  const nodes = [
    node('s1', 'switch'),
    node('s2', 'switch'),
    node('x', 'xor'),
    node('lamp', 'lamp'),
  ]
  const wires = [
    wire('w1', 's1', 'out', 'x', 'a'),
    wire('w2', 's2', 'out', 'x', 'b'),
    wire('w3', 'x', 'out', 'lamp', 'a'),
  ]
  return { nodes, wires }
}

describe('circuit checks', () => {
  it('reports nothing for a fully wired combinational circuit', () => {
    const { nodes, wires } = halfAdderCircuit()
    expect(checkCircuit({ nodes, wires })).toEqual([])
  })

  it('reports an input port that has no wire and marks the port', () => {
    const nodes = [node('s1', 'switch'), node('g', 'and'), node('lamp', 'lamp')]
    const wires = [
      wire('w1', 's1', 'out', 'g', 'a'),
      wire('w2', 'g', 'out', 'lamp', 'a'),
    ]
    const issues = checkCircuit({ nodes, wires })

    expect(codes(issues)).toEqual(['undriven-input'])
    expect(issues[0]).toMatchObject({
      nodeIds: ['g'],
      port: 'b',
      portDir: 'in',
      severity: 'warning',
      scope: [],
    })
  })

  it('ignores text nodes when looking for problems', () => {
    const nodes = [node('t', 'text'), node('g', 'not')]
    const issues = checkCircuit({ nodes, wires: [] })

    expect(issues.map(issue => issue.nodeIds[0])).toEqual(['g', 'g'])
    expect(codes(issues)).toEqual(['dangling-output', 'undriven-input'])
  })

  it('keeps quiet about a multi-output device while at least one output is wired', () => {
    const nodes = [
      node('clk', 'clock'),
      node('d', 'switch'),
      node('ff', 'dff'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 'd', 'out', 'ff', 'd'),
      wire('w2', 'clk', 'out', 'ff', 'clk'),
      wire('w3', 'ff', 'q', 'lamp', 'a'),
    ]
    expect(checkCircuit({ nodes, wires })).toEqual([])
  })

  it('reports a device whose outputs are all unconnected', () => {
    const nodes = [node('s', 'switch'), node('g', 'not')]
    const issues = checkCircuit({ nodes, wires: [] })

    expect(codes(issues)).toEqual(['dangling-output', 'dangling-output', 'undriven-input'])
    expect(issues.map(issue => issue.nodeIds[0])).toEqual(['g', 's', 'g'])
  })

  it('reports multiple drivers on the same input as an error', () => {
    const nodes = [node('s1', 'switch'), node('s2', 'switch'), node('g', 'and'), node('lamp', 'lamp')]
    const wires = [
      wire('w1', 's1', 'out', 'g', 'a'),
      wire('w2', 's2', 'out', 'g', 'a'),
      wire('w3', 'g', 'out', 'lamp', 'a'),
    ]
    const issues = checkCircuit({ nodes, wires }).filter(issue => issue.code === 'multiple-drivers')

    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      nodeIds: ['g'],
      port: 'a',
      severity: 'error',
      details: { count: 2 },
    })
  })

  it('reports a width mismatch between the driver and the input', () => {
    const nodes = [
      node('c', 'const', { width: 4, value: '3' }),
      node('g', 'and'),
      node('s', 'switch'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 'c', 'out', 'g', 'a'),
      wire('w2', 's', 'out', 'g', 'b'),
      wire('w3', 'g', 'out', 'lamp', 'a'),
    ]
    const issues = checkCircuit({ nodes, wires }).filter(issue => issue.code === 'width-mismatch')

    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      nodeIds: ['g', 'c'],
      port: 'a',
      severity: 'error',
      details: { from: 4, to: 1 },
    })
  })

  it('finds a combinational loop across cross-coupled gates', () => {
    const nodes = [
      node('s', 'switch'),
      node('n1', 'nor'),
      node('n2', 'nor'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 's', 'out', 'n1', 'a'),
      wire('w2', 'n1', 'out', 'n2', 'b'),
      wire('w3', 'n2', 'out', 'n1', 'b'),
      wire('w4', 'n2', 'out', 'lamp', 'a'),
    ]
    const issues = checkCircuit({ nodes, wires }).filter(issue => issue.code === 'combinational-loop')

    expect(issues).toHaveLength(1)
    expect(issues[0].severity).toBe('warning')
    expect([...issues[0].nodeIds].sort()).toEqual(['n1', 'n2'])
    expect(issues[0].details).toEqual({ count: 2 })
  })

  it('does not treat feedback through a flip-flop as a combinational loop', () => {
    const nodes = [
      node('clk', 'clock'),
      node('ff', 'dff'),
      node('inv', 'not'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 'clk', 'out', 'ff', 'clk'),
      wire('w2', 'ff', 'q', 'inv', 'a'),
      wire('w3', 'inv', 'out', 'ff', 'd'),
      wire('w4', 'ff', 'q', 'lamp', 'a'),
    ]
    expect(codes(checkCircuit({ nodes, wires }))).not.toContain('combinational-loop')
  })

  it('checks module bodies without flagging ports as undriven or unused', () => {
    const gate = node('g', 'and')
    const definition: ModuleDefinition = {
      id: 'and-gate',
      name: 'AndGate',
      ports: [
        { id: 'in0', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'g', port: 'a' }] },
        { id: 'in1', name: 'B', dir: 'in', width: 1, targets: [{ nodeId: 'g', port: 'b' }] },
        { id: 'out0', name: 'Y', dir: 'out', width: 1, source: { nodeId: 'g', port: 'out' } },
      ],
      body: { nodes: [gate], wires: [], groups: [], folds: [] },
    }
    expect(checkCircuit({ nodes: [], wires: [], modules: [definition] })).toEqual([])
  })

  it('reports issues inside a module with its own scope', () => {
    const definition: ModuleDefinition = {
      id: 'm1',
      name: 'HalfGate',
      ports: [
        { id: 'in0', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'g', port: 'a' }] },
      ],
      body: {
        nodes: [node('g', 'and'), node('orphan', 'not')],
        wires: [],
        groups: [],
        folds: [],
      },
    }
    const issues = checkCircuit({ nodes: [], wires: [], modules: [definition] })

    expect(codes(issues)).toEqual([
      'dangling-output',
      'dangling-output',
      'undriven-input',
      'undriven-input',
    ])
    const undriven = issues.find(issue => issue.code === 'undriven-input')
    expect(undriven).toMatchObject({
      scope: ['m1'],
      scopeName: 'HalfGate',
      nodeIds: ['g'],
      port: 'b',
    })
    const orphan = issues.find(issue => issue.nodeIds[0] === 'orphan')
    expect(orphan).toMatchObject({ code: 'dangling-output', scope: ['m1'] })
  })

  it('follows combinational loops through combinational module instances', () => {
    const definition: ModuleDefinition = {
      id: 'inv-module',
      name: 'Inverter',
      ports: [
        { id: 'in0', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'g', port: 'a' }] },
        { id: 'out0', name: 'Y', dir: 'out', width: 1, source: { nodeId: 'g', port: 'out' } },
      ],
      body: { nodes: [node('g', 'not')], wires: [], groups: [], folds: [] },
    }
    const instance: CircuitNode = {
      id: 'inst',
      type: 'module',
      moduleId: definition.id,
      x: 0,
      y: 0,
      value: 0,
    }
    const nodes = [instance, node('n', 'not')]
    const wires = [
      wire('w1', 'inst', 'out0', 'n', 'a'),
      wire('w2', 'n', 'out', 'inst', 'in0'),
    ]
    const issues = checkCircuit({ nodes, wires, modules: [definition] })

    expect(codes(issues)).toContain('combinational-loop')
    expect(issues.find(issue => issue.code === 'combinational-loop')?.nodeIds.sort()).toEqual(['inst', 'n'])
  })

  it('stops loop tracing at module instances that contain sequential logic', () => {
    const definition: ModuleDefinition = {
      id: 'reg',
      name: 'Register',
      ports: [
        { id: 'd', name: 'D', dir: 'in', width: 1, targets: [{ nodeId: 'ff', port: 'd' }] },
        { id: 'clk', name: 'CLK', dir: 'in', width: 1, targets: [{ nodeId: 'ff', port: 'clk' }] },
        { id: 'q', name: 'Q', dir: 'out', width: 1, source: { nodeId: 'ff', port: 'q' } },
      ],
      body: { nodes: [node('ff', 'dff')], wires: [], groups: [], folds: [] },
    }
    const nodes = [
      node('clk', 'clock'),
      { id: 'inst', type: 'module', moduleId: definition.id, x: 0, y: 0, value: 0 } as CircuitNode,
      node('inv', 'not'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 'clk', 'out', 'inst', 'clk'),
      wire('w2', 'inst', 'q', 'inv', 'a'),
      wire('w3', 'inv', 'out', 'inst', 'd'),
      wire('w4', 'inst', 'q', 'lamp', 'a'),
    ]
    expect(codes(checkCircuit({ nodes, wires, modules: [definition] }))).not.toContain('combinational-loop')
  })

  it('reports an instance whose module definition is missing', () => {
    const instance: CircuitNode = {
      id: 'inst',
      type: 'module',
      moduleId: 'gone',
      x: 0,
      y: 0,
      value: 0,
    }
    const issues = checkCircuit({ nodes: [instance], wires: [], modules: [] })

    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      code: 'unknown-module',
      severity: 'error',
      nodeIds: ['inst'],
      details: { moduleId: 'gone' },
    })
  })

  it('collapses multiple loops in one strongly connected component into a single issue', () => {
    const nodes = [node('a', 'not'), node('b', 'and'), node('c', 'and')]
    const wires = [
      wire('w1', 'a', 'out', 'b', 'a'),
      wire('w2', 'b', 'out', 'a', 'a'),
      wire('w3', 'b', 'out', 'c', 'a'),
      wire('w4', 'c', 'out', 'b', 'b'),
    ]
    const loops = checkCircuit({ nodes, wires }).filter(issue => issue.code === 'combinational-loop')

    expect(loops).toHaveLength(1)
    expect([...loops[0].nodeIds].sort()).toEqual(['a', 'b', 'c'])
    expect(loops[0].details).toEqual({ count: 3 })
  })

  it('reports a single-gate self-loop', () => {
    const nodes = [node('n', 'not')]
    const wires = [wire('w1', 'n', 'out', 'n', 'a')]
    const loops = checkCircuit({ nodes, wires }).filter(issue => issue.code === 'combinational-loop')

    expect(loops).toHaveLength(1)
    expect(loops[0].nodeIds).toEqual(['n'])
  })

  it('checks width through a module instance port', () => {
    const definition: ModuleDefinition = {
      id: 'bus4',
      name: 'Bus4',
      ports: [
        { id: 'in0', name: 'A', dir: 'in', width: 4, targets: [{ nodeId: 'b', port: 'a' }] },
        { id: 'out0', name: 'Y', dir: 'out', width: 4, source: { nodeId: 'b', port: 'out' } },
      ],
      body: { nodes: [], wires: [], groups: [], folds: [] },
    }
    const instance: CircuitNode = {
      id: 'inst',
      type: 'module',
      moduleId: definition.id,
      x: 0,
      y: 0,
      value: 0,
    }
    const issues = checkCircuit({
      nodes: [instance, node('g', 'and')],
      wires: [wire('w1', 'inst', 'out0', 'g', 'a')],
      modules: [definition],
    })

    expect(issues.find(issue => issue.code === 'width-mismatch')).toMatchObject({
      nodeIds: ['g', 'inst'],
      details: { from: 4, to: 1 },
    })
  })

  it('orders errors before warnings and keeps issue ids unique', () => {
    const nodes = [
      node('s1', 'switch'),
      node('s2', 'switch'),
      node('c', 'const', { width: 4, value: '1' }),
      node('g', 'and'),
      node('lamp', 'lamp'),
    ]
    const wires = [
      wire('w1', 's1', 'out', 'g', 'a'),
      wire('w2', 's2', 'out', 'g', 'a'),
      wire('w3', 'c', 'out', 'g', 'b'),
      wire('w4', 'g', 'out', 'lamp', 'a'),
    ]
    const issues = checkCircuit({ nodes, wires })

    expect(codes(issues)).toEqual(['multiple-drivers', 'width-mismatch'])
    expect(new Set(issues.map(issue => issue.id)).size).toBe(issues.length)
    expect(countIssues(issues)).toEqual({ errors: 2, warnings: 0 })
  })

  it('keeps every built-in template free of errors', () => {
    const templateDir = new URL('../../public/templates/', import.meta.url)
    const catalog = JSON.parse(
      readFileSync(new URL('index.json', templateDir), 'utf8'),
    ) as { id: string; file: string }[]
    const findings: Record<string, string[]> = {}
    for (const entry of catalog) {
      const data = parseCircuit(readFileSync(new URL(entry.file, templateDir), 'utf8'))
      const issues = checkCircuit({
        nodes: data.nodes,
        wires: data.wires,
        modules: data.modules ?? [],
      })
      if (issues.length) findings[entry.id] = issues.map(issue => issue.code)
    }

    // 只有 SR 锁存器模板是刻意用交叉耦合门搭出的组合环路
    expect(findings).toEqual({ 'sr-latch': ['combinational-loop'] })
  })
})
