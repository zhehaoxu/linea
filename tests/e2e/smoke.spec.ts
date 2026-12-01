import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const HALF_ADDER = readFileSync(new URL('../../public/templates/half-adder.json', import.meta.url), 'utf8')

async function createFold(page: Page, nodes: Locator, indexes: number[]) {
  await nodes.nth(indexes[0]).click()
  for (const index of indexes.slice(1)) await nodes.nth(index).click({ modifiers: ['Shift'] })
  await nodes.nth(indexes[0]).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^折叠/ }).click()
}

async function collapseFoldFrame(page: Page) {
  await page.locator('.fold-toggle').click()
}

test.beforeEach(async ({ page }) => {
  // 首次加载写入半加器种子（初始画布为空）；sessionStorage 标记让 reload 保留刚写入的数据
  await page.addInitScript(seed => {
    if (sessionStorage.getItem('linea-e2e-ready') !== '1') {
      localStorage.clear()
      localStorage.setItem('linea.circuit.v1', seed)
      sessionStorage.setItem('linea-e2e-ready', '1')
    }
  }, HALF_ADDER)
  await page.goto('/')
  await expect(page.locator('.stage .node').first()).toBeVisible()
})

test('toolbar flyout works from the keyboard', async ({ page }) => {
  const trigger = page.getByRole('button', { name: '输入器件', exact: true })
  const panel = page.getByRole('group', { name: '输入器件' })
  const firstItem = panel.getByRole('button', { name: '输入开关', exact: true })
  const nodeCount = await page.locator('.stage .node').count()

  await trigger.focus()
  await page.keyboard.press('Enter')

  await expect(panel).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(trigger).toHaveAttribute('aria-controls', 'toolbar-flyout')
  await expect(firstItem).toBeFocused()

  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: '时钟', exact: true })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(firstItem).toBeFocused()

  await page.keyboard.press('Enter')

  await expect(page.locator('.stage .node')).toHaveCount(nodeCount + 1)
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .node')).toHaveCount(nodeCount)
})

test('bus toolbar glyphs center the adder symbol and stop merger leads at the body', async ({ page }) => {
  const trigger = page.getByRole('button', { name: '总线器件', exact: true })
  const centerDelta = async (glyph: Locator) =>
    glyph.evaluate(element => {
      const paths = [...element.querySelectorAll('path')]
      const body = (paths[0] as SVGPathElement).getBBox()
      const symbol = (paths[1] as SVGPathElement).getBBox()
      return Math.abs(body.x + body.width / 2 - (symbol.x + symbol.width / 2))
    })

  await expect(trigger).toBeVisible()
  expect(await centerDelta(trigger.locator('svg.glyph'))).toBeLessThanOrEqual(0.01)

  await trigger.click()
  const panel = page.getByRole('group', { name: '总线器件' })
  const adder = panel.getByRole('button', { name: '加法器', exact: true })
  const merge = panel.getByRole('button', { name: '合线器', exact: true })
  expect(await centerDelta(adder.locator('svg.glyph'))).toBeLessThanOrEqual(0.01)

  const leadOverlap = await merge.locator('svg.glyph').evaluate(element => {
    const paths = [...element.querySelectorAll('path')]
    const body = (paths[0] as SVGPathElement).getBBox()
    const leads = (paths[2] as SVGPathElement).getBBox()
    return leads.x + leads.width - body.x
  })
  expect(leadOverlap).toBeLessThanOrEqual(0.01)
})

test('more circuit templates load from JSON files only when selected', async ({ page }) => {
  const circuitRequests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/^\/templates\/[^/]+\.json$/.test(path) && !path.endsWith('/index.json')) {
      circuitRequests.push(path)
    }
  })
  await page.reload()

  const trigger = page.getByRole('button', { name: '电路模板', exact: true })
  await trigger.click()
  const panel = page.getByRole('group', { name: '电路模板' })
  await expect(panel.locator('.template-item')).toHaveCount(5)
  await expect
    .poll(async () => {
      const box = await panel.boundingBox()
      return box ? box.y + box.height : Number.POSITIVE_INFINITY
    })
    .toBeLessThanOrEqual(page.viewportSize()!.height)
  expect(circuitRequests).toEqual([])

  await panel.getByRole('button', { name: '更多', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '更多电路模板' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.gallery-card')).toHaveCount(6)
  expect(circuitRequests).toEqual([])

  let releaseTemplate!: () => void
  const templateGate = new Promise<void>(resolve => {
    releaseTemplate = resolve
  })
  await page.route('**/templates/mux-4-1.json', async route => {
    await templateGate
    await route.continue()
  })

  const card = dialog.locator('[data-template="mux-4-1"]')
  await card.click()
  await expect(card).toContainText('正在载入…')
  await expect(card).toBeDisabled()
  await expect(dialog.locator('.gallery-card').nth(1)).toBeDisabled()
  releaseTemplate()

  await expect(dialog).toBeHidden()
  await expect(page.locator('.stage .node')).toHaveCount(25)
  await expect(trigger).toBeFocused()
  expect(circuitRequests).toEqual(['/templates/mux-4-1.json'])

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .node')).toHaveCount(10)
})

test('more template dialog closes with Escape and restores focus', async ({ page }) => {
  const firstNode = page.locator('.stage .node').first()
  await firstNode.click()
  await expect(firstNode.locator('.selected-outline')).toHaveCount(1)

  await page.getByRole('button', { name: '电路模板', exact: true }).click()
  const panel = page.getByRole('group', { name: '电路模板' })
  const more = panel.getByRole('button', { name: '更多', exact: true })
  await more.click()

  const dialog = page.getByRole('dialog', { name: '更多电路模板' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.gallery-card').first()).toBeFocused()
  const nodeCount = await page.locator('.stage .node').count()
  await page.keyboard.press('Delete')
  await expect(page.locator('.stage .node')).toHaveCount(nodeCount)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .node')).toHaveCount(nodeCount)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(more).toBeFocused()
  await expect(panel).toBeVisible()
})

test('template loading errors can be retried', async ({ page }) => {
  await page.route('**/templates/index.json', route => route.abort())
  await page.reload()
  await page.getByRole('button', { name: '电路模板', exact: true }).click()
  const panel = page.getByRole('group', { name: '电路模板' })
  await expect(panel.getByRole('alert')).toHaveText('电路模板加载失败')

  await page.unroute('**/templates/index.json')
  await panel.getByRole('button', { name: '重试', exact: true }).click()
  await expect(panel.locator('.template-item')).toHaveCount(5)
  await expect(panel.getByRole('button', { name: /半加器/ })).toBeVisible()
})

test('a failed circuit file can be retried without losing the template list', async ({ page }) => {
  await page.route('**/templates/mux-4-1.json', route => route.abort())
  await page.reload()
  await page.getByRole('button', { name: '电路模板', exact: true }).click()
  await page.getByRole('group', { name: '电路模板' }).getByRole('button', { name: '更多', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: '更多电路模板' })
  const card = dialog.locator('[data-template="mux-4-1"]')
  await card.click()

  await expect(card).toContainText('载入失败，点击重试')
  await expect(card).toBeEnabled()
  await expect(card).toBeFocused()
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.gallery-card')).toHaveCount(6)
  await expect(page.locator('.stage .node')).toHaveCount(10)

  await page.unroute('**/templates/mux-4-1.json')
  await card.click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.stage .node')).toHaveCount(25)
})

test('a quick template failure stays local and can be retried', async ({ page }) => {
  const fullAdder = JSON.parse(
    readFileSync(new URL('../../public/templates/full-adder.json', import.meta.url), 'utf8'),
  ) as { nodes: unknown[] }
  await page.route('**/templates/full-adder.json', route => route.abort())
  await page.reload()
  await page.getByRole('button', { name: '电路模板', exact: true }).click()

  const panel = page.getByRole('group', { name: '电路模板' })
  const item = panel.locator('[data-template-id="full-adder"]')
  await item.click()

  await expect(item).toContainText('载入失败，点击重试')
  await expect(item).toBeEnabled()
  await expect(item).toBeFocused()
  await expect(panel.locator('.template-item')).toHaveCount(5)
  await expect(page.locator('.stage .node')).toHaveCount(10)

  await page.unroute('**/templates/full-adder.json')
  await item.click()
  await expect(panel).toBeHidden()
  await expect(page.locator('.stage .node')).toHaveCount(fullAdder.nodes.length)
})

test('canvas shortcuts select all, clear selection, fit, and zoom', async ({ page }) => {
  const zoom = page.locator('.topbar .zoom span')
  const initialZoom = (await zoom.textContent()) ?? ''
  const nodeCount = await page.locator('.stage .node').count()
  const wireCount = await page.locator('.stage .wire').count()

  await page.keyboard.press('ControlOrMeta+a')
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(nodeCount)
  await expect(page.locator('.stage .wire.selected')).toHaveCount(wireCount)

  await page.keyboard.press('Escape')
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(0)
  await expect(page.locator('.stage .wire.selected')).toHaveCount(0)

  await page.keyboard.press('=')
  await expect(zoom).not.toHaveText(initialZoom)

  await page.keyboard.press('-')
  await expect(zoom).toHaveText(initialZoom)

  await page.keyboard.press('-')
  await expect(zoom).not.toHaveText(initialZoom)

  await page.keyboard.press('0')
  await expect(zoom).toHaveText(initialZoom)
})

test('context menu groups and ungroups with the keyboard', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  await nodes.nth(0).click()
  await nodes.nth(1).click({ modifiers: ['Shift'] })
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await nodes.nth(0).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '画布操作' })
  const groupItem = page.getByRole('menuitem', { name: '组合' })

  await expect(menu).toBeVisible()
  await expect(menu.locator('.ctx-sep')).toHaveCount(2)
  await expect(groupItem).toBeFocused()
  await expect(page.getByRole('menuitem', { name: '解组', exact: true })).toHaveCount(0)

  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '封装为模块' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '对齐', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  const foldItem = page.getByRole('menuitem', { name: /^折叠/ })
  await expect(foldItem).toBeFocused()
  await expect(foldItem.locator('.ctx-shortcut')).toHaveText(/F$/)
  await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeDisabled()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '剪切' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeFocused()
  await page.keyboard.press('Home')
  await expect(groupItem).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(page.locator('.group-box')).toHaveCount(1)

  await page.mouse.click(1100, 760)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(0)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await nodes.nth(0).click()
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)
  await expect(page.locator('.group-box.selected')).toHaveCount(1)

  await nodes.nth(0).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(menu.locator('.ctx-sep')).toHaveCount(2)
  await expect(page.getByRole('menuitem', { name: '解组' })).toBeFocused()
  await expect(page.getByRole('menuitem', { name: '组合', exact: true })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(page.locator('.group-box')).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.group-box')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(page.locator('.group-box')).toHaveCount(0)
})

