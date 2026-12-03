import { expect, test, type Page } from '@playwright/test'

const UNDRIVEN_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 2,
  nodes: [
    { id: 'sw', type: 'switch', x: 60, y: 160, value: 1 },
    { id: 'g', type: 'and', x: 280, y: 140, value: 0 },
    { id: 'lamp', type: 'lamp', x: 480, y: 150, value: 0 },
  ],
  wires: [
    { id: 'w1', from: { nodeId: 'sw', port: 'out' }, to: { nodeId: 'g', port: 'a' } },
    { id: 'w2', from: { nodeId: 'g', port: 'out' }, to: { nodeId: 'lamp', port: 'a' } },
  ],
  groups: [],
  folds: [],
})

const MODULE_CIRCUIT = JSON.stringify({
  type: 'linea-circuit',
  version: 2,
  nodes: [
    { id: 'sw', type: 'switch', x: 60, y: 160, value: 1 },
    { id: 'inst', type: 'module', moduleId: 'broken-and', x: 280, y: 140, value: 0 },
  ],
  wires: [{ id: 'w1', from: { nodeId: 'sw', port: 'out' }, to: { nodeId: 'inst', port: 'in0' } }],
  groups: [],
  folds: [],
  modules: [
    {
      id: 'broken-and',
      name: 'BrokenAnd',
      ports: [
        { id: 'in0', name: 'A', dir: 'in', width: 1, targets: [{ nodeId: 'g', port: 'a' }] },
        { id: 'out0', name: 'Y', dir: 'out', width: 1, source: { nodeId: 'g', port: 'out' } },
      ],
      body: {
        nodes: [{ id: 'g', type: 'and', x: 0, y: 0, value: 0 }],
        wires: [],
        groups: [],
        folds: [],
      },
    },
  ],
})

async function seedCircuit(page: Page, seed: string) {
  await page.addInitScript(value => {
    localStorage.setItem('linea.circuit.v1', value)
  }, seed)
  await page.goto('/')
  await expect(page.locator('.stage .node').first()).toBeVisible()
}

test('the check panel lists an undriven input and locates it on the canvas', async ({ page }) => {
  await seedCircuit(page, UNDRIVEN_CIRCUIT)

  const trigger = page.getByRole('button', { name: /电路检查/ })
  await expect(trigger).toContainText('1')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  // 面板关闭时不标注，避免搭电路途中被警告持续打扰
  await expect(page.locator('.issue-port')).toHaveCount(0)
  await expect(page.locator('.issue-ring')).toHaveCount(0)

  await trigger.click()
  const panel = page.getByRole('region', { name: '电路检查' })
  await expect(panel).toBeVisible()

  const row = panel.locator('[data-check-code="undriven-input"]')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('与门 · B')

  // 未驱动输入标记在端口上，不额外画器件外框
  await expect(page.locator('.issue-port')).toHaveCount(1)
  await expect(page.locator('.issue-ring')).toHaveCount(0)

  await row.click()
  await expect(page.locator('.node[data-id="g"] .selected-outline')).toBeVisible()

  // 关闭面板后画布恢复干净
  await panel.getByRole('button', { name: '关闭检查面板' }).click()
  await expect(panel).toBeHidden()
  await expect(page.locator('.issue-port')).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
})

test('a fixed circuit clears its issues and the badge disappears', async ({ page }) => {
  await seedCircuit(page, UNDRIVEN_CIRCUIT)
  const trigger = page.getByRole('button', { name: /电路检查/ })
  await trigger.click()
  const panel = page.getByRole('region', { name: '电路检查' })
  await expect(panel.locator('.check-row')).toHaveCount(1)

  await page.getByRole('button', { name: '输入器件', exact: true }).click()
  await page.getByRole('group', { name: '输入器件' }).getByRole('button', { name: '输入开关', exact: true }).click()

  const added = page.locator('.stage .node').last()
  await expect(panel.locator('.check-row')).toHaveCount(2)

  await added.locator('.pin-hit[data-port="out"]').focus()
  await page.keyboard.press('Space')
  await page.locator('.pin-hit[data-node-id="g"][data-port="b"]').focus()
  await page.keyboard.press('Enter')

  await expect(panel.locator('.check-row')).toHaveCount(0)
  await expect(panel.locator('.check-summary')).toHaveText('未发现问题')
  await expect(panel.locator('.check-empty')).toContainText('输入、输出、位宽与组合逻辑都已连通。')
  await expect(trigger).not.toContainText('1')
  await expect(page.locator('.issue-port')).toHaveCount(0)
})

