import type { MessageKey } from '../i18n'
import type { CircuitNode, ModuleDefinition, NodeType, Wire } from '../types'
import { nodeSpec, portWidth } from './specs'

export type CheckCode =
  | 'unknown-module'
  | 'undriven-input'
  | 'multiple-drivers'
  | 'dangling-output'
  | 'width-mismatch'
  | 'combinational-loop'

export type CheckSeverity = 'error' | 'warning'

export interface CheckIssue {
  /** 跨作用域唯一且稳定的标识，用于列表定位与高亮去重 */
  id: string
  code: CheckCode
  severity: CheckSeverity
  /** 所属作用域：空数组为顶层画布，否则为模块 ID 路径 */
  scope: string[]
  scopeName?: string
  /** 首个元素为主定位器件，组合环路会包含环上所有器件 */
  nodeIds: string[]
  port?: string
  portDir?: 'in' | 'out'
  details?: Record<string, string | number>
}

export interface CheckInput {
  nodes: CircuitNode[]
  wires: Wire[]
  modules?: ModuleDefinition[]
}

export interface CheckMeta {
  severity: CheckSeverity
  title: MessageKey
  detail: MessageKey
}

/** 规则的唯一元数据来源：严重度与界面文案键集中在这里，新增规则不必改三处 */
export const CHECK_META: Record<CheckCode, CheckMeta> = {
  'unknown-module': {
    severity: 'error',
    title: 'check.unknownModule',
    detail: 'check.unknownModuleDetail',
  },
  'undriven-input': {
    severity: 'warning',
    title: 'check.undriven',
    detail: 'check.undrivenDetail',
  },
  'multiple-drivers': {
    severity: 'error',
    title: 'check.multiDriver',
    detail: 'check.multiDriverDetail',
  },
  'dangling-output': {
    severity: 'warning',
    title: 'check.dangling',
    detail: 'check.danglingDetail',
  },
  'width-mismatch': {
    severity: 'error',
    title: 'check.width',
    detail: 'check.widthDetail',
  },
  'combinational-loop': {
    severity: 'warning',
    title: 'check.loop',
    detail: 'check.loopDetail',
  },
}

const SEQUENTIAL_TYPES: ReadonlySet<NodeType> = new Set<NodeType>(['dff', 'jkff', 'tff', 'srlatch'])

interface ScopeOptions {
  nodes: CircuitNode[]
  wires: Wire[]
  modules: ModuleDefinition[]
  scope: string[]
  scopeName?: string
  /** 由模块输入端口驱动的器件输入，内部没有连线也视为已驱动 */
  drivenInputs?: ReadonlySet<string>
  /** 接到模块输出端口的器件输出，内部没有连线也视为已使用 */
  consumedOutputs?: ReadonlySet<string>
}

interface ScopeIndex {
  options: ScopeOptions
  nodeById: Map<string, CircuitNode>
  moduleIds: Set<string>
  incoming: Map<string, Wire[]>
  connectedOutputs: Set<string>
}

type CheckRule = (index: ScopeIndex) => CheckIssue[]

function endKey(nodeId: string, port: string): string {
  return `${nodeId}:${port}`
}

function issueKey(scope: string[], code: CheckCode, nodeId: string, port?: string): string {
  return `${scope.join('/')}::${code}::${nodeId}${port ? `:${port}` : ''}`
}

function buildScopeIndex(options: ScopeOptions): ScopeIndex {
  const nodeById = new Map(options.nodes.map(node => [node.id, node]))
  const incoming = new Map<string, Wire[]>()
  const connectedOutputs = new Set<string>()
  for (const wire of options.wires) {
    const key = endKey(wire.to.nodeId, wire.to.port)
    const list = incoming.get(key)
    if (list) list.push(wire)
    else incoming.set(key, [wire])
    connectedOutputs.add(endKey(wire.from.nodeId, wire.from.port))
  }
  return {
    options,
    nodeById,
    moduleIds: new Set(options.modules.map(module => module.id)),
    incoming,
    connectedOutputs,
  }
}

function pushIssue(
  index: ScopeIndex,
  issue: Omit<CheckIssue, 'severity' | 'id'> & { id?: string },
): CheckIssue {
  const { scope } = index.options
  return {
    ...issue,
    id: issue.id ?? issueKey(scope, issue.code, issue.nodeIds[0], issue.port),
    severity: CHECK_META[issue.code].severity,
  }
}

