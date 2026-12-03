<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CircuitNode from './CircuitNode.vue'
import {
  addNode,
  addText,
  alignSelection,
  canAlignSelection,
  canConnect,
  circuit,
  clipboardState,
  CLOCK_RATES,
  addMergeInput,
  activeModule,
  addModuleInstance,
  canEncapsulateSelection,
  collapseFold,
  collapseMode,
  connect,
  connectIssue,
  copySelection,
  cutSelection,
  cycleClockFreq,
  deleteSelection,
  duplicateSelection,
  encapsulateSelection,
  enterModule,
  exitModule,
  expandFold,
  flushNudge,
  groupSelection,
  isBoundaryNode,
  isModuleScope,
  nudgeSelection,
  pasteClipboard,
  panelState,
  checks,
  persistCircuitState,
  previewEncapsulation,
  recordHistory,
  removeMergeInput,
  removeNode,
  renameFold,
  selectAll,
  setClockFreq,
  setConstantValue,
  setConstRadix,
  setDisplayInputMode,
  setMergeInputStart,
  setModuleName,
  setModulePortName,
  setNodeSlices,
  setNodeWidth,
  toggleNode,
  toggleSelectionCollapse,
  unfoldFold,
  ungroupSelection,
} from '../circuit/store'
import type { AlignEdge } from '../circuit/store'
import { NODE_SPECS, DEFAULT_WIDTH, MAX_WIDTH, clampWidth, constRadix, displayInputMode, formatConstValue, mergeInputs, mergeWidth, nodeFrame, nodeSlices, nodeSpec, portPointOf, portWidth, textMetrics, wirePath, type NodeSpec } from '../circuit/specs'
import { findSliceError, MAX_PORTS, nextPortId, parseSliceText, type SliceError } from '../circuit/slices'
import { sliceLimit } from '../circuit/widths'
import { advance, createRuntime, simulate, type Simulation } from '../circuit/simulate'
import type { CheckIssue } from '../circuit/checks'
import { t, i18n, modLabel, shiftLabel, nodeLabel } from '../i18n'
import type {
  BasicNodeType,
  CircuitFold,
  CircuitGroup,
  CircuitNode as CircuitNodeData,
  DisplayInputMode,
  NodeSlice,
  NodeType,
  Signal,
  Vec,
  WireEnd,
} from '../types'

const stage = ref<HTMLDivElement | null>(null)
const svg = ref<SVGSVGElement | null>(null)

interface DragState {
  id: string
  type: NodeType
  sx: number
  sy: number
  wx: number
  wy: number
  origins: { id: string; x: number; y: number }[]
  multi: boolean
  moved: boolean
  fromFrame?: boolean
}

interface MarqueeState {
  ax: number
  ay: number
  bx: number
  by: number
  sx: number
  sy: number
  additive: boolean
  moved: boolean
}

interface PanState {
  sx: number
  sy: number
  vx: number
  vy: number
}

const drag = ref<DragState | null>(null)
const pan = ref<PanState | null>(null)
const panning = ref(false)
const spaceHeld = ref(false)
const marquee = ref<MarqueeState | null>(null)
const wiring = ref<{ from: WireEnd; x: number; y: number } | null>(null)
const keyboardWiring = ref(false)
const hoverIn = ref<WireEnd | null>(null)
const TICK = 50
const EMPTY_PORTS: string[] = []
const EMPTY_VALUES: Record<string, Signal> = {}
let runtime = createRuntime()
let timer: number | undefined
let cascade = 0
let autoFit = true
let observer: ResizeObserver | null = null

type MenuTarget = { kind: 'node'; id: string } | { kind: 'wire'; id: string } | { kind: 'canvas' }
type MenuAction =
  | 'group'
  | 'ungroup'
  | 'encapsulate'
  | 'editModule'
  | 'align'
  | 'collapse'
  | 'rename'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'delete'
type MenuIcon =
  | 'group'
  | 'ungroup'
  | 'module'
  | 'editModule'
  | 'align'
  | 'collapse'
  | 'unfold'
  | 'rename'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'delete'

interface MenuItem {
  id: MenuAction
  label: string
  icon: MenuIcon
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
}

interface AlignMenuItem {
  edge: AlignEdge
  label: string
}

const ALIGN_EDGES: AlignEdge[] = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom']

interface GroupBox {
  id: string
  x: number
  y: number
  w: number
  h: number
  selected: boolean
}

const menu = ref<{ x: number; y: number; target: MenuTarget } | null>(null)
const menuEl = ref<HTMLDivElement | null>(null)
const menuPos = ref({ left: 0, top: 0 })
const alignOpen = ref(false)
const alignEl = ref<HTMLDivElement | null>(null)
const alignPos = ref({ left: 0, top: 0 })

const selectedNodeIds = computed(() => new Set(circuit.selection?.nodes ?? []))
const selectedWireIds = computed(() => new Set(circuit.selection?.wires ?? []))
const nodeById = computed(() => new Map(circuit.nodes.map(node => [node.id, node])))
const nodeFrames = computed(() => new Map(circuit.nodes.map(node => [node.id, nodeFrame(node, circuit.modules)])))

interface IssueRing {
  key: string
  severity: 'error' | 'warning'
  x: number
  y: number
  w: number
  h: number
}

interface IssuePortMark {
  key: string
  severity: 'error' | 'warning'
  x: number
  y: number
}

/**
 * 只标注当前作用域的问题，跨模块的问题等定位跳转后再显示。
 * 检查面板关闭时不标注：搭电路途中几乎每根线都有“未驱动输入”，
 * 常驻警告会盖住器件本身，检查应当是用户主动发起的动作。
 */
const scopedIssues = computed(() => {
  if (!panelState.check) return []
  const scopeKey = circuit.scopePath.join('/')
  return checks.value.filter(issue => issue.scope.join('/') === scopeKey)
})

const issueMarks = computed(() => {
  const ports: IssuePortMark[] = []
  const rings = new Map<string, IssueRing>()
  for (const issue of scopedIssues.value) {
    if (issue.port) {
      const node = nodeById.value.get(issue.nodeIds[0])
      const point = node ? portPointOf(node, issue.port, circuit.modules) : null
      if (!point) continue
      ports.push({ key: issue.id, severity: issue.severity, x: point.x, y: point.y })
      continue
    }
    for (const id of issue.nodeIds) {
      if (rings.has(id)) continue
      const node = nodeById.value.get(id)
      if (!node) continue
      const frame = nodeFrame(node, circuit.modules)
      rings.set(id, { key: `issue-${id}`, severity: issue.severity, ...frame })
    }
  }
  return { ports, rings: [...rings.values()] }
})
const previewedIssue = ref<CheckIssue | null>(null)

watch(
  () => panelState.check,
  open => {
    if (!open) previewedIssue.value = null
  },
)

/** 悬停或键盘聚焦问题行时，在当前作用域预览对应器件与端口 */
const previewMarks = computed(() => {
  const issue = previewedIssue.value
  if (!issue || !panelState.check) return { ports: [], rings: [] }
  if (issue.scope.join('/') !== circuit.scopePath.join('/')) return { ports: [], rings: [] }
  const ports: IssuePortMark[] = []
  const rings: IssueRing[] = []
  for (const id of issue.nodeIds) {
    const node = nodeById.value.get(id)
    if (!node) continue
    rings.push({ key: `preview-${id}`, severity: issue.severity, ...nodeFrame(node, circuit.modules) })
  }
  if (issue.port) {
    const node = nodeById.value.get(issue.nodeIds[0])
    const point = node ? portPointOf(node, issue.port, circuit.modules) : null
    if (point) ports.push({ key: `preview-port-${issue.id}`, severity: issue.severity, ...point })
  }
  return { ports, rings }
})

function previewIssue(issue: CheckIssue | null) {
  previewedIssue.value = issue
}
const groupByNode = computed(() => {
  const map = new Map<string, CircuitGroup>()
  for (const group of circuit.groups) {
    for (const id of group.nodes) {
      if (!map.has(id)) map.set(id, group)
    }
  }
  return map
})
const touchedGroups = computed(() =>
  circuit.groups.filter(group => group.nodes.some(id => selectedNodeIds.value.has(id))),
)
const canGroupSelection = computed(() => {
  const count = selectedNodeIds.value.size
  if (count < 2) return false
  const groups = touchedGroups.value
  if (groups.length !== 1) return true
  const group = groups[0]
  return !(group.nodes.length === count && group.nodes.every(id => selectedNodeIds.value.has(id)))
})
const canUngroupSelection = computed(() => touchedGroups.value.length > 0)
const canAlign = computed(() => canAlignSelection())
const alignItems = computed<AlignMenuItem[]>(() =>
  ALIGN_EDGES.map(edge => ({ edge, label: t(`align.${edge}`) })),
)
const selectionCollapse = computed(() => collapseMode())
const renameTarget = computed<CircuitFold | null>(() => {
  const selection = circuit.selection
  if (!selection || selection.nodes.length < 2) return null
  const selected = new Set(selection.nodes)
  return (
    circuit.folds.find(
      fold =>
        fold.nodes.length === selected.size && fold.nodes.every(id => selected.has(id)),
    ) ?? null
  )
})
const contextFoldTarget = computed<CircuitFold | null>(() => {
  const target = menu.value?.target
  if (target?.kind !== 'node') return null
  const fold = circuit.folds.find(item => !item.collapsed && item.nodes.includes(target.id))
  if (!fold) return null
  const selection = circuit.selection
  if (!selection) return null
  const selected = new Set(selection.nodes)
  if (fold.nodes.length === selected.size && fold.nodes.every(id => selected.has(id))) return null
  return fold
})

const menuItems = computed<MenuItem[]>(() => {
  const target = menu.value?.target
  if (!target) return []
  const isNode = target.kind === 'node'
  const isWire = target.kind === 'wire'
  const targetNode = isNode ? nodeById.value.get(target.id) : null
  const hasNodes = (circuit.selection?.nodes.length ?? 0) > 0
  const hasWires = (circuit.selection?.wires.length ?? 0) > 0
  const hasDeletableNodes = (circuit.selection?.nodes ?? []).some(id => !isBoundaryNode(id))
  const unfolding = selectionCollapse.value === 'expand' || Boolean(contextFoldTarget.value)
  const canCollapse = Boolean(selectionCollapse.value) || Boolean(contextFoldTarget.value)
  const ungrouping = canUngroupSelection.value && !canGroupSelection.value
  return [
    {
      id: ungrouping ? 'ungroup' : 'group',
      label: ungrouping ? t('menu.ungroup') : t('menu.group'),
      icon: ungrouping ? 'ungroup' : 'group',
      disabled: !isNode || (!canGroupSelection.value && !canUngroupSelection.value),
    },
    {
      id: 'encapsulate',
      label: t('menu.encapsulate'),
      icon: 'module',
      disabled: !isNode || !canEncapsulateSelection(),
    },
    {
      id: 'editModule',
      label: t('menu.editModule'),
      icon: 'editModule',
      disabled: targetNode?.type !== 'module' || !targetNode.moduleId,
    },
    {
      id: 'align',
      label: t('menu.align'),
      icon: 'align',
      separatorBefore: true,
      disabled: !canAlign.value,
    },
    {
      id: 'collapse',
      label: unfolding ? t('menu.unfold') : t('menu.collapse'),
      icon: unfolding ? 'unfold' : 'collapse',
      shortcut: `${shiftLabel}F`,
      disabled: !canCollapse,
    },
    {
      id: 'rename',
      label: t('menu.rename'),
      icon: 'rename',
      disabled: !renameTarget.value,
    },
    {
      id: 'cut',
      label: t('menu.cut'),
      icon: 'cut',
      shortcut: `${modLabel}X`,
      separatorBefore: true,
      disabled: !isNode || !hasDeletableNodes,
    },
    {
      id: 'copy',
      label: t('menu.copy'),
      icon: 'copy',
      shortcut: `${modLabel}C`,
      disabled: !isNode || !hasNodes,
    },
    {
      id: 'paste',
      label: t('menu.paste'),
      icon: 'paste',
      shortcut: `${modLabel}V`,
      disabled: !clipboardState.hasData,
    },
    {
      id: 'duplicate',
      label: t('menu.duplicate'),
      icon: 'duplicate',
      shortcut: `${modLabel}D`,
      disabled: !isNode || !hasNodes,
    },
    {
      id: 'delete',
      label: isWire ? t('menu.deleteWire') : t('menu.delete'),
      icon: 'delete',
      shortcut: 'Del',
      danger: true,
      disabled: isWire ? !hasWires : !isNode || (!hasDeletableNodes && !hasWires),
    },
  ]
})

interface EditingState {
  id: string
  original: string
}

const editing = ref<EditingState | null>(null)
const editValue = ref('')
const editorRef = ref<HTMLTextAreaElement | null>(null)

interface RenameState {
  id: string
}

const renaming = ref<RenameState | null>(null)
const renameValue = ref('')
const renameRef = ref<HTMLInputElement | null>(null)

const moduleDialogOpen = ref(false)
const moduleDialogRef = ref<HTMLFormElement | null>(null)
const moduleDialogReturnNodeId = ref<string | null>(null)
const moduleName = ref('')
const modulePortNames = ref<Record<string, string>>({})
const moduleNameRef = ref<HTMLInputElement | null>(null)
const scopeBackRef = ref<HTMLButtonElement | null>(null)
const moduleReturnFocusId = ref<string | null>(null)
const modulePreview = computed(() => moduleDialogOpen.value ? previewEncapsulation(moduleName.value) : null)
const currentModule = computed(() => activeModule())

function openModuleDialog() {
  if (!canEncapsulateSelection()) return
  const preview = previewEncapsulation()
  moduleDialogReturnNodeId.value = circuit.selection?.nodes[0] ?? null
  modulePortNames.value = Object.fromEntries((preview?.ports ?? []).map(port => [port.id, port.name]))
  moduleName.value = 'Module'
  moduleDialogOpen.value = true
  void nextTick(() => {
    moduleNameRef.value?.focus()
    moduleNameRef.value?.select()
  })
}

function onModuleDialogKeydown(ev: KeyboardEvent) {
  if (ev.key !== 'Tab') return
  const focusable = [...(moduleDialogRef.value?.querySelectorAll<HTMLElement>(
    'input:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])',
  ) ?? [])].filter(element => element.offsetParent !== null)
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (!first || !last) return
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault()
    last.focus()
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault()
    first.focus()
  }
}

function closeModuleDialog() {
  const returnNodeId = moduleDialogReturnNodeId.value
  moduleDialogOpen.value = false
  if (returnNodeId) restoreNodeFocus(returnNodeId)
  else nextTick(() => stage.value?.focus({ preventScroll: true }))
}

function confirmModule() {
  const name = moduleName.value.trim()
  if (!name) return
  const module = encapsulateSelection(name, modulePortNames.value)
  if (!module) return
  moduleDialogReturnNodeId.value = circuit.selection?.nodes[0] ?? null
  closeModuleDialog()
  fitView()
}

function editTargetModule(target: MenuTarget) {
  if (target.kind !== 'node') return
  const node = nodeById.value.get(target.id)
  if (!node || node.type !== 'module' || !node.moduleId) return
  moduleReturnFocusId.value = node.id
  if (enterModule(node.moduleId)) {
    circuit.selection = null
    fitView()
    nextTick(() => scopeBackRef.value?.focus({ preventScroll: true }))
  }
}

function leaveModule() {
  if (!exitModule()) return
  const returnNodeId = moduleReturnFocusId.value
  moduleReturnFocusId.value = null
  fitView()
  if (returnNodeId) restoreNodeFocus(returnNodeId)
  else nextTick(() => stage.value?.focus({ preventScroll: true }))
}

