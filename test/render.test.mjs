// dsh-subagent-cap — real-React render regression test.
//
// Why this file exists
// --------------------
// Every other test mounts the bundle with a STUBBED React and asserts only
// registrations, so a crash inside the settings page component stayed
// invisible: useRuntimeState() returned the snapshot VALUE while the component
// destructured it as a [state, setState] pair. The first real render threw, the
// slot system's error boundary abdicated the entry, and the settings page
// rendered blank — with all tests green.
//
// This file mounts the registered component with REAL React 19 + jsdom and
// asserts the page actually renders. It deliberately avoids React's act():
// the 1-second getState poll keeps scheduling updates, which act would chase
// forever; plain real timers let the poll answer and settle on its own.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

test('the settings page renders with real React instead of crashing', async () => {
  const { JSDOM } = await import('jsdom')
  const React = (await import('react')).default
  const ReactDOMClient = await import('react-dom/client')

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: false })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  let registration = null
  globalThis.window.__ModuleLoader__ = { load: (r) => { registration = r } }
  vm.runInThisContext(readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8'), { filename: 'client.js' })
  assert.ok(registration, 'client.js must call window.__ModuleLoader__.load')

  const rpcCalls = []
  const ex = registration.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })

  const services = {
    slots: {
      inject: (name, cb) => { cb(); return () => {} },
      register: () => () => {},
    },
    connection: {
      rpc: {
        call: async (channel, endpoint, payload) => {
          rpcCalls.push({ channel, endpoint, payload })
          assert.deepEqual(payload, { args: {} }, 'the getState payload must carry exactly one plain args field')
          if (rpcCalls.length > 1) return new Promise(() => {})
          return { ok: true, value: { version: '1.5.0', maxSubagents: 0, mode: 'reject', disableReadImages: false, queue: [], waiters: [], rejections: [] } }
        },
      },
    },
    configForms: {
      get: () => ({
        getSnapshot: () => ({ status: 'ready', value: { maxSubagents: 0, mode: 'reject' }, writable: true, mode: 'host', revision: 0 }),
        subscribe: () => () => {},
        set: async () => true,
      }),
    },
  }
  // The bundle reaches services BOTH through ctx.get(...) and through the
  // cordis proxy's direct properties (ctx.connection.rpc.call), so the fake
  // context must expose them as direct properties too.
  const ctx = {
    ...services,
    get: (k) => services[k],
    effect: (cb) => { const d = cb(); return typeof d === 'function' ? d : () => {} },
  }

  const captured = []
  class Boundary extends React.Component {
    static getDerivedStateFromError(error) { return { error } }
    constructor(props) { super(props); this.state = { error: null } }
    render() { return this.state.error ? null : this.props.children }
  }
  Boundary.prototype.componentDidCatch = function (error) { captured.push(error) }

  ex.apply(ctx)

  const container = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(container)
  // Grab the section component exactly as the shell would receive it.
  let section = null
  services.slots.register = (opts, comp) => { if (opts.name === 'settings.section') section = comp; return () => {} }
  ex.apply(ctx)
  assert.equal(typeof section, 'function', 'settings.section must register a component')

  const root = ReactDOMClient.createRoot(container)
  root.render(React.createElement(Boundary, null, React.createElement(section)))
  // Initial commit + the first poll answer and its re-render.
  await new Promise((r) => setTimeout(r, 1300))

  const html = container.innerHTML
  // Unmounting stops the poll (subscribe cleanup clears the interval).
  root.unmount()
  dom.window.close()

  assert.deepEqual(captured, [], 'the settings page must not throw while rendering')
  assert.ok(rpcCalls.length > 0, 'the page must poll subagentCap/getState')
  assert.match(html, /scap-settings/, 'the page container must render')
  assert.match(html, /Subagent 上限/, 'the page heading must render')
  assert.match(html, /目前上限：0/, 'the live cap value must render')
  assert.match(html, /拒絕/, 'the mode controls must render')
  assert.match(html, /Read Images/, 'the Read Images switch must render')

  // Deliberately keep the window/document globals: a straggler poll microtask
  // may run after the test, and node:test runs this file in its own process.
})
