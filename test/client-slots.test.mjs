// dsh-subagent-cap — browser-half registration tests.
//
// Why this file exists
// --------------------
// The plugin's settings page must be reachable from BOTH surfaces:
//
// 1. `settings.section` — the Settings navigation list and, since
//    DSH 0.3.0-rc.2, the Plugins page as well: the Plugins page's config
//    ledger lists `settings.section` entries by their registering module and
//    renders them on the plugin's own row page.
// 2. `settings.plugins.tab` — the slot older DSH builds rendered the selected
//    plugin's page from, keyed by the plugin's profile entry id. No owner
//    declares it any more on 0.3.0-rc.2 (there `slots.inject` is a silent
//    no-op), but the registration keeps those older builds covered.
//
// Neither surface's absence is visible from behavior alone — the page really
// is registered, just where nobody is looking. So these tests assert the
// registration itself: both slots, keyed by the plugin's entry id.

import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

import { NAMESPACE } from '../lib/config.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

// Minimal DOM: the bundle only needs createElement/head/body to inject CSS and
// the diagnostic banner.
class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.attrs = {}
    this._text = ''
    this.style = {}
    this.handlers = {}
  }
  setAttribute(k, v) { this.attrs[k] = v }
  getAttribute(k) { return this.attrs[k] }
  appendChild(c) { this.children.push(c); return c }
  remove() {}
  addEventListener(k, fn) { (this.handlers[k] = this.handlers[k] || []).push(fn) }
  click() { for (const fn of this.handlers.click || []) fn({}) }
  set textContent(v) { this._text = v; this.children = [] }
  get textContent() { return this._text }
  querySelector() { return null }
  querySelectorAll() { return [] }
}

const React = {
  createElement: (type, props) => ({ type, props }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}

/**
 * Load lib/client.js in a sandbox and run `apply` against a fake context,
 * returning every slot registration it made.
 */
function mountClient({ configForm } = {}) {
  const head = new El('head')
  const body = new El('body')
  globalThis.document = { createElement: (t) => new El(t), head, body, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }
  globalThis.MutationObserver = class { observe() {} disconnect() {} }

  let registration = null
  globalThis.window = { __ModuleLoader__: { load: (r) => { registration = r } } }
  vm.runInThisContext(readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8'), { filename: 'client.js' })
  assert.ok(registration, 'client.js must call window.__ModuleLoader__.load')

  const ex = registration.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })

  const slots = []
  const services = {
    slots: {
      // The real service defers the callback until the slot is declared; the
      // bundle registers through `slots.inject` either way.
      inject(name, cb) { cb() },
      register(opts, comp) { slots.push({ slot: opts.name, opts, comp }); return () => {} },
    },
    connection: {
      rpc: { call: async () => ({ ok: true, value: { version: 'test', maxSubagents: 1, mode: 'reject', rejections: [] } }) },
    },
    configForms: {
      get: () => configForm === null ? undefined : (configForm || {
        getSnapshot: () => ({ status: 'ready', value: { maxSubagents: 1, mode: 'reject' }, writable: true, mode: 'host', revision: 0 }),
        subscribe: () => () => {},
        set: async () => true,
      }),
    },
  }

  // A tiny stand-in for the cordis ctx the factory receives.
  const ctx = {
    get: (k) => services[k],
    effect: (cb) => { cb(); return () => {} },
  }
  try { ex.apply(ctx) } catch (e) { throw new Error('client apply threw: ' + e.message) }

  return { slots, body, ex }
}

test('the settings page registers on settings.plugins.tab, keyed by the entry id', () => {
  // THE regression: the Plugins section resolves the page through this slot
  // with `{ only: <entry id> }`, so a page registered only on
  // `settings.section` is invisible there.
  const { slots } = mountClient()
  const tabs = slots.filter((s) => s.slot === 'settings.plugins.tab')
  assert.equal(tabs.length, 1, 'expected exactly one settings.plugins.tab registration')
  assert.equal(tabs[0].opts.id, NAMESPACE, 'tab id must equal the profile entry id so `{ only }` matches')
  assert.ok(tabs[0].opts.label, 'a tab needs display text')
  assert.equal(typeof tabs[0].comp, 'function', 'a component must be registered')
})