const propsOpen = ref(false)
watch(propsOpen, value => {
  panelState.props = value
})
const propsTabRef = ref<HTMLButtonElement | null>(null)
const propsWidth = ref(DEFAULT_WIDTH)
const propsValue = ref('0')
const propsSlices = ref<NodeSlice[]>([])
const propsStarts = ref<string[]>([])
const propsStartError = ref<number | null>(null)
const propsSelected = computed(() => {
  const selection = circuit.selection
  if (!selection || selection.nodes.length !== 1) return null
  return circuit.nodes.find(node => node.id === selection.nodes[0]) ?? null
})
const propsNode = computed(() => (propsOpen.value ? propsSelected.value : null))
const propsBoundary = computed(() => Boolean(propsNode.value && isBoundaryNode(propsNode.value.id)))
const propsModule = computed(() => {
  const node = propsNode.value
  if (!node || node.type !== 'module' || !node.moduleId) return undefined
  return circuit.modules.find(module => module.id === node.moduleId)
})
const propsModuleName = ref('')
const propsModulePortNames = ref<Record<string, string>>({})
const propsModuleInputs = computed(() =>
  propsModule.value?.ports.filter(port => port.dir === 'in') ?? [],
)
const propsModuleOutputs = computed(() =>
  propsModule.value?.ports.filter(port => port.dir === 'out') ?? [],
)
const propsSliced = computed(() => propsNode.value?.type === 'split')
const propsSliceLimit = computed(() => {
  const node = propsNode.value
  return node ? sliceLimit(node, circuit.wires) : DEFAULT_WIDTH
})
const propsSliceError = computed<SliceError | null>(() => {
  const node = propsNode.value
  if (!node || node.type !== 'split') return null
  return findSliceError(propsSlices.value, 'split', propsSliceLimit.value)
})
const propsInputs = computed(() =>
  propsNode.value?.type === 'merge' ? mergeInputs(propsNode.value) : [],
)
const propsInputPorts = computed(() => {
  const node = propsNode.value
  if (!node || node.type !== 'merge') return []
  const inputs = mergeInputs(node)
  return nodeSpec(node, circuit.modules).ins.flatMap(port => {
    const index = inputs.findIndex(input => input.id === port.id)
    return index < 0 ? [] : [{ input: inputs[index], index, label: port.label ?? inputs[index].id }]
  })
})
const propsInputsFull = computed(() => {
  const node = propsNode.value
  return !node || node.type !== 'merge' || propsInputs.value.length >= MAX_PORTS || mergeWidth(node) >= MAX_WIDTH
})
const propsEmpty = computed(() => {
  const count = circuit.selection?.nodes.length ?? 0
  return count > 1 ? t('props.multi', { count }) : t('props.empty')
})
const propsWidthEditable = computed(() => propsNode.value?.type === 'const')
const propsDisplay = computed(() => propsNode.value?.type === 'display')
const propsDisplayMode = computed(() => (propsNode.value ? displayInputMode(propsNode.value) : 'bits'))
const propsHasSettings = computed(() => {
  const type = propsNode.value?.type
  return (
    type === 'const' ||
    type === 'display' ||
    type === 'split' ||
    type === 'merge' ||
    type === 'switch' ||
    type === 'clock' ||
    type === 'module'
  )
})
const switchState = computed(() => (propsNode.value?.value === 1 ? 1 : 0))
const clockFreq = computed(() => propsNode.value?.freq ?? 1)
const propsRadix = computed(() => (propsNode.value ? constRadix(propsNode.value) : 'dec'))

function propsConstText(node: CircuitNodeData): string {
  return formatConstValue(node.params?.value ?? '0', constRadix(node))
}

watch(
  () =>
    [
      propsSelected.value?.id,
      propsSelected.value?.params?.width,
      propsSelected.value?.params?.value,
      propsSelected.value?.params?.radix,
    ] as const,
  () => {
    const node = propsSelected.value
    if (!node) return
    propsWidth.value = clampWidth(node.params?.width ?? DEFAULT_WIDTH)
    propsValue.value = propsConstText(node)
  },
  { immediate: true },
)

watch(
  () => {
    const node = propsSelected.value
    if (!node) return ''
    const slices = node.params?.slices
    return `${node.id}|${slices ? slices.map(slice => `${slice.id}:${slice.text}`).join(',') : ''}`
  },
  () => {
    const node = propsSelected.value
    propsSlices.value =
      node && node.type === 'split' ? nodeSlices(node).map(slice => ({ ...slice })) : []
  },
  { immediate: true },
)

watch(
  () => {
    const node = propsSelected.value
    if (!node || node.type !== 'merge') return ''
    return `${node.id}|${mergeInputs(node)
      .map(input => `${input.id}:${input.width}:${input.start ?? ''}`)
      .join(',')}`
  },
  () => {
    const node = propsSelected.value
    propsStarts.value =
      node && node.type === 'merge'
        ? mergeInputs(node).map(input => (input.start === undefined ? '' : String(input.start)))
        : []
    propsStartError.value = null
  },
  { immediate: true },
)

watch(
  () => {
    const module = propsModule.value
    if (!module) return ''
    return `${propsSelected.value?.id}|${module.name}|${module.ports
      .map(port => `${port.id}:${port.name}`)
      .join(',')}`
  },
  () => {
    const module = propsModule.value
    propsModuleName.value = module?.name ?? ''
    propsModulePortNames.value = Object.fromEntries(
      (module?.ports ?? []).map(port => [port.id, port.name]),
    )
  },
  { immediate: true },
)

function openProps() {
  propsOpen.value = true
}

function closeProps() {
  propsOpen.value = false
  propsTabRef.value?.focus()
}

function toggleProps() {
  propsOpen.value = !propsOpen.value
}

function onPropsEnter(ev: KeyboardEvent, apply: () => void) {
  if (ev.isComposing || ev.keyCode === 229) return
  ev.preventDefault()
  apply()
}

function applyWidth() {
  const node = propsNode.value
  if (!node) return
  setNodeWidth(node.id, propsWidth.value)
  propsWidth.value = clampWidth(node.params?.width ?? DEFAULT_WIDTH)
  propsValue.value = propsConstText(node)
}

function applyValue() {
  const node = propsNode.value
  if (!node) return
  setConstantValue(node.id, propsValue.value)
  propsValue.value = propsConstText(node)
}

function applyRadix(radix: 'dec' | 'hex' | 'bin') {
  const node = propsNode.value
  if (!node || node.type !== 'const') return
  setConstRadix(node.id, radix)
  propsValue.value = propsConstText(node)
}

function applyDisplayInputMode(mode: DisplayInputMode) {
  const node = propsNode.value
  if (!node || node.type !== 'display') return
  setDisplayInputMode(node.id, mode)
}

function applyModuleName() {
  const module = propsModule.value
  if (!module) return
  setModuleName(module.id, propsModuleName.value)
  propsModuleName.value = module.name
}

function applyModulePortName(portId: string) {
  const module = propsModule.value
  if (!module) return
  setModulePortName(module.id, portId, propsModulePortNames.value[portId] ?? '')
  const port = module.ports.find(item => item.id === portId)
  if (port) propsModulePortNames.value = { ...propsModulePortNames.value, [portId]: port.name }
}

function setSwitchState(value: 0 | 1) {
  const node = propsNode.value
  if (!node || node.type !== 'switch') return
  if ((node.value === 1 ? 1 : 0) === value) return
  toggleNode(node.id)
}

function onClockFreqChange(ev: Event) {
  const node = propsNode.value
  if (!node || node.type !== 'clock') return
  setClockFreq(node.id, (ev.target as HTMLSelectElement).value)
}

function sliceWidthLabel(text: string): string {
  const parsed = parseSliceText(text, propsSliceLimit.value)
  return parsed.ok ? t('wire.width', { count: parsed.bits.length }) : '—'
}

function sliceErrorText(): string {
  const node = propsNode.value
  const error = propsSliceError.value
  if (!node || !error) return ''
  switch (error.kind) {
    case 'empty':
      return t('props.sliceEmpty')
    case 'tooMany':
      return t('props.sliceTooMany', { max: MAX_PORTS })
    case 'syntax':
      return t('props.sliceSyntax')
    case 'order':
      return t('props.sliceOrder')
    case 'range':
      return t('props.sliceRange', { max: propsSliceLimit.value - 1 })
    case 'duplicate':
      return t('props.sliceDuplicate')
    case 'overlap':
      return t('props.sliceOverlap', { bit: error.bit ?? 0 })
  }
}

function applySlices() {
  const node = propsNode.value
  if (!node || node.type !== 'split') return
  const ok = setNodeSlices(node.id, propsSlices.value.map(slice => ({ ...slice })))
  if (ok) propsSlices.value = nodeSlices(node).map(slice => ({ ...slice }))
}

function addSlicePort() {
  const node = propsNode.value
  if (!node || node.type !== 'split' || propsSlices.value.length >= MAX_PORTS) return
  const id = nextPortId(node.type, propsSlices.value)
  propsSlices.value = [...propsSlices.value, { id, text: '0' }]
  applySlices()
}

function removeSlicePort(index: number) {
  if (propsSlices.value.length <= 1) return
  propsSlices.value = propsSlices.value.filter((_, current) => current !== index)
  applySlices()
}

function addInputPort() {
  const node = propsNode.value
  if (!node || node.type !== 'merge') return
  addMergeInput(node.id)
}

function removeInputPort(index: number) {
  const node = propsNode.value
  if (!node || node.type !== 'merge') return
  removeMergeInput(node.id, index)
}

