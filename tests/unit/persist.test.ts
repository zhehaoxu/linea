import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  STORAGE_BACKUP_KEY,
  STORAGE_KEY,
  loadStoredCircuit,
  parseCircuit,
  saveStoredCircuit,
  serializeCircuit,
} from '../../src/circuit/persist'
import type { CircuitFold, CircuitGroup, CircuitNode, Wire } from '../../src/types'
import { createMemoryStorage } from './storage'

const nodes: CircuitNode[] = [
  { id: 'sw', type: 'switch', x: 10, y: 20, value: 1 },
  { id: 'clk', type: 'clock', x: 30, y: 40, value: 0, freq: 2 },
  { id: 'ff', type: 'dff', x: 120, y: 40, value: 0 },
  { id: 'lamp', type: 'lamp', x: 240, y: 50, value: 0 },
  { id: 'label', type: 'text', x: 0, y: 120, value: 0, text: 'Q\nQ̄' },
]
const wires: Wire[] = [
  { id: 'w1', from: { nodeId: 'sw', port: 'out' }, to: { nodeId: 'ff', port: 'd' } },
  { id: 'w2', from: { nodeId: 'clk', port: 'out' }, to: { nodeId: 'ff', port: 'clk' } },
  { id: 'w3', from: { nodeId: 'ff', port: 'q' }, to: { nodeId: 'lamp', port: 'a' } },
]
const groups: CircuitGroup[] = [{ id: 'g1', nodes: ['sw', 'clk', 'ff'] }]
const folds: CircuitFold[] = [
  { id: 'f1', nodes: ['sw', 'clk'], collapsed: true, label: '核心' },
]

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('circuit serialization', () => {
  it('round-trips nodes, wires, groups, and folds', () => {
    const parsed = parseCircuit(serializeCircuit(nodes, wires, groups, folds))

    expect(parsed).toEqual({ nodes, wires, groups, folds })
  })

  it('round-trips an expanded fold without touching groups', () => {
    const expanded: CircuitFold[] = [{ id: 'f1', nodes: ['sw', 'clk'], label: '核心' }]
    const parsed = parseCircuit(serializeCircuit(nodes, wires, [], expanded))

    expect(parsed.groups).toEqual([])
    expect(parsed.folds).toEqual(expanded)
  })

  it('migrates legacy auto groups into folds', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes,
        wires: [],
        groups: [{ id: 'g1', nodes: ['sw', 'clk'], collapsed: true, auto: true, label: '核心' }],
      }),
    )

    expect(parsed.groups).toEqual([])
    expect(parsed.folds).toEqual([
      { id: 'legacy-1', nodes: ['sw', 'clk'], collapsed: true, label: '核心' },
    ])
  })

  it('keeps a legacy collapsed group and adds a fold for it', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes,
        wires: [],
        groups: [{ id: 'g1', nodes: ['sw', 'clk'], collapsed: true, label: '核心' }],
      }),
    )

    expect(parsed.groups).toEqual([{ id: 'g1', nodes: ['sw', 'clk'] }])
    expect(parsed.folds).toEqual([
      { id: 'legacy-1', nodes: ['sw', 'clk'], collapsed: true, label: '核心' },
    ])
  })

  it('treats non-boolean collapsed values as expanded and drops invalid labels', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes,
        wires: [],
        groups: [{ id: 'g1', nodes: ['sw', 'clk'], collapsed: 'yes', auto: 'yes', label: 42 }],
      }),
    )

    expect(parsed.groups).toEqual([{ id: 'g1', nodes: ['sw', 'clk'] }])
    expect(parsed.folds).toEqual([])
  })

  it('normalizes missing clock and text fields', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes: [
          { id: 'clk', type: 'clock', x: 0, y: 0, value: 0, freq: 0 },
          { id: 'label', type: 'text', x: 0, y: 0, value: 0 },
        ],
        wires: [],
      }),
    )

    expect(parsed.nodes[0]).toMatchObject({ type: 'clock', freq: 1 })
    expect(parsed.nodes[1]).toMatchObject({ type: 'text', text: '' })
    expect(parsed.groups).toEqual([])
    expect(parsed.folds).toEqual([])
  })

  it('round-trips decoder nodes and their input/output wires', () => {
    const decoderNodes: CircuitNode[] = [
      { id: 'a2', type: 'switch', x: 0, y: 0, value: 1 },
      { id: 'a1', type: 'switch', x: 0, y: 40, value: 0 },
      { id: 'a0', type: 'switch', x: 0, y: 80, value: 1 },
      { id: 'dec', type: 'dec3to8', x: 160, y: 0, value: 0 },
      { id: 'lamp', type: 'lamp', x: 320, y: 80, value: 0 },
    ]
    const decoderWires: Wire[] = [
      { id: 'w-a2', from: { nodeId: 'a2', port: 'out' }, to: { nodeId: 'dec', port: 'a2' } },
      { id: 'w-a1', from: { nodeId: 'a1', port: 'out' }, to: { nodeId: 'dec', port: 'a1' } },
      { id: 'w-a0', from: { nodeId: 'a0', port: 'out' }, to: { nodeId: 'dec', port: 'a0' } },
      { id: 'w-y5', from: { nodeId: 'dec', port: 'y5' }, to: { nodeId: 'lamp', port: 'a' } },
    ]

    const parsed = parseCircuit(serializeCircuit(decoderNodes, decoderWires, [], []))

    expect(parsed).toEqual({ nodes: decoderNodes, wires: decoderWires, groups: [], folds: [] })
  })

  it('rejects duplicate input connections', () => {
    const text = JSON.stringify({
      nodes: [
        { id: 'a', type: 'switch', x: 0, y: 0, value: 0 },
        { id: 'b', type: 'switch', x: 0, y: 80, value: 0 },
        { id: 'and', type: 'and', x: 120, y: 0, value: 0 },
      ],
      wires: [
        { id: 'w1', from: { nodeId: 'a', port: 'out' }, to: { nodeId: 'and', port: 'a' } },
        { id: 'w2', from: { nodeId: 'b', port: 'out' }, to: { nodeId: 'and', port: 'a' } },
      ],
    })

    expect(() => parseCircuit(text)).toThrow('duplicate input connection')
  })

  it('rejects overlapping groups', () => {
    const text = JSON.stringify({
      nodes: [
        { id: 'a', type: 'switch', x: 0, y: 0, value: 0 },
        { id: 'b', type: 'switch', x: 0, y: 80, value: 0 },
        { id: 'c', type: 'lamp', x: 160, y: 20, value: 0 },
      ],
      wires: [],
      groups: [
        { id: 'g1', nodes: ['a', 'b'] },
        { id: 'g2', nodes: ['b', 'c'] },
      ],
    })

    expect(() => parseCircuit(text)).toThrow('invalid group nodes')
  })

  it('rejects overlapping folds', () => {
    const text = JSON.stringify({
      nodes: [
        { id: 'a', type: 'switch', x: 0, y: 0, value: 0 },
        { id: 'b', type: 'switch', x: 0, y: 80, value: 0 },
        { id: 'c', type: 'lamp', x: 160, y: 20, value: 0 },
      ],
      wires: [],
      folds: [
        { id: 'f1', nodes: ['a', 'b'] },
        { id: 'f2', nodes: ['b', 'c'] },
      ],
    })

    expect(() => parseCircuit(text)).toThrow('invalid fold nodes')
  })

  it('rejects invalid JSON and unknown node types', () => {
    expect(() => parseCircuit('{')).toThrow('invalid json')
    expect(() =>
      parseCircuit(
        JSON.stringify({
          nodes: [{ id: 'x', type: 'relay', x: 0, y: 0, value: 0 }],
          wires: [],
        }),
      ),
    ).toThrow('invalid node type')
  })
})