test('context menu aligns selected nodes from the keyboard', async ({ page }) => {
  const menu = page.getByRole('menu', { name: '画布操作' })
  const alignMenu = page.getByRole('menu', { name: '对齐' })
  const alignItem = page.getByRole('menuitem', { name: '对齐', exact: true })
  const source = page.locator('.stage .node[data-id="a"]')
  const xor = page.locator('.stage .node[data-id="xor"]')

  await source.click()
  await xor.click({ modifiers: ['Shift'] })
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await source.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: '组合' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '封装为模块' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(alignItem).toBeFocused()

  await page.keyboard.press('ArrowRight')
  await expect(alignMenu).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '左对齐' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '水平居中' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(alignMenu).toBeHidden()
  await expect(alignItem).toBeFocused()
  await expect(menu).toBeVisible()

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Home')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(xor).toHaveAttribute('transform', 'translate(60 40)')
  await expect(source).toHaveAttribute('transform', 'translate(60 70)')

  await page.keyboard.press('ControlOrMeta+z')
  await expect(xor).toHaveAttribute('transform', 'translate(300 40)')
})

test('encapsulates a circuit as a module, edits its body and reloads it', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const xor = nodes.filter({ has: page.locator('.gate-body') }).and(page.locator('[data-id="xor"]'))
  const and = page.locator('.stage .node[data-id="and"]')

  await xor.click()
  await and.click({ modifiers: ['Shift'] })
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)
  await xor.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '封装为模块', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: '封装为模块' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: '封装预览', exact: true })).toBeVisible()
  await expect(dialog).toContainText('2 个器件 · 0 条内部连线 · 6 条边界连线')
  await expect(dialog.getByRole('heading', { name: '输入端口 · 2', exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: '输出端口 · 2', exact: true })).toBeVisible()
  const dialogModuleNameInput = dialog.locator('#module-name')
  const createButton = dialog.getByRole('button', { name: '创建模块', exact: true })
  await expect(dialogModuleNameInput).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(createButton).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialogModuleNameInput).toBeFocused()
  const nodeCountBeforeDialogShortcut = await page.locator('.stage .node').count()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .node')).toHaveCount(nodeCountBeforeDialogShortcut)
  await dialogModuleNameInput.fill('加法核心')
  for (const [portId, name] of [['in0', 'A_ENC'], ['in1', 'B_ENC'], ['out0', 'SUM_ENC'], ['out1', 'CARRY_ENC']]) {
    await dialog.getByRole('textbox', {
      name: `${portId.startsWith('in') ? '输入' : '输出'}端口 ${portId} 名称`,
      exact: true,
    }).fill(name)
  }
  await page.getByRole('button', { name: '创建模块', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.stage .module-body')).toHaveCount(1)
  await expect(page.locator('.stage .module-pin-label')).toHaveText(['A_ENC', 'B_ENC', 'SUM_ENC', 'CARRY_ENC'])
  await expect(nodes).toHaveCount(9)

  await expect
    .poll(async () => {
      const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('linea.circuit.v1') ?? '{}'))
      return saved.modules?.[0]?.name
    })
    .toBe('加法核心')
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('linea.circuit.v1') ?? '{}'))
  expect(saved.wires).toHaveLength(4)
  expect(saved.modules[0].body.nodes).toHaveLength(2)
  expect(saved.modules[0].body.wires).toHaveLength(0)
  expect(saved.modules[0].ports.map((port: { id: string }) => port.id).sort()).toEqual([
    'in0',
    'in1',
    'out0',
    'out1',
  ])
  expect(saved.modules[0].ports.map((port: { name: string }) => port.name)).toEqual([
    'A_ENC',
    'B_ENC',
    'SUM_ENC',
    'CARRY_ENC',
  ])

  const moduleNode = page.locator('.stage .node').filter({ has: page.locator('.module-body') })
  await moduleNode.click()
  await page.getByRole('button', { name: '展开属性面板' }).click()
  await expect(page.getByRole('heading', { name: '输入端口', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '输出端口', exact: true })).toBeVisible()
  const moduleNameInput = page.getByRole('textbox', { name: '模块名称', exact: true })
  await moduleNameInput.fill('AdderCore')
  await moduleNameInput.press('Enter')
  await expect(moduleNode.locator('.module-name')).toHaveText('AdderCore')
  for (const [portId, name] of [['in0', 'A_IN'], ['in1', 'B_IN'], ['out0', 'SUM'], ['out1', 'CARRY']]) {
    const input = page.getByRole('textbox', {
      name: `${portId.startsWith('in') ? '输入' : '输出'}端口 ${portId} 名称`,
      exact: true,
    })
    await input.fill(name)
    await input.press('Enter')
  }
  await expect(moduleNode.locator('.module-pin-label')).toHaveText(['A_IN', 'B_IN', 'SUM', 'CARRY'])
  await page.getByRole('button', { name: '收起属性面板' }).click()

  await moduleNode.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '返回顶层', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '返回顶层', exact: true })).toBeFocused()
  await expect(nodes).toHaveCount(2)
  await expect(page.locator('.stage .node[data-id="xor"]')).toBeVisible()
  await expect(page.locator('.stage .node[data-id="and"]')).toBeVisible()
  await expect(page.getByRole('button', { name: '模块', exact: true })).toHaveCount(0)
  const boundaryNode = page.locator('.stage .node[data-id="xor"]')
  await boundaryNode.focus()
  await page.keyboard.press('Shift+F10')
  const boundaryMenu = page.getByRole('menu', { name: '画布操作' })
  await expect(boundaryMenu).toBeVisible()
  await expect(boundaryMenu.getByRole('menuitem', { name: /^剪切/ })).toBeDisabled()
  await expect(boundaryMenu.getByRole('menuitem', { name: /^删除/ })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(boundaryMenu).toBeHidden()
  await expect(boundaryNode).toBeFocused()
  await boundaryNode.click()
  await page.getByRole('button', { name: '展开属性面板' }).click()
  await expect(page.locator('.props-empty')).toContainText('模块边界器件不可删除或修改端口')

  await page.getByRole('button', { name: '返回顶层', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.stage .module-body')).toHaveCount(1)
  await expect(nodes).toHaveCount(9)
  await expect(moduleNode).toBeFocused()
  await expect(page.getByRole('button', { name: '模块', exact: true })).toBeVisible()

  await page.getByRole('button', { name: '模块', exact: true }).click()
  await page.locator('#toolbar-flyout .module-add').filter({ hasText: 'AdderCore' }).click()
  await expect(page.locator('.stage .module-body')).toHaveCount(2)
  await expect(nodes).toHaveCount(10)
  await expect(page.locator('.stage .module-name')).toHaveText(['AdderCore', 'AdderCore'])

  await expect
    .poll(async () => {
      const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('linea.circuit.v1') ?? '{}'))
      return saved.modules?.[0]?.ports?.map((port: { name: string }) => port.name)
    })
    .toEqual(['A_IN', 'B_IN', 'SUM', 'CARRY'])
  await page.reload()
  await expect(page.locator('.stage .module-body')).toHaveCount(2)
  await expect(nodes).toHaveCount(10)
  await expect(page.locator('.stage .module-name')).toHaveText(['AdderCore', 'AdderCore'])
  await expect(page.locator('.stage .module-pin-label')).toHaveText([
    'A_IN', 'B_IN', 'SUM', 'CARRY',
    'A_IN', 'B_IN', 'SUM', 'CARRY',
  ])

  await page.getByRole('button', { name: '模块', exact: true }).click()
  const flyout = page.locator('#toolbar-flyout')
  await expect(flyout.locator('.module-add')).toHaveCount(1)
  await expect(flyout.locator('.module-add')).toContainText('AdderCore')
  await expect(flyout.locator('.module-actions')).toHaveCount(0)
  await expect(flyout).not.toContainText('2 个实例')

  await page.keyboard.press('Escape')
  const firstModule = page.locator('.stage .node').filter({ has: page.locator('.module-body') }).first()
  const longModuleName = 'A_VERY_LONG_MODULE_NAME_THAT_MUST_NOT_OVERFLOW'
  const longPortName = 'INPUT_WITH_A_VERY_LONG_LABEL'
  await firstModule.click()
  await page.getByRole('button', { name: '展开属性面板' }).click()
  const renamedModuleInput = page.getByRole('textbox', { name: '模块名称', exact: true })
  await renamedModuleInput.fill(longModuleName)
  await renamedModuleInput.press('Enter')
  await expect(firstModule.locator('.module-name')).toHaveText(`${longModuleName.slice(0, 13)}…`)
  await expect(firstModule.locator('.module-name').locator('..').locator('title')).toHaveText(longModuleName)
  await expect(firstModule).toHaveAttribute('aria-label', new RegExp(longModuleName))
  const renamedPortInput = page.getByRole('textbox', { name: '输入端口 in0 名称', exact: true })
  await renamedPortInput.fill(longPortName)
  await renamedPortInput.press('Enter')
  await expect(firstModule.locator('.module-pin-label').first()).toHaveText(`${longPortName.slice(0, 9)}…`)
  await expect(firstModule.locator('.module-pin-label').first().locator('..').locator('title')).toHaveText(longPortName)
})

test('group selection: click selects the group only while its frame is hidden', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const selected = page.locator('.stage .node .selected-outline')
  const initialCount = await nodes.count()

  await nodes.nth(0).click()
  await nodes.nth(1).click({ modifiers: ['Shift'] })
  await nodes.nth(0).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '组合' }).click()
  await expect(page.locator('.group-box.selected')).toHaveCount(1)

  const box = await page.locator('.group-box').boundingBox()
  if (!box) throw new Error('group box missing')

  await page.mouse.click(1100, 760)
  await expect(selected).toHaveCount(0)
  await expect(page.locator('.group-box')).toHaveCount(0)

  await nodes.nth(1).click()
  await expect(selected).toHaveCount(2)
  await expect(page.locator('.group-box.selected')).toHaveCount(1)

  await nodes.nth(1).click()
  await expect(selected).toHaveCount(1)
  await expect(nodes.nth(1).locator('.selected-outline')).toHaveCount(1)
  await expect(page.locator('.group-box')).toHaveCount(1)
  await expect(page.locator('.group-box.selected')).toHaveCount(0)

  await nodes.nth(0).click()
  await expect(selected).toHaveCount(1)
  await expect(nodes.nth(0).locator('.selected-outline')).toHaveCount(1)
  await expect(page.locator('.group-box')).toHaveCount(1)

  await page.mouse.click(1100, 760)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await page.mouse.dblclick(box.x + 3, box.y + 3)
  await expect(page.locator('.text-editor')).toBeVisible()
  await expect(nodes).toHaveCount(initialCount + 1)
  await expect(page.locator('.group-box')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(nodes).toHaveCount(initialCount)
})