function applyStart(index: number) {
  const node = propsNode.value
  if (!node || node.type !== 'merge') return
  const ok = setMergeInputStart(node.id, index, propsStarts.value[index] ?? '')
  propsStartError.value = ok ? null : index
  propsStarts.value = mergeInputs(node).map(input =>
    input.start === undefined ? '' : String(input.start),
  )
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function placeMenu() {
  const current = menu.value
  const el = menuEl.value
  if (!current || !el) return
  const gap = 8
  menuPos.value = {
    left: clamp(current.x + 3, gap, window.innerWidth - el.offsetWidth - gap),
    top: clamp(current.y + 3, gap, window.innerHeight - el.offsetHeight - gap),
  }
}

function openMenu(x: number, y: number, target: MenuTarget) {
  menu.value = { x, y, target }
  alignOpen.value = false
  nextTick(() => {
    placeMenu()
    const firstItem = menuEl.value?.querySelector<HTMLButtonElement>(':scope > .ctx-item:not(:disabled)')
    ;(firstItem ?? menuEl.value)?.focus({ preventScroll: true })
  })
}

function closeMenu(restoreFocus = true) {
  if (!menu.value) return
  const target = menu.value.target
  alignOpen.value = false
  menu.value = null
  if (restoreFocus) {
    nextTick(() => {
      if (target.kind === 'node') restoreNodeFocus(target.id)
      else stage.value?.focus({ preventScroll: true })
    })
  }
}

function alignParent(): HTMLButtonElement | null {
  return menuEl.value?.querySelector<HTMLButtonElement>('[data-menu="align"]') ?? null
}

function placeAlignMenu() {
  const el = alignEl.value
  const anchor = alignParent()
  if (!el || !anchor || !menuEl.value) return
  const gap = 8
  const menuRect = menuEl.value.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const flip = anchorRect.right + 4 + el.offsetWidth > window.innerWidth - gap
  const left = flip
    ? anchorRect.left - menuRect.left - el.offsetWidth - 4
    : menuEl.value.clientWidth + 4
  const top = clamp(
    anchorRect.top - menuRect.top - 5,
    gap - menuRect.top,
    window.innerHeight - gap - el.offsetHeight - menuRect.top,
  )
  alignPos.value = { left: Math.max(gap - menuRect.left, left), top }
}

function openAlignMenu(focusFirst = false) {
  const anchor = alignParent()
  if (!anchor || anchor.disabled) return
  alignOpen.value = true
  nextTick(() => {
    placeAlignMenu()
    if (focusFirst) {
      alignEl.value
        ?.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')
        ?.focus({ preventScroll: true })
    }
  })
}

function closeAlignMenu(focusParent = false) {
  if (!alignOpen.value) return
  alignOpen.value = false
  if (focusParent) nextTick(() => alignParent()?.focus({ preventScroll: true }))
}

function onMenuItemEnter(item: MenuItem) {
  if (item.id === 'align') openAlignMenu()
  else alignOpen.value = false
}

function runAlign(edge: AlignEdge) {
  closeMenu()
  alignSelection(edge)
}

function onAlignKeydown(ev: KeyboardEvent) {
  if (!alignEl.value) return
  if (ev.key === 'Escape' || ev.key === 'ArrowLeft') {
    ev.preventDefault()
    ev.stopPropagation()
    closeAlignMenu(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return
  ev.preventDefault()
  ev.stopPropagation()
  const items = [...alignEl.value.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)')]
  if (!items.length) return
  const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
  let nextIndex = 0
  if (ev.key === 'End') nextIndex = items.length - 1
  else if (ev.key !== 'Home') {
    const delta = ev.key === 'ArrowDown' ? 1 : -1
    nextIndex = activeIndex < 0 ? 0 : (activeIndex + delta + items.length) % items.length
  }
  items[nextIndex]?.focus({ preventScroll: true })
}

function onMenuKeydown(ev: KeyboardEvent) {
  if (!menuEl.value) return
  if (ev.key === 'ArrowRight' && alignParent() === document.activeElement && !alignOpen.value) {
    ev.preventDefault()
    ev.stopPropagation()
    openAlignMenu(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return
  const items = [...menuEl.value.querySelectorAll<HTMLButtonElement>(':scope > .ctx-item:not(:disabled)')]
  if (!items.length) return
  ev.preventDefault()
  ev.stopPropagation()
  const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
  let nextIndex = 0
  if (ev.key === 'End') nextIndex = items.length - 1
  else if (ev.key !== 'Home') {
    const delta = ev.key === 'ArrowDown' ? 1 : -1
    nextIndex = activeIndex < 0 ? 0 : (activeIndex + delta + items.length) % items.length
  }
  if (alignOpen.value) alignOpen.value = false
  items[nextIndex]?.focus({ preventScroll: true })
}

function onNodeMenu(payload: { id: string; event: MouseEvent }) {
  const { id, event } = payload
  if (!isNodeFullySelected(id)) {
    circuit.selection = { nodes: [...selectionIdsForNode(id)], wires: [] }
  }
  openMenu(event.clientX, event.clientY, { kind: 'node', id })
}

function onWireMenu(ev: MouseEvent, id: string) {
  if (!isWireSelected(id)) circuit.selection = { nodes: [], wires: [id] }
  openMenu(ev.clientX, ev.clientY, { kind: 'wire', id })
}

function onCanvasMenu(ev: MouseEvent) {
  const fold = foldUnitAtPoint(toWorld(ev.clientX, ev.clientY))
  if (fold) circuit.selection = { nodes: [...fold.nodes], wires: [] }
  openMenu(ev.clientX, ev.clientY, { kind: 'canvas' })
}

function runMenu(action: MenuAction) {
  const target = menu.value?.target
  const contextFold = contextFoldTarget.value
  const managesFocus = action === 'encapsulate' || action === 'editModule' || action === 'rename'
  closeMenu(!managesFocus)
  if (!target) return
  if (action === 'group') groupSelection()
  else if (action === 'ungroup') ungroupSelection()
  else if (action === 'encapsulate') openModuleDialog()
  else if (action === 'editModule') editTargetModule(target)
  else if (action === 'collapse') {
    if (contextFold) unfoldFold(contextFold.id)
    else toggleSelectionCollapse()
  } else if (action === 'rename') beginRename()
  else if (action === 'cut') cutSelection()
  else if (action === 'copy') copySelection()
  else if (action === 'paste') pasteClipboard()
  else if (action === 'duplicate') duplicateSelection()
  else if (action === 'delete') deleteSelection()
}

function onWindowResize() {
  closeMenu(false)
}

const gridStyle = computed(() => {
  const step = 24 * circuit.view.zoom
  const x = ((circuit.view.x % step) + step) % step
  const y = ((circuit.view.y % step) + step) % step
  return {
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${x}px ${y}px`,
  }
})

function toWorld(clientX: number, clientY: number): Vec {
  const rect = stage.value!.getBoundingClientRect()
  return {
    x: (clientX - rect.left - circuit.view.x) / circuit.view.zoom,
    y: (clientY - rect.top - circuit.view.y) / circuit.view.zoom,
  }
}

function capturePointer(ev: PointerEvent) {
  try {
    svg.value?.setPointerCapture(ev.pointerId)
  } catch {
    // 合成事件的 pointerId 没有活动指针，无法捕获
  }
}

function startPan(ev: PointerEvent) {
  autoFit = false
  pan.value = { sx: ev.clientX, sy: ev.clientY, vx: circuit.view.x, vy: circuit.view.y }
  panning.value = true
  capturePointer(ev)
}

function isNodeSelected(id: string): boolean {
  return selectedNodeIds.value.has(id)
}

function isWireSelected(id: string): boolean {
  return selectedWireIds.value.has(id)
}

function groupForNode(id: string): CircuitGroup | undefined {
  return groupByNode.value.get(id)
}

function selectionIdsForNode(id: string): string[] {
  return groupForNode(id)?.nodes ?? [id]
}

interface GroupFrame {
  x: number
  y: number
  w: number
  h: number
}

function nodesFrame(ids: string[], pad = 10): GroupFrame | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let count = 0
  for (const id of ids) {
    const frame = nodeFrames.value.get(id)
    if (!frame) continue
    minX = Math.min(minX, frame.x)
    minY = Math.min(minY, frame.y)
    maxX = Math.max(maxX, frame.x + frame.w)
    maxY = Math.max(maxY, frame.y + frame.h)
    count += 1
  }
  if (!count) return null
  return {
    x: minX - pad,
    y: minY - pad,
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2,
  }
}

function groupFrame(group: CircuitGroup): GroupFrame | null {
  return nodesFrame(group.nodes)
}

const FOLD_FRAME_PAD = 22

function foldFrame(ids: string[]): GroupFrame | null {
  return nodesFrame(ids, FOLD_FRAME_PAD)
}

function groupHasSelection(group: CircuitGroup): boolean {
  return group.nodes.some(id => isNodeSelected(id))
}

function frameContains(frame: GroupFrame, point: Vec): boolean {
  return (
    point.x >= frame.x &&
    point.x <= frame.x + frame.w &&
    point.y >= frame.y &&
    point.y <= frame.y + frame.h
  )
}

function collapsedFoldAtPoint(point: Vec): CircuitFold | null {
  for (let index = collapsedBlocks.value.length - 1; index >= 0; index--) {
    const block = collapsedBlocks.value[index]
    if (!frameContains(block, point)) continue
    return circuit.folds.find(fold => fold.id === block.id) ?? null
  }
  return null
}

function frameEdgeHit(frame: GroupFrame, point: Vec): boolean {
  const tolerance = 7 / circuit.view.zoom
  const inX = point.x >= frame.x - tolerance && point.x <= frame.x + frame.w + tolerance
  const inY = point.y >= frame.y - tolerance && point.y <= frame.y + frame.h + tolerance
  if (!inX || !inY) return false
  return (
    Math.abs(point.x - frame.x) <= tolerance ||
    Math.abs(point.x - (frame.x + frame.w)) <= tolerance ||
    Math.abs(point.y - frame.y) <= tolerance ||
    Math.abs(point.y - (frame.y + frame.h)) <= tolerance
  )
}

function openFoldAtPoint(point: Vec): CircuitFold | null {
  for (let index = circuit.folds.length - 1; index >= 0; index--) {
    const fold = circuit.folds[index]
    if (fold.collapsed) continue
    const ids = fold.nodes.filter(id => nodeById.value.has(id))
    if (ids.length < 2) continue
    const frame = foldFrame(ids)
    if (frame && frameEdgeHit(frame, point)) return fold
  }
  return null
}

function foldUnitAtPoint(point: Vec): CircuitFold | null {
  return collapsedFoldAtPoint(point) ?? openFoldAtPoint(point)
}

function visibleGroupAtPoint(point: Vec): CircuitGroup | null {
  for (let index = circuit.groups.length - 1; index >= 0; index--) {
    const group = circuit.groups[index]
    if (!groupHasSelection(group)) continue
    const frame = groupFrame(group)
    if (frame && frameContains(frame, point)) return group
  }
  return null
}

function visibleUnitAtPoint(point: Vec): CircuitFold | CircuitGroup | null {
  return foldUnitAtPoint(point) ?? visibleGroupAtPoint(point)
}

function isNodeFullySelected(id: string): boolean {
  return selectionIdsForNode(id).every(item => isNodeSelected(item))
}

function activateNode(id: string) {
  circuit.selection = { nodes: [...selectionIdsForNode(id)], wires: [] }
  const node = nodeById.value.get(id)
  if (node?.type === 'switch') toggleNode(id)
  else if (node?.type === 'clock') cycleClockFreq(id)
  else if (node?.type === 'text' || node?.type === 'module') beginEdit(id)
}

function toggleNodeSelection(id: string) {
  const current = circuit.selection ?? { nodes: [], wires: [] }
  const ids = selectionIdsForNode(id)
  const allSelected = ids.every(item => current.nodes.includes(item))
  const nodes = allSelected
    ? current.nodes.filter(item => !ids.includes(item))
    : [...new Set([...current.nodes, ...ids])]
  circuit.selection = nodes.length || current.wires.length ? { nodes, wires: [...current.wires] } : null
}

function toggleWireSelection(id: string) {
  const current = circuit.selection ?? { nodes: [], wires: [] }
  const wires = current.wires.includes(id)
    ? current.wires.filter(item => item !== id)
    : [...current.wires, id]
  circuit.selection = wires.length || current.nodes.length ? { nodes: [...current.nodes], wires } : null
}

function onSvgDown(ev: PointerEvent) {
  if (ev.button === 1 || circuit.tool === 'pan' || spaceHeld.value) {
    startPan(ev)
    return
  }
  if (ev.button !== 0) return
  if (keyboardWiring.value) {
    wiring.value = null
    keyboardWiring.value = false
    hoverIn.value = null
  }
  closeMenu()
  const point = toWorld(ev.clientX, ev.clientY)
  const group = visibleUnitAtPoint(point)
  if (group) {
    const ids = new Set(group.nodes)
    if (ev.shiftKey) {
      const current = circuit.selection ?? { nodes: [], wires: [] }
      const allSelected = group.nodes.every(id => current.nodes.includes(id))
      const nodes = allSelected
        ? current.nodes.filter(id => !ids.has(id))
        : [...new Set([...current.nodes, ...group.nodes])]
      circuit.selection =
        nodes.length || current.wires.length ? { nodes, wires: [...current.wires] } : null
      return
    }
    const wasSelected = group.nodes.every(id => isNodeSelected(id))
    if (!wasSelected) circuit.selection = { nodes: [...group.nodes], wires: [] }
    const selected = new Set(circuit.selection?.nodes ?? group.nodes)
    const origins = circuit.nodes
      .filter(item => selected.has(item.id))
      .map(item => ({ id: item.id, x: item.x, y: item.y }))
    drag.value = {
      id: '',
      type: 'text',
      sx: ev.clientX,
      sy: ev.clientY,
      wx: point.x,
      wy: point.y,
      origins,
      multi: origins.length > 1,
      moved: false,
      fromFrame: true,
    }
    capturePointer(ev)
    return
  }
  marquee.value = {
    ax: point.x,
    ay: point.y,
    bx: point.x,
    by: point.y,
    sx: ev.clientX,
    sy: ev.clientY,
    additive: ev.shiftKey,
    moved: false,
  }
  if (!ev.shiftKey) circuit.selection = null
  capturePointer(ev)
}

function onNodeDown(payload: { id: string; event: PointerEvent }) {
  const { id, event: ev } = payload
  if (ev.button === 1 || spaceHeld.value) {
    ev.stopPropagation()
    startPan(ev)
    return
  }
  if (ev.button !== 0) return
  ev.stopPropagation()
  closeMenu()
  if (circuit.tool === 'pan') {
    startPan(ev)
    return
  }
  const node = circuit.nodes.find(item => item.id === id)
  if (!node) return
  if (ev.shiftKey) {
    toggleNodeSelection(id)
    return
  }
  const wasSelected = isNodeSelected(id)
  const previousCount = circuit.selection?.nodes.length ?? 0
  if (!wasSelected) {
    const group = groupForNode(id)
    const ids = group && !groupHasSelection(group) ? group.nodes : [id]
    circuit.selection = { nodes: [...ids], wires: [] }
  }
  const selected = new Set(circuit.selection?.nodes ?? [id])
  const origins = circuit.nodes
    .filter(item => selected.has(item.id))
    .map(item => ({ id: item.id, x: item.x, y: item.y }))
  const start = toWorld(ev.clientX, ev.clientY)
  drag.value = {
    id,
    type: node.type,
    sx: ev.clientX,
    sy: ev.clientY,
    wx: start.x,
    wy: start.y,
    origins,
    multi: wasSelected && previousCount > 1,
    moved: false,
  }
  capturePointer(ev)
}

function onPortDown(payload: { id: string; port: string; dir: 'in' | 'out'; event: PointerEvent }) {
  const { id, port, dir, event: ev } = payload
  if (ev.button === 1 || spaceHeld.value) {
    ev.stopPropagation()
    startPan(ev)
    return
  }
  if (ev.button !== 0) return
  ev.stopPropagation()
  if (keyboardWiring.value) {
    wiring.value = null
    keyboardWiring.value = false
    hoverIn.value = null
  }
  closeMenu()
  if (circuit.tool === 'pan') {
    startPan(ev)
    return
  }
  if (dir === 'in') return
  const start = toWorld(ev.clientX, ev.clientY)
  wiring.value = { from: { nodeId: id, port }, x: start.x, y: start.y }
  hoverIn.value = null
  capturePointer(ev)
}

function onPortActivate(payload: { id: string; port: string; dir: 'in' | 'out' }) {
  if (circuit.tool === 'pan') return
  const { id, port, dir } = payload
  if (dir === 'out') {
    const point = portPointOf(circuit.nodes.find(node => node.id === id), port, circuit.modules)
    if (!point) return
    closeMenu()
    circuit.selection = { nodes: [...selectionIdsForNode(id)], wires: [] }
    wiring.value = { from: { nodeId: id, port }, x: point.x, y: point.y }
    keyboardWiring.value = true
    hoverIn.value = null
    return
  }
  if (keyboardWiring.value && wiring.value) {
    const target = { nodeId: id, port }
    hoverIn.value = target
    if (connectIssue(wiring.value.from, target) === null) {
      connect(wiring.value.from, target)
      wiring.value = null
      keyboardWiring.value = false
      hoverIn.value = null
    }
    return
  }
  circuit.selection = { nodes: [...selectionIdsForNode(id)], wires: [] }
}

function onWireDown(ev: PointerEvent, id: string) {
  if (ev.button === 1 || spaceHeld.value) {
    ev.stopPropagation()
    startPan(ev)
    return
  }
  if (ev.button !== 0) return
  ev.stopPropagation()
  closeMenu()
  if (circuit.tool === 'pan') {
    startPan(ev)
    return
  }
  if (ev.shiftKey) {
    toggleWireSelection(id)
    return
  }
  circuit.selection = { nodes: [], wires: [id] }
}

function findInputNear(point: Vec): WireEnd | null {
  let best: WireEnd | null = null
  let bestDist = 18 / circuit.view.zoom
  for (const node of circuit.nodes) {
    if (hiddenNodeIds.value.has(node.id)) continue
    if (wiring.value && node.id === wiring.value.from.nodeId) continue
    for (const port of nodeSpec(node, circuit.modules).ins) {
      const dist = Math.hypot(node.x + port.x - point.x, node.y + port.y - point.y)
      if (dist < bestDist) {
        bestDist = dist
        best = { nodeId: node.id, port: port.id }
      }
    }
  }
  return best
}

function onSvgMove(ev: PointerEvent) {
  if (pan.value) {
    circuit.view.x = pan.value.vx + ev.clientX - pan.value.sx
    circuit.view.y = pan.value.vy + ev.clientY - pan.value.sy
    return
  }
  if (drag.value) {
    const current = drag.value
    if (Math.hypot(ev.clientX - current.sx, ev.clientY - current.sy) > 3) current.moved = true
    if (!current.moved) return
    const point = toWorld(ev.clientX, ev.clientY)
    const dx = point.x - current.wx
    const dy = point.y - current.wy
    for (const origin of current.origins) {
      const node = nodeById.value.get(origin.id)
      if (!node) continue
      node.x = Math.round(origin.x + dx)
      node.y = Math.round(origin.y + dy)
    }
    return
  }
  if (marquee.value) {
    const current = marquee.value
    if (Math.hypot(ev.clientX - current.sx, ev.clientY - current.sy) > 3) current.moved = true
    const point = toWorld(ev.clientX, ev.clientY)
    current.bx = point.x
    current.by = point.y
    return
  }
  if (wiring.value) {
    const point = toWorld(ev.clientX, ev.clientY)
    wiring.value.x = point.x
    wiring.value.y = point.y
    hoverIn.value = findInputNear(point)
  }
}

function cancelTransient(ev?: PointerEvent) {
  const moved = drag.value?.moved ?? false
  if (drag.value) {
    for (const origin of drag.value.origins) {
      const node = nodeById.value.get(origin.id)
      if (!node) continue
      node.x = origin.x
      node.y = origin.y
    }
  }
  if (pan.value) {
    circuit.view.x = pan.value.vx
    circuit.view.y = pan.value.vy
  }
  if (moved) persistCircuitState()
  drag.value = null
  pan.value = null
  panning.value = false
  marquee.value = null
  wiring.value = null
  keyboardWiring.value = false
  hoverIn.value = null
  spaceHeld.value = false
  if (ev && svg.value?.hasPointerCapture(ev.pointerId)) svg.value.releasePointerCapture(ev.pointerId)
}

function onSvgCancel(ev: PointerEvent) {
  cancelTransient(ev)
}

function onSvgUp(ev: PointerEvent) {
  if (pan.value) {
    pan.value = null
    panning.value = false
  }
  if (drag.value) {
    const current = drag.value
    if (!current.moved) {
      if (!current.fromFrame) {
        if (current.multi) circuit.selection = { nodes: [current.id], wires: [] }
        if (current.type === 'switch') toggleNode(current.id)
        else if (current.type === 'clock') cycleClockFreq(current.id)
      }
    } else {
      recordHistory()
    }
    drag.value = null
  }
  if (marquee.value) {
    const current = marquee.value
    if (current.moved) {
      const x1 = Math.min(current.ax, current.bx)
      const x2 = Math.max(current.ax, current.bx)
      const y1 = Math.min(current.ay, current.by)
      const y2 = Math.max(current.ay, current.by)
      const hits = circuit.nodes
        .filter(node => {
          if (hiddenNodeIds.value.has(node.id)) return false
          const frame = nodeFrame(node, circuit.modules)
          return frame.x < x2 && frame.x + frame.w > x1 && frame.y < y2 && frame.y + frame.h > y1
        })
        .map(node => node.id)
      for (const block of collapsedBlocks.value) {
        if (block.x < x2 && block.x + block.w > x1 && block.y < y2 && block.y + block.h > y1) {
          hits.push(...block.nodes)
        }
      }
      const baseNodes = current.additive ? (circuit.selection?.nodes ?? []) : []
      const baseWires = current.additive ? (circuit.selection?.wires ?? []) : []
      const selected = new Set([...baseNodes, ...hits])
      for (const group of circuit.groups) {
        if (group.nodes.some(id => selected.has(id))) {
          for (const id of group.nodes) selected.add(id)
        }
      }
      const nodes = [...selected]
      circuit.selection = nodes.length || baseWires.length ? { nodes, wires: [...baseWires] } : null
    }
    marquee.value = null
  }
  if (wiring.value && !keyboardWiring.value) {
    if (hoverIn.value) connect(wiring.value.from, hoverIn.value)
    wiring.value = null
    keyboardWiring.value = false
    hoverIn.value = null
  }
  if (svg.value?.hasPointerCapture(ev.pointerId)) svg.value.releasePointerCapture(ev.pointerId)
}

function onWheel(ev: WheelEvent) {
  ev.preventDefault()
  // 仅组合键缩放，避免普通滚动误触；触控板捏合会带上 ctrlKey
  if (!ev.metaKey && !ev.ctrlKey) return
  closeMenu()
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  autoFit = false
  const sx = ev.clientX - rect.left
  const sy = ev.clientY - rect.top
  const view = circuit.view
  // Firefox 的行/页模式 deltaY 单位不同，换算成像素
  const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 100 : 1
  const next = clamp(view.zoom * Math.exp(-ev.deltaY * unit * 0.0016), 0.3, 2.5)
  const scale = next / view.zoom
  view.x = sx - (sx - view.x) * scale
  view.y = sy - (sy - view.y) * scale
  view.zoom = next
}

function zoomBy(factor: number) {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  autoFit = false
  const view = circuit.view
  const next = clamp(view.zoom * factor, 0.3, 2.5)
  const scale = next / view.zoom
  const cx = rect.width / 2
  const cy = rect.height / 2
  view.x = cx - (cx - view.x) * scale
  view.y = cy - (cy - view.y) * scale
  view.zoom = next
}

function zoomIn() {
  zoomBy(1.2)
}

function zoomOut() {
  zoomBy(1 / 1.2)
}

const TOOLBAR_INSET = 108
const TOP_INSET = 96
const BOTTOM_INSET = 64

function fitView() {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  const availW = Math.max(80, rect.width - TOOLBAR_INSET - 40)
  const availH = Math.max(80, rect.height - TOP_INSET - BOTTOM_INSET)
  if (!circuit.nodes.length) {
    circuit.view.zoom = 1
    circuit.view.x = TOOLBAR_INSET + availW / 2
    circuit.view.y = TOP_INSET + availH / 2
    return
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of circuit.nodes) {
    if (hiddenNodeIds.value.has(node.id)) continue
    const frame = nodeFrame(node, circuit.modules)
    minX = Math.min(minX, frame.x - 4)
    minY = Math.min(minY, frame.y - 8)
    maxX = Math.max(maxX, frame.x + frame.w + 4)
    maxY = Math.max(maxY, frame.y + frame.h + 8)
  }
  for (const block of collapsedBlocks.value) {
    minX = Math.min(minX, block.x - 4)
    minY = Math.min(minY, block.y - 8)
    maxX = Math.max(maxX, block.x + block.w + 4)
    maxY = Math.max(maxY, block.y + block.h + 8)
  }
  const width = maxX - minX
  const height = maxY - minY
  // 适应视图刻意限制在 0.35–1.25：小电路不放大到满屏，滚轮仍可继续放大到 2.5
  const zoom = clamp(Math.min(availW / width, availH / height), 0.35, 1.25)
  circuit.view.zoom = zoom
  circuit.view.x = TOOLBAR_INSET + (availW - width * zoom) / 2 - minX * zoom
  circuit.view.y = TOP_INSET + (availH - height * zoom) / 2 - minY * zoom
}

function fitToContent() {
  autoFit = true
  fitView()
}

/** 把指定器件的包围盒居中显示，用于检查面板的定位跳转 */
function focusNodes(ids: string[]) {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect || !ids.length) return
  const frames = ids
    .map(id => nodeById.value.get(id))
    .filter((node): node is CircuitNodeData => Boolean(node))
    .map(node => nodeFrame(node, circuit.modules))
  if (!frames.length) return
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const frame of frames) {
    minX = Math.min(minX, frame.x - 6)
    minY = Math.min(minY, frame.y - 8)
    maxX = Math.max(maxX, frame.x + frame.w + 6)
    maxY = Math.max(maxY, frame.y + frame.h + 8)
  }
  const width = Math.max(80, maxX - minX)
  const height = Math.max(80, maxY - minY)
  const availW = Math.max(120, rect.width - TOOLBAR_INSET - 60)
  const availH = Math.max(120, rect.height - TOP_INSET - BOTTOM_INSET)
  const zoom = clamp(Math.min(availW / width, availH / height, 1.35), 0.35, 1.35)
  autoFit = false
  circuit.view.zoom = zoom
  circuit.view.x = TOOLBAR_INSET + (availW - width * zoom) / 2 - minX * zoom
  circuit.view.y = TOP_INSET + (availH - height * zoom) / 2 - minY * zoom
}

/** 从检查结果跳到对应器件：必要时先切换模块作用域，再选中并居中 */
async function revealIssue(issue: CheckIssue) {
  const targetScope = issue.scope[0] ?? null
  const currentScope = circuit.scopePath[0] ?? null
  if (targetScope !== currentScope) {
    if (targetScope) {
      if (!enterModule(targetScope)) return
    } else {
      exitModule()
    }
  }
  const ids = issue.nodeIds.filter(id => circuit.nodes.some(node => node.id === id))
  if (!ids.length) return
  circuit.selection = { nodes: [...ids], wires: [] }
  await nextTick()
  focusNodes(ids)
}

function addNodeAtClient(type: BasicNodeType, clientX: number, clientY: number): boolean {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return false
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false
  const spec = NODE_SPECS[type]
  const point = toWorld(clientX, clientY)
  addNode(type, point.x - spec.width / 2, point.y - spec.height / 2)
  return true
}

function addNodeCenter(type: BasicNodeType) {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  const spec = NODE_SPECS[type]
  const point = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
  addNode(type, point.x - spec.width / 2 + cascade, point.y - spec.height / 2 + cascade)
  cascade = (cascade + 24) % 96
}

function moduleFrame(moduleId: string) {
  return nodeFrame({ id: 'module-preview', type: 'module', moduleId, x: 0, y: 0, value: 0 }, circuit.modules)
}

function addModuleAtClient(moduleId: string, clientX: number, clientY: number): boolean {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return false
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false
  const point = toWorld(clientX, clientY)
  const frame = moduleFrame(moduleId)
  return Boolean(addModuleInstance(moduleId, point.x - frame.w / 2, point.y - frame.h / 2))
}

function addModuleCenter(moduleId: string) {
  const rect = stage.value?.getBoundingClientRect()
  if (!rect) return
  const point = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
  const frame = moduleFrame(moduleId)
  addModuleInstance(moduleId, point.x - frame.w / 2 + cascade, point.y - frame.h / 2 + cascade)
  cascade = (cascade + 24) % 96
}

function onKey(ev: KeyboardEvent) {
  if (ev.isComposing || ev.keyCode === 229 || moduleDialogOpen.value) return
  const keyTarget = ev.target as HTMLElement | null
  const editable = keyTarget?.closest(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
  )
  if (keyboardWiring.value && wiring.value && !editable) {
    if (ev.key === 'Escape') {
      const from = wiring.value.from
      wiring.value = null
      keyboardWiring.value = false
      hoverIn.value = null
      ev.preventDefault()
      restorePinFocus(from.nodeId, from.port, 'out')
      return
    }
    if (ev.key === 'Tab') {
      hoverIn.value = null
      return
    }
    ev.preventDefault()
    ev.stopImmediatePropagation()
    return
  }
  if (ev.key === 'Escape' && propsOpen.value) {
    ev.preventDefault()
    closeProps()
    return
  }
  if (editing.value || renaming.value) return
  if (menu.value) {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      closeMenu()
      return
    }
    if (ev.metaKey || ev.ctrlKey) closeMenu()
    return
  }
  if (editable) return
  if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key.toLowerCase() === 'f10')) {
    const nodeElement = keyTarget?.closest?.('.node')
    const id = nodeElement?.getAttribute('data-id')
    if (!nodeElement || !id) return
    ev.preventDefault()
    const rect = nodeElement.getBoundingClientRect()
    onNodeMenu({
      id,
      event: new MouseEvent('contextmenu', {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    })
    return
  }
  if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'a') {
    ev.preventDefault()
    selectAll()
    return
  }
  if (ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey && ev.key.toLowerCase() === 'f') {
    ev.preventDefault()
    const fold = renameTarget.value
    if (fold) unfoldFold(fold.id)
    else toggleSelectionCollapse()
    return
  }
  if (ev.key === 'Enter' || ev.code === 'Space') {
    const id = (ev.target as Element | null)?.closest?.('.node')?.getAttribute('data-id')
    if (id) {
      ev.preventDefault()
      activateNode(id)
      return
    }
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return
  if (ev.code === 'Space') {
    const target = ev.target as HTMLElement | null
    if (target?.closest('button, input, textarea, select, [contenteditable]')) return
    ev.preventDefault()
    spaceHeld.value = true
    return
  }
  if (ev.key === 'Escape') {
    wiring.value = null
    keyboardWiring.value = false
    hoverIn.value = null
    marquee.value = null
    circuit.selection = null
    return
  }
  if (ev.key === '0') {
    ev.preventDefault()
    fitToContent()
    return
  }
  if (ev.key === '=' || ev.key === '+') {
    ev.preventDefault()
    zoomIn()
    return
  }
  if (ev.key === '-') {
    ev.preventDefault()
    zoomOut()
    return
  }
  if (ev.key.startsWith('Arrow')) {
    const selection = circuit.selection
    if (selection && selection.nodes.length) {
      ev.preventDefault()
      const step = ev.shiftKey ? 8 : 1
      const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0
      const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0
      nudgeSelection(dx, dy)
    }
    return
  }
  if (ev.key === 'Delete' || ev.key === 'Backspace') {
    const selection = circuit.selection
    if (selection && (selection.nodes.length || selection.wires.length)) {
      ev.preventDefault()
      deleteSelection()
    }
    return
  }
  if (ev.key === 'v' || ev.key === 'V') circuit.tool = 'select'
  if (ev.key === 'h' || ev.key === 'H') circuit.tool = 'pan'
}

function onKeyUp(ev: KeyboardEvent) {
  if (ev.code === 'Space') spaceHeld.value = false
}

function onWindowFocusIn(ev: FocusEvent) {
  if (!keyboardWiring.value) return
  const target = ev.target as Element | null
  if (target?.closest('.scene')) return
  wiring.value = null
  keyboardWiring.value = false
  hoverIn.value = null
}

function onWindowBlur() {
  closeMenu(false)
  cancelTransient()
}

function restoreNodeFocus(id: string) {
  nextTick(() => {
    const node = [...(stage.value?.querySelectorAll<SVGElement>('.node') ?? [])].find(
      element => element.dataset.id === id,
    )
    ;(node ?? stage.value)?.focus({ preventScroll: true })
  })
}

function restorePinFocus(nodeId: string, port: string, dir: 'in' | 'out') {
  nextTick(() => {
    const pin = [...(stage.value?.querySelectorAll<SVGElement>('.pin-hit') ?? [])].find(
      element =>
        element.dataset.nodeId === nodeId &&
        element.dataset.port === port &&
        element.dataset.dir === dir,
    )
    ;(pin ?? stage.value)?.focus({ preventScroll: true })
  })
}

function restoreFoldFocus(id: string) {
  nextTick(() => {
    const fold = stage.value?.querySelector<SVGElement>(`[data-fold-id="${CSS.escape(id)}"]`)
    ;(fold ?? stage.value)?.focus({ preventScroll: true })
  })
}

function beginEdit(id: string) {
  const node = circuit.nodes.find(item => item.id === id)
  if (!node) return
  if (node.type === 'module') {
    if (!node.moduleId) return
    moduleReturnFocusId.value = node.id
    if (enterModule(node.moduleId)) {
      fitView()
      nextTick(() => scopeBackRef.value?.focus({ preventScroll: true }))
    }
    return
  }
  if (node.type !== 'text') return
  editing.value = { id, original: node.text ?? '' }
  editValue.value = node.text ?? ''
  nextTick(() => {
    const editor = editorRef.value
    if (!editor) return
    editor.focus()
    editor.select()
  })
}

function commitEdit(restoreFocus = false) {
  const current = editing.value
  if (!current) return
  editing.value = null
  const node = circuit.nodes.find(item => item.id === current.id)
  if (!node) {
    if (restoreFocus) stage.value?.focus({ preventScroll: true })
    return
  }
  const text = editValue.value.replace(/[ \t]+$/gm, '')
  if (!text.trim()) {
    removeNode(current.id)
    if (restoreFocus) stage.value?.focus({ preventScroll: true })
    return
  }
  node.text = text
  recordHistory()
  if (restoreFocus) restoreNodeFocus(current.id)
}

function cancelEdit() {
  const current = editing.value
  if (!current) return
  editing.value = null
  const node = circuit.nodes.find(item => item.id === current.id)
  if (!node) {
    stage.value?.focus({ preventScroll: true })
    return
  }
  if (!current.original.trim()) {
    removeNode(current.id)
    stage.value?.focus({ preventScroll: true })
  } else {
    node.text = current.original
    restoreNodeFocus(current.id)
  }
}

function onEditorKey(ev: KeyboardEvent) {
  if (ev.key === 'Escape') {
    ev.preventDefault()
    cancelEdit()
    return
  }
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    commitEdit(true)
  }
}

function beginRename() {
  const fold = renameTarget.value
  if (!fold) return
  renaming.value = { id: fold.id }
  renameValue.value = fold.label ?? ''
  nextTick(() => {
    const input = renameRef.value
    if (!input) return
    input.focus()
    input.select()
  })
}

function commitRename(restoreFocus = false) {
  const current = renaming.value
  if (!current) return
  renaming.value = null
  renameFold(current.id, renameValue.value)
  if (restoreFocus) restoreFoldFocus(current.id)
}

function cancelRename() {
  const current = renaming.value
  renaming.value = null
  if (current) restoreFoldFocus(current.id)
}

function onRenameKey(ev: KeyboardEvent) {
  if (ev.key === 'Escape') {
    ev.preventDefault()
    cancelRename()
    return
  }
  if (ev.key === 'Enter' && !ev.isComposing) {
    ev.preventDefault()
    commitRename(true)
  }
}

function onWindowPointerDown(ev: PointerEvent) {
  flushNudge()
  if (menu.value && menuEl.value && !menuEl.value.contains(ev.target as Node)) closeMenu(false)
  if (renaming.value) {
    const target = ev.target as Element | null
    if (!target?.closest('.card-rename')) commitRename()
  }
  if (!editing.value) return
  const target = ev.target as Element | null
  if (target?.closest('.text-editor')) return
  commitEdit()
}

function nodeAtPoint(point: Vec): CircuitNodeData | null {
  for (let index = circuit.nodes.length - 1; index >= 0; index--) {
    const node = circuit.nodes[index]
    if (hiddenNodeIds.value.has(node.id)) continue
    const frame = nodeFrame(node, circuit.modules)
    if (
      point.x >= frame.x &&
      point.x <= frame.x + frame.w &&
      point.y >= frame.y &&
      point.y <= frame.y + frame.h
    ) {
      return node
    }
  }
  return null
}

function expandCollapsedBlock(foldId: string) {
  const fold = circuit.folds.find(item => item.id === foldId)
  if (!fold?.collapsed) return
  circuit.selection = { nodes: [...fold.nodes], wires: [] }
  expandFold(foldId)
}

function onSvgDblClick(ev: MouseEvent) {
  // Pointer capture retargets dblclick to the <svg>, so hit-test the world point instead of ev.target.
  const point = toWorld(ev.clientX, ev.clientY)
  const hit = nodeAtPoint(point)
  if (hit) {
    if (groupForNode(hit.id)) circuit.selection = { nodes: [hit.id], wires: [] }
    if (hit.type === 'text' || hit.type === 'module') beginEdit(hit.id)
    else openProps()
    return
  }
  const overWire = document
    .elementsFromPoint(ev.clientX, ev.clientY)
    .some(element => element.closest('.wire-hit, .wire'))
  if (overWire) return
  const fold = collapsedFoldAtPoint(point)
  if (fold) {
    expandCollapsedBlock(fold.id)
    return
  }
  const openFold = openFoldAtPoint(point)
  if (openFold) {
    circuit.selection = { nodes: [...openFold.nodes], wires: [] }
    return
  }
  const group = visibleGroupAtPoint(point)
  if (group) {
    circuit.selection = { nodes: [...group.nodes], wires: [] }
    return
  }
  const node = addText(point.x, point.y)
  beginEdit(node.id)
}

const editBox = computed(() => {
  const current = editing.value
  if (!current) return null
  const node = circuit.nodes.find(item => item.id === current.id)
  if (!node) return null
  const metrics = textMetrics(editValue.value)
  const view = circuit.view
  const zoom = view.zoom
  const padX = 8
  const padY = 5
  return {
    left: view.x + node.x * zoom - padX * zoom,
    top: view.y + node.y * zoom - padY * zoom,
    width: (metrics.width + 14) * zoom,
    height: (metrics.height + 10) * zoom,
    fontSize: 13 * zoom,
    lineHeight: 18 * zoom,
    paddingTop: (padY - 1) * zoom,
    paddingLeft: padX * zoom,
  }
})

const groupBoxes = computed<GroupBox[]>(() => {
  const boxes: GroupBox[] = []
  for (const group of circuit.groups) {
    if (group.nodes.some(id => hiddenNodeIds.value.has(id))) continue
    const frame = groupFrame(group)
    if (!frame) continue
    const ids = group.nodes.filter(id => nodeById.value.has(id))
    if (!ids.some(id => isNodeSelected(id))) continue
    boxes.push({ id: group.id, ...frame, selected: ids.every(id => isNodeSelected(id)) })
  }
  return boxes
})

const collapsedFoldByNode = computed(() => {
  const map = new Map<string, string>()
  for (const fold of circuit.folds) {
    if (!fold.collapsed) continue
    for (const id of fold.nodes) map.set(id, fold.id)
  }
  return map
})

const hiddenNodeIds = computed(() => new Set(collapsedFoldByNode.value.keys()))

const visibleNodes = computed(() =>
  circuit.nodes.filter(node => !hiddenNodeIds.value.has(node.id)),
)

interface FoldBox extends GroupFrame {
  id: string
  nodes: string[]
  selected: boolean
  label?: string
}

const foldBoxes = computed<FoldBox[]>(() => {
  const boxes: FoldBox[] = []
  for (const fold of circuit.folds) {
    if (fold.collapsed) continue
    const ids = fold.nodes.filter(id => nodeById.value.has(id))
    if (ids.length < 2 || ids.some(id => hiddenNodeIds.value.has(id))) continue
    const frame = foldFrame(ids)
    if (!frame) continue
    boxes.push({
      id: fold.id,
      ...frame,
      nodes: ids,
      selected: ids.every(id => isNodeSelected(id)),
      ...(fold.label ? { label: fold.label } : {}),
    })
  }
  return boxes
})

const visibleWires = computed(() =>
  circuit.wires.filter(wire => {
    const fromFold = collapsedFoldByNode.value.get(wire.from.nodeId)
    return !(fromFold && fromFold === collapsedFoldByNode.value.get(wire.to.nodeId))
  }),
)

const COLLAPSED_BLOCK_W = 132
const COLLAPSED_BLOCK_H = 64

type BlockEdge = 'left' | 'right'

interface CollapsedBlock {
  id: string
  x: number
  y: number
  w: number
  h: number
  nodes: string[]
  selected: boolean
  count: number
  label?: string
}

const collapsedBlocks = computed<CollapsedBlock[]>(() => {
  const blocks: CollapsedBlock[] = []
  for (const fold of circuit.folds) {
    if (!fold.collapsed) continue
    const ids = fold.nodes.filter(id => nodeById.value.has(id))
    if (!ids.length) continue
    const source = nodesFrame(ids)
    if (!source) continue
    blocks.push({
      id: fold.id,
      x: source.x + source.w / 2 - COLLAPSED_BLOCK_W / 2,
      y: source.y + source.h / 2 - COLLAPSED_BLOCK_H / 2,
      w: COLLAPSED_BLOCK_W,
      h: COLLAPSED_BLOCK_H,
      nodes: ids,
      selected: ids.every(id => isNodeSelected(id)),
      count: ids.length,
      ...(fold.label ? { label: fold.label } : {}),
    })
  }
  return blocks
})

const collapsedBlockById = computed(
  () => new Map(collapsedBlocks.value.map(block => [block.id, block])),
)

const renameBox = computed(() => {
  const current = renaming.value
  if (!current) return null
  const zoom = circuit.view.zoom
  const block = collapsedBlockById.value.get(current.id)
  if (block) {
    return {
      left: circuit.view.x + (block.x + 10) * zoom,
      top: circuit.view.y + (block.y + (block.h - 28) / 2) * zoom,
      width: (block.w - 20) * zoom,
      height: 28 * zoom,
      fontSize: 12 * zoom,
      borderRadius: 7 * zoom,
      textAlign: 'center',
    }
  }
  const frame = foldBoxes.value.find(item => item.id === current.id)
  if (!frame) return null
  return {
    left: circuit.view.x + (frame.x + 20) * zoom,
    top: circuit.view.y + (frame.y + 2) * zoom,
    width: (frame.w - 44) * zoom,
    height: 20 * zoom,
    fontSize: 11 * zoom,
    borderRadius: 6 * zoom,
    textAlign: 'center',
  }
})

function blockCaption(block: CollapsedBlock): string {
  const caption = block.label ?? t('group.collapsed', { count: block.count })
  return caption.length > 12 ? `${caption.slice(0, 11)}…` : caption
}

function frameCaption(fold: FoldBox): string {
  const label = fold.label ?? ''
  const max = Math.max(3, Math.floor((fold.w - 64) / 6.2))
  return label.length > max ? `${label.slice(0, max - 1)}…` : label
}

const sim = ref<Simulation | null>(null)

watch(
  () => circuit.running,
  running => {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    if (!running) {
      sim.value = null
      return
    }
    runtime = createRuntime()
    circuit.time = 0
    sim.value = simulate(circuit.nodes, circuit.wires, runtime, circuit.time, circuit.modules)
    timer = window.setInterval(() => {
      circuit.time += TICK
      sim.value = advance(circuit.nodes, circuit.wires, runtime, circuit.time, circuit.modules)
    }, TICK)
  },
)

interface WireDraft {
  id: string
  aRaw: Vec
  bRaw: Vec
  aBlock: CollapsedBlock | null
  bBlock: CollapsedBlock | null
  aPoint: Vec
  bPoint: Vec
  width: number
}

const wireGeometry = computed(() => {
  const byId = nodeById.value
  const foldByNode = collapsedFoldByNode.value
  const blockById = collapsedBlockById.value

  const drafts: WireDraft[] = []
  for (const wire of visibleWires.value) {
    const fromNode = byId.get(wire.from.nodeId)
    const aRaw = portPointOf(fromNode, wire.from.port, circuit.modules)
    const bRaw = portPointOf(byId.get(wire.to.nodeId), wire.to.port, circuit.modules)
    if (!fromNode || !aRaw || !bRaw) continue
    drafts.push({
      id: wire.id,
      aRaw,
      bRaw,
      aBlock: blockById.get(foldByNode.get(wire.from.nodeId) ?? '') ?? null,
      bBlock: blockById.get(foldByNode.get(wire.to.nodeId) ?? '') ?? null,
      aPoint: aRaw,
      bPoint: bRaw,
      width: portWidth(fromNode, wire.from.port, circuit.modules),
    })
  }

  interface AnchorBucket {
    block: CollapsedBlock
    edge: BlockEdge
    items: { draft: WireDraft; side: 'a' | 'b'; key: number }[]
  }
  const buckets = new Map<string, AnchorBucket>()
  const enqueue = (draft: WireDraft, side: 'a' | 'b') => {
    const block = side === 'a' ? draft.aBlock : draft.bBlock
    if (!block) return
    const other = side === 'a' ? draft.bRaw : draft.aRaw
    // 折叠单元的输入统一走左边、输出统一走右边，避免四边开口交织
    const edge: BlockEdge = side === 'a' ? 'right' : 'left'
    const bucketKey = `${block.id}:${edge}`
    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      bucket = { block, edge, items: [] }
      buckets.set(bucketKey, bucket)
    }
    bucket.items.push({ draft, side, key: other.y })
  }
  for (const draft of drafts) {
    if (draft.aBlock) enqueue(draft, 'a')
    if (draft.bBlock) enqueue(draft, 'b')
  }

  // 同一条边上的外部导线按另一端的位置排序后均匀分布，避免收束到同一点
  for (const { block, edge, items } of buckets.values()) {
    items.sort((p, q) => p.key - q.key)
    const margin = Math.min(16, block.h * 0.12)
    const usable = block.h - margin * 2
    items.forEach((item, index) => {
      const along = block.y + margin + (usable * (index + 0.5)) / items.length
      const point =
        edge === 'left'
          ? { x: block.x, y: along }
          : { x: block.x + block.w, y: along }
      if (item.side === 'a') item.draft.aPoint = point
      else item.draft.bPoint = point
    })
  }

  return drafts.map(draft => ({
    id: draft.id,
    d: wirePath(draft.aPoint, draft.bPoint),
    width: draft.width,
    lx: (draft.aPoint.x + draft.bPoint.x) / 2,
    ly: (draft.aPoint.y + draft.bPoint.y) / 2,
  }))
})

interface WireView {
  id: string
  d: string
  selected: boolean
  on: boolean
  width: number
  lx: number
  ly: number
}

let wireViewCache: WireView[] = []

const wireViews = computed(() => {
  const geometry = wireGeometry.value
  const current = sim.value
  let changed = geometry.length !== wireViewCache.length
  const next = geometry.map((wire, index) => {
    const previous = wireViewCache[index]
    const selected = isWireSelected(wire.id)
    const on = (current?.wires.get(wire.id) ?? 0n) !== 0n
    if (
      previous &&
      previous.id === wire.id &&
      previous.d === wire.d &&
      previous.selected === selected &&
      previous.on === on &&
      previous.width === wire.width &&
      previous.lx === wire.lx &&
      previous.ly === wire.ly
    ) {
      return previous
    }
    changed = true
    return { id: wire.id, d: wire.d, selected, on, width: wire.width, lx: wire.lx, ly: wire.ly }
  })
  if (!changed) return wireViewCache
  wireViewCache = next
  return next
})

const ghost = computed(() => {
  const current = wiring.value
  if (!current) return ''
  const fromNode = circuit.nodes.find(item => item.id === current.from.nodeId)
  const from = portPointOf(fromNode, current.from.port, circuit.modules)
  if (!from) return ''
  const hover = hoverIn.value
  const hoverNode = hover ? circuit.nodes.find(item => item.id === hover.nodeId) : undefined
  const snapped = hover ? portPointOf(hoverNode, hover.port, circuit.modules) : null
  return wirePath(from, snapped ?? { x: current.x, y: current.y })
})

const marqueeBox = computed(() => {
  const current = marquee.value
  if (!current || !current.moved) return null
  return {
    x: Math.min(current.ax, current.bx),
    y: Math.min(current.ay, current.by),
    w: Math.abs(current.bx - current.ax),
    h: Math.abs(current.by - current.ay),
  }
})

const occupied = computed(() => {
  const map = new Map<string, string[]>()
  for (const wire of circuit.wires) {
    const list = map.get(wire.to.nodeId)
    if (list) list.push(wire.to.port)
    else map.set(wire.to.nodeId, [wire.to.port])
  }
  return map
})

const outUsed = computed(() => {
  const map = new Map<string, string[]>()
  for (const wire of circuit.wires) {
    const list = map.get(wire.from.nodeId)
    if (list) list.push(wire.from.port)
    else map.set(wire.from.nodeId, [wire.from.port])
  }
  return map
})

interface NodeConnections {
  ins: string[]
  outs: string[]
}

let connectionCache = new Map<string, NodeConnections>()

const nodeConnections = computed(() => {
  let changed =
    circuit.nodes.length !== connectionCache.size ||
    circuit.nodes.some(node => !connectionCache.has(node.id))
  const next = new Map<string, NodeConnections>()
  for (const node of circuit.nodes) {
    const previous = connectionCache.get(node.id)
    const ins = occupied.value.get(node.id) ?? EMPTY_PORTS
    const outs = outUsed.value.get(node.id) ?? EMPTY_PORTS
    const unchanged =
      previous &&
      previous.ins.length === ins.length &&
      previous.outs.length === outs.length &&
      previous.ins.every((port, index) => port === ins[index]) &&
      previous.outs.every((port, index) => port === outs[index])
    if (unchanged) next.set(node.id, previous)
    else {
      changed = true
      next.set(node.id, { ins, outs })
    }
  }
  if (changed) connectionCache = next
  return connectionCache
})

interface NodeSignals {
  type: NodeType
  ins: Record<string, Signal>
  outs: Record<string, Signal>
}

interface NodeSpecCacheEntry {
  key: string
  spec: NodeSpec
}

let specCache = new Map<string, NodeSpecCacheEntry>()

const nodeSpecs = computed(() => {
  let changed = circuit.nodes.length !== specCache.size || circuit.nodes.some(node => !specCache.has(node.id))
  const next = new Map<string, NodeSpecCacheEntry>()
  for (const node of circuit.nodes) {
    const definition = node.type === 'module' && node.moduleId
      ? circuit.modules.find(module => module.id === node.moduleId)
      : undefined
    const key = JSON.stringify([
      node.type,
      node.params ?? null,
      node.moduleId ?? null,
      definition?.name ?? null,
      definition?.ports.map(port => [port.id, port.dir, port.name, port.width]) ?? null,
    ])
    const previous = specCache.get(node.id)
    if (previous?.key === key) next.set(node.id, previous)
    else {
      changed = true
      next.set(node.id, { key, spec: nodeSpec(node, circuit.modules) })
    }
  }
  if (changed) specCache = next
  return specCache
})

let signalCache = new Map<string, NodeSignals>()

const nodeSignals = computed(() => {
  const current = sim.value
  const nodes = circuit.nodes
  const specs = nodeSpecs.value
  let changed =
    nodes.length !== signalCache.size || nodes.some(node => !signalCache.has(node.id))

  const next = new Map<string, NodeSignals>()
  for (const node of nodes) {
    const previous = signalCache.get(node.id)
    const spec = specs.get(node.id)!.spec
    const ins: Record<string, Signal> = {}
    const outs: Record<string, Signal> = {}
    if (current) {
      for (const port of spec.ins) {
        const value = current.ins.get(`${node.id}:${port.id}`)
        if (value !== undefined) ins[port.id] = value
      }
      for (const port of spec.outs) {
        const value = current.outs.get(`${node.id}:${port.id}`)
        if (value !== undefined) outs[port.id] = value
      }
    }
    const unchanged =
      previous?.type === node.type &&
      spec.ins.every(port => previous.ins[port.id] === ins[port.id]) &&
      spec.outs.every(port => previous.outs[port.id] === outs[port.id])
    if (unchanged) next.set(node.id, previous)
    else {
      changed = true
      next.set(node.id, { type: node.type, ins, outs })
    }
  }
  if (changed) signalCache = next
  return signalCache
})

function connectedIns(nodeId: string): string[] {
  return nodeConnections.value.get(nodeId)?.ins ?? EMPTY_PORTS
}

function connectedOuts(nodeId: string): string[] {
  return nodeConnections.value.get(nodeId)?.outs ?? EMPTY_PORTS
}

function hoverPortOf(nodeId: string): string | null {
  const current = hoverIn.value
  return current && current.nodeId === nodeId ? current.port : null
}

function invalidPortFor(nodeId: string): string | null {
  const current = wiring.value
  const hover = hoverIn.value
  if (!current || !hover || hover.nodeId !== nodeId) return null
  return canConnect(current.from, hover) ? null : hover.port
}

const ghostInvalid = computed(() => {
  const current = wiring.value
  const hover = hoverIn.value
  if (!current || !hover) return false
  return !canConnect(current.from, hover)
})

const wiringPortLabel = computed(() => {
  const from = wiring.value?.from
  if (!from) return ''
  const node = circuit.nodes.find(item => item.id === from.nodeId)
  if (!node) return ''
  const port = nodeSpec(node, circuit.modules).outs.find(item => item.id === from.port)
  return port?.label ?? from.port.toUpperCase()
})

const wiringStatus = computed(() => {
  const current = wiring.value
  if (!keyboardWiring.value || !current) return ''
  const hover = hoverIn.value
  if (hover) {
    const issue = connectIssue(current.from, hover)
    if (issue) {
      const reason = t(issue === 'slice' ? 'wire.sliceMismatch' : 'wire.mismatch')
      return t('wiring.invalid', { reason })
    }
  }
  return t('wiring.keyboard', { port: wiringPortLabel.value })
})

const mismatchTip = computed(() => {
  const current = wiring.value
  const hover = hoverIn.value
  if (!current || !hover) return null
  const issue = connectIssue(current.from, hover)
  if (!issue) return null
  const node = circuit.nodes.find(item => item.id === hover.nodeId)
  const point = portPointOf(node, hover.port, circuit.modules)
  if (!point) return null
  return {
    left: circuit.view.x + point.x * circuit.view.zoom,
    top: circuit.view.y + point.y * circuit.view.zoom - 16,
    text: t(issue === 'slice' ? 'wire.sliceMismatch' : 'wire.mismatch'),
  }
})

onMounted(() => {
  fitView()
  observer = new ResizeObserver(() => {
    if (autoFit) fitView()
  })
  if (stage.value) observer.observe(stage.value)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('focusin', onWindowFocusIn)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('pointerdown', onWindowPointerDown, true)
})

onBeforeUnmount(() => {
  if (timer !== undefined) clearInterval(timer)
  observer?.disconnect()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('focusin', onWindowFocusIn)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('pointerdown', onWindowPointerDown, true)
})

defineExpose({
  addNodeAtClient,
  addNodeCenter,
  addModuleAtClient,
  addModuleCenter,
  zoomIn,
  zoomOut,
  fitView: fitToContent,
  revealIssue,
  previewIssue,
})
</script>

<template>
  <div
    ref="stage"
    class="stage"
    tabindex="-1"
    :class="{
      'tool-pan': circuit.tool === 'pan' || spaceHeld,
      'is-panning': panning,
    }"
    :style="gridStyle"
  >
    <svg
      ref="svg"
      class="scene"
      @pointerdown="onSvgDown"
      @pointermove="onSvgMove"
      @pointerup="onSvgUp"
      @pointercancel="onSvgCancel"
      @dblclick="onSvgDblClick"
      @contextmenu.prevent="onCanvasMenu"
      @wheel.prevent="onWheel"
    >
      <g :transform="`translate(${circuit.view.x} ${circuit.view.y}) scale(${circuit.view.zoom})`">
        <rect
          v-for="group in groupBoxes"
          :key="group.id"
          class="group-box"
          :class="{ selected: group.selected }"
          :x="group.x"
          :y="group.y"
          :width="group.w"
          :height="group.h"
          rx="14"
          vector-effect="non-scaling-stroke"
        />
        <g
          v-for="wire in wireViews"
          :key="wire.id"
          v-memo="[wire.d, wire.selected, wire.on, wire.width, wire.lx, wire.ly, i18n.locale]"
          @pointerdown="onWireDown($event, wire.id)"
          @contextmenu.stop.prevent="onWireMenu($event, wire.id)"
        >
          <path :d="wire.d" class="wire-hit" />
          <path
            :d="wire.d"
            class="wire"
            :class="{
              selected: wire.selected,
              on: wire.on,
              bus: wire.width > 1,
            }"
          />
          <text v-if="wire.width > 1" class="wire-width" :x="wire.lx" :y="wire.ly">
            {{ t('wire.width', { count: wire.width }) }}
          </text>
        </g>
        <path v-if="ghost" :d="ghost" class="wire ghost" :class="{ invalid: ghostInvalid }" />
        <g
          v-for="block in collapsedBlocks"
          :key="block.id"
          class="collapsed-block"
          :class="{ selected: block.selected }"
          :data-fold-id="block.id"
          role="button"
          tabindex="0"
          :aria-label="`${block.label ?? t('group.collapsed', { count: block.count })} · ${t('menu.expand')}`"
          @keydown.enter.prevent.stop="expandCollapsedBlock(block.id)"
          @keydown.space.prevent.stop="expandCollapsedBlock(block.id)"
        >
          <title>{{ block.label ? `${block.label} · ${t('group.expandHint')}` : t('group.expandHint') }}</title>
          <rect
            :x="block.x"
            :y="block.y"
            :width="block.w"
            :height="block.h"
            rx="14"
            vector-effect="non-scaling-stroke"
          />
          <text
            class="collapsed-label"
            :x="block.x + block.w / 2"
            :y="block.y + block.h / 2 + 4"
            text-anchor="middle"
          >{{ blockCaption(block) }}</text>
          <g
            class="card-toggle"
            role="button"
            tabindex="0"
            :aria-label="t('menu.expand')"
            @pointerdown.stop
            @click.stop="expandCollapsedBlock(block.id)"
            @dblclick.stop.prevent
            @keydown.enter.prevent.stop="expandCollapsedBlock(block.id)"
            @keydown.space.prevent.stop="expandCollapsedBlock(block.id)"
          >
            <title>{{ t('menu.expand') }}</title>
            <circle
              :cx="block.x + block.w - 12"
              :cy="block.y + 12"
              r="8"
              vector-effect="non-scaling-stroke"
            />
            <path
              :d="`M ${block.x + block.w - 15.5} ${block.y + 12} H ${block.x + block.w - 8.5} M ${block.x + block.w - 12} ${block.y + 8.5} V ${block.y + 15.5}`"
            />
          </g>
        </g>
        <CircuitNode
          v-for="node in visibleNodes"
          :key="node.id"
          :node="node"
          :modules="circuit.modules"
          :selected="isNodeSelected(node.id)"
          :connected-ins="connectedIns(node.id)"
          :connected-outs="connectedOuts(node.id)"
          :hover-port="hoverPortOf(node.id)"
          :invalid-port="invalidPortFor(node.id)"
          :keyboard-wiring="keyboardWiring"
          :running="circuit.running"
          :editing="editing?.id === node.id"
          :editing-text="editing?.id === node.id ? editValue : undefined"
          :in-values="nodeSignals.get(node.id)?.ins ?? EMPTY_VALUES"
          :out-values="nodeSignals.get(node.id)?.outs ?? EMPTY_VALUES"
          @bodydown="onNodeDown"
          @portdown="onPortDown"
          @portactivate="onPortActivate"
          @edit="beginEdit"
          @menu="onNodeMenu"
        />
        <g
          v-if="issueMarks.rings.length || issueMarks.ports.length"
          class="issue-layer"
          aria-hidden="true"
        >
          <rect
            v-for="ring in issueMarks.rings"
            :key="ring.key"
            class="issue-ring"
            :class="ring.severity"
            :x="ring.x"
            :y="ring.y"
            :width="ring.w"
            :height="ring.h"
            rx="12"
            vector-effect="non-scaling-stroke"
          />
          <circle
            v-for="mark in issueMarks.ports"
            :key="mark.key"
            class="issue-port"
            :class="mark.severity"
            :cx="mark.x"
            :cy="mark.y"
            r="5.5"
            vector-effect="non-scaling-stroke"
          />
        </g>
        <g
          v-if="previewMarks.rings.length || previewMarks.ports.length"
          class="issue-preview-layer"
          aria-hidden="true"
        >
          <rect
            v-for="ring in previewMarks.rings"
            :key="ring.key"
            class="issue-preview-ring"
            :x="ring.x - 3"
            :y="ring.y - 3"
            :width="ring.w + 6"
            :height="ring.h + 6"
            rx="12"
            vector-effect="non-scaling-stroke"
          />
          <circle
            v-for="mark in previewMarks.ports"
            :key="mark.key"
            class="issue-preview-port"
            :cx="mark.x"
            :cy="mark.y"
            r="7"
            vector-effect="non-scaling-stroke"
          />
        </g>
        <g
          v-for="fold in foldBoxes"
          :key="`fold-${fold.id}`"
          class="fold-box"
          :class="{ selected: fold.selected }"
        >
          <rect
            class="fold-frame"
            :x="fold.x"
            :y="fold.y"
            :width="fold.w"
            :height="fold.h"
            rx="14"
            vector-effect="non-scaling-stroke"
          />
          <text
            v-if="fold.label && renaming?.id !== fold.id"
            class="fold-label"
            :x="fold.x + fold.w / 2"
            :y="fold.y + 14"
            text-anchor="middle"
          >{{ frameCaption(fold) }}</text>
          <g
            class="fold-toggle"
            :data-fold-id="fold.id"
            role="button"
            tabindex="0"
            :aria-label="t('menu.collapse')"
            @pointerdown.stop
            @click.stop="collapseFold(fold.id)"
            @dblclick.stop.prevent
            @keydown.enter.prevent.stop="collapseFold(fold.id)"
            @keydown.space.prevent.stop="collapseFold(fold.id)"
          >
            <title>{{ t('menu.collapse') }}</title>
            <circle
              :cx="fold.x + fold.w - 15"
              :cy="fold.y + 15"
              r="8"
              vector-effect="non-scaling-stroke"
            />
            <path :d="`M ${fold.x + fold.w - 18.5} ${fold.y + 15} H ${fold.x + fold.w - 11.5}`" />
          </g>
        </g>
        <rect
          v-if="marqueeBox"
          class="marquee"
          :x="marqueeBox.x"
          :y="marqueeBox.y"
          :width="marqueeBox.w"
          :height="marqueeBox.h"
          vector-effect="non-scaling-stroke"
        />
      </g>
    </svg>

    <button
      v-if="isModuleScope() && currentModule"
      ref="scopeBackRef"
      class="scope-back"
      type="button"
      :inert="moduleDialogOpen"
      :aria-label="t('module.back')"
      :title="t('module.back')"
      @click="leaveModule"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m10 6-6 6 6 6M4 12h16" />
      </svg>
      <span>{{ t('module.editing') }}</span>
      <strong>{{ currentModule.name }}</strong>
    </button>

    <textarea
      v-if="editBox"
      ref="editorRef"
      v-model="editValue"
      class="text-editor"
      :inert="moduleDialogOpen"
      spellcheck="false"
      wrap="off"
      :style="{
        left: `${editBox.left}px`,
        top: `${editBox.top}px`,
        width: `${editBox.width}px`,
        height: `${editBox.height}px`,
        fontSize: `${editBox.fontSize}px`,
        lineHeight: `${editBox.lineHeight}px`,
        paddingTop: `${editBox.paddingTop}px`,
        paddingLeft: `${editBox.paddingLeft}px`,
      }"
      @pointerdown.stop
      @keydown.stop="onEditorKey"
      @blur="commitEdit(false)"
    />

    <input
      v-if="renameBox"
      ref="renameRef"
      v-model="renameValue"
      class="card-rename"
      :inert="moduleDialogOpen"
      type="text"
      maxlength="24"
      spellcheck="false"
      :style="{
        left: `${renameBox.left}px`,
        top: `${renameBox.top}px`,
        width: `${renameBox.width}px`,
        height: `${renameBox.height}px`,
        fontSize: `${renameBox.fontSize}px`,
        borderRadius: `${renameBox.borderRadius}px`,
        textAlign: renameBox.textAlign as 'left' | 'center',
      }"
      @pointerdown.stop
      @keydown.stop="onRenameKey"
      @blur="commitRename(false)"
    />

    <div
      v-if="mismatchTip"
      class="wire-tip"
      :style="{ left: `${mismatchTip.left}px`, top: `${mismatchTip.top}px` }"
    >{{ mismatchTip.text }}</div>

    <p id="keyboard-wiring-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{ wiringStatus }}
    </p>

    <div v-if="moduleDialogOpen" class="dialog-backdrop" @pointerdown.self="closeModuleDialog">
      <form
        ref="moduleDialogRef"
        class="module-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="t('menu.encapsulate')"
        @submit.prevent="confirmModule"
        @keydown="onModuleDialogKeydown"
        @keydown.esc.stop.prevent="closeModuleDialog"
      >
        <h2>{{ t('menu.encapsulate') }}</h2>
        <label for="module-name">{{ t('module.name') }}</label>
        <input
          id="module-name"
          ref="moduleNameRef"
          v-model="moduleName"
          class="module-name-input"
          type="text"
          maxlength="48"
          :placeholder="t('module.namePlaceholder')"
          spellcheck="false"
        />
        <section v-if="modulePreview" class="module-preview" :aria-label="t('module.previewTitle')">
          <h3>{{ t('module.previewTitle') }}</h3>
          <p class="module-preview-summary">
            {{ t('module.previewSummary', {
              nodes: modulePreview.nodeCount,
              wires: modulePreview.internalWireCount,
              boundary: modulePreview.boundaryWireCount,
            }) }}
          </p>
          <div class="module-preview-ports">
            <div>
              <h4>{{ t('module.inputPorts') }} · {{ modulePreview.inputCount }}</h4>
              <ul>
                <li v-for="port in modulePreview.ports.filter(port => port.dir === 'in')" :key="port.id">
                  <input
                    v-model="modulePortNames[port.id]"
                    class="module-preview-port-name"
                    type="text"
                    maxlength="48"
                    spellcheck="false"
                    :aria-label="t('module.portName', { dir: t('module.inputPort'), id: port.id })"
                  />
                  <span>{{ t('wire.width', { count: port.width }) }}</span>
                </li>
              </ul>
            </div>
            <div>
              <h4>{{ t('module.outputPorts') }} · {{ modulePreview.outputCount }}</h4>
              <ul>
                <li v-for="port in modulePreview.ports.filter(port => port.dir === 'out')" :key="port.id">
                  <input
                    v-model="modulePortNames[port.id]"
                    class="module-preview-port-name"
                    type="text"
                    maxlength="48"
                    spellcheck="false"
                    :aria-label="t('module.portName', { dir: t('module.outputPort'), id: port.id })"
                  />
                  <span>{{ t('wire.width', { count: port.width }) }}</span>
                </li>
              </ul>
            </div>
          </div>
          <p v-if="!modulePreview.ports.length" class="module-preview-empty">{{ t('module.previewNoPorts') }}</p>
        </section>
        <div class="module-dialog-actions">
          <button type="button" @click="closeModuleDialog">{{ t('module.cancel') }}</button>
          <button type="submit" class="primary" :disabled="!moduleName.trim()">{{ t('module.create') }}</button>
        </div>
      </form>
    </div>

    <div class="props-dock" :class="{ open: propsOpen }" :inert="moduleDialogOpen">
      <button
        ref="propsTabRef"
        type="button"
        class="props-tab"
        :aria-label="propsOpen ? t('props.collapse') : t('props.expand')"
        :title="propsOpen ? t('props.collapse') : t('props.expand')"
        :aria-expanded="propsOpen"
        @click="toggleProps"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M13.5 7 8.5 12l5 5M8.5 7 3.5 12l5 5" />
        </svg>
      </button>
      <aside
        class="props-panel"
        role="region"
        :aria-label="t('props.title')"
        :inert="!propsOpen"
        @pointerdown.stop
        @dblclick.stop
      >
        <header class="props-head">
          <span class="props-eyebrow">{{ t('props.title') }}</span>
          <span v-if="propsNode" class="props-name">{{ nodeLabel(propsNode.type) }}</span>
        </header>
        <p v-if="!propsNode" class="props-empty">{{ propsEmpty }}</p>
        <p v-else-if="propsBoundary" class="props-empty">{{ t('module.boundaryProtected') }}</p>
        <p v-else-if="!propsHasSettings" class="props-empty">{{ t('props.none') }}</p>
        <div v-else class="props-cards">
          <section v-if="propsNode.type === 'module' && propsModule" class="props-card">
            <h3 class="props-card-title">{{ t('module.name') }}</h3>
            <input
              v-model="propsModuleName"
              class="props-input"
              type="text"
              maxlength="48"
              spellcheck="false"
              :placeholder="t('module.namePlaceholder')"
              :aria-label="t('module.name')"
              @change="applyModuleName"
              @keydown.enter="onPropsEnter($event, applyModuleName)"
            />
            <p class="props-card-note">{{ t('module.sharedNote') }}</p>
          </section>
          <section v-if="propsModuleInputs.length" class="props-card">
            <h3 class="props-card-title">{{ t('module.inputPorts') }}</h3>
            <div class="props-input-list">
              <div v-for="port in propsModuleInputs" :key="port.id" class="props-slice-row">
                <span class="props-input-name">{{ t('wire.width', { count: port.width }) }}</span>
                <input
                  v-model="propsModulePortNames[port.id]"
                  class="props-input props-slice-input"
                  type="text"
                  maxlength="48"
                  spellcheck="false"
                  :aria-label="t('module.portName', { dir: t('module.inputPort'), id: port.id })"
                  @change="applyModulePortName(port.id)"
                  @keydown.enter="onPropsEnter($event, () => applyModulePortName(port.id))"
                />
              </div>
            </div>
          </section>
          <section v-if="propsModuleOutputs.length" class="props-card">
            <h3 class="props-card-title">{{ t('module.outputPorts') }}</h3>
            <div class="props-input-list">
              <div v-for="port in propsModuleOutputs" :key="port.id" class="props-slice-row">
                <span class="props-input-name">{{ t('wire.width', { count: port.width }) }}</span>
                <input
                  v-model="propsModulePortNames[port.id]"
                  class="props-input props-slice-input"
                  type="text"
                  maxlength="48"
                  spellcheck="false"
                  :aria-label="t('module.portName', { dir: t('module.outputPort'), id: port.id })"
                  @change="applyModulePortName(port.id)"
                  @keydown.enter="onPropsEnter($event, () => applyModulePortName(port.id))"
                />
              </div>
            </div>
          </section>
          <section v-if="propsWidthEditable" class="props-card">
            <h3 class="props-card-title">{{ t('props.width') }}</h3>
            <input
              v-model.number="propsWidth"
              class="props-input"
              type="number"
              min="1"
              max="64"
              step="1"
              :aria-label="t('props.width')"
              @change="applyWidth"
              @keydown.enter="onPropsEnter($event, applyWidth)"
            />
            <p class="props-card-note">1–64 · {{ t('props.widthNote') }}</p>
          </section>
          <section v-if="propsDisplay" class="props-card">
            <h3 class="props-card-title">{{ t('props.inputs') }}</h3>
            <div class="props-seg" role="group" :aria-label="t('props.displayInputMode')">
              <button
                type="button"
                :class="{ on: propsDisplayMode === 'bits' }"
                :aria-pressed="propsDisplayMode === 'bits'"
                @click="applyDisplayInputMode('bits')"
              >{{ t('props.displayBits') }}</button>
              <button
                type="button"
                :class="{ on: propsDisplayMode === 'bus' }"
                :aria-pressed="propsDisplayMode === 'bus'"
                @click="applyDisplayInputMode('bus')"
              >{{ t('props.displayBus') }}</button>
            </div>
            <p class="props-card-note">{{ t('props.displayInputHint') }}</p>
          </section>
          <section v-if="propsSliced" class="props-card">
            <h3 class="props-card-title">{{ t('props.slices') }}</h3>
            <div class="props-slice-list">
              <div v-for="(slice, index) in propsSlices" :key="slice.id" class="props-slice-row">
                <input
                  v-model="slice.text"
                  class="props-input props-slice-input"
                  :class="{ invalid: propsSliceError?.index === index }"
                  type="text"
                  spellcheck="false"
                  placeholder="[2:0]"
                  :aria-label="`${t('props.slices')} ${index + 1}`"
                  :aria-invalid="propsSliceError?.index === index"
                  :aria-describedby="propsSliceError?.index === index ? 'props-slice-error' : undefined"
                  @change="applySlices"
                  @keydown.enter="onPropsEnter($event, applySlices)"
                />
                <span class="props-slice-width">{{ sliceWidthLabel(slice.text) }}</span>
                <button
                  type="button"
                  class="props-slice-remove"
                  :disabled="propsSlices.length <= 1"
                  :aria-label="t('props.removePort')"
                  :title="t('props.removePort')"
                  @click="removeSlicePort(index)"
                >×</button>
              </div>
            </div>
            <button
              type="button"
              class="props-add-port"
              :disabled="propsSlices.length >= MAX_PORTS"
              @click="addSlicePort"
            >+ {{ t('props.addPort') }}</button>
            <p v-if="propsSliceError" id="props-slice-error" class="props-slice-error" role="alert">{{ sliceErrorText() }}</p>
            <p v-else class="props-card-note">{{ t('props.sliceHint') }}</p>
          </section>
          <section v-if="propsNode.type === 'merge'" class="props-card">
            <h3 class="props-card-title">{{ t('props.inputs') }}</h3>
            <div class="props-input-list">
              <div v-for="entry in propsInputPorts" :key="entry.input.id" class="props-input-row">
                <span class="props-input-name">{{ entry.label }}</span>
                <input
                  v-model="propsStarts[entry.index]"
                  class="props-input props-input-start"
                  :class="{ invalid: propsStartError === entry.index }"
                  type="text"
                  spellcheck="false"
                  :placeholder="t('props.mergeStartAuto')"
                  :aria-label="`${t('props.mergeStart')} ${entry.label}`"
                  :aria-invalid="propsStartError === entry.index"
                  :aria-describedby="propsStartError === entry.index ? 'props-start-error' : undefined"
                  @change="applyStart(entry.index)"
                  @keydown.enter="onPropsEnter($event, () => applyStart(entry.index))"
                />
                <button
                  type="button"
                  class="props-slice-remove"
                  :disabled="propsInputs.length <= 1"
                  :aria-label="t('props.removePort')"
                  :title="t('props.removePort')"
                  @click="removeInputPort(entry.index)"
                >×</button>
              </div>
            </div>
            <button
              type="button"
              class="props-add-port"
              :disabled="propsInputsFull"
              @click="addInputPort"
            >+ {{ t('props.addPort') }}</button>
            <p v-if="propsStartError !== null" id="props-start-error" class="props-slice-error" role="alert">{{ t('props.mergeStartInvalid') }}</p>
            <p v-else class="props-card-note">{{ t('props.mergeHint') }}</p>
          </section>
          <section v-if="propsNode.type === 'const'" class="props-card">
            <h3 class="props-card-title">{{ t('props.value') }}</h3>
            <input
              v-model="propsValue"
              class="props-input"
              type="text"
              spellcheck="false"
              placeholder="0x1F"
              :aria-label="t('props.value')"
              @change="applyValue"
              @keydown.enter="onPropsEnter($event, applyValue)"
            />
            <div class="props-seg props-radix" role="group" :aria-label="t('props.radix')">
              <button
                type="button"
                :class="{ on: propsRadix === 'dec' }"
                :aria-pressed="propsRadix === 'dec'"
                @click="applyRadix('dec')"
              >{{ t('props.radixDec') }}</button>
              <button
                type="button"
                :class="{ on: propsRadix === 'hex' }"
                :aria-pressed="propsRadix === 'hex'"
                @click="applyRadix('hex')"
              >{{ t('props.radixHex') }}</button>
              <button
                type="button"
                :class="{ on: propsRadix === 'bin' }"
                :aria-pressed="propsRadix === 'bin'"
                @click="applyRadix('bin')"
              >{{ t('props.radixBin') }}</button>
            </div>
            <p class="props-card-note">{{ t('props.valueNote') }}</p>
          </section>
          <section v-if="propsNode.type === 'switch'" class="props-card">
            <h3 class="props-card-title">{{ t('props.state') }}</h3>
            <div class="props-seg">
              <button
                type="button"
                :class="{ on: switchState === 0 }"
                :aria-pressed="switchState === 0"
                @click="setSwitchState(0)"
              >0</button>
              <button
                type="button"
                :class="{ on: switchState === 1 }"
                :aria-pressed="switchState === 1"
                @click="setSwitchState(1)"
              >1</button>
            </div>
          </section>
          <section v-if="propsNode.type === 'clock'" class="props-card">
            <h3 class="props-card-title">{{ t('props.freq') }}</h3>
            <select
              class="props-input props-select"
              :value="clockFreq"
              :aria-label="t('props.freq')"
              @change="onClockFreqChange"
            >
              <option v-for="rate in CLOCK_RATES" :key="rate" :value="rate">{{ rate }} Hz</option>
            </select>
          </section>
        </div>
      </aside>
    </div>

    <Teleport to="body">
      <Transition name="ctx">
        <div
          v-if="menu"
          ref="menuEl"
          class="ctx-menu"
          role="menu"
          tabindex="-1"
          :aria-label="t('menu.actions')"
          :style="{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }"
          @pointerdown.stop
          @contextmenu.prevent
          @keydown="onMenuKeydown"
        >
          <template v-for="(item, index) in menuItems" :key="item.id">
            <div v-if="item.separatorBefore && index > 0" class="ctx-sep" />
            <button
              class="ctx-item"
              :class="{ danger: item.danger }"
              role="menuitem"
              :disabled="item.disabled"
              :data-menu="item.id"
              :aria-haspopup="item.id === 'align' ? 'menu' : undefined"
              :aria-expanded="item.id === 'align' ? alignOpen : undefined"
              @click="item.id === 'align' ? openAlignMenu(true) : runMenu(item.id)"
              @mouseenter="onMenuItemEnter(item)"
            >
              <svg viewBox="0 0 24 24" class="ctx-icon" aria-hidden="true">
                <template v-if="item.icon === 'group'">
                  <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke-dasharray="3 2.4" />
                  <rect x="7" y="7" width="4" height="4" rx="1" />
                  <rect x="13" y="13" width="4" height="4" rx="1" />
                </template>
                <template v-else-if="item.icon === 'ungroup'">
                  <rect x="4" y="4" width="7" height="7" rx="1.5" />
                  <rect x="13" y="13" width="7" height="7" rx="1.5" />
                  <path d="M13.5 5.5h4v4M10.5 18.5h-4v-4" />
                </template>
                <template v-else-if="item.icon === 'module'">
                  <rect x="4" y="4" width="16" height="16" rx="2.5" stroke-dasharray="3 2.4" />
                  <path d="M8 9h8M8 12h8M8 15h5" />
                </template>
                <template v-else-if="item.icon === 'editModule'">
                  <rect x="3.5" y="5" width="12" height="14" rx="2" stroke-dasharray="3 2.4" />
                  <path d="m14.5 16.5 4-4M13 18l1-4 4 4-3 1Z" />
                </template>
                <template v-else-if="item.icon === 'align'">
                  <path d="M4 4v16M7 8h11M7 16h7" />
                </template>
                <template v-else-if="item.icon === 'collapse'">
                  <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke-dasharray="3 2.4" />
                  <path d="M7.5 12h9" />
                </template>
                <template v-else-if="item.icon === 'unfold'">
                  <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke-dasharray="3 2.4" />
                  <path d="M9.5 14.5 6 18M6 18h3.4M6 18v-3.4M14.5 9.5 18 6M18 6h-3.4M18 6v3.4" />
                </template>
                <template v-else-if="item.icon === 'rename'">
                  <path d="M4.5 19.5h3.8l10-10a2.1 2.1 0 0 0-3-3l-10 10v3Z" />
                  <path d="M14.4 5.6l3 3" />
                </template>
                <template v-else-if="item.icon === 'cut'">
                  <circle cx="6.5" cy="6.5" r="2.5" />
                  <circle cx="6.5" cy="17.5" r="2.5" />
                  <path d="M8.7 7.7 19 17M8.7 16.3 19 7" />
                </template>
                <template v-else-if="item.icon === 'copy'">
                  <rect x="8.5" y="8.5" width="10" height="11" rx="2" />
                  <path d="M5.5 15.5V6.5A2 2 0 0 1 7.5 4.5h7" />
                </template>
                <template v-else-if="item.icon === 'paste'">
                  <rect x="6" y="5" width="12" height="16" rx="2" />
                  <path d="M9 5V3.8A1.3 1.3 0 0 1 10.3 2.5h3.4A1.3 1.3 0 0 1 15 3.8V5M9 11h6M9 15h4" />
                </template>
                <template v-else-if="item.icon === 'duplicate'">
                  <rect x="4.5" y="4.5" width="10" height="12" rx="2" />
                  <rect x="9.5" y="8.5" width="10" height="11" rx="2" />
                </template>
                <template v-else>
                  <path
                    d="M4.5 7h15M9.5 7V4.8h5V7M7 7l.8 12h8.4L17 7M10.5 10.5V16M13.5 10.5V16"
                  />
                </template>
              </svg>
              <span>{{ item.label }}</span>
              <span v-if="item.shortcut" class="ctx-shortcut">{{ item.shortcut }}</span>
              <svg v-if="item.id === 'align'" viewBox="0 0 24 24" class="ctx-caret" aria-hidden="true">
                <path d="m9.5 6 6 6-6 6" />
              </svg>
            </button>
          </template>
          <div
            v-if="alignOpen"
            ref="alignEl"
            class="ctx-submenu"
            role="menu"
            :aria-label="t('menu.align')"
            :style="{ left: `${alignPos.left}px`, top: `${alignPos.top}px` }"
            @keydown="onAlignKeydown"
          >
            <button
              v-for="item in alignItems"
              :key="item.edge"
              class="ctx-item"
              role="menuitem"
              :data-align="item.edge"
              @click="runAlign(item.edge)"
            >
              <svg viewBox="0 0 24 24" class="ctx-icon" aria-hidden="true">
                <template v-if="item.edge === 'left'">
                  <path d="M4 4v16M7 8h11M7 16h7" />
                </template>
                <template v-else-if="item.edge === 'hcenter'">
                  <path d="M12 3v18M6 8h12M8 16h8" />
                </template>
                <template v-else-if="item.edge === 'right'">
                  <path d="M20 4v16M6 8h11M10 16h7" />
                </template>
                <template v-else-if="item.edge === 'top'">
                  <path d="M4 4h16M8 7v11M16 7v7" />
                </template>
                <template v-else-if="item.edge === 'vcenter'">
                  <path d="M3 12h18M8 6v12M16 8v8" />
                </template>
                <template v-else>
                  <path d="M4 20h16M8 6v11M16 10v7" />
                </template>
              </svg>
              <span>{{ item.label }}</span>
            </button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  background-color: var(--bg);
  background-image: radial-gradient(circle, var(--dot) 1.1px, rgba(0, 0, 0, 0) 1.2px);
  cursor: default;
  outline: none;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.stage.tool-pan {
  cursor: grab;
}

.stage.tool-pan:active {
  cursor: grabbing;
}

.stage.tool-pan .scene {
  cursor: grab;
}

.stage.tool-pan :deep(.node),
.stage.tool-pan :deep(.pin-hit) {
  cursor: grab;
}

.stage.is-panning,
.stage.is-panning .scene,
.stage.is-panning :deep(.node),
.stage.is-panning :deep(.pin-hit) {
  cursor: grabbing;
}

.scene {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.text-editor {
  position: absolute;
  z-index: 5;
  margin: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--ink);
  caret-color: var(--accent);
  font-family: inherit;
  font-weight: 400;
  white-space: pre;
  resize: none;
  overflow: hidden;
  outline: none;
}

.card-rename {
  position: absolute;
  z-index: 6;
  margin: 0;
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--accent);
  background: var(--panel-solid);
  color: var(--ink);
  caret-color: var(--accent);
  font-family: inherit;
  font-weight: 500;
  text-align: center;
  outline: none;
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.scope-back {
  position: absolute;
  z-index: 7;
  top: 22px;
  left: 76px;
  display: flex;
  height: 34px;
  align-items: center;
  gap: 7px;
  padding: 0 11px 0 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  box-shadow: var(--shadow-soft);
  backdrop-filter: blur(14px);
  color: var(--ink-soft);
  font-size: 11.5px;
}

.scope-back:hover {
  color: var(--ink);
  background: var(--panel-solid);
}

.scope-back svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.scope-back strong {
  color: var(--accent-ink);
  font-weight: 600;
}

.dialog-backdrop {
  position: fixed;
  z-index: 70;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(35, 40, 60, 0.22);
  backdrop-filter: blur(3px);
}

.module-dialog {
  width: min(520px, 100%);
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 22px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--panel-solid);
  box-shadow: 0 24px 70px rgba(30, 40, 70, 0.18);
}

.module-dialog h2 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
}

.module-dialog label {
  color: var(--ink-soft);
  font-size: 12px;
}

.module-name-input {
  width: 100%;
  height: 38px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: var(--bg);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.module-name-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.module-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: var(--bg);
}

.module-preview h3 {
  margin: 0;
  color: var(--ink-soft);
  font-size: 12px;
  font-weight: 600;
}

.module-preview-summary {
  margin: 0;
  color: var(--ink-faint);
  font-size: 11px;
  line-height: 1.5;
}

.module-preview-ports {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.module-preview-ports h4 {
  margin: 0 0 5px;
  color: var(--ink-faint);
  font-size: 10.5px;
  font-weight: 500;
}

.module-preview-ports ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.module-preview-ports li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 7px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel-solid);
  color: var(--ink-soft);
  font-size: 11px;
}

.module-preview-port-name {
  min-width: 0;
  width: 100%;
  height: 24px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-soft);
  font: inherit;
  font-size: 11px;
  outline: none;
}

.module-preview-port-name:hover {
  border-color: var(--line);
}

.module-preview-port-name:focus {
  border-color: var(--accent);
  background: var(--panel-solid);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.module-preview-ports li span:last-child {
  flex: none;
  color: var(--ink-faint);
  font-size: 10px;
}

.module-preview-empty {
  margin: 0;
  color: var(--ink-faint);
  font-size: 11px;
  line-height: 1.5;
}

.module-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}

.module-dialog-actions button {
  height: 34px;
  padding: 0 13px;
  border-radius: 9px;
  color: var(--ink-soft);
  font-size: 12.5px;
}

.module-dialog-actions button:hover {
  background: var(--bg);
}

.module-dialog-actions button.primary {
  background: var(--accent-ink);
  color: #fff;
}

.module-dialog-actions button.primary:hover {
  background: #4653ad;
}

.module-dialog-actions button:disabled {
  opacity: 0.45;
  cursor: default;
}

.props-dock {
  position: absolute;
  z-index: 7;
  top: 60px;
  right: var(--panel-gutter);
  bottom: var(--panel-gutter);
  width: var(--props-panel-width);
  transform: translateX(calc(100% + 10px));
  transition: transform 0.24s cubic-bezier(0.22, 0.7, 0.3, 1);
  pointer-events: none;
}

.props-dock.open {
  transform: translateX(0);
}

.props-tab {
  position: absolute;
  top: 18px;
  left: -36px;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  color: var(--ink-soft);
  box-shadow: var(--shadow-soft);
  backdrop-filter: blur(14px);
  pointer-events: auto;
  transition:
    background 0.15s,
    color 0.15s;
}

.props-tab:hover {
  background: var(--panel-solid);
  color: var(--ink);
}

.props-tab svg {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 0.24s cubic-bezier(0.22, 0.7, 0.3, 1);
}

.props-dock.open .props-tab svg {
  transform: rotate(180deg);
}

.props-panel {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--panel);
  box-shadow: var(--shadow-soft);
  backdrop-filter: blur(14px);
  visibility: hidden;
  transition: visibility 0s linear 0.24s;
  pointer-events: auto;
  user-select: none;
}

.props-dock.open .props-panel {
  visibility: visible;
  transition: visibility 0s;
}

.props-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 0 2px;
}

.props-eyebrow {
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--ink-faint);
}

.props-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.props-empty {
  margin: 4px 2px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-faint);
}

.props-cards {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding-right: 2px;
}

.props-cards::-webkit-scrollbar {
  width: 6px;
}

.props-cards::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: var(--line-strong);
}

.props-cards::-webkit-scrollbar-track {
  background: transparent;
}

.props-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel-solid);
}

.props-card-title {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-soft);
}

.props-input {
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  color: var(--ink);
  font-size: 12px;
  font-family: inherit;
  outline: none;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}

.props-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.props-input[type='number']::-webkit-inner-spin-button,
.props-input[type='number']::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.props-select {
  padding-right: 4px;
  cursor: pointer;
}

.props-card-note {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--ink-faint);
}

.props-slice-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.props-input-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.props-input-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 28px;
  padding: 0 4px 0 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
}

.props-input-name {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}

.props-input-start {
  flex: 1;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  text-align: center;
}

.props-input-start::placeholder {
  color: var(--ink-faint);
}

.props-slice-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.props-slice-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
}

.props-slice-input.invalid {
  border-color: #d9a1a1;
  background: #fdf4f4;
}

.props-slice-width {
  flex: none;
  min-width: 30px;
  text-align: right;
  font-size: 10.5px;
  color: var(--ink-faint);
  white-space: nowrap;
}

.props-slice-remove {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: transparent;
  color: var(--ink-faint);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition:
    color 0.15s,
    border-color 0.15s;
}

.props-slice-remove:hover:not(:disabled) {
  color: #a95858;
  border-color: #e3c4c4;
}

.props-slice-remove:disabled {
  opacity: 0.35;
  cursor: default;
}

.props-add-port {
  align-self: flex-start;
  padding: 4px 9px;
  border: 1px dashed var(--line-strong);
  border-radius: 7px;
  background: transparent;
  color: var(--ink-soft);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    color 0.15s,
    border-color 0.15s;
}

.props-add-port:hover:not(:disabled) {
  color: var(--accent-ink);
  border-color: var(--accent);
}

.props-add-port:disabled {
  opacity: 0.4;
  cursor: default;
}

.props-slice-error {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--error);
}

.props-seg {
  display: flex;
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg);
}

.props-seg button {
  flex: 1;
  height: 26px;
  border-radius: 7px;
  font-size: 12px;
  color: var(--ink-faint);
  transition:
    background 0.15s,
    color 0.15s,
    box-shadow 0.15s;
}

.props-seg button:hover {
  color: var(--ink-soft);
}

.props-seg button.on {
  background: var(--panel-solid);
  color: var(--accent-ink);
  box-shadow: 0 1px 2px rgba(30, 40, 70, 0.08);
}

.wire-tip {
  position: absolute;
  z-index: 9;
  transform: translate(-50%, -100%);
  padding: 4px 8px;
  background: #fff;
  border: 1px solid #e3c4c4;
  border-radius: 8px;
  color: #a95858;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--shadow-soft);
}

.props-radix {
  margin-top: 8px;
}

.group-box {
  fill: rgba(108, 121, 220, 0.025);
  stroke: rgba(108, 121, 220, 0.3);
  stroke-width: 1.1;
  stroke-dasharray: 6 5;
  pointer-events: none;
  transition:
    fill 0.12s,
    stroke 0.12s;
}

.group-box.selected {
  fill: rgba(108, 121, 220, 0.06);
  stroke: var(--accent);
  stroke-width: 1.4;
}

.issue-preview-layer {
  pointer-events: none;
}

.issue-preview-ring {
  fill: rgba(108, 121, 220, 0.05);
  stroke: var(--accent);
  stroke-width: 1.8;
  stroke-dasharray: 4 3;
  opacity: 0.9;
}

.issue-preview-port {
  fill: rgba(255, 255, 255, 0.95);
  stroke: var(--accent);
  stroke-width: 2.2;
}

.issue-layer {
  pointer-events: none;
}

.issue-ring {
  fill: none;
  stroke: #c9a15f;
  stroke-width: 1.4;
  stroke-dasharray: 5 4;
  opacity: 0.85;
}

.issue-ring.error {
  stroke: #c0756e;
}

.issue-port {
  fill: rgba(255, 255, 255, 0.92);
  stroke: #c9a15f;
  stroke-width: 1.8;
}

.issue-port.error {
  stroke: #c0756e;
}

.fold-box {
  pointer-events: none;
}

.fold-frame {
  fill: rgba(74, 156, 138, 0.035);
  stroke: rgba(74, 156, 138, 0.48);
  stroke-width: 1.1;
  stroke-dasharray: 6 5;
  transition:
    fill 0.12s,
    stroke 0.12s;
}

.fold-box.selected .fold-frame {
  fill: rgba(74, 156, 138, 0.075);
  stroke: #4a9c8a;
  stroke-width: 1.4;
}

.fold-label {
  fill: #3f8d7c;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.2px;
  pointer-events: none;
  user-select: none;
}

.fold-toggle,
.card-toggle {
  pointer-events: all;
  cursor: pointer;
  outline: none;
}

.fold-toggle circle {
  fill: var(--panel-solid);
  stroke: rgba(74, 156, 138, 0.62);
  stroke-width: 1.2;
}

.fold-toggle path {
  fill: none;
  stroke: #3f8d7c;
  stroke-width: 1.7;
  stroke-linecap: round;
}

.fold-toggle:hover circle {
  fill: #e8f4f1;
}

.fold-toggle:focus-visible circle {
  stroke: #347f70;
  stroke-width: 2;
}

.card-toggle circle {
  fill: var(--panel-solid);
  stroke: rgba(74, 156, 138, 0.62);
  stroke-width: 1.2;
}

.card-toggle path {
  fill: none;
  stroke: #3f8d7c;
  stroke-width: 1.7;
  stroke-linecap: round;
}

.card-toggle:hover circle {
  fill: #e8f4f1;
}

.card-toggle:focus-visible circle {
  stroke: #347f70;
  stroke-width: 2;
}

.collapsed-block rect {
  fill: rgba(74, 156, 138, 0.055);
  stroke: rgba(74, 156, 138, 0.55);
  stroke-width: 1.2;
  stroke-dasharray: 6 4;
  transition:
    fill 0.12s,
    stroke 0.12s;
}

.collapsed-block:focus {
  outline: none;
}

.collapsed-block:focus-visible rect {
  stroke: #3f8d7c;
  stroke-width: 1.6;
}

.collapsed-block.selected rect {
  fill: rgba(74, 156, 138, 0.14);
  stroke: #4a9c8a;
  stroke-width: 1.4;
}

.collapsed-label {
  fill: var(--ink-faint);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.2px;
  pointer-events: none;
  user-select: none;
}

.collapsed-block.selected .collapsed-label {
  fill: #347f70;
}

.wire {
  fill: none;
  stroke: #99a1b3;
  stroke-width: 1.8;
  stroke-linecap: round;
  transition: stroke 0.12s;
}

.wire.on {
  stroke: var(--signal);
  stroke-width: 2;
}

.wire.selected {
  stroke: var(--accent);
  stroke-width: 2.2;
}

.wire-hit {
  fill: none;
  stroke: transparent;
  stroke-width: 14;
}

.wire.ghost {
  stroke: var(--accent);
  stroke-width: 1.8;
  stroke-dasharray: 7 6;
  opacity: 0.85;
  pointer-events: none;
}

.wire.ghost.invalid {
  stroke: #c76a6a;
}

.wire.bus {
  stroke-width: 2.6;
}

.wire.on.bus {
  stroke-width: 2.8;
}

.wire.selected.bus {
  stroke-width: 3;
}

.wire-width {
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.2px;
  fill: var(--ink-faint);
  text-anchor: middle;
  dominant-baseline: middle;
  paint-order: stroke;
  stroke: var(--bg);
  stroke-width: 3px;
  pointer-events: none;
  user-select: none;
}

.marquee {
  fill: rgba(108, 121, 220, 0.08);
  stroke: var(--accent);
  stroke-width: 1px;
  stroke-dasharray: 5 4;
  pointer-events: none;
}

.ctx-menu,
.ctx-submenu {
  position: fixed;
  z-index: 50;
  min-width: 176px;
  padding: 5px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow:
    0 16px 40px rgba(35, 40, 60, 0.14),
    var(--shadow-soft);
  backdrop-filter: blur(18px);
  user-select: none;
}

.ctx-submenu {
  position: absolute;
  z-index: 51;
  min-width: 156px;
}

.ctx-submenu .ctx-item {
  white-space: nowrap;
}

.ctx-item {
  display: flex;
  width: 100%;
  height: 32px;
  align-items: center;
  gap: 9px;
  padding: 0 9px;
  border-radius: 8px;
  color: var(--ink-soft);
  font-size: 12.5px;
  text-align: left;
  transition:
    background 0.12s,
    color 0.12s;
}

.ctx-item:hover,
.ctx-item:focus-visible {
  background: #f2f3f7;
  color: var(--ink);
  outline: none;
}

.ctx-item:disabled,
.ctx-item:disabled:hover {
  background: transparent;
  color: var(--ink-faint);
  opacity: 0.55;
  cursor: default;
}

.ctx-item.danger {
  color: #b2605b;
}

.ctx-item.danger:hover,
.ctx-item.danger:focus-visible {
  background: #fbf1f1;
  color: #a4534e;
}

.ctx-icon {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ctx-shortcut {
  margin-left: 20px;
  color: var(--ink-faint);
  font-size: 10.5px;
  letter-spacing: 0.2px;
}

.ctx-caret {
  width: 12px;
  height: 12px;
  margin-left: auto;
  flex: none;
  fill: none;
  stroke: var(--ink-faint);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--line);
}

.ctx-enter-active,
.ctx-leave-active {
  transition:
    opacity 0.12s ease,
    transform 0.12s ease;
}

.ctx-enter-from,
.ctx-leave-to {
  opacity: 0;
  transform: translateY(-3px) scale(0.98);
}

@media (max-width: 720px) {
  .props-dock {
    top: 108px;
    right: 10px;
    bottom: 10px;
    width: 240px;
  }
}
</style>