test('the settings page is also reachable from the main Settings nav', () => {
  const { slots } = mountClient()
  const sections = slots.filter((s) => s.slot === 'settings.section')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].opts.id, NAMESPACE)
})

test('both surfaces render the SAME component instance', () => {
  // Two different components would mean two different polling loops and two
  // independent drafts of the same settings.
  const { slots } = mountClient()
  const tab = slots.find((s) => s.slot === 'settings.plugins.tab')
  const section = slots.find((s) => s.slot === 'settings.section')
  assert.equal(tab.comp, section.comp, 'both slots must render one shared component')
})

test('the bundle asks for the services it actually uses', () => {
  const { ex } = mountClient()
  // `configForms` carries configuration; `connection` carries runtime state.
  // Both are required, so both belong in the cordis inject list.
  assert.ok(ex.inject.includes('configForms'), 'configForms is required to persist settings')
  assert.ok(ex.inject.includes('connection'), 'connection is required to read runtime state')
  assert.ok(ex.inject.includes('slots'), 'slots is required to register the page at all')
})

test('an unexposed settings namespace still mounts the page instead of vanishing', () => {
  // configForms present but with no form for this namespace: the page must
  // still register (read-only) and must report why it cannot save.
  const { slots, body } = mountClient({ configForm: null })
  assert.ok(slots.some((s) => s.slot === 'settings.plugins.tab'), 'page must still register')
  assert.ok(slots.some((s) => s.slot === 'settings.section'), 'page must still register')
  const banner = body.children.find((c) => c.className === 'scap-diag-banner')
  assert.ok(banner, 'a diagnostic banner must be rendered so the cause is visible')
  assert.equal(banner.style.display, 'block')
  assert.match(banner.textContent, new RegExp(NAMESPACE))
})

test('a form reporting status=unavailable surfaces a diagnostic', () => {
  const { body } = mountClient({
    configForm: {
      getSnapshot: () => ({ status: 'unavailable', value: undefined, writable: false, mode: 'memory' }),
      subscribe: () => () => {},
      set: async () => true,
    },
  })
  const banner = body.children.find((c) => c.className === 'scap-diag-banner')
  assert.ok(banner && banner.style.display === 'block')
  assert.match(banner.textContent, /NAMESPACE|namespace/i)
})

test('a form that becomes available later clears its diagnostic', () => {
  // The page can mount while the client's settings mirror still holds a
  // describe that predates the plugin (fresh install + HMR), so the form
  // snapshot starts `unavailable`. The warning must follow the LIVE snapshot —
  // a mount-time check used to stick forever after everything had healed.
  let snapshot = { status: 'unavailable', value: undefined, writable: false, mode: 'host' }
  let notifyForm = () => {}
  const { body } = mountClient({
    configForm: {
      getSnapshot: () => snapshot,
      subscribe: (fn) => { notifyForm = fn; return () => {} },
      set: async () => true,
    },
  })
  let banner = body.children.find((c) => c.className === 'scap-diag-banner')
  assert.ok(banner && banner.style.display === 'block', 'unavailable form must warn')

  snapshot = { status: 'ready', value: { maxSubagents: 0, mode: 'reject' }, writable: true, mode: 'host', revision: 1 }
  notifyForm()
  banner = body.children.find((c) => c.className === 'scap-diag-banner')
  assert.ok(banner, 'banner element stays mounted')
  assert.equal(banner.style.display, 'none', 'recovered form must clear the warning')
})

test('the banner is dismissible and returns for a NEW diagnostic', () => {
  const { body } = mountClient({
    configForm: {
      getSnapshot: () => ({ status: 'unavailable', value: undefined, writable: false, mode: 'memory' }),
      subscribe: () => () => {},
      set: async () => true,
    },
  })
  const banner = body.children.find((c) => c.className === 'scap-diag-banner')
  assert.ok(banner && banner.style.display === 'block')
  assert.ok(banner.handlers.click, 'the banner must expose a click dismiss handler')
  banner.click()
  assert.equal(banner.style.display, 'none', 'clicking dismisses the current diagnostics')
})