test('group frame drag moves the group, isolated node drag moves alone', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const selected = page.locator('.stage .node .selected-outline')

  await nodes.nth(0).click()
  await nodes.nth(1).click({ modifiers: ['Shift'] })
  await nodes.nth(0).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '组合' }).click()

  const box = await page.locator('.group-box').boundingBox()
  const firstBefore = await nodes.nth(0).boundingBox()
  const secondBefore = await nodes.nth(1).boundingBox()
  if (!box || !firstBefore || !secondBefore) throw new Error('group elements missing')

  await page.mouse.move(box.x + 4, box.y + 4)
  await page.mouse.down()
  await page.mouse.move(box.x + 44, box.y + 34, { steps: 6 })
  await page.mouse.up()

  const firstAfter = await nodes.nth(0).boundingBox()
  const secondAfter = await nodes.nth(1).boundingBox()
  expect(firstAfter).not.toBeNull()
  expect(secondAfter).not.toBeNull()
  expect(Math.abs((firstAfter?.x ?? 0) - firstBefore.x - 40)).toBeLessThan(2)
  expect(Math.abs((firstAfter?.y ?? 0) - firstBefore.y - 30)).toBeLessThan(2)
  expect(Math.abs((secondAfter?.x ?? 0) - secondBefore.x - 40)).toBeLessThan(2)
  expect(Math.abs((secondAfter?.y ?? 0) - secondBefore.y - 30)).toBeLessThan(2)

  await page.mouse.click(1100, 760)
  await nodes.nth(1).dblclick()
  await expect(selected).toHaveCount(1)

  const isolatedBefore = await nodes.nth(1).boundingBox()
  const otherBefore = await nodes.nth(0).boundingBox()
  if (!isolatedBefore || !otherBefore) throw new Error('nodes missing')

  const startX = isolatedBefore.x + isolatedBefore.width / 2
  const startY = isolatedBefore.y + isolatedBefore.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 30, startY + 20, { steps: 6 })
  await page.mouse.up()

  const isolatedAfter = await nodes.nth(1).boundingBox()
  const otherAfter = await nodes.nth(0).boundingBox()
  expect(isolatedAfter).not.toBeNull()
  expect(otherAfter).not.toBeNull()
  expect(Math.abs((isolatedAfter?.x ?? 0) - isolatedBefore.x - 30)).toBeLessThan(2)
  expect(Math.abs((isolatedAfter?.y ?? 0) - isolatedBefore.y - 20)).toBeLessThan(2)
  expect(Math.abs((otherAfter?.x ?? 0) - otherBefore.x)).toBeLessThan(1)
  expect(Math.abs((otherAfter?.y ?? 0) - otherBefore.y)).toBeLessThan(1)
})

test('frames a fold, collapses it into a block, and unfolds back to a multi-selection', async ({
  page,
}) => {
  const nodes = page.locator('.stage .node')
  const wires = page.locator('.stage .wire')
  const frame = page.locator('.fold-box')
  const block = page.locator('.collapsed-block')
  const menu = page.getByRole('menu', { name: '画布操作' })
  const initialNodes = await nodes.count()
  const initialWires = await wires.count()

  await createFold(page, nodes, [2, 4])
  await expect(menu).toBeHidden()

  await expect(frame).toHaveCount(1)
  await expect(block).toHaveCount(0)
  await expect(nodes).toHaveCount(initialNodes)
  await expect(wires).toHaveCount(initialWires)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)
  expect(await page.locator('.fold-frame').evaluate(el => getComputedStyle(el).strokeDasharray)).not.toBe('none')

  await collapseFoldFrame(page)
  await expect(frame).toHaveCount(0)
  await expect(block).toHaveCount(1)
  await expect(nodes).toHaveCount(initialNodes - 2)
  await expect(wires).toHaveCount(initialWires - 1)
  await expect(page.locator('.group-box')).toHaveCount(0)

  const box = await block.boundingBox()
  if (!box) throw new Error('collapsed block missing')
  expect(box.width).toBeLessThan(220)
  expect(box.height).toBeLessThan(120)

  await page.locator('.card-toggle').click()
  await expect(block).toHaveCount(0)
  await expect(frame).toHaveCount(1)
  await expect(nodes).toHaveCount(initialNodes)
  await expect(wires).toHaveCount(initialWires)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await nodes.nth(2).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /^取消折叠/ })).toBeEnabled()
  await page.keyboard.press('Escape')

  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)
  await block.click({ button: 'right' })
  const expandItem = page.getByRole('menuitem', { name: /^取消折叠/ })
  await expect(expandItem).toBeEnabled()
  await expandItem.click()
  await expect(menu).toBeHidden()
  await expect(block).toHaveCount(0)
  await expect(frame).toHaveCount(0)
  await expect(nodes).toHaveCount(initialNodes)
  await expect(wires).toHaveCount(initialWires)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await nodes.nth(2).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /^折叠/ })).toBeEnabled()
  await page.keyboard.press('Escape')

  await page.keyboard.press('ControlOrMeta+z')
  await expect(block).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(block).toHaveCount(0)

  await createFold(page, nodes, [2, 4])
  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)
  await page.waitForFunction(() =>
    (localStorage.getItem('linea.circuit.v1') ?? '').includes('"collapsed": true'),
  )
  await page.reload()

  await expect(block).toHaveCount(1)
  await expect(nodes).toHaveCount(initialNodes - 2)

  await block.focus()
  await page.keyboard.press('Enter')
  await expect(block).toHaveCount(0)
  await expect(frame).toHaveCount(1)
  await expect(nodes).toHaveCount(initialNodes)
  await expect(page.locator('.group-box')).toHaveCount(0)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)
})

test('places folded inputs on the left edge and outputs on the right edge', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const block = page.locator('.collapsed-block')
  const menu = page.getByRole('menu', { name: '画布操作' })

  await createFold(page, nodes, [2, 3])
  await expect(menu).toBeHidden()
  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)

  const anchors = await page.evaluate(() => {
    const rect = document.querySelector('.collapsed-block rect') as SVGRectElement
    const b = rect.getBBox()
    const eps = 0.75
    const points: { edge: string; along: number }[] = []
    for (const path of document.querySelectorAll('path.wire')) {
      const nums = (path.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
      for (const p of [nums.slice(0, 2), nums.slice(-2)]) {
        const insideX = p[0] >= b.x - eps && p[0] <= b.x + b.width + eps
        const insideY = p[1] >= b.y - eps && p[1] <= b.y + b.height + eps
        if (Math.abs(p[1] - b.y) < eps && insideX) points.push({ edge: 'top', along: p[0] })
        else if (Math.abs(p[1] - (b.y + b.height)) < eps && insideX) {
          points.push({ edge: 'bottom', along: p[0] })
        } else if (Math.abs(p[0] - b.x) < eps && insideY) points.push({ edge: 'left', along: p[1] })
        else if (Math.abs(p[0] - (b.x + b.width)) < eps && insideY) {
          points.push({ edge: 'right', along: p[1] })
        }
      }
    }
    return points
  })

  expect(anchors).toHaveLength(6)
  expect(new Set(anchors.map(point => `${point.edge}:${point.along.toFixed(2)}`)).size).toBe(6)
  expect(anchors.filter(point => point.edge === 'left')).toHaveLength(4)
  expect(anchors.filter(point => point.edge === 'right')).toHaveLength(2)
  expect(anchors.filter(point => point.edge === 'top' || point.edge === 'bottom')).toHaveLength(0)
})

test('folding an explicitly grouped selection keeps the group', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const frame = page.locator('.fold-box')
  const block = page.locator('.collapsed-block')
  const menu = page.getByRole('menu', { name: '画布操作' })

  await nodes.nth(2).click()
  await nodes.nth(4).click({ modifiers: ['Shift'] })
  await nodes.nth(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '组合' }).click()
  await expect(menu).toBeHidden()

  const groupBox = await page.locator('.group-box').boundingBox()
  if (!groupBox) throw new Error('group box missing after grouping')

  await nodes.nth(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^折叠/ }).click()
  await expect(menu).toBeHidden()
  await expect(frame).toHaveCount(1)
  await expect(page.locator('.group-box.selected')).toHaveCount(1)

  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)

  const box = await block.boundingBox()
  if (!box) throw new Error('collapsed block missing')
  expect(box.width).toBeLessThan(groupBox.width)
  expect(box.height).toBeLessThan(groupBox.height)

  await page.locator('.card-toggle').click()
  await expect(block).toHaveCount(0)
  await expect(frame).toHaveCount(1)
  await expect(page.locator('.group-box.selected')).toHaveCount(1)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await nodes.nth(2).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^取消折叠/ }).click()
  await expect(frame).toHaveCount(0)
  await expect(page.locator('.group-box.selected')).toHaveCount(1)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)
})

test('renames a collapsed block and keeps the name after reload', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const block = page.locator('.collapsed-block')
  const menu = page.getByRole('menu', { name: '画布操作' })
  const editor = page.locator('.card-rename')

  await createFold(page, nodes, [2, 4])
  await expect(menu).toBeHidden()
  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)

  const box = await block.boundingBox()
  if (!box) throw new Error('collapsed block missing')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
  const renameItem = page.getByRole('menuitem', { name: '重命名', exact: true })
  await expect(renameItem).toBeEnabled()
  await renameItem.click()
  await expect(menu).toBeHidden()
  await expect(editor).toBeVisible()
  await editor.fill('加法核心')
  await editor.press('Enter')

  await expect(editor).toHaveCount(0)
  await expect(block).toContainText('加法核心')
  await expect(block).toBeFocused()
  await page.waitForFunction(() =>
    (localStorage.getItem('linea.circuit.v1') ?? '').includes('"label": "加法核心"'),
  )
  await page.reload()
  await expect(block).toContainText('加法核心')
  // 重命名提交会取消选中，折叠卡片仍应保持折叠底色而不是变成纯白
  const cardFill = await block
    .locator('rect')
    .first()
    .evaluate(element => getComputedStyle(element).fill)
  expect(cardFill).not.toBe('rgb(255, 255, 255)')

  await block.focus()
  await page.keyboard.press('Enter')
  await expect(block).toHaveCount(0)
  await expect(page.locator('.card-rename')).toHaveCount(0)
  await expect(page.locator('.fold-box')).toHaveCount(1)

  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)
  await expect(block).toContainText('加法核心')

  await block.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^取消折叠/ }).click()
  await expect(block).toHaveCount(0)
  await expect(page.locator('.fold-box')).toHaveCount(0)
})

