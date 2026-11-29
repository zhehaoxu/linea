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

function muxNode(id: string): CircuitNode {
  return { id, type: 'mux', x: 300, y: 0, value: 0 }
}

function jkNode(id: string): CircuitNode {
  return { id, type: 'jkff', x: 300, y: 0, value: 0 }
}

function tNode(id: string): CircuitNode {
  return { id, type: 'tff', x: 300, y: 0, value: 0 }
}

function srNode(id: string): CircuitNode {
  return { id, type: 'srlatch', x: 300, y: 0, value: 0 }
}

function decoderNode(id: string, type: 'dec2to4' | 'dec3to8'): CircuitNode {
  return { id, type, x: 300, y: 0, value: 0 }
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

  it('initializes a high clock without manufacturing a rising edge', () => {
    const data = switchNode('d', 1)
    const clock = switchNode('clk', 1)
    const flipFlop = dffNode('ff')
    const nodes = [data, clock, flipFlop]
    const wires = [
      wire('w-d', 'd', 'out', 'ff', 'd'),
      wire('w-clk', 'clk', 'out', 'ff', 'clk'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(runtime.prevClk.ff).toBe(1)
    expect(runtime.ffQ.ff).toBeUndefined()

    clock.value = 0
    advance(nodes, wires, runtime, 1)
    clock.value = 1
    result = advance(nodes, wires, runtime, 2)
    expect(result.outs.get('ff:q')).toBe(1n)
    expect(runtime.ffQ.ff).toBe(1)
  })

  it('updates every fanout wire after a sequential output changes', () => {
    const data = switchNode('d', 1)
    const clock = clockNode('clk', 1)
    const flipFlop = dffNode('ff')
    const lamps: CircuitNode[] = Array.from({ length: 64 }, (_, index) => ({
      id: `lamp-${index}`,
      type: 'lamp',
      x: 300,
      y: index * 60,
      value: 0,
    }))
    const nodes = [data, clock, flipFlop, ...lamps]
    const wires = [
      wire('w-d', 'd', 'out', 'ff', 'd'),
      wire('w-clk', 'clk', 'out', 'ff', 'clk'),
      ...lamps.map((lamp, index) => wire(`w-q-${index}`, 'ff', 'q', lamp.id, 'a')),
    ]
    const runtime = createRuntime()

    advance(nodes, wires, runtime, 0)
    const result = advance(nodes, wires, runtime, 500)

    expect(lamps.every((_lamp, index) => result.wires.get(`w-q-${index}`) === 1n)).toBe(true)
    expect(lamps.every(lamp => result.ins.get(`${lamp.id}:a`) === 1n)).toBe(true)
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

describe('decoder simulation', () => {
  it.each([0, 1, 2, 3])('selects one active-high output for 2-to-4 input %i', value => {
    const nodes = [
      switchNode('a1', value & 2 ? 1 : 0),
      switchNode('a0', value & 1 ? 1 : 0),
      decoderNode('dec', 'dec2to4'),
    ]
    const wires = [
      wire('w-a1', 'a1', 'out', 'dec', 'a1'),
      wire('w-a0', 'a0', 'out', 'dec', 'a0'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0)

    expect([0, 1, 2, 3].map(index => result.outs.get(`dec:y${index}`))).toEqual(
      [0, 1, 2, 3].map(index => index === value ? 1n : 0n),
    )
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 7])('selects one active-high output for 3-to-8 input %i', value => {
    const nodes = [
      switchNode('a2', value & 4 ? 1 : 0),
      switchNode('a1', value & 2 ? 1 : 0),
      switchNode('a0', value & 1 ? 1 : 0),
      decoderNode('dec', 'dec3to8'),
    ]
    const wires = [
      wire('w-a2', 'a2', 'out', 'dec', 'a2'),
      wire('w-a1', 'a1', 'out', 'dec', 'a1'),
      wire('w-a0', 'a0', 'out', 'dec', 'a0'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0)

    expect([0, 1, 2, 3, 4, 5, 6, 7].map(index => result.outs.get(`dec:y${index}`))).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map(index => index === value ? 1n : 0n),
    )
  })
})

describe('2:1 multiplexer simulation', () => {
  it.each<[a: Bit, b: Bit, select: Bit, expected: bigint]>([
    [1, 0, 0, 1n],
    [1, 0, 1, 0n],
    [0, 1, 0, 0n],
    [0, 1, 1, 1n],
    [1, 1, 0, 1n],
  ])('outputs A=%i / B=%i with S=%i as %s', (a, b, select, expected) => {
    const nodes = [switchNode('a', a), switchNode('b', b), switchNode('s', select), muxNode('m')]
    const wires = [
      wire('w-a', 'a', 'out', 'm', 'a'),
      wire('w-b', 'b', 'out', 'm', 'b'),
      wire('w-s', 's', 'out', 'm', 's'),
    ]

    const result = simulate(nodes, wires, createRuntime(), 0)

    expect(result.outs.get('m:out')).toBe(expected)
  })
})

describe('JK flip-flop simulation', () => {
  it('sets, clears, holds, and toggles on rising clock edges', () => {
    const j = switchNode('j', 1)
    const k = switchNode('k', 0)
    const clk = switchNode('clk', 0)
    const lamp: CircuitNode = { id: 'lamp', type: 'lamp', x: 400, y: 0, value: 0 }
    const nodes = [j, k, clk, jkNode('jk'), lamp]
    const wires = [
      wire('w-j', 'j', 'out', 'jk', 'j'),
      wire('w-k', 'k', 'out', 'jk', 'k'),
      wire('w-clk', 'clk', 'out', 'jk', 'clk'),
      wire('w-q', 'jk', 'q', 'lamp', 'a'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.outs.get('jk:q')).toBe(0n)
    expect(result.outs.get('jk:qbar')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(0n)

    clk.value = 1
    result = advance(nodes, wires, runtime, 1)
    expect(result.outs.get('jk:q')).toBe(1n)
    expect(result.wires.get('w-q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)
    expect(runtime.jkQ.jk).toBe(1)

    j.value = 0
    k.value = 1
    result = advance(nodes, wires, runtime, 2)
    expect(result.outs.get('jk:q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)

    clk.value = 0
    advance(nodes, wires, runtime, 3)
    clk.value = 1
    result = advance(nodes, wires, runtime, 4)
    expect(result.outs.get('jk:q')).toBe(0n)
    expect(result.outs.get('jk:qbar')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(0n)

    j.value = 1
    k.value = 1
    clk.value = 0
    advance(nodes, wires, runtime, 5)
    clk.value = 1
    result = advance(nodes, wires, runtime, 6)
    expect(result.outs.get('jk:q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)

    j.value = 0
    k.value = 0
    clk.value = 0
    advance(nodes, wires, runtime, 7)
    clk.value = 1
    result = advance(nodes, wires, runtime, 8)
    expect(result.outs.get('jk:q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)
  })
})

describe('T flip-flop simulation', () => {
  it('toggles on a rising edge only while T is high', () => {
    const t = switchNode('t', 1)
    const clk = switchNode('clk', 0)
    const lamp: CircuitNode = { id: 'lamp', type: 'lamp', x: 400, y: 0, value: 0 }
    const nodes = [t, clk, tNode('ff'), lamp]
    const wires = [
      wire('w-t', 't', 'out', 'ff', 't'),
      wire('w-clk', 'clk', 'out', 'ff', 'clk'),
      wire('w-q', 'ff', 'q', 'lamp', 'a'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(0n)

    clk.value = 1
    result = advance(nodes, wires, runtime, 1)
    expect(result.outs.get('ff:q')).toBe(1n)
    expect(result.wires.get('w-q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)

    clk.value = 0
    advance(nodes, wires, runtime, 2)
    clk.value = 1
    result = advance(nodes, wires, runtime, 3)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(0n)

    t.value = 0
    clk.value = 0
    advance(nodes, wires, runtime, 4)
    clk.value = 1
    result = advance(nodes, wires, runtime, 5)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(0n)
  })

  it('propagates a ripple-counter edge through later flip-flops in the same tick', () => {
    const clk = switchNode('clk', 0)
    const enable = switchNode('enable', 1)
    const first = tNode('first')
    const second = tNode('second')
    const nodes = [clk, enable, first, second]
    const wires = [
      wire('w-clk', 'clk', 'out', 'first', 'clk'),
      wire('w-t0', 'enable', 'out', 'first', 't'),
      wire('w-t1', 'enable', 'out', 'second', 't'),
      wire('w-chain', 'first', 'q', 'second', 'clk'),
    ]
    const runtime = createRuntime()

    advance(nodes, wires, runtime, 0)
    clk.value = 1
    const result = advance(nodes, wires, runtime, 1)

    expect(result.outs.get('first:q')).toBe(1n)
    expect(result.outs.get('second:q')).toBe(1n)
    expect(runtime.tQ.first).toBe(1)
    expect(runtime.tQ.second).toBe(1)
  })
})

describe('gated SR latch simulation', () => {
  it('settles a D flip-flop into the latch gate in the same tick', () => {
    const data = switchNode('d', 1)
    const ffClk = switchNode('ff-clk', 0)
    const s = switchNode('s', 1)
    const r = switchNode('r', 0)
    const lamp: CircuitNode = { id: 'lamp', type: 'lamp', x: 500, y: 0, value: 0 }
    const nodes = [data, ffClk, s, r, dffNode('ff'), srNode('lat'), lamp]
    const wires = [
      wire('w-d', 'd', 'out', 'ff', 'd'),
      wire('w-ff-clk', 'ff-clk', 'out', 'ff', 'clk'),
      wire('w-gate', 'ff', 'q', 'lat', 'clk'),
      wire('w-s', 's', 'out', 'lat', 's'),
      wire('w-r', 'r', 'out', 'lat', 'r'),
      wire('w-q', 'lat', 'q', 'lamp', 'a'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.outs.get('ff:q')).toBe(0n)
    expect(result.outs.get('lat:q')).toBe(0n)

    ffClk.value = 1
    result = advance(nodes, wires, runtime, 1)
    expect(result.outs.get('ff:q')).toBe(1n)
    expect(result.ins.get('lat:clk')).toBe(1n)
    expect(result.outs.get('lat:q')).toBe(1n)
    expect(result.wires.get('w-q')).toBe(1n)
    expect(result.ins.get('lamp:a')).toBe(1n)
  })

  it('settles a long gated SR latch chain within one tick', () => {
    const count = 2000
    const clk = switchNode('clk', 1)
    const set = switchNode('set', 1)
    const latches = Array.from({ length: count }, (_, index) => srNode(`lat-${index}`))
    const nodes = [clk, set, ...latches]
    const wires = [
      wire('w-set', 'set', 'out', 'lat-0', 's'),
      ...latches.flatMap((latch, index) => [
        wire(`w-clk-${index}`, 'clk', 'out', latch.id, 'clk'),
        ...(index + 1 < count
          ? [wire(`w-chain-${index}`, latch.id, 'q', `lat-${index + 1}`, 's')]
          : []),
      ]),
    ]
    const runtime = createRuntime()

    const result = advance(nodes, wires, runtime, 0)

    expect(result.outs.get(`lat-${count - 1}:q`)).toBe(1n)
    expect(result.outs.get(`lat-${count - 1}:qbar`)).toBe(0n)
    expect(latches.every(latch => runtime.srQ[latch.id] === 1)).toBe(true)
  }, 3000)

  it('holds while the gate is low and follows S/R while it is high', () => {
    const s = switchNode('s', 1)
    const r = switchNode('r', 0)
    const clk = switchNode('clk', 0)
    const lamp: CircuitNode = { id: 'lamp', type: 'lamp', x: 400, y: 0, value: 0 }
    const nodes = [s, r, clk, srNode('lat'), lamp]
    const wires = [
      wire('w-s', 's', 'out', 'lat', 's'),
      wire('w-r', 'r', 'out', 'lat', 'r'),
      wire('w-clk', 'clk', 'out', 'lat', 'clk'),
      wire('w-q', 'lat', 'q', 'lamp', 'a'),
    ]
    const runtime = createRuntime()

    let result = advance(nodes, wires, runtime, 0)
    expect(result.outs.get('lat:q')).toBe(0n)

    clk.value = 1
    result = advance(nodes, wires, runtime, 1)
    expect(result.outs.get('lat:q')).toBe(1n)
    expect(result.outs.get('lat:qbar')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(1n)

    s.value = 0
    result = advance(nodes, wires, runtime, 2)
    expect(result.outs.get('lat:q')).toBe(1n)

    r.value = 1
    result = advance(nodes, wires, runtime, 3)
    expect(result.outs.get('lat:q')).toBe(0n)
    expect(result.ins.get('lamp:a')).toBe(0n)

    r.value = 0
    s.value = 1
    clk.value = 0
    result = advance(nodes, wires, runtime, 4)
    expect(result.outs.get('lat:q')).toBe(0n)

    clk.value = 1
    result = advance(nodes, wires, runtime, 5)
    expect(result.outs.get('lat:q')).toBe(1n)

    s.value = 1
    r.value = 1
    result = advance(nodes, wires, runtime, 6)
    expect(result.outs.get('lat:q')).toBe(0n)
    expect(result.outs.get('lat:qbar')).toBe(1n)
  })
})
