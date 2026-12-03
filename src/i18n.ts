import { reactive, watch } from 'vue'
import type { NodeType } from './types'

export type Locale = 'zh' | 'en'

const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

export const modLabel = isMac ? '⌘' : 'Ctrl+'
export const shiftModLabel = isMac ? '⇧⌘' : 'Ctrl+Shift+'
export const shiftLabel = isMac ? '⇧' : 'Shift+'

const LOCALE_KEY = 'linea.locale.v1'

const MESSAGES = {
  'app.title': { zh: 'Linea · 数字电路画布', en: 'Linea · Digital Circuit Canvas' },

  'menu.actions': { zh: '画布操作', en: 'Canvas actions' },
  'menu.group': { zh: '组合', en: 'Group' },
  'menu.ungroup': { zh: '解组', en: 'Ungroup' },
  'menu.collapse': { zh: '折叠', en: 'Collapse' },
  'menu.expand': { zh: '展开', en: 'Expand' },
  'menu.unfold': { zh: '取消折叠', en: 'Unfold' },
  'menu.rename': { zh: '重命名', en: 'Rename' },
  'menu.copy': { zh: '复制', en: 'Copy' },
  'menu.cut': { zh: '剪切', en: 'Cut' },
  'menu.paste': { zh: '粘贴', en: 'Paste' },
  'menu.duplicate': { zh: '创建副本', en: 'Duplicate' },
  'menu.delete': { zh: '删除', en: 'Delete' },
  'menu.deleteWire': { zh: '删除连线', en: 'Delete wire' },
  'menu.encapsulate': { zh: '封装为模块', en: 'Encapsulate as module' },
  'menu.editModule': { zh: '编辑模块', en: 'Edit module' },
  'menu.align': { zh: '对齐', en: 'Align' },
  'align.left': { zh: '左对齐', en: 'Align left' },
  'align.hcenter': { zh: '水平居中', en: 'Center horizontally' },
  'align.right': { zh: '右对齐', en: 'Align right' },
  'align.top': { zh: '顶对齐', en: 'Align top' },
  'align.vcenter': { zh: '垂直居中', en: 'Center vertically' },
  'align.bottom': { zh: '底对齐', en: 'Align bottom' },

  'topbar.run': { zh: '运行', en: 'Run' },
  'topbar.stop': { zh: '停止', en: 'Stop' },
  'topbar.simulating': { zh: '仿真中', en: 'Simulating' },
  'topbar.undo': { zh: '撤销 ({mod}Z)', en: 'Undo ({mod}Z)' },
  'topbar.redo': { zh: '重做 ({shiftMod}Z)', en: 'Redo ({shiftMod}Z)' },
  'topbar.clear': { zh: '清空', en: 'Clear' },
  'topbar.zoomOut': { zh: '缩小', en: 'Zoom out' },
  'topbar.zoomIn': { zh: '放大', en: 'Zoom in' },
  'topbar.fit': { zh: '适应画布', en: 'Fit view' },
  'topbar.export': { zh: '导出电路', en: 'Export circuit' },
  'topbar.import': { zh: '导入电路', en: 'Import circuit' },

  'check.button': { zh: '检查', en: 'Check' },
  'check.buttonClean': { zh: '电路检查：未发现问题', en: 'Circuit check: no issues found' },
  'check.buttonIssues': {
    zh: '电路检查：{errors} 个错误，{warnings} 个警告',
    en: 'Circuit check: errors {errors}, warnings {warnings}',
  },
  'check.title': { zh: '电路检查', en: 'Circuit check' },
  'check.summary': { zh: '错误 {errors} · 警告 {warnings}', en: 'Errors {errors} · Warnings {warnings}' },
  'check.close': { zh: '关闭检查面板', en: 'Close check panel' },
  'check.empty': { zh: '未发现问题', en: 'No issues found' },
  'check.emptyNote': {
    zh: '输入、输出、位宽与组合逻辑都已连通。',
    en: 'Inputs, outputs, widths, and combinational logic are all connected.',
  },
  'check.groupErrors': { zh: '错误', en: 'Errors' },
  'check.groupWarnings': { zh: '警告', en: 'Warnings' },
  'check.scopeRoot': { zh: '顶层画布', en: 'Root canvas' },
  'check.unknownModule': { zh: '模块定义缺失', en: 'Missing module definition' },
  'check.unknownModuleDetail': {
    zh: '实例引用的模块已被删除或无法读取',
    en: 'The instance references a module that was deleted or cannot be read',
  },
  'check.undriven': { zh: '未驱动输入', en: 'Undriven input' },
  'check.undrivenDetail': {
    zh: '输入没有连线，仿真时按 0 处理',
    en: 'No wire connected; simulated as 0',
  },
  'check.multiDriver': { zh: '多驱动', en: 'Multiple drivers' },
  'check.multiDriverDetail': {
    zh: '同一输入被 {count} 条连线驱动',
    en: 'This input is driven by {count} wires',
  },
  'check.dangling': { zh: '悬空输出', en: 'Unused output' },
  'check.danglingDetail': {
    zh: '所有输出都没有接线，这个器件不会影响电路',
    en: 'No output is wired, so this component does not affect the circuit',
  },
  'check.width': { zh: '位宽错误', en: 'Width mismatch' },
  'check.widthDetail': {
    zh: '{from} 位输出接到 {to} 位输入',
    en: '{from}-bit output connected to a {to}-bit input',
  },
  'check.loop': { zh: '组合环路', en: 'Combinational loop' },
  'check.loopDetail': {
    zh: '{count} 个器件首尾相连，输出没有稳定电平',
    en: '{count} components feed back into each other and never settle',
  },
  'check.moduleScope': { zh: '模块 {name}', en: 'Module {name}' },
  'check.unknown': { zh: '未知器件', en: 'Unknown component' },
  'check.locate': { zh: '定位到 {name}', en: 'Locate {name}' },

  'tool.select': { zh: '选择 (V)', en: 'Select (V)' },
  'tool.pan': { zh: '抓手 (H)', en: 'Hand (H)' },

  'category.input': { zh: '输入器件', en: 'Inputs' },
  'category.gates': { zh: '基础门', en: 'Gates' },
  'category.output': { zh: '输出器件', en: 'Outputs' },
  'category.sequential': { zh: '时序器件', en: 'Sequential' },
  'category.bus': { zh: '总线器件', en: 'Bus devices' },
  'category.modules': { zh: '模块', en: 'Modules' },

  'node.switch': { zh: '输入开关', en: 'Input switch' },
  'node.clock': { zh: '时钟', en: 'Clock' },
  'node.lamp': { zh: '输出指示灯', en: 'Output lamp' },
  'node.display': { zh: '七段数码管', en: 'Seven-segment display' },
  'node.text': { zh: '文本', en: 'Text' },
  'node.dff': { zh: 'D 触发器', en: 'D flip-flop' },
  'node.jkff': { zh: 'JK 触发器', en: 'JK flip-flop' },
  'node.tff': { zh: 'T 触发器', en: 'T flip-flop' },
  'node.srlatch': { zh: '门控 SR 锁存器', en: 'Gated SR latch' },
  'node.mux': { zh: '2:1 多路选择器', en: '2:1 multiplexer' },
  'node.dec2to4': { zh: '2–4 译码器', en: '2-to-4 decoder' },
  'node.dec3to8': { zh: '3–8 译码器', en: '3-to-8 decoder' },
  'node.and': { zh: '与门', en: 'AND gate' },
  'node.or': { zh: '或门', en: 'OR gate' },
  'node.not': { zh: '非门', en: 'NOT gate' },
  'node.xor': { zh: '异或门', en: 'XOR gate' },
  'node.nand': { zh: '与非门', en: 'NAND gate' },
  'node.nor': { zh: '或非门', en: 'NOR gate' },
  'node.xnor': { zh: '同或门', en: 'XNOR gate' },
  'node.adder': { zh: '加法器', en: 'Adder' },
  'node.split': { zh: '分线器', en: 'Bit splitter' },
  'node.merge': { zh: '合线器', en: 'Bit merger' },
  'node.const': { zh: '常量', en: 'Constant' },
  'node.module': { zh: '模块实例', en: 'Module instance' },

  'props.title': { zh: '属性', en: 'Properties' },
  'props.expand': { zh: '展开属性面板', en: 'Expand properties panel' },
  'props.collapse': { zh: '收起属性面板', en: 'Collapse properties panel' },
  'props.empty': { zh: '点击画布中的器件查看属性', en: 'Select a component to see its properties' },
  'props.multi': {
    zh: '已选择 {count} 个器件，属性面板仅显示单个器件',
    en: '{count} selected · properties show for a single component',
  },
  'props.width': { zh: '位宽', en: 'Width' },
  'props.value': { zh: '数值', en: 'Value' },
  'props.state': { zh: '状态', en: 'State' },
  'props.freq': { zh: '频率', en: 'Frequency' },
  'props.none': {
    zh: '该器件没有可设置的属性',
    en: 'This component has no editable properties',
  },
  'props.widthNote': { zh: '修改位宽会移除不匹配的连线', en: 'Changing width removes mismatched wires' },
  'props.valueNote': {
    zh: '支持 0x/0b 前缀；超出位宽的数值按位截断',
    en: '0x/0b prefixes supported; values beyond the width are truncated',
  },
  'props.radix': { zh: '进制', en: 'Radix' },
  'props.radixDec': { zh: '十进制', en: 'Dec' },
  'props.radixHex': { zh: '十六进制', en: 'Hex' },
  'props.radixBin': { zh: '二进制', en: 'Bin' },
  'props.slices': { zh: '切片', en: 'Slices' },
  'props.addPort': { zh: '添加端口', en: 'Add port' },
  'props.removePort': { zh: '删除端口', en: 'Remove port' },
  'props.sliceHint': {
    zh: '端口按实际最高位从上往下排列；区间写 [2:0]，列表写 [0,3]；首位为端口最低位',
    en: 'Ports sort by highest bit, top to bottom; ranges like [2:0], lists like [0,3]; first item is the port LSB',
  },
  'props.inputs': { zh: '输入', en: 'Inputs' },
  'props.displayInputMode': { zh: '数码管输入模式', en: 'Display input mode' },
  'props.displayBits': { zh: '4 个 1 位', en: '4 × 1-bit' },
  'props.displayBus': { zh: '1 个 4 位', en: '1 × 4-bit' },
  'props.displayInputHint': {
    zh: '切换输入模式会移除不匹配的连线',
    en: 'Switching input modes removes mismatched wires',
  },
  'props.mergeStart': { zh: '起始位', en: 'Start bit' },
  'props.mergeStartAuto': { zh: '自动', en: 'Auto' },
  'props.mergeStartInvalid': {
    zh: '起始位无效，或与其它输入重叠',
    en: 'Invalid start bit or overlaps another input',
  },
  'props.mergeHint': {
    zh: '输入按实际占用位从高到低显示；填起始位可固定该路，其余端口自动避让；位宽随连线',
    en: 'Inputs display by occupied bits, highest first; a start bit pins that input and the others reflow; widths follow wires',
  },
  'props.sliceSyntax': { zh: '格式应为 [2:0] 或 [0,3]', en: 'Use [2:0] or [0,3]' },
  'props.sliceOrder': { zh: '区间按高:低书写，如 [2:0]', en: 'Write ranges high:low, e.g. [2:0]' },
  'props.sliceRange': {
    zh: '切片超出当前位宽 0–{max}',
    en: 'Slice exceeds the current width 0–{max}',
  },
  'props.sliceDuplicate': { zh: '同一个切片里位重复', en: 'Bits repeat within the slice' },
  'props.sliceOverlap': {
    zh: '位 {bit} 被多个输入占用',
    en: 'Bit {bit} is used by multiple inputs',
  },
  'props.sliceEmpty': { zh: '至少保留一个端口', en: 'Keep at least one port' },
  'props.sliceTooMany': { zh: '端口最多 {max} 个', en: 'At most {max} ports' },
  'wire.width': { zh: '{count} 位', en: '{count}-bit' },
  'wire.mismatch': { zh: '位宽不匹配', en: 'Width mismatch' },
  'wire.sliceMismatch': { zh: '切片超出线宽', en: 'Slice exceeds wire width' },
  'pin.input': { zh: '{port} 输入', en: '{port} input' },
  'pin.output': { zh: '{port} 输出', en: '{port} output' },
  'wiring.keyboard': {
    zh: '已选择 {port} 输出。请选择输入引脚，按 Esc 取消。',
    en: '{port} output selected. Choose an input pin, or press Escape to cancel.',
  },
  'wiring.invalid': {
    zh: '无法连接：{reason}。请选择其他输入引脚，按 Esc 取消。',
    en: 'Cannot connect: {reason}. Choose another input pin, or press Escape to cancel.',
  },

  'group.collapsed': { zh: '已折叠 · {count}', en: '{count} folded' },
  'group.expandHint': { zh: '双击展开', en: 'Double-click to expand' },

  'module.empty': { zh: '还没有模块。选中器件后可“封装为模块”。', en: 'No modules yet. Select components and choose “Encapsulate as module”.' },
  'module.name': { zh: '模块名称', en: 'Module name' },
  'module.namePlaceholder': { zh: '例如：FullAdder', en: 'e.g. FullAdder' },
  'module.create': { zh: '创建模块', en: 'Create module' },
  'module.cancel': { zh: '取消', en: 'Cancel' },
  'module.back': { zh: '返回顶层', en: 'Back to top level' },
  'module.editing': { zh: '正在编辑模块', en: 'Editing module' },
  'module.instance': { zh: '添加 {name} 实例', en: 'Add {name} instance' },
  'module.instanceCount': { zh: '{count} 个实例', en: '{count} instances' },
  'module.renameModule': { zh: '重命名 {name} 模块', en: 'Rename {name} module' },
  'module.duplicateModule': { zh: '复制 {name} 模块', en: 'Duplicate {name} module' },
  'module.deleteModule': { zh: '删除 {name} 模块', en: 'Delete {name} module' },
  'module.deleteTitle': { zh: '删除模块', en: 'Delete module' },
  'module.deleteMessage': {
    zh: '“{name}”有 {count} 个实例。删除模块会同时移除这些实例及其连线，此操作可撤销。',
    en: '“{name}” has {count} instances. Deleting it also removes those instances and their wires. This can be undone.',
  },
  'module.deleteConfirm': { zh: '删除模块', en: 'Delete module' },
  'module.previewTitle': { zh: '封装预览', en: 'Encapsulation preview' },
  'module.previewSummary': {
    zh: '{nodes} 个器件 · {wires} 条内部连线 · {boundary} 条边界连线',
    en: '{nodes} components · {wires} internal wires · {boundary} boundary wires',
  },
  'module.previewNoPorts': {
    zh: '当前选区没有边界连线，将创建无端口模块。',
    en: 'This selection has no boundary wires and will create a module without ports.',
  },
  'module.sharedNote': {
    zh: '修改会同步到该模块的所有实例。',
    en: 'Changes apply to every instance of this module.',
  },
  'module.inputPorts': { zh: '输入端口', en: 'Input ports' },
  'module.outputPorts': { zh: '输出端口', en: 'Output ports' },
  'module.inputPort': { zh: '输入', en: 'Input' },
  'module.outputPort': { zh: '输出', en: 'Output' },
  'module.portName': {
    zh: '{dir}端口 {id} 名称',
    en: '{dir} port {id} name',
  },
  'module.boundaryProtected': {
    zh: '模块边界器件不可删除或修改端口',
    en: 'Boundary components cannot be deleted or have their ports changed',
  },

  'templates.button': { zh: '电路模板', en: 'Circuit templates' },
  'templates.title': { zh: '电路模板', en: 'Circuit templates' },
  'templates.note': {
    zh: '载入会替换当前画布，可撤销',
    en: 'Loading replaces the current canvas (undoable)',
  },
  'templates.pin': { zh: '固定弹出框', en: 'Pin panel' },
  'templates.unpin': { zh: '取消固定', en: 'Unpin panel' },
  'templates.more': { zh: '更多', en: 'More' },
  'templates.moreTitle': { zh: '更多电路模板', en: 'More circuit templates' },
  'templates.loading': { zh: '正在加载电路模板…', en: 'Loading circuit templates…' },
  'templates.loadError': { zh: '电路模板加载失败', en: 'Failed to load circuit templates' },
  'templates.retry': { zh: '重试', en: 'Retry' },
  'templates.close': { zh: '关闭', en: 'Close' },
  'templates.load': { zh: '载入模板', en: 'Load template' },
  'templates.itemLoading': { zh: '正在载入…', en: 'Loading…' },
  'templates.itemLoadError': { zh: '载入失败，点击重试', en: 'Load failed, click to retry' },

  'language.switch': { zh: '切换到 English', en: 'Switch to 中文' },
} as const