test('renames a fold in frame mode and keeps the name in both modes', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const frameLabel = page.locator('.fold-label')
  const block = page.locator('.collapsed-block')

  await createFold(page, nodes, [2, 4])
  await expect(page.getByRole('menu', { name: '画布操作' })).toBeHidden()
  await expect(page.locator('.fold-box')).toHaveCount(1)
  await expect(frameLabel).toHaveCount(0)

  await nodes.nth(2).click({ button: 'right' })
  const renameItem = page.getByRole('menuitem', { name: '重命名', exact: true })
  await expect(renameItem).toBeEnabled()
  await renameItem.click()

  const editor = page.locator('.card-rename')
  await expect(editor).toBeVisible()
  await expect(frameLabel).toHaveCount(0)
  await editor.fill('加法核心')
  await editor.press('Enter')

  await expect(frameLabel).toHaveText('加法核心')
  await expect(page.locator('.fold-toggle')).toBeFocused()
  await collapseFoldFrame(page)
  await expect(block).toContainText('加法核心')
  await page.locator('.card-toggle').click()
  await expect(frameLabel).toHaveText('加法核心')

  await page.waitForFunction(() => {
    const raw = localStorage.getItem('linea.circuit.v1')
    if (!raw) return false
    const data = JSON.parse(raw) as { folds?: { label?: string; collapsed?: boolean }[] }
    return Boolean(data.folds?.some(fold => fold.label === '加法核心' && !fold.collapsed))
  })
  await page.reload()
  await expect(page.locator('.fold-label')).toHaveText('加法核心')
})

test('fold shortcut creates a frame and dissolves a selected fold', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const nodeCount = await nodes.count()

  await nodes.nth(2).click()
  await nodes.nth(4).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Shift+F')
  await expect(page.locator('.fold-box')).toHaveCount(1)
  await expect(page.getByRole('menu', { name: '画布操作' })).toBeHidden()

  await page.locator('.fold-toggle').click()
  await expect(page.locator('.collapsed-block')).toHaveCount(1)
  await page.keyboard.press('Shift+F')
  await expect(page.locator('.collapsed-block')).toHaveCount(0)
  await expect(page.locator('.fold-box')).toHaveCount(0)
  await expect(nodes).toHaveCount(nodeCount)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(2)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.collapsed-block')).toHaveCount(1)

  await nodes.first().click()
  await page.keyboard.press('Shift+F')
  await expect(page.locator('.collapsed-block')).toHaveCount(1)
  await expect(page.locator('.fold-box')).toHaveCount(0)
})

test('shift-click and marquee select a collapsed block as a unit', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const block = page.locator('.collapsed-block')
  const menu = page.getByRole('menu', { name: '画布操作' })

  await createFold(page, nodes, [2, 4])
  await expect(menu).toBeHidden()
  await collapseFoldFrame(page)
  await expect(block).toHaveCount(1)

  const box = await block.boundingBox()
  if (!box) throw new Error('collapsed block missing')
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

  await nodes.nth(0).click()
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(1)
  await page.keyboard.down('Shift')
  await page.mouse.click(center.x, center.y)
  await page.keyboard.up('Shift')
  await expect(block).toHaveClass(/selected/)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(1)

  await page.keyboard.down('Shift')
  await page.mouse.click(center.x, center.y)
  await page.keyboard.up('Shift')
  await expect(block).not.toHaveClass(/selected/)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(1)

  await page.mouse.click(1100, 760)
  const start = { x: box.x - 8, y: box.y - 8 }
  const end = { x: box.x + box.width + 8, y: box.y + box.height + 8 }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()

  await expect(block).toHaveClass(/selected/)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(block).not.toHaveClass(/selected/)
})

test('context menu cuts, copies, pastes, and deletes', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const menu = page.getByRole('menu', { name: '画布操作' })
  const pasteItem = page.getByRole('menuitem', { name: '粘贴' })
  const initialCount = await nodes.count()

  await nodes.first().click()
  await nodes.first().click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(page.getByRole('menuitem')).toHaveCount(11)
  await expect(menu.locator('.ctx-sep')).toHaveCount(2)
  await expect(page.getByRole('menuitem', { name: '组合', exact: true })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '解组', exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: '对齐', exact: true })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '重命名', exact: true })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '剪切' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '复制' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeVisible()
  await expect(pasteItem).toBeDisabled()

  await page.getByRole('menuitem', { name: '复制' }).click()
  await expect(menu).toBeHidden()

  await nodes.first().click({ button: 'right' })
  await expect(pasteItem).toBeEnabled()
  await pasteItem.click()
  await expect(nodes).toHaveCount(initialCount + 1)

  await page.mouse.click(1100, 760, { button: 'right' })
  await expect(menu).toBeVisible()
  await expect(pasteItem).toBeFocused()
  await pasteItem.click()
  await expect(nodes).toHaveCount(initialCount + 2)

  await nodes.last().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '剪切' }).click()
  await expect(nodes).toHaveCount(initialCount + 1)

  await page.mouse.click(1100, 760, { button: 'right' })
  await pasteItem.click()
  await expect(nodes).toHaveCount(initialCount + 2)

  await nodes.last().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '删除' }).click()
  await expect(nodes).toHaveCount(initialCount + 1)
})

test('wire context menu deletes the clicked wire and closes on outside click', async ({ page }) => {
  const wireCount = await page.locator('.stage .wire').count()
  const point = await page.locator('.stage .wire-hit').first().evaluate(element => {
    const path = element as SVGPathElement
    const local = path.getPointAtLength(path.getTotalLength() / 2)
    const matrix = path.getScreenCTM()
    if (!matrix) return { x: 0, y: 0 }
    const screen = new DOMPoint(local.x, local.y).matrixTransform(matrix)
    return { x: screen.x, y: screen.y }
  })
  const menu = page.getByRole('menu', { name: '画布操作' })
  const items = page.getByRole('menuitem')

  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(menu).toBeVisible()
  await expect(items).toHaveCount(11)
  await expect(menu.locator('.ctx-sep')).toHaveCount(2)
  const deleteWire = page.getByRole('menuitem', { name: '删除连线' })
  await expect(deleteWire).toBeEnabled()
  await expect(deleteWire).toBeFocused()
  await expect(page.getByRole('menuitem', { name: '组合', exact: true })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '对齐', exact: true })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '剪切' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '复制' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '粘贴' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: '创建副本' })).toBeDisabled()

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(page.locator('.stage')).toBeFocused()

  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect(menu).toBeVisible()
  await page.mouse.click(1100, 760)
  await expect(menu).toBeHidden()

  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await expect(page.locator('.stage .wire')).toHaveCount(wireCount - 1)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .wire')).toHaveCount(wireCount)
})

test('canvas context menu keeps every action visible and disables the unavailable ones', async ({ page }) => {
  const menu = page.getByRole('menu', { name: '画布操作' })
  const items = page.getByRole('menuitem')

  await page.mouse.click(1100, 760, { button: 'right' })
  await expect(menu).toBeVisible()
  await expect(items).toHaveCount(11)
  await expect(menu.locator('.ctx-sep')).toHaveCount(2)
  for (const item of await items.all()) {
    await expect(item).toBeDisabled()
  }
  await expect(menu).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
})

test('context menu closes before a pinned toolbar panel', async ({ page }) => {
  const trigger = page.locator('.toolbar .tool[data-label="输入器件"]')
  const menu = page.getByRole('menu', { name: '画布操作' })

  await trigger.click()
  await page.getByRole('button', { name: '固定弹出框' }).click()
  await expect(page.locator('#toolbar-flyout')).toBeVisible()

  await page.locator('.stage .node').last().click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(page.locator('#toolbar-flyout')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(page.locator('#toolbar-flyout')).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')

  await page.keyboard.press('Escape')
  await expect(page.locator('#toolbar-flyout')).toBeHidden()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
})

test('copy, paste, and duplicate shortcuts create copies', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const selected = page.locator('.stage .node .selected-outline')
  const initialCount = await nodes.count()

  await nodes.first().click()
  await expect(selected).toHaveCount(1)

  await page.keyboard.press('ControlOrMeta+c')
  await page.keyboard.press('ControlOrMeta+v')
  await expect(nodes).toHaveCount(initialCount + 1)
  await expect(selected).toHaveCount(1)

  await page.keyboard.press('ControlOrMeta+d')
  await expect(nodes).toHaveCount(initialCount + 2)
  await expect(selected).toHaveCount(1)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(nodes).toHaveCount(initialCount + 1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(nodes).toHaveCount(initialCount)
})

test('circuit changes survive a reload', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const initialCount = await nodes.count()

  await page.getByRole('button', { name: '输入器件', exact: true }).click()
  await page
    .getByRole('group', { name: '输入器件' })
    .getByRole('button', { name: '输入开关', exact: true })
    .click()
  await expect(nodes).toHaveCount(initialCount + 1)

  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem('linea.circuit.v1')
        if (!raw) return 0
        return (JSON.parse(raw) as { nodes: unknown[] }).nodes.length
      }),
    )
    .toBe(initialCount + 1)

  await page.reload()
  await expect(nodes).toHaveCount(initialCount + 1)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(0)
})

test('flushes a pending autosave when reloading immediately', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const initialCount = await nodes.count()

  await page.getByRole('button', { name: '输入器件', exact: true }).click()
  await page
    .getByRole('group', { name: '输入器件' })
    .getByRole('button', { name: '输入开关', exact: true })
    .click()
  await expect(nodes).toHaveCount(initialCount + 1)

  await page.reload()
  await expect(nodes).toHaveCount(initialCount + 1)
})

