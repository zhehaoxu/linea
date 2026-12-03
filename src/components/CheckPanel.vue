<script setup lang="ts">
import { computed, ref } from 'vue'
import { checks, circuit, panelState } from '../circuit/store'
import { CHECK_META, countIssues, type CheckIssue } from '../circuit/checks'
import { nodeLabel, t } from '../i18n'
import { nodeSpec } from '../circuit/specs'
import type { CircuitNode } from '../types'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'focus', issue: CheckIssue): void
  (e: 'hover', issue: CheckIssue | null): void
}>()

const counts = computed(() => countIssues(checks.value))

interface ScopeGroup {
  key: string
  label: string
  items: CheckIssue[]
}

function scopeLabel(issue: CheckIssue): string {
  return issue.scope.length
    ? t('check.moduleScope', { name: issue.scopeName ?? issue.scope[0] })
    : t('check.scopeRoot')
}

const groups = computed(() =>
  ([
    { severity: 'error' as const, title: t('check.groupErrors') },
    { severity: 'warning' as const, title: t('check.groupWarnings') },
  ])
    .map(group => {
      const items = checks.value.filter(issue => issue.severity === group.severity)
      const byScope = new Map<string, ScopeGroup>()
      for (const issue of items) {
        const key = issue.scope.join('/') || '__root__'
        const scope = byScope.get(key)
        if (scope) scope.items.push(issue)
        else byScope.set(key, { key, label: scopeLabel(issue), items: [issue] })
      }
      return { ...group, items, scopes: [...byScope.values()] }
    })
    .filter(group => group.items.length > 0),
)

function resolvedNode(issue: CheckIssue, id: string | undefined): CircuitNode | undefined {
  if (!id) return undefined
  const nodes = issue.scope.length
    ? (circuit.modules.find(item => item.id === issue.scope[0])?.body.nodes ?? [])
    : circuit.root.nodes
  return nodes.find(node => node.id === id)
}

/** 模块实例显示模块名，其余显示器件名称 */
function displayNameOf(node: CircuitNode): string {
  return node.type === 'module'
    ? (nodeSpec(node, circuit.modules).name ?? nodeLabel(node.type))
    : nodeLabel(node.type)
}

function deviceName(issue: CheckIssue): string {
  if (issue.code === 'combinational-loop') {
    const names = issue.nodeIds.map(id => {
      const node = resolvedNode(issue, id)
      return node ? displayNameOf(node) : null
    })
    return names.filter((name): name is string => Boolean(name)).join('、')
  }
  const node = resolvedNode(issue, issue.nodeIds[0])
  if (!node) return t('check.unknown')
  const base = displayNameOf(node)
  if (!issue.port) return base
  const spec = nodeSpec(node, circuit.modules)
  const port = [...spec.ins, ...spec.outs].find(item => item.id === issue.port)
  return `${base} · ${port?.label ?? issue.port.toUpperCase()}`
}

function detailText(issue: CheckIssue): string {
  const details = issue.details ?? {}
  return t(CHECK_META[issue.code].detail, {
    count: details.count ?? issue.nodeIds.length,
    from: details.from ?? 1,
    to: details.to ?? 1,
  })
}

const summary = computed(() => {
  if (!checks.value.length) return t('check.empty')
  return t('check.summary', { errors: counts.value.errors, warnings: counts.value.warnings })
})

const offsetStyle = computed(() => ({
  right: panelState.props ? 'calc(var(--props-panel-width) + 26px)' : 'var(--panel-gutter)',
}))

const groupsRef = ref<HTMLElement | null>(null)
const hoveredIssue = ref<CheckIssue | null>(null)
const focusedIssue = ref<CheckIssue | null>(null)

function syncPreview() {
  emit('hover', hoveredIssue.value ?? focusedIssue.value)
}

function onRowEnter(issue: CheckIssue) {
  hoveredIssue.value = issue
  syncPreview()
}

function onRowLeave() {
  hoveredIssue.value = null
  syncPreview()
}

function onRowFocus(issue: CheckIssue) {
  focusedIssue.value = issue
  syncPreview()
}

function onRowBlur() {
  focusedIssue.value = null
  syncPreview()
}

function onListKeyDown(event: KeyboardEvent) {
  if (!groupsRef.value) return
  const rows = [...groupsRef.value.querySelectorAll<HTMLButtonElement>('.check-row')]
  const current = rows.indexOf(document.activeElement as HTMLButtonElement)
  if (current < 0) return
  let next = current
  if (event.key === 'ArrowDown') next = Math.min(current + 1, rows.length - 1)
  else if (event.key === 'ArrowUp') next = Math.max(current - 1, 0)
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = rows.length - 1
  else return
  event.preventDefault()
  rows[next]?.focus()
}
</script>