export type MessageKey = keyof typeof MESSAGES

function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_KEY)
    if (saved === 'zh' || saved === 'en') return saved
  } catch {
    // 存储不可用时使用默认语言
  }
  return 'zh'
}

export const i18n = reactive({ locale: initialLocale() })

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  let text: string = MESSAGES[key][i18n.locale]
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value))
    }
  }
  return text
}

export function setLocale(locale: Locale) {
  i18n.locale = locale
  try {
    localStorage.setItem(LOCALE_KEY, locale)
  } catch {
    // 存储不可用时仅当前会话生效
  }
}

export function toggleLocale() {
  setLocale(i18n.locale === 'zh' ? 'en' : 'zh')
}

const NODE_LABEL_KEYS: Record<NodeType, MessageKey> = {
  switch: 'node.switch',
  clock: 'node.clock',
  lamp: 'node.lamp',
  display: 'node.display',
  text: 'node.text',
  dff: 'node.dff',
  jkff: 'node.jkff',
  tff: 'node.tff',
  srlatch: 'node.srlatch',
  mux: 'node.mux',
  dec2to4: 'node.dec2to4',
  dec3to8: 'node.dec3to8',
  and: 'node.and',
  or: 'node.or',
  not: 'node.not',
  xor: 'node.xor',
  nand: 'node.nand',
  nor: 'node.nor',
  xnor: 'node.xnor',
  adder: 'node.adder',
  split: 'node.split',
  merge: 'node.merge',
  const: 'node.const',
  module: 'node.module',
}

export function nodeLabel(type: NodeType): string {
  return t(NODE_LABEL_KEYS[type])
}

function applyDocumentLocale() {
  if (typeof document === 'undefined') return
  document.documentElement.lang = i18n.locale === 'zh' ? 'zh-CN' : 'en'
  document.title = t('app.title')
}

watch(() => i18n.locale, applyDocumentLocale, { immediate: true })