test('run and stop toggle simulation state', async ({ page }) => {
  const run = page.getByRole('button', { name: '运行', exact: true })
  const stop = page.getByRole('button', { name: '停止', exact: true })

  await run.click()
  await expect(stop).toBeVisible()
  await expect(run).toHaveCount(0)
  await expect(page.locator('.topbar .live')).toHaveText('仿真中')

  await stop.click()
  await expect(run).toBeVisible()
  await expect(stop).toHaveCount(0)
  await expect(page.locator('.topbar .live')).toHaveCount(0)
})

test('dragging a device from the toolbar drops it at the pointer', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const initialCount = await nodes.count()

  await page.locator('.toolbar .tool[data-label="输入器件"]').click()
  const item = page
    .getByRole('group', { name: '输入器件' })
    .getByRole('button', { name: '输入开关', exact: true })
  const box = await item.boundingBox()
  if (!box) throw new Error('toolbar item missing')

  const dropX = 720
  const dropY = 660
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(dropX, dropY, { steps: 12 })
  await expect(page.locator('.pick-ghost')).toBeVisible()
  await page.mouse.up()

  await expect(nodes).toHaveCount(initialCount + 1)
  await expect(page.locator('#toolbar-flyout')).toBeHidden()
  const added = await nodes.last().boundingBox()
  if (!added) throw new Error('dropped node missing')
  expect(Math.abs(added.x + added.width / 2 - dropX)).toBeLessThan(8)
  expect(Math.abs(added.y + added.height / 2 - dropY)).toBeLessThan(2)
})

test('new parts appear in the flyouts and can be added', async ({ page }) => {
  await page.locator('.toolbar .tool[data-label="基础门"]').click()
  const mux = page
    .getByRole('group', { name: '基础门' })
    .getByRole('button', { name: '2:1 多路选择器', exact: true })
  await expect(mux).toBeVisible()
  await mux.click()
  await expect(page.locator('.stage .node[aria-label="2:1 多路选择器"]')).toHaveCount(1)

  await page.locator('.toolbar .tool[data-label="基础门"]').click()
  for (const name of ['2–4 译码器', '3–8 译码器']) {
    await expect(page.getByRole('group', { name: '基础门' }).getByRole('button', { name, exact: true })).toBeVisible()
  }
  await page.getByRole('group', { name: '基础门' }).getByRole('button', { name: '3–8 译码器', exact: true }).click()
  await expect(page.locator('.stage .node[aria-label="3–8 译码器"]')).toHaveCount(1)

  await page.locator('.toolbar .tool[data-label="时序器件"]').click()
  const sequential = page.getByRole('group', { name: '时序器件' })
  for (const name of ['D 触发器', 'JK 触发器', 'T 触发器', '门控 SR 锁存器']) {
    await expect(sequential.getByRole('button', { name, exact: true })).toBeVisible()
  }
  await sequential.getByRole('button', { name: 'JK 触发器', exact: true }).click()
  await expect(page.locator('.stage .node[aria-label="JK 触发器"]')).toHaveCount(1)
  await expect(page.locator('.stage .node[aria-label="T 触发器"]')).toHaveCount(0)
})

test('the expanded gates flyout stays usable in a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.locator('.toolbar .tool[data-label="基础门"]').click()
  const flyout = page.getByRole('group', { name: '基础门' })
  await expect(flyout).toHaveCSS('overflow-y', 'auto')
  const box = await flyout.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.y + box!.height).toBeLessThanOrEqual(420)

  const decoder = flyout.getByRole('button', { name: '3–8 译码器', exact: true })
  await decoder.click()
  await expect(page.locator('.stage .node[aria-label="3–8 译码器"]')).toHaveCount(1)
})

test('a 3-to-8 decoder labels its pins and moves the active output with its inputs', async ({ page }) => {
  const browserErrors: string[] = []
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') browserErrors.push(message.text())
  })

  await seedCircuit(page, DECODER_CIRCUIT)
  const decoder = page.locator('.node[data-id="dec"]')
  await expect(decoder.locator('.bit-label')).toHaveText([
    'A2',
    'A1',
    'A0',
    'Y0',
    'Y1',
    'Y2',
    'Y3',
    'Y4',
    'Y5',
    'Y6',
    'Y7',
  ])

  await page.getByRole('button', { name: '运行', exact: true }).click()
  const groups = decoder.locator(':scope > g')
  await expect(groups).toHaveCount(11)
  await expect(groups.nth(8).locator('.pin-dot')).toHaveClass(/live/)
  await expect(groups.nth(7).locator('.pin-dot')).not.toHaveClass(/live/)

  await page.locator('.node[data-id="a0"]').focus()
  await page.keyboard.press('Enter')
  await expect(groups.nth(7).locator('.pin-dot')).toHaveClass(/live/)
  await expect(groups.nth(8).locator('.pin-dot')).not.toHaveClass(/live/)
  expect(browserErrors).toEqual([])
})

test('language switch localizes the UI and persists', async ({ page }) => {
  await seedCircuit(page, EIGHT_BIT_ADDER)
  await page.locator('.lang-switch').click()

  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  await expect(page.locator('.toolbar .tool[data-label="Inputs"]')).toHaveCount(1)
  await expect(page.locator('.stage .wire-width')).toHaveText(['8-bit', '8-bit', '8-bit'])
  await expect(page).toHaveTitle('Linea · Digital Circuit Canvas')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')

  await page.reload()
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible()

  await page.locator('.lang-switch').click()
  await expect(page.getByRole('button', { name: '运行', exact: true })).toBeVisible()
  await expect(page.locator('.stage .wire-width')).toHaveText(['8 位', '8 位', '8 位'])
  await expect(page).toHaveTitle('Linea · 数字电路画布')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
})

test('export downloads the circuit and import restores it', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const initialCount = await nodes.count()

  // Playwright 无法操作系统保存对话框，置空以走浏览器下载回退路径
  await page.evaluate(() => {
    ;(window as unknown as Record<string, unknown>).showSaveFilePicker = undefined
  })

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出电路', exact: true }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('linea-circuit.json')

  const path = await download.path()
  if (!path) throw new Error('download missing')
  const exported = JSON.parse(readFileSync(path, 'utf8')) as {
    type: string
    nodes: unknown[]
  }
  expect(exported.type).toBe('linea-circuit')
  expect(exported.nodes.length).toBe(initialCount)

  await page.getByRole('button', { name: '清空', exact: true }).click()
  await expect(nodes).toHaveCount(0)

  await page.setInputFiles('.import-input', path)
  await expect(nodes).toHaveCount(initialCount)
})

test('import rejects invalid files and keeps the canvas', async ({ page }) => {
  const nodes = page.locator('.stage .node')
  const initialCount = await nodes.count()

  await page.setInputFiles('.import-input', {
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"type":"linea-circuit","nodes":'),
  })

  await expect(nodes).toHaveCount(initialCount)
})

test('focused nodes activate with Enter and Space', async ({ page }) => {
  const n1 = page.locator('.stage .node[data-id="a"]')
  const n2 = page.locator('.stage .node[data-id="b"]')

  await expect(n1.locator('.knob')).toHaveAttribute('cx', '30.5')
  await n1.focus()
  await page.keyboard.press('Enter')
  await expect(n1.locator('.knob')).toHaveAttribute('cx', '13.5')
  await expect(n1.locator('.selected-outline')).toHaveCount(1)

  await expect(n2.locator('.knob')).toHaveAttribute('cx', '13.5')
  await n2.focus()
  await page.keyboard.press('Space')
  await expect(n2.locator('.knob')).toHaveAttribute('cx', '30.5')
  await expect(n2.locator('.selected-outline')).toHaveCount(1)
  await expect(n1.locator('.selected-outline')).toHaveCount(0)
})

test('pins wire from the keyboard and Escape restores the source focus', async ({ page }) => {
  await seedCircuit(page, KEYBOARD_WIRING_CIRCUIT)
  const source = page.locator('.pin-hit[data-node-id="a"][data-port="out"]')
  const secondSource = page.locator('.pin-hit[data-node-id="b"][data-port="out"]')
  const firstTarget = page.locator('.pin-hit[data-node-id="lamp-a"][data-port="a"]')
  const secondTarget = page.locator('.pin-hit[data-node-id="lamp-b"][data-port="a"]')
  const status = page.getByRole('status')
  const wires = page.locator('.stage .wire')

  await expect(source).toHaveAttribute('aria-label', '输入开关 · OUT 输出')
  await expect(firstTarget).toHaveAttribute('aria-label', '输出指示灯 · A 输入')
  await source.focus()
  await page.keyboard.press('Space')
  await expect(status).toContainText('已选择 OUT 输出')
  await page.keyboard.press('Tab')
  await expect(status).toContainText('已选择 OUT 输出')
  await firstTarget.focus()
  await page.keyboard.press('Enter')
  await expect(wires).toHaveCount(1)
  await expect(status).toHaveText('')

  await secondSource.focus()
  await page.keyboard.press('Enter')
  await secondTarget.focus()
  await page.keyboard.press('Space')
  await expect(wires).toHaveCount(2)

  await source.focus()
  await page.keyboard.press('Enter')
  await expect(status).toContainText('已选择 OUT 输出')
  await page.keyboard.press('Escape')
  await expect(source).toBeFocused()
  await expect(status).toHaveText('')
  await expect(wires).toHaveCount(2)
})

