import { describe, expect, it } from 'vitest'
import {
  defaultSlices,
  findSliceError,
  formatSliceText,
  parseSliceText,
  trimSlices,
} from '../../src/circuit/slices'
import type { NodeSlice } from '../../src/types'

function slices(...texts: string[]): NodeSlice[] {
  return texts.map((text, index) => ({ id: `p${index}`, text }))
}

describe('slice parsing', () => {
  it('parses high:low ranges into wire order', () => {
    expect(parseSliceText('[2:0]', 4)).toEqual({ ok: true, bits: [0, 1, 2] })
    expect(parseSliceText('3:3', 4)).toEqual({ ok: true, bits: [3] })
  })

  it('keeps list order and mixes lists with ranges', () => {
    expect(parseSliceText('[0,3]', 4)).toEqual({ ok: true, bits: [0, 3] })
    expect(parseSliceText('2,1:0', 4)).toEqual({ ok: true, bits: [2, 0, 1] })
  })

  it('rejects low:high ranges, out-of-range and duplicate bits', () => {
    expect(parseSliceText('[0:2]', 4)).toEqual({ ok: false, reason: 'order' })
    expect(parseSliceText('4', 4)).toEqual({ ok: false, reason: 'range' })
    expect(parseSliceText('1:0,0', 4)).toEqual({ ok: false, reason: 'duplicate' })
    expect(parseSliceText('abc', 4)).toEqual({ ok: false, reason: 'syntax' })
    expect(parseSliceText('', 4)).toEqual({ ok: false, reason: 'syntax' })
    expect(parseSliceText('[2:0', 4)).toEqual({ ok: false, reason: 'syntax' })
  })

  it('formats bits back into compact text', () => {
    expect(formatSliceText([0, 1, 2])).toBe('2:0')
    expect(formatSliceText([3, 0])).toBe('3,0')
    expect(formatSliceText([1])).toBe('1')
  })
})

describe('slice validation', () => {
  it('flags merge overlaps but allows splitter overlap', () => {
    expect(findSliceError(slices('2:0', '1'), 'merge', 4)).toEqual({
      index: 1,
      kind: 'overlap',
      bit: 1,
    })
    expect(findSliceError(slices('2:0', '1'), 'split', 4)).toBeNull()
  })

  it('flags empty lists and malformed entries', () => {
    expect(findSliceError([], 'split', 4)).toEqual({ index: -1, kind: 'empty' })
    expect(findSliceError(slices('0:2'), 'split', 4)).toEqual({ index: 0, kind: 'order' })
    expect(findSliceError(slices(''), 'split', 4)).toEqual({ index: 0, kind: 'syntax' })
  })

  it('trims bits beyond the new width and falls back to per-bit slices', () => {
    expect(trimSlices(slices('3:0', '3'), 'split', 4, 2)).toEqual([{ id: 'p0', text: '1:0' }])
    expect(trimSlices(slices('3'), 'split', 4, 2)).toEqual(defaultSlices('split', 2))
  })
})
