import { describe, expect, it } from 'vitest'
import { nodeSpec } from '../../src/circuit/specs'
import type { CircuitNode, MergeInput, NodeSlice } from '../../src/types'

function splitNode(slices: NodeSlice[]): CircuitNode {
  return {
    id: 'split',
    type: 'split',
    x: 0,
    y: 0,
    value: 0,
    params: { width: 6, slices },
  }
}

function mergeNode(inputs: MergeInput[]): CircuitNode {
  return {
    id: 'merge',
    type: 'merge',
    x: 0,
    y: 0,
    value: 0,
    params: { width: 6, inputs },
  }
}

describe('parametric port presentation', () => {
  it('orders splitter ports by highest bit without changing their IDs', () => {
    const node = splitNode([
      { id: 'low', text: '1' },
      { id: 'mixed', text: '2,0' },
      { id: 'high', text: '5:4' },
      { id: 'middle', text: '3' },
    ])

    expect(nodeSpec(node).outs.map(port => [port.id, port.label])).toEqual([
      ['high', '[5:4]'],
      ['middle', '[3]'],
      ['mixed', '[2,0]'],
      ['low', '[1]'],
    ])
  })

  it('orders merger ports by occupied bits while preserving stored IDs', () => {
    const node = mergeNode([
      { id: 'x0', width: 1, start: 0 },
      { id: 'x1', width: 2, start: 4 },
      { id: 'x2', width: 2 },
    ])

    expect(nodeSpec(node).ins.map(port => [port.id, port.label])).toEqual([
      ['x1', '[5:4]'],
      ['x2', '[3:2]'],
      ['x0', '[0]'],
    ])
  })

  it('presents seven-segment inputs as MSB-to-LSB bit labels with stable IDs', () => {
    const node: CircuitNode = { id: 'display', type: 'display', x: 0, y: 0, value: 0 }

    expect(nodeSpec(node).ins.map(port => [port.id, port.label])).toEqual([
      ['d', '[3]'],
      ['c', '[2]'],
      ['b', '[1]'],
      ['a', '[0]'],
    ])
  })

  it('presents bus-mode seven-segment input as one fixed 4-bit port', () => {
    const node: CircuitNode = {
      id: 'display',
      type: 'display',
      x: 0,
      y: 0,
      value: 0,
      params: { inputMode: 'bus' },
    }

    expect(nodeSpec(node).ins.map(port => [port.id, port.label, port.width])).toEqual([
      ['in', '[3:0]', 4],
    ])
    expect(nodeSpec({ ...node, params: undefined }).ins.map(port => port.id)).toEqual([
      'd',
      'c',
      'b',
      'a',
    ])
  })
})