test('invalid keyboard wiring announces the mismatch and marks the focused input', async ({ page }) => {
  await seedCircuit(page, BUS_CIRCUIT)
  const source = page.locator('.pin-hit[data-node-id="c"][data-port="out"]')
  const target = page.locator('.pin-hit[data-node-id="gate"][data-port="a"]')
  const status = page.getByRole('status')

  await source.focus()
  await page.keyboard.press('Space')
  await target.focus()
  await page.keyboard.press('Enter')

  await expect(target).toHaveAttribute('aria-invalid', 'true')
  await expect(target).toHaveAttribute('aria-describedby', 'keyboard-wiring-status')
  await expect(status).toContainText('无法连接：位宽不匹配')
  await expect(status).toContainText('按 Esc 取消')
  await expect(page.locator('.stage .wire:not(.ghost)')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(source).toBeFocused()
  await expect(target).not.toHaveAttribute('aria-invalid', 'true')
  await expect(status).toHaveText('')
})

test('keyboard wiring yields to property editors when focus leaves pins', async ({ page }) => {
  await seedCircuit(page, BUS_CIRCUIT)
  const source = page.locator('.pin-hit[data-node-id="c"][data-port="out"]')
  const status = page.getByRole('status')

  await source.focus()
  await page.keyboard.press('Space')
  await expect(status).toContainText('已选择 OUT 输出')

  await page.locator('.node[data-id="c"]').dblclick()
  const value = page.locator('.props-panel').getByRole('textbox', { name: '数值' })
  await value.focus()
  await expect(status).toHaveText('')
  await value.fill('5')
  await expect(value).toHaveValue('5')
  await value.press('ControlOrMeta+z')
  await expect(value).toHaveValue('10')
})

test('pointer cancellation restores a dragged node without committing', async ({ page }) => {
  const node = page.locator('.stage .node[data-id="a"]')
  const transform = await node.getAttribute('transform')
  const position = (value: string | null) => {
    const match = value?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
    if (!match) throw new Error('node transform missing')
    return { x: Number(match[1]), y: Number(match[2]) }
  }
  const original = position(transform)
  const storedPosition = () =>
    page.evaluate(() => {
      const text = localStorage.getItem('linea.circuit.v1')
      if (!text) return null
      const data = JSON.parse(text)
      const saved = data.nodes.find((item: { id: string }) => item.id === 'a')
      return saved ? { x: saved.x, y: saved.y } : null
    })
  const box = await node.boundingBox()
  if (!box) throw new Error('switch missing')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2

  await node.click()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 80, y + 40, { steps: 4 })
  const moved = position(await node.getAttribute('transform'))
  await expect.poll(storedPosition).toEqual(moved)
  await page.locator('.scene').dispatchEvent('pointercancel', {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  })
  await page.mouse.up()

  await expect(node).toHaveAttribute('transform', transform ?? '')
  await expect.poll(storedPosition).toEqual(original)
})

test('a tiny pointer movement clicks without moving the node', async ({ page }) => {
  const node = page.locator('.stage .node[data-id="a"]')
  const box = await node.boundingBox()
  if (!box) throw new Error('switch missing')
  const transform = await node.getAttribute('transform')
  const startX = box.x + box.width / 2
  const startY = box.y + box.height / 2

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 2, startY + 1)
  await page.mouse.up()

  await expect(node).toHaveAttribute('transform', transform ?? '')
  await expect(node.locator('.knob')).toHaveAttribute('cx', '13.5')
})

test('text nodes edit with Enter and keep the editor open during IME composition', async ({ page }) => {
  await page.mouse.dblclick(1100, 760)
  const editor = page.locator('.text-editor')
  await expect(editor).toBeVisible()
  await editor.fill('标注')
  const textNode = page.locator('.stage .node').filter({ hasText: '标注' })
  await page.keyboard.press('Enter')
  await expect(editor).toBeHidden()
  await expect(textNode).toBeFocused()

  await expect(textNode).toHaveCount(1)
  await textNode.focus()
  await page.keyboard.press('Enter')
  await expect(editor).toBeVisible()
  await expect(editor).toHaveValue('标注')

  await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true })
  await expect(editor).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toBeHidden()
  await expect(textNode).toBeFocused()
  await expect(textNode).toHaveCount(1)
})

test('a fresh visit starts with an empty canvas', async ({ page }) => {
  await page.evaluate(() => localStorage.clear())
  await page.reload()

  await expect(page.locator('.stage .node')).toHaveCount(0)
  await expect(page.locator('.stage .wire')).toHaveCount(0)
  await expect(page.locator('.topbar .zoom span')).toHaveText('100%')
})

const KEYBOARD_WIRING_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'a', type: 'switch', x: 60, y: 60, value: 1 },
    { id: 'b', type: 'switch', x: 60, y: 180, value: 0 },
    { id: 'lamp-a', type: 'lamp', x: 320, y: 60, value: 0 },
    { id: 'lamp-b', type: 'lamp', x: 320, y: 180, value: 0 },
  ],
  wires: [],
  groups: [],
  folds: [],
})

const BUS_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'c', type: 'const', x: 60, y: 60, value: 0, params: { width: 4, value: '10' } },
    { id: 'sw', type: 'switch', x: 60, y: 220, value: 0 },
    { id: 'gate', type: 'and', x: 300, y: 130, value: 0 },
    { id: 'clk', type: 'clock', x: 60, y: 340, value: 0, freq: 1 },
  ],
  wires: [],
  groups: [],
  folds: [],
})

const WIRED_BUS = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'c', type: 'const', x: 60, y: 60, value: 0, params: { width: 1, value: '1' } },
    { id: 'gate', type: 'and', x: 300, y: 130, value: 0 },
  ],
  wires: [{ id: 'w1', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 'gate', port: 'a' } }],
  groups: [],
  folds: [],
})

const WIDE_SLICE_SPLIT = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'c', type: 'const', x: 60, y: 80, value: 0, params: { width: 4, value: '1' } },
    {
      id: 's',
      type: 'split',
      x: 280,
      y: 60,
      value: 0,
      params: { width: 8, slices: [{ id: 'y0', text: '7' }] },
    },
  ],
  wires: [],
  groups: [],
  folds: [],
})

const AUTO_WIDTH_BUS = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'sw', type: 'switch', x: 60, y: 80, value: 1 },
    { id: 'c', type: 'const', x: 60, y: 220, value: 0, params: { width: 4, value: '9' } },
    { id: 'add', type: 'adder', x: 320, y: 100, value: 0, params: { width: 4 } },
  ],
  wires: [],
  groups: [],
  folds: [],
})

const CONSUMER_FIRST_ADDER = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'c', type: 'const', x: 60, y: 80, value: 0, params: { width: 8, value: '9' } },
    { id: 'add', type: 'adder', x: 320, y: 100, value: 0, params: { width: 4 } },
    { id: 's', type: 'split', x: 580, y: 80, value: 0, params: { width: 4 } },
  ],
  wires: [{ id: 'w-sum', from: { nodeId: 'add', port: 'sum' }, to: { nodeId: 's', port: 'in' } }],
  groups: [],
  folds: [],
})

const SLICED_BUS = JSON.stringify({
  type: 'linea-circuit',
  version: 1,
  nodes: [
    { id: 'c', type: 'const', x: 40, y: 80, value: 0, params: { width: 4, value: '10' } },
    { id: 's', type: 'split', x: 180, y: 60, value: 0, params: { width: 4 } },
    { id: 'm', type: 'merge', x: 340, y: 60, value: 0, params: { width: 4 } },
  ],
  wires: [
    { id: 'w-c', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 's', port: 'in' } },
    { id: 'w-y3', from: { nodeId: 's', port: 'y3' }, to: { nodeId: 'm', port: 'x0' } },
  ],
  groups: [],
  folds: [],
})

const DECODER_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 2,
  nodes: [
    { id: 'a2', type: 'switch', x: 40, y: 80, value: 1 },
    { id: 'a1', type: 'switch', x: 40, y: 180, value: 0 },
    { id: 'a0', type: 'switch', x: 40, y: 280, value: 1 },
    { id: 'dec', type: 'dec3to8', x: 280, y: 80, value: 0 },
  ],
  wires: [
    { id: 'w-a2', from: { nodeId: 'a2', port: 'out' }, to: { nodeId: 'dec', port: 'a2' } },
    { id: 'w-a1', from: { nodeId: 'a1', port: 'out' }, to: { nodeId: 'dec', port: 'a1' } },
    { id: 'w-a0', from: { nodeId: 'a0', port: 'out' }, to: { nodeId: 'dec', port: 'a0' } },
  ],
  groups: [],
  folds: [],
})

const BCD_DISPLAY = JSON.stringify({
  type: 'linea-circuit',
  version: 2,
  nodes: [
    { id: 'c', type: 'const', x: 40, y: 80, value: 0, params: { width: 4, value: '5' } },
    { id: 's', type: 'split', x: 180, y: 60, value: 0, params: { width: 4 } },
    { id: 'd', type: 'display', x: 340, y: 20, value: 0 },
  ],
  wires: [
    { id: 'w-in', from: { nodeId: 'c', port: 'out' }, to: { nodeId: 's', port: 'in' } },
    { id: 'w-3', from: { nodeId: 's', port: 'y0' }, to: { nodeId: 'd', port: 'd' } },
    { id: 'w-2', from: { nodeId: 's', port: 'y1' }, to: { nodeId: 'd', port: 'c' } },
    { id: 'w-1', from: { nodeId: 's', port: 'y2' }, to: { nodeId: 'd', port: 'b' } },
    { id: 'w-0', from: { nodeId: 's', port: 'y3' }, to: { nodeId: 'd', port: 'a' } },
  ],
  groups: [],
  folds: [],
})

const EIGHT_BIT_ADDER = JSON.stringify({
  type: 'linea-circuit',
  version: 2,
  nodes: [
    { id: 'a', type: 'const', x: 40, y: 60, value: 0, params: { width: 8, value: '200' } },
    { id: 'b', type: 'const', x: 40, y: 180, value: 0, params: { width: 8, value: '100' } },
    { id: 'add', type: 'adder', x: 280, y: 80, value: 0, params: { width: 8 } },
    { id: 's', type: 'split', x: 520, y: 80, value: 0, params: { width: 8 } },
  ],
  wires: [
    { id: 'w-a', from: { nodeId: 'a', port: 'out' }, to: { nodeId: 'add', port: 'a' } },
    { id: 'w-b', from: { nodeId: 'b', port: 'out' }, to: { nodeId: 'add', port: 'b' } },
    { id: 'w-sum', from: { nodeId: 'add', port: 'sum' }, to: { nodeId: 's', port: 'in' } },
  ],
  groups: [],
  folds: [],
})

async function seedCircuit(page: Page, seed: string) {
  const token = crypto.randomUUID()
  await page.addInitScript(({ token: pending, value }) => {
    if (sessionStorage.getItem('linea-e2e-seed') !== pending) return
    localStorage.setItem('linea.circuit.v1', value)
    sessionStorage.removeItem('linea-e2e-seed')
  }, { token, value: seed })
  await page.evaluate(({ token: pending, value }) => {
    sessionStorage.setItem('linea-e2e-seed', pending)
    localStorage.setItem('linea.circuit.v1', value)
  }, { token, value: seed })
  await page.reload()
}