/** 模块体只包含组合器件时才可能把上游输入直接反映到输出 */
function combinationalModules(
  modules: ModuleDefinition[],
): (moduleId: string | undefined) => boolean {
  const definitions = new Map(modules.map(module => [module.id, module]))
  const memo = new Map<string, boolean>()
  const resolve = (moduleId: string | undefined, seen: ReadonlySet<string> = new Set()): boolean => {
    if (!moduleId) return false
    const cached = memo.get(moduleId)
    if (cached !== undefined) return cached
    if (seen.has(moduleId)) return false
    const definition = definitions.get(moduleId)
    if (!definition) return false
    const nextSeen = new Set(seen).add(moduleId)
    const result = definition.body.nodes.every(node => {
      if (SEQUENTIAL_TYPES.has(node.type)) return false
      if (node.type === 'module') return resolve(node.moduleId, nextSeen)
      return true
    })
    memo.set(moduleId, result)
    return result
  }
  return moduleId => resolve(moduleId)
}

/**
 * 用 Kosaraju 求组合图的强连通分量，避免 DFS 在同一分量里报出多条重复环路。
 * 两轮遍历都使用显式栈，深电路不会触发调用栈溢出；单节点自环也单独识别。
 */
function findCombinationalComponents(
  nodes: CircuitNode[],
  wires: Wire[],
  modules: ModuleDefinition[],
): string[][] {
  const isCombinationalModule = combinationalModules(modules)
  const combinational = new Set<string>()
  for (const node of nodes) {
    if (node.type === 'text' || SEQUENTIAL_TYPES.has(node.type)) continue
    if (node.type === 'module') {
      if (!isCombinationalModule(node.moduleId)) continue
      // 无输入端口的模块实例不会形成环路
      if (!nodeSpec(node, modules).ins.length) continue
    }
    combinational.add(node.id)
  }

  const edges = new Map<string, string[]>()
  const reverse = new Map<string, string[]>()
  for (const wire of wires) {
    if (!combinational.has(wire.from.nodeId) || !combinational.has(wire.to.nodeId)) continue
    const targets = edges.get(wire.from.nodeId)
    if (targets) targets.push(wire.to.nodeId)
    else edges.set(wire.from.nodeId, [wire.to.nodeId])
    const sources = reverse.get(wire.to.nodeId)
    if (sources) sources.push(wire.from.nodeId)
    else reverse.set(wire.to.nodeId, [wire.from.nodeId])
  }

  // 第一轮：按完成时间排序
  const visited = new Set<string>()
  const order: string[] = []
  for (const start of combinational) {
    if (visited.has(start)) continue
    const frames: { id: string; next: number }[] = [{ id: start, next: 0 }]
    visited.add(start)
    while (frames.length) {
      const frame = frames[frames.length - 1]
      const targets = edges.get(frame.id) ?? []
      if (frame.next >= targets.length) {
        order.push(frame.id)
        frames.pop()
        continue
      }
      const target = targets[frame.next++]
      if (visited.has(target)) continue
      visited.add(target)
      frames.push({ id: target, next: 0 })
    }
  }

  // 第二轮：在反图上按完成时间逆序收集强连通分量
  const assigned = new Set<string>()
  const components: string[][] = []
  for (let i = order.length - 1; i >= 0; i--) {
    const start = order[i]
    if (assigned.has(start)) continue
    const component: string[] = []
    const stack = [start]
    assigned.add(start)
    while (stack.length) {
      const id = stack.pop()!
      component.push(id)
      for (const source of reverse.get(id) ?? []) {
        if (assigned.has(source)) continue
        assigned.add(source)
        stack.push(source)
      }
    }
    if (component.length > 1 || edges.get(start)?.includes(start)) components.push(component)
  }
  return components
}

const unknownModuleRule: CheckRule = index => {
  const issues: CheckIssue[] = []
  for (const node of index.options.nodes) {
    if (node.type !== 'module' || !node.moduleId || index.moduleIds.has(node.moduleId)) continue
    issues.push(
      pushIssue(index, {
        code: 'unknown-module',
        scope: index.options.scope,
        scopeName: index.options.scopeName,
        nodeIds: [node.id],
        details: { moduleId: node.moduleId },
      }),
    )
  }
  return issues
}

const danglingOutputRule: CheckRule = index => {
  const issues: CheckIssue[] = []
  for (const node of index.options.nodes) {
    if (node.type === 'text') continue
    const spec = nodeSpec(node, index.options.modules)
    // 只要有一路输出被使用就保持安静：多输出器件（如译码器、触发器）留空部分输出是常见用法
    const hasUsedOutput = spec.outs.some(
      port =>
        index.connectedOutputs.has(endKey(node.id, port.id))
        || index.options.consumedOutputs?.has(endKey(node.id, port.id)),
    )
    if (spec.outs.length && !hasUsedOutput) {
      issues.push(
        pushIssue(index, {
          code: 'dangling-output',
          scope: index.options.scope,
          scopeName: index.options.scopeName,
          nodeIds: [node.id],
        }),
      )
    }
  }
  return issues
}

