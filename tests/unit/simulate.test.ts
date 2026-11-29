import { describe, expect, it } from 'vitest'
import { advance, createRuntime, simulate } from '../../src/circuit/simulate'
import type { Bit, CircuitNode, Wire } from '../../src/types'

function switchNode(id: string, value: Bit): CircuitNode {
  return { id, type: 'switch', x: 0, y: 0, value }
}

function clockNode(id: string, freq: number): CircuitNode {
  return { id, type: 'clock', x: 0, y: 0, value: 0, freq }
}

function dffNode(id: string): CircuitNode {
  return { id, type: 'dff', x: 200, y: 0, value: 0 }
}

function wire(id: string, fromId: string, fromPort: string, toId: string, toPort: string): Wire {
  return { id, from: { nodeId: fromId, port: fromPort }, to: { nodeId: toId, port: toPort } }
}

function constNode(id: string, width: number, value: string): CircuitNode {
  return { id, type: 'const', x: 0, y: 0, value: 0, params: { width, value } }
}

function busNode(id: string, type: 'adder' | 'split', width: number): CircuitNode {
  return { id, type, x: 200, y: 0, value: 0, params: { width } }
}

function mergeNode(id: string, ...widths: number[]): CircuitNode {
  const inputs = widths.map((width, index) => ({ id: `x${index}`, width }))
  return {
    id,
    type: 'merge',
    x: 200,
    y: 0,
    value: 0,
    params: { width: widths.reduce((total, width) => total + width, 0), inputs },
  }
}

describe('clock simulation', () => {
  it.each<[frequency: number, time: number, expected: bigint]>([
    [1, 0, 0n],
    [1, 499, 0n],
    [1, 500, 1n],
    [1, 999, 1n],
    [1, 1000, 0n],
    [2, 249, 0n],
    [2, 250, 1n],
    [2, 500, 0n],
  ])('clock at %i Hz outputs %i at %i ms', (frequency, time, expected) => {
    const clock = clockNode('clk', frequency)
    const result = simulate([clock], [], createRuntime(), time)

    expect(result.outs.get('clk:out')).toBe(expected)
  })
})