async function pinCenter(page: Page, selector: string, index: number) {
  const box = await page.locator(selector).nth(index).boundingBox()
  if (!box) throw new Error(`missing pin ${selector}#${index}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('rejects a bus wire into a 1-bit input and explains the mismatch', async ({ page }) => {
  await seedCircuit(page, BUS_CIRCUIT)
  const busOut = await pinCenter(page, '.node[data-id="c"] .pin-hit', 0)
  const gateIn = await pinCenter(page, '.node[data-id="gate"] .pin-hit', 0)

  await page.mouse.move(busOut.x, busOut.y)
  await page.mouse.down()
  await page.mouse.move(gateIn.x, gateIn.y, { steps: 8 })
  await expect(page.locator('.wire-tip')).toHaveText('位宽不匹配')
  await page.mouse.up()

  await expect(page.locator('.wire-tip')).toHaveCount(0)
  await expect(page.locator('.stage .wire')).toHaveCount(0)

  const bitOut = await pinCenter(page, '.node[data-id="sw"] .pin-hit', 0)
  await page.mouse.move(bitOut.x, bitOut.y)
  await page.mouse.down()
  await page.mouse.move(gateIn.x, gateIn.y, { steps: 8 })
  await expect(page.locator('.wire-tip')).toHaveCount(0)
  await page.mouse.up()

  await expect(page.locator('.stage .wire')).toHaveCount(1)
})

test('the properties panel changes bus width and prunes wires in one undo', async ({ page }) => {
  await seedCircuit(page, WIRED_BUS)
  await expect(page.locator('.stage .wire')).toHaveCount(1)

  await page.locator('.node[data-id="c"]').dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel).toBeVisible()

  const width = panel.locator('input[type="number"]')
  await expect(width).toHaveValue('1')
  await width.fill('4')
  await width.press('Enter')

  await expect(page.locator('.stage .wire')).toHaveCount(0)
  await expect(width).toHaveValue('4')

  await width.blur()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.stage .wire')).toHaveCount(1)

  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('a splitter rejects a bus narrower than its slices and shows only slices', async ({ page }) => {
  await seedCircuit(page, WIDE_SLICE_SPLIT)

  const busOut = await pinCenter(page, '.node[data-id="c"] .pin-hit', 0)
  const splitIn = await pinCenter(page, '.node[data-id="s"] .pin-hit', 0)
  await page.mouse.move(busOut.x, busOut.y)
  await page.mouse.down()
  await page.mouse.move(splitIn.x, splitIn.y, { steps: 8 })
  await expect(page.locator('.wire-tip')).toHaveText('切片超出线宽')
  await page.mouse.up()
  await expect(page.locator('.stage .wire')).toHaveCount(0)

  await page.locator('.node[data-id="s"]').dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel.locator('.props-card-title')).toHaveText(['切片'])
  await expect(panel.locator('.props-derived')).toHaveCount(0)
  await expect(panel.locator('input[type="number"]')).toHaveCount(0)
  await expect(panel.locator('.props-slice-input')).toHaveCount(1)
})

test('a fresh adder adopts its input width and has no width card', async ({ page }) => {
  await seedCircuit(page, AUTO_WIDTH_BUS)

  const bitOut = await pinCenter(page, '.node[data-id="sw"] .pin-hit', 0)
  const adderIn = await pinCenter(page, '.node[data-id="add"] .pin-hit', 0)
  await page.mouse.move(bitOut.x, bitOut.y)
  await page.mouse.down()
  await page.mouse.move(adderIn.x, adderIn.y, { steps: 8 })
  await page.mouse.up()

  await expect(page.locator('.stage .wire')).toHaveCount(1)

  const busOut = await pinCenter(page, '.node[data-id="c"] .pin-hit', 0)
  const secondIn = await pinCenter(page, '.node[data-id="add"] .pin-hit', 1)
  await page.mouse.move(busOut.x, busOut.y)
  await page.mouse.down()
  await page.mouse.move(secondIn.x, secondIn.y, { steps: 8 })
  await expect(page.locator('.wire-tip')).toHaveText('位宽不匹配')
  await page.mouse.up()
  await expect(page.locator('.stage .wire')).toHaveCount(1)

  await page.locator('.node[data-id="add"]').dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel.locator('.props-empty')).toHaveText('该器件没有可设置的属性')
  await expect(panel.locator('.props-card')).toHaveCount(0)
  await expect(panel.locator('input[type="number"]')).toHaveCount(0)
})

test('an adder still infers its width from an input after its sum is wired', async ({ page }) => {
  await seedCircuit(page, CONSUMER_FIRST_ADDER)

  const busOut = await pinCenter(page, '.node[data-id="c"] .pin-hit', 0)
  const adderIn = await pinCenter(page, '.node[data-id="add"] .pin-hit', 0)
  await page.mouse.move(busOut.x, busOut.y)
  await page.mouse.down()
  await page.mouse.move(adderIn.x, adderIn.y, { steps: 8 })
  await page.mouse.up()

  await expect(page.locator('.stage .wire')).toHaveCount(2)
  await expect(page.locator('.wire-width')).toHaveCount(2)
  await expect(page.locator('.wire-width').first()).toHaveText('8 位')
  await expect(page.locator('.wire-width').last()).toHaveText('8 位')
})

test('the properties dock toggles, stays open, and follows the selected device', async ({ page }) => {
  await seedCircuit(page, BUS_CIRCUIT)
  const panel = page.locator('.props-panel')
  await expect(panel).toBeHidden()

  await page.getByRole('button', { name: '展开属性面板' }).click()
  await expect(panel).toBeVisible()
  await expect(panel.locator('.props-empty')).toHaveText('点击画布中的器件查看属性')

  await page.locator('.node[data-id="c"]').click()
  await expect(panel.locator('.props-name')).toHaveText('常量')
  await expect(panel.locator('.props-card-title')).toHaveText(['位宽', '数值'])
  const fixedBox = await panel.boundingBox()

  await page.locator('.node[data-id="sw"]').click()
  await expect(panel.locator('.props-name')).toHaveText('输入开关')
  await expect(panel.locator('.props-seg button.on')).toHaveText('1')
  await panel.locator('.props-seg button').first().click()
  await expect(panel.locator('.props-seg button.on')).toHaveText('0')

  await page.locator('.node[data-id="clk"]').click()
  await expect(panel.locator('.props-name')).toHaveText('时钟')
  await expect(panel.locator('.props-select')).toHaveValue('2')
  await panel.locator('.props-select').selectOption('4')
  await expect(page.locator('.node[data-id="clk"] .mini')).toHaveText('4Hz')

  await page.locator('.node[data-id="gate"]').click()
  await expect(panel.locator('.props-empty')).toHaveText('该器件没有可设置的属性')
  await expect(panel.locator('.props-card')).toHaveCount(0)
  const gateBox = await panel.boundingBox()
  expect(gateBox?.height).toBe(fixedBox?.height)

  await page.getByRole('button', { name: '收起属性面板' }).click()
  await expect(panel).toBeHidden()
})

test('the properties panel edits slices and rejects invalid ones', async ({ page }) => {
  await seedCircuit(page, SLICED_BUS)
  await expect(page.locator('.stage .wire')).toHaveCount(2)

  await page.locator('.node[data-id="s"]').dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.props-card-title')).toHaveText(['切片'])

  const rows = panel.locator('.props-slice-input')
  await expect(rows).toHaveCount(4)
  await expect(rows.first()).toHaveValue('3')

  const addPort = panel.getByRole('button', { name: '添加端口' })
  await addPort.click()
  await expect(rows).toHaveCount(5)
  await expect(rows.last()).toHaveValue('0')
  await expect(page.locator('.node[data-id="s"] .bit-label')).toHaveCount(5)
  await expect(page.locator('.node[data-id="s"] .bit-label')).toHaveText([
    '[3]',
    '[2]',
    '[1]',
    '[0]',
    '[0]',
  ])
  await expect(addPort).toBeEnabled()
  await panel.getByRole('button', { name: '删除端口' }).last().click()
  await expect(page.locator('.node[data-id="s"] .bit-label')).toHaveCount(4)

  await rows.first().fill('2:0')
  await rows.first().press('Enter')
  await expect(panel.locator('.props-slice-width').first()).toHaveText('3 位')
  await expect(page.locator('.node[data-id="s"] .bit-label').first()).toHaveText('[2:0]')
  await expect(page.locator('.stage .wire')).toHaveCount(2)

  await rows.first().fill('0:2')
  await rows.first().press('Enter')
  await expect(panel.locator('.props-slice-error')).toHaveText('区间按高:低书写，如 [2:0]')
  await expect(rows.first()).toHaveAttribute('aria-invalid', 'true')
  await expect(rows.first()).toHaveAttribute('aria-describedby', 'props-slice-error')
  await expect(panel.locator('#props-slice-error')).toHaveAttribute('role', 'alert')
  await expect(page.locator('.node[data-id="s"] .bit-label').first()).toHaveText('[2:0]')

  await rows.first().fill('2:0')
  await rows.first().press('Enter')
  await expect(panel.locator('.props-slice-error')).toHaveCount(0)
  await expect(rows.first()).toHaveAttribute('aria-invalid', 'false')
  await expect(rows.first()).not.toHaveAttribute('aria-describedby')

  await addPort.click()
  await expect(rows).toHaveCount(5)
  await expect(page.locator('.node[data-id="s"] .bit-label')).toHaveCount(5)
  await expect(rows.first()).toHaveValue('2:0')
  await expect(rows.last()).toHaveValue('0')
  await expect(page.locator('.node[data-id="s"] .bit-label').first()).toHaveText('[2:0]')
  await expect(page.locator('.node[data-id="s"] .bit-label').last()).toHaveText('[0]')

  await panel.getByRole('button', { name: '删除端口' }).last().click()
  await expect(page.locator('.node[data-id="s"] .bit-label')).toHaveCount(4)

  await page.locator('.node[data-id="m"]').click()
  await expect(panel.locator('.props-name')).toHaveText('合线器')
  await expect(panel.locator('.props-card-title')).toHaveText(['输入'])
  await expect(panel.locator('.props-input-row')).toHaveCount(4)
  await expect(panel.locator('.props-input-name')).toHaveText(['[5:3]', '[2]', '[1]', '[0]'])
  await expect(panel.locator('.props-slice-input')).toHaveCount(0)
  await expect(panel.locator('.props-card-note')).toHaveText(
    '输入按实际占用位从高到低显示；填起始位可固定该路，其余端口自动避让；位宽随连线',
  )

  const starts = panel.locator('.props-input-start')
  await expect(starts).toHaveCount(4)
  await expect(starts.first()).toHaveValue('')
  await starts.first().fill('3')
  await starts.first().press('Enter')
  await expect(page.locator('.node[data-id="m"] .bit-label').first()).toHaveText('[5:3]')

  await starts.first().fill('99')
  await starts.first().press('Enter')
  await expect(panel.locator('.props-slice-error')).toHaveText('起始位无效，或与其它输入重叠')
  await expect(starts.first()).toHaveAttribute('aria-invalid', 'true')
  await expect(starts.first()).toHaveAttribute('aria-describedby', 'props-start-error')
  await expect(panel.locator('#props-start-error')).toHaveAttribute('role', 'alert')
  await expect(starts.first()).toHaveValue('3')

  await starts.first().fill('')
  await starts.first().press('Enter')
  await expect(panel.locator('.props-slice-error')).toHaveCount(0)
  await expect(starts.first()).toHaveAttribute('aria-invalid', 'false')
  await expect(starts.first()).not.toHaveAttribute('aria-describedby')
  await expect(page.locator('.node[data-id="m"] .bit-label').first()).toHaveText('[5:3]')

  await starts.nth(3).fill('6')
  await starts.nth(3).press('Enter')
  await expect(panel.locator('.props-input-name')).toHaveText(['[6]', '[5:3]', '[2]', '[1]'])
  await expect(starts.first()).toHaveValue('6')
  await expect(page.locator('.node[data-id="m"] .bit-label').first()).toHaveText('[6]')
  await starts.first().fill('')
  await starts.first().press('Enter')
  await expect(panel.locator('.props-input-name')).toHaveText(['[5:3]', '[2]', '[1]', '[0]'])

  await panel.getByRole('button', { name: '添加端口' }).click()
  await expect(panel.locator('.props-input-row')).toHaveCount(5)
  await expect(panel.locator('.props-input-name').last()).toHaveText('[0]')

  await panel.getByRole('button', { name: '删除端口' }).last().click()
  await expect(panel.locator('.props-input-row')).toHaveCount(4)
  await expect(page.locator('.stage .wire')).toHaveCount(2)
})

test('a seven-segment display shows MSB-to-LSB bit labels and preserves BCD decoding', async ({ page }) => {
  await seedCircuit(page, BCD_DISPLAY)
  const display = page.locator('.node[data-id="d"]')

  await expect(display.locator('.display-pin')).toHaveText(['[3]', '[2]', '[1]', '[0]'])
  const centers = await display.evaluate(element => {
    const panel = element.querySelector('.display-panel')!.getBoundingClientRect()
    const segments = [...element.querySelectorAll('.seg')].map(segment => segment.getBoundingClientRect())
    const left = Math.min(...segments.map(segment => segment.left))
    const right = Math.max(...segments.map(segment => segment.right))
    const top = Math.min(...segments.map(segment => segment.top))
    const bottom = Math.max(...segments.map(segment => segment.bottom))
    return {
      panelX: panel.left + panel.width / 2,
      panelY: panel.top + panel.height / 2,
      segmentsX: (left + right) / 2,
      segmentsY: (top + bottom) / 2,
    }
  })
  expect(Math.abs(centers.panelX - centers.segmentsX)).toBeLessThanOrEqual(1)
  expect(Math.abs(centers.panelY - centers.segmentsY)).toBeLessThanOrEqual(1)
  await page.getByRole('button', { name: '运行', exact: true }).click()
  await expect(display.locator('.seg.on')).toHaveCount(5)
  await expect(display.locator('.seg-a')).toHaveClass(/on/)
  await expect(display.locator('.seg-c')).toHaveClass(/on/)
  await expect(display.locator('.seg-d')).toHaveClass(/on/)
  await expect(display.locator('.seg-f')).toHaveClass(/on/)
  await expect(display.locator('.seg-g')).toHaveClass(/on/)
  await expect(display.locator('.seg-b')).not.toHaveClass(/on/)
  await expect(display.locator('.seg-e')).not.toHaveClass(/on/)
})

test('display properties switch between four bits and one 4-bit bus with undo and reload', async ({ page }) => {
  await seedCircuit(page, BCD_DISPLAY)
  const display = page.locator('.node[data-id="d"]')
  const wires = page.locator('.stage .wire')
  await expect(wires).toHaveCount(5)

  await display.dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.props-card-title')).toHaveText(['输入'])
  const bitsButton = panel.getByRole('button', { name: '4 个 1 位', exact: true })
  const busButton = panel.getByRole('button', { name: '1 个 4 位', exact: true })
  await expect(bitsButton).toHaveAttribute('aria-pressed', 'true')
  await expect(display.locator('.display-pin')).toHaveText(['[3]', '[2]', '[1]', '[0]'])

  await busButton.click()
  await expect(display.locator('.display-pin')).toHaveText(['[3:0]'])
  await expect(wires).toHaveCount(1)
  await expect(busButton).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('ControlOrMeta+z')
  await expect(display.locator('.display-pin')).toHaveText(['[3]', '[2]', '[1]', '[0]'])
  await expect(wires).toHaveCount(5)
  await display.dblclick()
  await expect(bitsButton).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(display.locator('.display-pin')).toHaveText(['[3:0]'])
  await expect(wires).toHaveCount(1)

  const busOut = await pinCenter(page, '.node[data-id="c"] .pin-hit', 0)
  const displayIn = await pinCenter(page, '.node[data-id="d"] .pin-hit', 0)
  await page.mouse.move(busOut.x, busOut.y)
  await page.mouse.down()
  await page.mouse.move(displayIn.x, displayIn.y, { steps: 8 })
  await page.mouse.up()

  await expect(wires).toHaveCount(2)
  await expect(page.locator('.stage .wire-width')).toHaveText(['4 位', '4 位'])
  await page.getByRole('button', { name: '运行', exact: true }).click()
  await expect(display.locator('.seg.on')).toHaveCount(5)
  await expect(display.locator('.seg-b')).not.toHaveClass(/on/)
  await expect(display.locator('.seg-e')).not.toHaveClass(/on/)

  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('linea.circuit.v1') ?? '{}')
        return saved.nodes?.find((node: { id: string }) => node.id === 'd')?.params?.inputMode
      }),
    )
    .toBe('bus')
  await page.reload()
  await expect(display.locator('.display-pin')).toHaveText(['[3:0]'])
  await expect(wires).toHaveCount(2)
  await expect(page.locator('.stage .wire-width')).toHaveText(['4 位', '4 位'])
  await page.getByRole('button', { name: '运行', exact: true }).click()
  await expect(display.locator('.seg.on')).toHaveCount(5)
})

test('an 8-bit adder survives simulation, reload, wire deletion, and undo', async ({ page }) => {
  await seedCircuit(page, EIGHT_BIT_ADDER)
  const wires = page.locator('.stage .wire')
  await expect(wires).toHaveCount(3)
  await expect(page.locator('.stage .wire-width')).toHaveText(['8 位', '8 位', '8 位'])

  await page.getByRole('button', { name: '运行', exact: true }).click()
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '停止', exact: true }).click()

  await page.reload()
  await expect(wires).toHaveCount(3)
  await expect(page.locator('.stage .wire-width')).toHaveText(['8 位', '8 位', '8 位'])

  const point = await page.locator('.stage .wire-hit').first().evaluate(element => {
    const path = element as SVGPathElement
    const local = path.getPointAtLength(path.getTotalLength() / 2)
    const matrix = path.getScreenCTM()
    if (!matrix) return { x: 0, y: 0 }
    const screen = new DOMPoint(local.x, local.y).matrixTransform(matrix)
    return { x: screen.x, y: screen.y }
  })
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.keyboard.press('Enter')
  await expect(wires).toHaveCount(2)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(wires).toHaveCount(3)
  await page.reload()
  await expect(wires).toHaveCount(3)
  await expect(page.locator('.stage .wire-width')).toHaveText(['8 位', '8 位', '8 位'])
})

test('adds a constant from the bus flyout and edits its value', async ({ page }) => {
  const trigger = page.getByRole('button', { name: '总线器件', exact: true })
  const nodeCount = await page.locator('.stage .node').count()

  await trigger.click()
  await page.getByRole('button', { name: '常量', exact: true }).click()
  await expect(page.locator('.stage .node')).toHaveCount(nodeCount + 1)

  const constNode = page.locator('.stage .node').last()
  await constNode.dblclick()
  const panel = page.locator('.props-panel')
  await expect(panel).toBeVisible()

  const value = panel.getByRole('textbox', { name: '数值' })
  await value.fill('9')
  await value.press('Enter')
  await expect(constNode.locator('.const-value')).toHaveText('9')

  await value.fill('0b1111')
  await value.press('Enter')
  await expect(constNode.locator('.const-value')).toHaveText('15')

  await panel.getByRole('button', { name: '十六进制' }).click()
  await expect(value).toHaveValue('0xF')
  await expect(constNode.locator('.const-value')).toHaveText('0xF')

  await panel.getByRole('button', { name: '二进制' }).click()
  await expect(value).toHaveValue('0b1111')
  await expect(constNode.locator('.const-value')).toHaveText('0b1111')

  await value.fill('0xG')
  await value.press('Enter')
  await expect(value).toHaveValue('0b1111')
  await expect(constNode.locator('.const-value')).toHaveText('0b1111')
})

test('property inputs keep editor shortcuts local and ignore IME Enter', async ({ page }) => {
  await seedCircuit(page, BUS_CIRCUIT)
  const switchControl = page.locator('.node[data-id="sw"]')
  await switchControl.click()
  await expect(switchControl.locator('.knob')).toHaveAttribute('cx', '30.5')
  const node = page.locator('.node[data-id="c"]')
  const nodeCount = await page.locator('.stage .node').count()
  await node.dblclick()

  const panel = page.locator('.props-panel')
  const value = panel.getByRole('textbox', { name: '数值' })
  await value.fill('5')
  await value.press('ControlOrMeta+z')
  await expect(switchControl.locator('.knob')).toHaveAttribute('cx', '30.5')
  await value.press('ControlOrMeta+a')
  await value.press('ControlOrMeta+x')
  await expect(page.locator('.stage .node')).toHaveCount(nodeCount)
  await expect(page.locator('.stage .node .selected-outline')).toHaveCount(1)

  await value.fill('7')
  await value.dispatchEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 229,
    isComposing: true,
  })
  await expect(node.locator('.const-value')).toHaveText('10')

  await value.press('Enter')
  await expect(node.locator('.const-value')).toHaveText('7')

  await value.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page.getByRole('button', { name: '展开属性面板' })).toBeFocused()
})