const inputRule: CheckRule = index => {
  const issues: CheckIssue[] = []
  for (const node of index.options.nodes) {
    if (node.type === 'text') continue
    const spec = nodeSpec(node, index.options.modules)
    for (const port of spec.ins) {
      const key = endKey(node.id, port.id)
      const list = index.incoming.get(key) ?? []
      if (!list.length) {
        if (index.options.drivenInputs?.has(key)) continue
        issues.push(
          pushIssue(index, {
            code: 'undriven-input',
            scope: index.options.scope,
            scopeName: index.options.scopeName,
            nodeIds: [node.id],
            port: port.id,
            portDir: 'in',
            details: {
              port: port.label ?? port.id,
              width: port.width ?? 1,
            },
          }),
        )
        continue
      }
      if (list.length > 1) {
        issues.push(
          pushIssue(index, {
            code: 'multiple-drivers',
            scope: index.options.scope,
            scopeName: index.options.scopeName,
            nodeIds: [node.id],
            port: port.id,
            portDir: 'in',
            details: {
              port: port.label ?? port.id,
              count: list.length,
            },
          }),
        )
        continue
      }
      const wire = list[0]
      const source = index.nodeById.get(wire.from.nodeId)
      if (!source) continue
      const fromWidth = portWidth(source, wire.from.port, index.options.modules)
      const toWidth = port.width ?? 1
      if (fromWidth === toWidth) continue
      issues.push(
        pushIssue(index, {
          code: 'width-mismatch',
          scope: index.options.scope,
          scopeName: index.options.scopeName,
          nodeIds: [node.id, source.id],
          port: port.id,
          portDir: 'in',
          details: {
            port: port.label ?? port.id,
            from: fromWidth,
            to: toWidth,
          },
        }),
      )
    }
  }
  return issues
}

const combinationalLoopRule: CheckRule = index => {
  const issues: CheckIssue[] = []
  for (const component of findCombinationalComponents(
    index.options.nodes,
    index.options.wires,
    index.options.modules,
  )) {
    const signature = [...component].sort().join(',')
    issues.push(
      pushIssue(index, {
        code: 'combinational-loop',
        scope: index.options.scope,
        scopeName: index.options.scopeName,
        nodeIds: component,
        // 同一个分量只报一条，id 带上分量签名以保持稳定
        id: `${issueKey(index.options.scope, 'combinational-loop', component[0])}:${signature}`,
        details: { count: component.length },
      }),
    )
  }
  return issues
}

/** 规则共享同一份作用域索引，新增规则不需要重复扫描连线 */
const RULES: readonly CheckRule[] = [
  unknownModuleRule,
  danglingOutputRule,
  inputRule,
  combinationalLoopRule,
]

function checkScope(options: ScopeOptions): CheckIssue[] {
  const index = buildScopeIndex(options)
  return RULES.flatMap(rule => rule(index))
}

/** 检查顶层画布与所有模块体；模块体通过端口驱动的输入不会误报未驱动 */
export function checkCircuit(input: CheckInput): CheckIssue[] {
  const modules = input.modules ?? []
  const issues = checkScope({
    nodes: input.nodes,
    wires: input.wires,
    modules,
    scope: [],
  })
  for (const module of modules) {
    const drivenInputs = new Set<string>()
    const consumedOutputs = new Set<string>()
    for (const port of module.ports) {
      if (port.dir === 'in') {
        for (const target of port.targets) drivenInputs.add(endKey(target.nodeId, target.port))
      } else {
        consumedOutputs.add(endKey(port.source.nodeId, port.source.port))
      }
    }
    issues.push(
      ...checkScope({
        nodes: module.body.nodes,
        wires: module.body.wires,
        modules,
        scope: [module.id],
        scopeName: module.name,
        drivenInputs,
        consumedOutputs,
      }),
    )
  }
  return issues.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1
    const scopeOrder = a.scope.join('/').localeCompare(b.scope.join('/'))
    if (scopeOrder) return scopeOrder
    return a.id.localeCompare(b.id)
  })
}

export function countIssues(issues: CheckIssue[]): { errors: number; warnings: number } {
  let errors = 0
  let warnings = 0
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1
    else warnings += 1
  }
  return { errors, warnings }
}