describe('D flip-flop simulation', () => {
  it('captures D on a rising clock edge and holds it otherwise', () => {
    const data = switchNode('d', 1)
    const clock = clockNode('clk', 1)
    const flipFlop = dffNode('ff')
    const lamp: CircuitNode = { id: 'lamp', type: 'lamp', x: 300, y: 0, value: 0 }
    const nodes = [data, clock, flipFlop, lamp]
    const wires = [
      wire('w-d', 'd', 'out', 'ff', 'd'),
      wire('w-clk', 'clk', 'out', 'ff', 'clk'),
      wire('w-q', 'ff', 'q', 'lamp', 'a'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.ins.get('ff:clk')).toBe(0n)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.outs.get('ff:qbar')).toBe(1n)
    expect(runtime.ffQ.ff).toBeUndefined()

    result = advance(nodes, wires, runtime, 499)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(runtime.ffQ.ff).toBeUndefined()

    result = advance(nodes, wires, runtime, 500)
    expect(result.wires.get('w-clk')).toBe(1n)
    expect(result.wires.get('w-d')).toBe(1n)
    expect(result.wires.get('w-q')).toBe(1n)
    expect(result.outs.get('ff:q')).toBe(1n)
    expect(result.outs.get('ff:qbar')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(1n)
    expect(runtime.ffQ.ff).toBe(1)

    data.value = 0
    result = advance(nodes, wires, runtime, 700)
    expect(result.ins.get('ff:clk')).toBe(1n)
    expect(result.outs.get('ff:q')).toBe(1n)
    expect(runtime.ffQ.ff).toBe(1)

    result = advance(nodes, wires, runtime, 1000)
    expect(result.ins.get('ff:clk')).toBe(0n)
    expect(result.outs.get('ff:q')).toBe(1n)

    result = advance(nodes, wires, runtime, 1500)
    expect(result.ins.get('ff:clk')).toBe(1n)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.outs.get('ff:qbar')).toBe(1n)
    expect(result.wires.get('w-q')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(0n)
    expect(runtime.ffQ.ff).toBe(0)
  })

  it('handles a flip-flop with the id __proto__', () => {
    const clock = clockNode('clk', 1)
    const flipFlop = dffNode('__proto__')
    const nodes = [clock, flipFlop]
    const wires = [wire('w-clk', 'clk', 'out', '__proto__', 'clk')]
    const runtime = createRuntime()

    const result = advance(nodes, wires, runtime, 500)

    expect(result.outs.get('__proto__:q')).toBe(0n)
    expect(runtime.ffQ['__proto__']).toBeUndefined()
    expect(runtime.prevClk['__proto__']).toBe(1)
  })
})

describe('combinational simulation', () => {
  it('preserves a cross-coupled NOR latch across ticks', () => {
    const set = switchNode('set', 0)
    const reset = switchNode('reset', 0)
    const q: CircuitNode = { id: 'q', type: 'nor', x: 100, y: 0, value: 0 }
    const qbar: CircuitNode = { id: 'qbar', type: 'nor', x: 200, y: 0, value: 0 }
    const nodes = [qbar, q, reset, set]
    const wires = [
      wire('w-set', 'set', 'out', 'q', 'a'),
      wire('w-feedback-q', 'qbar', 'out', 'q', 'b'),
      wire('w-reset', 'reset', 'out', 'qbar', 'a'),
      wire('w-feedback-qbar', 'q', 'out', 'qbar', 'b'),
    ]
    const runtime = createRuntime()
    runtime.lastOuts = { 'q:out': 0, 'qbar:out': 1 }

    let result = simulate(nodes, wires, runtime, 0)
    expect(result.outs.get('q:out')).toBe(0n)

    set.value = 1
    result = simulate(nodes, wires, runtime, 50)
    expect(result.outs.get('q:out')).toBe(0n)

    set.value = 0
    reset.value = 1
    result = simulate(nodes, wires, runtime, 100)
    expect(result.outs.get('q:out')).toBe(1n)

    reset.value = 0
    result = simulate(nodes, wires, runtime, 150)
    expect(result.outs.get('q:out')).toBe(1n)
  })

  it('evaluates a deep reverse-ordered chain without recursive stack growth', () => {
    const source = switchNode('source', 1)
    const gates: CircuitNode[] = Array.from({ length: 2500 }, (_, index) => ({
      id: `gate-${index}`,
      type: 'not',
      x: index,
      y: 0,
      value: 0,
    }))
    const wires = [
      wire('w-0', 'source', 'out', 'gate-0', 'a'),
      ...gates.slice(1).map((gate, index) =>
        wire(`w-${index + 1}`, `gate-${index}`, 'out', gate.id, 'a'),
      ),
    ]

    const result = simulate([source, ...gates].reverse(), wires, createRuntime(), 0)

    expect(result.outs.get('gate-2499:out')).toBe(1n)
  })
})

describe('bus primitives', () => {
  it('adds two 4-bit buses and reports carry out', () => {
    const nodes = [constNode('a', 4, '10'), constNode('b', 4, '5'), busNode('add', 'adder', 4)]
    const wires = [wire('w-a', 'a', 'out', 'add', 'a'), wire('w-b', 'b', 'out', 'add', 'b')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('add:sum')).toBe(15n)
    expect(result.outs.get('add:cout')).toBe(0n)
  })

  it('wraps the sum and raises carry out on overflow', () => {
    const max = (1n << 4n) - 1n
    const nodes = [constNode('a', 4, max.toString()), constNode('b', 4, '1'), busNode('add', 'adder', 4)]
    const wires = [wire('w-a', 'a', 'out', 'add', 'a'), wire('w-b', 'b', 'out', 'add', 'b')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('add:sum')).toBe(0n)
    expect(result.outs.get('add:cout')).toBe(1n)
  })

  it('keeps 64-bit sums exact', () => {
    const max = (1n << 64n) - 1n
    const nodes = [constNode('a', 64, max.toString()), constNode('b', 64, '1'), busNode('add', 'adder', 64)]
    const wires = [wire('w-a', 'a', 'out', 'add', 'a'), wire('w-b', 'b', 'out', 'add', 'b')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('add:sum')).toBe(0n)
    expect(result.outs.get('add:cout')).toBe(1n)
  })

  it('splits a bus into bits and merges them back', () => {
    const nodes = [constNode('c', 4, '10'), busNode('s', 'split', 4), mergeNode('m', 1, 1, 1, 1)]
    const wires = [wire('w-c', 'c', 'out', 's', 'in')]
    for (let bit = 0; bit < 4; bit += 1) {
      wires.push(wire(`w-${bit}`, 's', `y${bit}`, 'm', `x${bit}`))
    }
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect([0, 1, 2, 3].map(bit => result.outs.get(`s:y${bit}`))).toEqual([1n, 0n, 1n, 0n])
    expect(result.outs.get('m:out')).toBe(10n)
  })

  it('routes four individual bits into display inputs by stable ID', () => {
    const nodes = [
      switchNode('msb', 0),
      switchNode('b1', 1),
      switchNode('b0', 0),
      switchNode('lsb', 1),
      { id: 'display', type: 'display', x: 200, y: 0, value: 0 },
    ]
    const wires = [
      wire('w-3', 'msb', 'out', 'display', 'd'),
      wire('w-2', 'b1', 'out', 'display', 'c'),
      wire('w-1', 'b0', 'out', 'display', 'b'),
      wire('w-0', 'lsb', 'out', 'display', 'a'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0)
    expect(['d', 'c', 'b', 'a'].map(port => result.ins.get(`display:${port}`))).toEqual([
      0n,
      1n,
      0n,
      1n,
    ])
  })

  it.each([0n, 5n, 9n, 10n, 15n])('routes the %s bus value into a display bus input', value => {
    const display: CircuitNode = {
      id: 'display',
      type: 'display',
      x: 200,
      y: 0,
      value: 0,
      params: { inputMode: 'bus' },
    }
    const result = simulate(
      [constNode('c', 4, value.toString()), display],
      [wire('w', 'c', 'out', 'display', 'in')],
      createRuntime(),
      0,
    )

    expect(result.ins.get('display:in')).toBe(value)
  })

  it('routes configurable slices between splitter and merger', () => {
    const split: CircuitNode = {
      id: 's',
      type: 'split',
      x: 200,
      y: 0,
      value: 0,
      params: {
        width: 4,
        slices: [
          { id: 'lo', text: '2:0' },
          { id: 'hi', text: '3' },
        ],
      },
    }
    const merge: CircuitNode = {
      id: 'm',
      type: 'merge',
      x: 400,
      y: 0,
      value: 0,
      params: {
        width: 4,
        inputs: [
          { id: 'lo', width: 3 },
          { id: 'hi', width: 1 },
        ],
      },
    }
    const nodes = [constNode('c', 4, '13'), split, merge]
    const wires = [
      wire('w-c', 'c', 'out', 's', 'in'),
      wire('w-lo', 's', 'lo', 'm', 'lo'),
      wire('w-hi', 's', 'hi', 'm', 'hi'),
    ]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('s:lo')).toBe(5n)
    expect(result.outs.get('s:hi')).toBe(1n)
    expect(result.outs.get('m:out')).toBe(11n)
  })

  it('concatenates merge inputs in port order with x0 highest', () => {
    const nodes = [constNode('a', 2, '2'), constNode('b', 2, '3'), mergeNode('m', 2, 2)]
    const wires = [wire('w-a', 'a', 'out', 'm', 'x0'), wire('w-b', 'b', 'out', 'm', 'x1')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('m:out')).toBe(11n)
  })

  it('keeps merge simulation tied to port IDs when display order changes', () => {
    const merge: CircuitNode = {
      id: 'm',
      type: 'merge',
      x: 0,
      y: 0,
      value: 0,
      params: {
        width: 6,
        inputs: [
          { id: 'x0', width: 1, start: 0 },
          { id: 'x1', width: 2, start: 4 },
          { id: 'x2', width: 2 },
        ],
      },
    }
    const nodes = [constNode('a', 1, '1'), constNode('b', 2, '2'), constNode('c', 2, '1'), merge]
    const wires = [
      wire('w-a', 'a', 'out', 'm', 'x0'),
      wire('w-b', 'b', 'out', 'm', 'x1'),
      wire('w-c', 'c', 'out', 'm', 'x2'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('m:out')).toBe(37n)
  })

  it('masks each merge input and leaves unwired inputs zero', () => {
    const nodes = [constNode('a', 3, '7'), mergeNode('m', 2, 2, 1)]
    const wires = [wire('w-a', 'a', 'out', 'm', 'x1')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('m:out')).toBe(6n)
  })

  it('places merge inputs at explicit start bits and zeroes the gaps', () => {
    const merge: CircuitNode = {
      id: 'm',
      type: 'merge',
      x: 200,
      y: 0,
      value: 0,
      params: {
        width: 4,
        inputs: [
          { id: 'x0', width: 2, start: 0 },
          { id: 'x1', width: 1, start: 3 },
        ],
      },
    }
    const nodes = [constNode('a', 2, '2'), constNode('b', 1, '1'), merge]
    const wires = [wire('w-a', 'a', 'out', 'm', 'x0'), wire('w-b', 'b', 'out', 'm', 'x1')]
    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('m:out')).toBe(10n)
  })

  it('masks a constant to its declared width', () => {
    const result = simulate([constNode('c', 3, '15')], [], createRuntime(), 0)
    expect(result.outs.get('c:out')).toBe(7n)
  })
})