describe('local storage persistence', () => {
  it('saves and loads a circuit', () => {
    saveStoredCircuit(nodes, wires, groups, folds)

    expect(localStorage.getItem(STORAGE_KEY)).toContain('"linea-circuit"')
    expect(loadStoredCircuit()).toEqual({ nodes, wires, groups, folds })
  })

  it('backs up corrupt stored data before returning an empty circuit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const corrupt = '{not json'
    localStorage.setItem(STORAGE_KEY, corrupt)

    expect(loadStoredCircuit()).toBeNull()
    expect(localStorage.getItem(STORAGE_BACKUP_KEY)).toBe(corrupt)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('reports storage write failures without throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })

    expect(saveStoredCircuit(nodes, wires, groups, folds)).toBe(false)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('rejects IDs that can alias signal keys or fixed ports', () => {
    expect(() => parseCircuit(JSON.stringify({
      nodes: [{ id: 'a:b', type: 'switch', x: 0, y: 0, value: 0 }],
      wires: [],
    }))).toThrow('invalid node')

    expect(() => parseCircuit(JSON.stringify({
      nodes: [{
        id: 'split',
        type: 'split',
        x: 0,
        y: 0,
        value: 0,
        params: { width: 1, slices: [{ id: 'in', text: '0' }] },
      }],
      wires: [],
    }))).toThrow('invalid slices')

    expect(() => parseCircuit(JSON.stringify({
      nodes: [{
        id: 'merge',
        type: 'merge',
        x: 0,
        y: 0,
        value: 0,
        params: { width: 1, inputs: [{ id: 'out', width: 1 }] },
      }],
      wires: [],
    }))).toThrow('invalid inputs')
  })
})

describe('bus parameters', () => {
  it('defaults widths, clamps the range, and masks constant values', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes: [
          { id: 'add', type: 'adder', x: 0, y: 0, value: 0 },
          { id: 'c', type: 'const', x: 0, y: 0, value: 0, params: { width: 3, value: '15' } },
          { id: 'wide', type: 'const', x: 0, y: 0, value: 0, params: { width: 999, value: '-2' } },
        ],
        wires: [],
      }),
    )

    expect(parsed.nodes[0].params).toEqual({ width: 4 })
    expect(parsed.nodes[1].params).toEqual({ width: 3, value: '7' })
    expect(parsed.nodes[2].params).toEqual({ width: 64, value: '0' })
  })

  it('keeps a const radix and drops invalid ones', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes: [
          { id: 'hex', type: 'const', x: 0, y: 0, value: 0, params: { width: 8, value: '255', radix: 'hex' } },
          { id: 'bad', type: 'const', x: 0, y: 0, value: 0, params: { width: 8, value: '10', radix: 'oct' } },
        ],
        wires: [],
      }),
    )

    expect(parsed.nodes[0].params).toEqual({ width: 8, value: '255', radix: 'hex' })
    expect(parsed.nodes[1].params).toEqual({ width: 8, value: '10' })
  })

  it('round-trips bus params and wires', () => {
    const busNodes: CircuitNode[] = [
      { id: 'c', type: 'const', x: 0, y: 0, value: 0, params: { width: 8, value: '200' } },
      { id: 'add', type: 'adder', x: 160, y: 0, value: 0, params: { width: 8 } },
    ]
    const busWires: Wire[] = [
      { id: 'w', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 'add', port: 'a' } },
    ]

    expect(parseCircuit(serializeCircuit(busNodes, busWires, [], []))).toEqual({
      nodes: busNodes,
      wires: busWires,
      groups: [],
      folds: [],
    })
  })

  it('round-trips both display input modes and defaults legacy displays to bits', () => {
    const displayNodes: CircuitNode[] = [
      {
        id: 'bits',
        type: 'display',
        x: 0,
        y: 0,
        value: 0,
        params: { inputMode: 'bits' },
      },
      {
        id: 'bus',
        type: 'display',
        x: 120,
        y: 0,
        value: 0,
        params: { inputMode: 'bus' },
      },
    ]
    const displayWires: Wire[] = [
      { id: 'w-bits', from: { nodeId: 'sw', port: 'out' }, to: { nodeId: 'bits', port: 'a' } },
      { id: 'w-bus', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 'bus', port: 'in' } },
    ]
    const displayCircuitNodes = [
      nodes.find(node => node.id === 'sw')!,
      { id: 'c', type: 'const', x: 0, y: 80, value: 0, params: { width: 4, value: '5' } } as CircuitNode,
      ...displayNodes,
    ]

    expect(parseCircuit(serializeCircuit(displayCircuitNodes, displayWires, [], []))).toEqual({
      nodes: displayCircuitNodes,
      wires: displayWires,
      groups: [],
      folds: [],
    })

    const legacy = parseCircuit(
      JSON.stringify({
        nodes: [{ id: 'legacy', type: 'display', x: 0, y: 0, value: 0 }],
        wires: [],
      }),
    )
    expect(legacy.nodes[0].params).toBeUndefined()

    const invalid = parseCircuit(
      JSON.stringify({
        nodes: [
          { id: 'bad', type: 'display', x: 0, y: 0, value: 0, params: { inputMode: 'wide' } },
        ],
        wires: [],
      }),
    )
    expect(invalid.nodes[0].params).toBeUndefined()
  })

  it('rejects display wires that do not match the selected input mode', () => {
    const nodes = [
      { id: 'bit', type: 'switch', x: 0, y: 0, value: 0 },
      { id: 'bus', type: 'const', x: 0, y: 80, value: 0, params: { width: 4, value: '5' } },
      { id: 'display', type: 'display', x: 120, y: 0, value: 0, params: { inputMode: 'bus' } },
    ]

    expect(() =>
      parseCircuit(
        JSON.stringify({
          nodes,
          wires: [
            { id: 'w', from: { nodeId: 'bit', port: 'out' }, to: { nodeId: 'display', port: 'in' } },
          ],
        }),
      ),
    ).toThrow('wire width mismatch')

    expect(() =>
      parseCircuit(
        JSON.stringify({
          nodes: [nodes[0], nodes[2]],
          wires: [
            { id: 'w', from: { nodeId: 'bit', port: 'out' }, to: { nodeId: 'display', port: 'a' } },
          ],
        }),
      ),
    ).toThrow('invalid input port')
  })

  it('rejects wires between ports of different widths', () => {
    const text = JSON.stringify({
      nodes: [
        { id: 'c', type: 'const', x: 0, y: 0, value: 0, params: { width: 4, value: '1' } },
        { id: 'and', type: 'and', x: 160, y: 0, value: 0 },
      ],
      wires: [{ id: 'w', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 'and', port: 'a' } }],
    })

    expect(() => parseCircuit(text)).toThrow('wire width mismatch')
  })

  it('validates splitter ports against the declared width', () => {
    const valid = JSON.stringify({
      nodes: [
        { id: 's', type: 'split', x: 0, y: 0, value: 0, params: { width: 4 } },
        { id: 'm', type: 'merge', x: 160, y: 0, value: 0, params: { width: 4 } },
      ],
      wires: [{ id: 'w', from: { nodeId: 's', port: 'y3' }, to: { nodeId: 'm', port: 'x3' } }],
    })
    expect(parseCircuit(valid).wires).toHaveLength(1)

    const invalid = JSON.stringify({
      nodes: [
        { id: 's', type: 'split', x: 0, y: 0, value: 0, params: { width: 4 } },
        { id: 'm', type: 'merge', x: 160, y: 0, value: 0, params: { width: 4 } },
      ],
      wires: [{ id: 'w', from: { nodeId: 's', port: 'y4' }, to: { nodeId: 'm', port: 'x4' } }],
    })
    expect(() => parseCircuit(invalid)).toThrow('invalid output port')
  })

  it('loads custom slices and defaults them for older files', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes: [
          {
            id: 's',
            type: 'split',
            x: 0,
            y: 0,
            value: 0,
            params: { width: 4, slices: [{ id: 'lo', text: '2:0' }, { id: 'hi', text: '3' }] },
          },
          { id: 'm', type: 'merge', x: 200, y: 0, value: 0, params: { width: 4 } },
        ],
        wires: [{ id: 'w', from: { nodeId: 's', port: 'hi' }, to: { nodeId: 'm', port: 'x3' } }],
      }),
    )

    expect(parsed.nodes[0].params).toEqual({
      width: 4,
      slices: [
        { id: 'hi', text: '3' },
        { id: 'lo', text: '2:0' },
      ],
    })
    expect(parsed.nodes[1].params).toEqual({
      width: 4,
      inputs: [
        { id: 'x0', width: 1 },
        { id: 'x1', width: 1 },
        { id: 'x2', width: 1 },
        { id: 'x3', width: 1 },
      ],
    })
    expect(parsed.wires).toHaveLength(1)
  })

  it('flips legacy splitter slices once and keeps the new order', () => {
    const make = (version?: number) =>
      JSON.stringify({
        ...(version === undefined ? {} : { version }),
        nodes: [{ id: 's', type: 'split', x: 0, y: 0, value: 0, params: { width: 4 } }],
        wires: [],
      })

    const legacy = parseCircuit(make(1))
    expect(legacy.nodes[0].params?.slices).toEqual([
      { id: 'y3', text: '3' },
      { id: 'y2', text: '2' },
      { id: 'y1', text: '1' },
      { id: 'y0', text: '0' },
    ])

    const current = parseCircuit(make(2))
    expect(current.nodes[0].params?.slices).toEqual([
      { id: 'y0', text: '3' },
      { id: 'y1', text: '2' },
      { id: 'y2', text: '1' },
      { id: 'y3', text: '0' },
    ])
  })

  it('migrates legacy merger slices into fixed-width inputs', () => {
    const parsed = parseCircuit(
      JSON.stringify({
        nodes: [
          {
            id: 'm',
            type: 'merge',
            x: 0,
            y: 0,
            value: 0,
            params: { width: 4, slices: [{ id: 'lo', text: '3:0' }, { id: 'hi', text: '5:4' }] },
          },
        ],
        wires: [],
      }),
    )

    expect(parsed.nodes[0].params).toEqual({
      width: 6,
      inputs: [
        { id: 'lo', width: 4, start: 0 },
        { id: 'hi', width: 2, start: 4 },
      ],
    })
  })

  it('rejects legacy non-contiguous merger slices instead of changing their mapping', () => {
    const text = JSON.stringify({
      version: 1,
      nodes: [
        {
          id: 'c',
          type: 'const',
          x: 0,
          y: 0,
          value: 0,
          params: { width: 2, value: '2' },
        },
        {
          id: 'm',
          type: 'merge',
          x: 160,
          y: 0,
          value: 0,
          params: { width: 4, slices: [{ id: 'x0', text: '0,2' }] },
        },
      ],
      wires: [
        { id: 'w', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 'm', port: 'x0' } },
      ],
    })

    expect(() => parseCircuit(text)).toThrow('invalid inputs')
  })

  it('round-trips merger inputs and recomputes the stored width', () => {
    const merge: CircuitNode = {
      id: 'm',
      type: 'merge',
      x: 0,
      y: 0,
      value: 0,
      params: {
        width: 6,
        inputs: [
          { id: 'x0', width: 2, start: 4 },
          { id: 'x1', width: 3, start: 0 },
        ],
      },
    }
    const parsed = parseCircuit(serializeCircuit([merge], [], [], []))

    expect(parsed.nodes[0].params).toEqual(merge.params)

    const stale = parseCircuit(
      JSON.stringify({
        nodes: [
          {
            id: 'm',
            type: 'merge',
            x: 0,
            y: 0,
            value: 0,
            params: {
              width: 99,
              inputs: [
                { id: 'x0', width: 2, start: 4 },
                { id: 'x1', width: 3, start: 0 },
              ],
            },
          },
        ],
        wires: [],
      }),
    )
    expect(stale.nodes[0].params).toEqual(merge.params)
  })

  it('rejects invalid merger inputs', () => {
    const make = (inputs: unknown) =>
      JSON.stringify({
        nodes: [{ id: 'n', type: 'merge', x: 0, y: 0, value: 0, params: { inputs } }],
        wires: [],
      })

    expect(() => parseCircuit(make([{ id: 'x0', width: 0 }]))).toThrow('invalid inputs')
    expect(() => parseCircuit(make([{ id: 'x0', width: 1.5 }]))).toThrow('invalid inputs')
    expect(() => parseCircuit(make([{ id: 'x0', width: 65 }]))).toThrow('invalid inputs')
    expect(() =>
      parseCircuit(make([{ id: 'x0', width: 1 }, { id: 'x0', width: 1 }])),
    ).toThrow('invalid inputs')
    expect(() =>
      parseCircuit(make([{ id: 'x0', width: 64 }, { id: 'x1', width: 1 }])),
    ).toThrow('invalid inputs')
    expect(() => parseCircuit(make([{ id: 'x0', width: 2, start: -1 }]))).toThrow('invalid inputs')
    expect(() => parseCircuit(make([{ id: 'x0', width: 2, start: 63 }]))).toThrow('invalid inputs')
    expect(() =>
      parseCircuit(make([{ id: 'x0', width: 2, start: 2 }, { id: 'x1', width: 2, start: 3 }])),
    ).toThrow('invalid inputs')
  })

  it('rejects malformed, out-of-range and overlapping slices', () => {
    const make = (type: string, slices: unknown) =>
      JSON.stringify({
        nodes: [{ id: 'n', type, x: 0, y: 0, value: 0, params: { width: 4, slices } }],
        wires: [],
      })

    expect(() => parseCircuit(make('split', [{ id: 'a', text: '0:2' }]))).toThrow('invalid slices')
    expect(() => parseCircuit(make('split', [{ id: 'a', text: '4' }]))).toThrow('invalid slices')
    expect(() =>
      parseCircuit(make('merge', [{ id: 'a', text: '1' }, { id: 'b', text: '1' }])),
    ).toThrow('invalid slices')
    expect(() => parseCircuit(make('split', []))).toThrow('invalid slices')
  })
})