<template>
  <Transition name="check">
    <aside
      v-if="props.open"
      class="check-panel"
      role="region"
      :aria-label="t('check.title')"
      :style="offsetStyle"
    >
      <header class="check-head">
        <div>
          <h2>{{ t('check.title') }}</h2>
          <p class="check-summary" aria-live="polite">{{ summary }}</p>
        </div>
        <button
          type="button"
          class="check-close"
          :aria-label="t('check.close')"
          :title="t('check.close')"
          @click="emit('close')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m7 7 10 10M17 7 7 17" />
          </svg>
        </button>
      </header>

      <p v-if="!checks.length" class="check-empty">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
        <span>{{ t('check.emptyNote') }}</span>
      </p>

      <div v-else ref="groupsRef" class="check-groups" @keydown="onListKeyDown">
        <section v-for="group in groups" :key="group.severity" class="check-group">
          <h3>{{ group.title }} · {{ group.items.length }}</h3>
          <details
            v-for="scope in group.scopes"
            :key="scope.key"
            class="check-scope"
            open
          >
            <summary>
              <span class="check-scope-name">{{ scope.label }}</span>
              <span class="check-scope-count">{{ scope.items.length }}</span>
            </summary>
            <ul>
              <li v-for="issue in scope.items" :key="issue.id">
                <button
                  type="button"
                  class="check-row"
                  :class="issue.severity"
                  :data-check-code="issue.code"
                  :data-node-id="issue.nodeIds[0]"
                  :aria-label="`${t(CHECK_META[issue.code].title)}: ${deviceName(issue)}`"
                  @click="emit('focus', issue)"
                  @mouseenter="onRowEnter(issue)"
                  @mouseleave="onRowLeave"
                  @focus="onRowFocus(issue)"
                  @blur="onRowBlur"
                >
                  <span class="check-dot" aria-hidden="true" />
                  <span class="check-text">
                    <span class="check-title">{{ t(CHECK_META[issue.code].title) }}</span>
                    <span class="check-where">{{ deviceName(issue) }}</span>
                    <span class="check-detail">{{ detailText(issue) }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </details>
        </section>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.check-panel {
  position: absolute;
  z-index: 7;
  left: var(--panel-gutter);
  bottom: var(--panel-gutter);
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(420px, calc(100vw - 120px));
  max-height: min(320px, 46vh);
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--panel);
  box-shadow: var(--shadow-soft);
  backdrop-filter: blur(14px);
  user-select: none;
}

.check-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.check-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.check-summary {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--ink-faint);
}

.check-close {
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  color: var(--ink-soft);
  transition:
    background 0.15s,
    color 0.15s;
}

.check-close:hover {
  background: var(--bg);
  color: var(--ink);
}

.check-close svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}

.check-empty {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  border-radius: 12px;
  background: #f3f8f0;
  border: 1px solid #e2eddb;
  color: #5d7052;
  font-size: 12px;
  line-height: 1.6;
}

.check-empty svg {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  fill: none;
  stroke: #7ca46a;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.check-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  margin: 0 -4px;
  padding: 0 4px;
}

.check-group h3 {
  margin: 0 0 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.check-scope + .check-scope {
  margin-top: 4px;
}

.check-scope summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  color: var(--ink-soft);
  font-size: 11px;
  line-height: 1.4;
  list-style: none;
  cursor: pointer;
  user-select: none;
}

.check-scope summary::-webkit-details-marker {
  display: none;
}

.check-scope summary::before {
  content: '›';
  flex: none;
  width: 8px;
  color: var(--ink-faint);
  font-size: 14px;
  transform: rotate(0);
  transition: transform 0.15s;
}

.check-scope[open] summary::before {
  transform: rotate(90deg);
}

.check-scope summary:hover {
  background: var(--bg);
}

.check-scope-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check-scope-count {
  flex: none;
  color: var(--ink-faint);
  font-variant-numeric: tabular-nums;
}

.check-group ul {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 2px 0 0;
  list-style: none;
}

.check-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  width: 100%;
  padding: 7px 9px;
  border-radius: 10px;
  text-align: left;
  transition: background 0.15s;
}

.check-row:hover {
  background: var(--bg);
}

.check-dot {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 5px;
  border-radius: 50%;
}

.check-row.error .check-dot {
  background: #c0756e;
}

.check-row.warning .check-dot {
  background: #c9a15f;
}

.check-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.check-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.check-where {
  font-size: 11.5px;
  color: var(--ink-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check-detail {
  font-size: 11px;
  color: var(--ink-faint);
}

.check-enter-active,
.check-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}

.check-enter-from,
.check-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@media (max-width: 720px) {
  .check-panel {
    left: 10px;
    right: 10px !important;
    bottom: 10px;
    width: auto;
    max-height: 40vh;
  }
}
</style>