test('module-level issues jump into the module scope', async ({ page }) => {
  await seedCircuit(page, MODULE_CIRCUIT)
  await page.getByRole('button', { name: /电路检查/ }).click()
  const panel = page.getByRole('region', { name: '电路检查' })

  const row = panel.locator('[data-check-code="undriven-input"]')
  await expect(row).toHaveCount(1)
  await expect(panel.locator('.check-scope summary').filter({ hasText: '模块 BrokenAnd' })).toBeVisible()

  await row.click()

  const scopeBack = page.locator('.scope-back')
  await expect(scopeBack).toBeVisible()
  await expect(scopeBack).toContainText('BrokenAnd')
  await expect(page.locator('.node[data-id="g"] .selected-outline')).toBeVisible()
  await expect(page.locator('.issue-port')).toHaveCount(1)
})

test('groups issues by scope and collapses a scope', async ({ page }) => {
  await seedCircuit(page, MODULE_CIRCUIT)
  await page.getByRole('button', { name: /电路检查/ }).click()
  const panel = page.getByRole('region', { name: '电路检查' })
  const scopes = panel.locator('.check-scope')

  await expect(scopes).toHaveCount(2)
  await expect(scopes.filter({ hasText: '顶层画布' })).toBeVisible()
  const moduleScope = scopes.filter({ hasText: '模块 BrokenAnd' })
  await expect(moduleScope).toBeVisible()

  await moduleScope.locator('summary').click()
  await expect(moduleScope.locator('.check-row')).toBeHidden()
  await moduleScope.locator('summary').click()
  await expect(moduleScope.locator('.check-row')).toBeVisible()
})

test('previews the target on hover and clears it on leave', async ({ page }) => {
  await seedCircuit(page, UNDRIVEN_CIRCUIT)
  await page.getByRole('button', { name: /电路检查/ }).click()
  const panel = page.getByRole('region', { name: '电路检查' })
  const row = panel.locator('.check-row')

  await row.hover()
  await expect(page.locator('.issue-preview-ring')).toHaveCount(1)
  await expect(page.locator('.issue-preview-port')).toHaveCount(1)

  await panel.locator('.check-head').hover()
  await expect(page.locator('.issue-preview-ring')).toHaveCount(0)
  await expect(page.locator('.issue-preview-port')).toHaveCount(0)
})

test('supports arrow-key navigation between issue rows', async ({ page }) => {
  const seed = JSON.stringify({
    type: 'linea-circuit',
    version: 2,
    nodes: [
      { id: 's', type: 'switch', x: 60, y: 120, value: 1 },
      { id: 'g1', type: 'and', x: 280, y: 100, value: 0 },
      { id: 'g2', type: 'or', x: 280, y: 260, value: 0 },
      { id: 'l1', type: 'lamp', x: 500, y: 110, value: 0 },
      { id: 'l2', type: 'lamp', x: 500, y: 270, value: 0 },
    ],
    wires: [
      { id: 'w1', from: { nodeId: 's', port: 'out' }, to: { nodeId: 'g1', port: 'a' } },
      { id: 'w2', from: { nodeId: 'g1', port: 'out' }, to: { nodeId: 'l1', port: 'a' } },
      { id: 'w3', from: { nodeId: 's', port: 'out' }, to: { nodeId: 'g2', port: 'a' } },
      { id: 'w4', from: { nodeId: 'g2', port: 'out' }, to: { nodeId: 'l2', port: 'a' } },
    ],
    groups: [],
    folds: [],
  })
  await seedCircuit(page, seed)
  await page.getByRole('button', { name: /电路检查/ }).click()
  const rows = page.locator('.check-row')
  await expect(rows).toHaveCount(2)

  await rows.first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press('Home')
  await expect(rows.first()).toBeFocused()
})

test('closes with Escape and toggles with Ctrl/Cmd+Shift+K', async ({ page }) => {
  await seedCircuit(page, UNDRIVEN_CIRCUIT)
  const trigger = page.getByRole('button', { name: /电路检查/ })
  const panel = page.getByRole('region', { name: '电路检查' })

  await expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+K Meta+Shift+K')
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await page.keyboard.press('Control+Shift+K')
  await expect(panel).toBeVisible()
  await page.keyboard.press('Control+Shift+K')
  await expect(panel).toBeHidden()
})
