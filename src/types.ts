export type NodeType =
  | 'switch'
  | 'clock'
  | 'lamp'
  | 'display'
  | 'dff'
  | 'jkff'
  | 'tff'
  | 'srlatch'
  | 'text'
  | 'mux'
  | 'dec2to4'
  | 'dec3to8'
  | 'and'
  | 'or'
  | 'not'
  | 'xor'
  | 'nand'
  | 'nor'
  | 'xnor'
  | 'adder'
  | 'split'
  | 'merge'
  | 'const'
  | 'module'

export type BasicNodeType = Exclude<NodeType, 'text' | 'module'>

export type Tool = 'select' | 'pan'

export type Bit = 0 | 1

export type Signal = bigint

export interface NodeSlice {
  id: string
  text: string
}

export interface MergeInput {
  id: string
  width: number
  start?: number
}

export type ConstRadix = 'dec' | 'hex' | 'bin'
export type DisplayInputMode = 'bits' | 'bus'

export interface NodeParams {
  width?: number
  value?: string
  slices?: NodeSlice[]
  inputs?: MergeInput[]
  radix?: ConstRadix
  inputMode?: DisplayInputMode
}

export interface Vec {
  x: number
  y: number
}

export interface CircuitNode {
  id: string
  type: NodeType
  x: number
  y: number
  value: Bit
  freq?: number
  text?: string
  params?: NodeParams
  moduleId?: string
}

export interface WireEnd {
  nodeId: string
  port: string
}

export interface Wire {
  id: string
  from: WireEnd
  to: WireEnd
}

export interface CircuitGroup {
  id: string
  nodes: string[]
}

export interface CircuitFold {
  id: string
  nodes: string[]
  collapsed?: boolean
  label?: string
}

export interface ModuleInputPort {
  id: string
  name: string
  dir: 'in'
  width: number
  targets: WireEnd[]
}

export interface ModuleOutputPort {
  id: string
  name: string
  dir: 'out'
  width: number
  source: WireEnd
}

export type ModulePort = ModuleInputPort | ModuleOutputPort

export interface ModuleBody {
  nodes: CircuitNode[]
  wires: Wire[]
  groups: CircuitGroup[]
  folds: CircuitFold[]
}

export interface ModuleDefinition {
  id: string
  name: string
  ports: ModulePort[]
  body: ModuleBody
}

export interface Selection {
  nodes: string[]
  wires: string[]
}

export interface ViewState {
  x: number
  y: number
  zoom: number
}
