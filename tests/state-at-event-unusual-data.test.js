/**
 * State at the event (1.13.0) with data layer contents the Fraport sites never have, but other sites may (1.13.1).
 *
 * 1.13.0 folded the data layer array with a merge that recursed into every object: a circular value anywhere in
 * the data layer overflowed the stack and the replayed event was LOST (before 1.13.0 it was sent with the current
 * state); a `Date` or class instance became a plain object. ACDL itself merges with lodash: plain objects deeply,
 * anything else as a value, circular values allowed.
 *
 * 1.13.1: only plain objects (of any realm) are merged, anything else is kept as a value; the cursor fails safe —
 * on data it cannot fold it logs one warning and returns nothing from then on, so replayed events use the current
 * state, exactly as before 1.13.0. Nothing is lost.
 *
 * The fake data layer here keeps its own state with a shallow per-node merge (it must survive circular values),
 * calls the listeners with a copy, then appends the item (ACDL 2.0.2 order).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import xdmtracker from "../src/plugins/xdmtracker/index.js"
import event_catcher from "../src/core/lib/event_catcher.js"
import { create_history_cursor, merge } from "../src/core/lib/history.js"
import { make_logger } from "./helpers.js"

const flush = () => new Promise((r) => setTimeout(r, 0))

function setup() {
  const sent = []
  const listeners = []
  const logger = make_logger()
  let state = { component: {} }
  const dl = []
  dl.getState = (path) => (path ? path.split(".").reduce((o, k) => o?.[k], state) : state)
  dl.push = (item) => {
    const { event, eventInfo, ...data } = item
    for (const [id, node] of Object.entries(data.component || {})) {
      state.component[id] = { ...state.component[id], ...node }
    }
    if (event) listeners.forEach((l) => l.handler({ event, eventInfo }))
    Array.prototype.push.call(dl, item)
  }
  global.window = { adobeDataLayer: dl, alloy: (cmd, payload) => (sent.push(payload), Promise.resolve({})) }
  const acdl = {
    add_event_listener: (evt, handler, opts) => {
      listeners.push({ evt, handler, opts })
      if (opts && opts.scope === "all")
        Array.from(dl)
          .filter((i) => i.event)
          .forEach((i) => handler({ ...i }))
    },
    push: () => {},
    remove_event_listener: () => {},
  }
  const plugin = xdmtracker().impl({ logger, config: { autoTrack: true }, acdl, catch: event_catcher({ logger }) })
  return { api: plugin.provider, sent, dl, logger }
}

const DEFINITION = {
  events: {
    "cmp:click": {
      webInteractionName: (cmp) => {
        const when = cmp.when instanceof Date ? `Date ${cmp.when.getTime()}` : typeof cmp.when
        return [cmp.label, cmp.v, when].filter((part) => part !== undefined && part !== "undefined").join(" ")
      },
    },
  },
}
const names = (sent) => sent.map((p) => p.xdm.web.webInteraction.name)
const click = (dl, id = "a", eventInfo = {}) =>
  dl.push({ event: "cmp:click", eventInfo: { path: `component.${id}`, ...eventInfo } })
const state_warnings = (logger) => logger.calls.warning.filter((a) => /state at the event/i.test(a[0]))

// ── xdmtracker autoTrack, events replayed at define() ────────────────────────────────────────────────────────

test("a circular value in a node: the replayed event is still sent, with the current state (as before 1.13.0)", async () => {
  const { api, sent, dl, logger } = setup()
  await flush()
  const node = { label: "A" }
  node.self = node
  dl.push({ component: { a: node } })
  click(dl)
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["A"])
  assert.equal(state_warnings(logger).length, 1, "one warning says why the state at the event is not used")
})

test("after the cursor gave up, every later replayed and live event is still sent", async () => {
  const { api, sent, dl, logger } = setup()
  await flush()
  const node = { label: "A", v: 1 }
  node.self = node
  dl.push({ component: { a: node } })
  click(dl)
  dl.push({ component: { a: { v: 2 } } })
  click(dl)
  api.define(DEFINITION)
  await flush()
  dl.push({ component: { a: { v: 3 } } })
  click(dl)
  assert.deepEqual(names(sent), ["A 2", "A 2", "A 3"], "replays: the current state (as before 1.13.0); live: exact")
  assert.equal(state_warnings(logger).length, 1, "the warning is logged once, not per event")
})

test("a circular value in eventInfo (e.g. a DOM node with framework back-references) loses no event", async () => {
  const { api, sent, dl } = setup()
  await flush()
  dl.push({ component: { a: { label: "A" } } })
  const element = { tagName: "A" }
  element.fiber = { stateNode: element }
  click(dl, "a", { element })
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["A"])
})

test("a Date in a node stays a Date in the replayed event", async () => {
  const { api, sent, dl } = setup()
  await flush()
  dl.push({ component: { a: { label: "A", when: new Date(0) } } })
  click(dl)
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["A Date 0"])
})

test("objects from another realm (an iframe) are merged like plain objects — state at the event kept", async () => {
  const { api, sent, dl } = setup()
  await flush()
  dl.push(vm.runInNewContext("({ component: { a: { label: 'A', v: 1 } } })"))
  click(dl)
  dl.push(vm.runInNewContext("({ component: { a: { v: 2 } } })"))
  click(dl)
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["A 1", "A 2"])
})

// ── the shared cursor (jentis and xdmtracker) ────────────────────────────────────────────────────────────────

test("cursor: never throws — circular data → undefined, on_error once, then off for the page", () => {
  const node = { a: 1 }
  node.self = node
  const items = [{ component: { x: node } }, { event: "cmp:click", eventInfo: { path: "component.x" } }]
  const errors = []
  const cursor = create_history_cursor(() => items, { on_error: (e) => errors.push(e) })
  assert.equal(cursor.state_at({ event: "cmp:click", eventInfo: { path: "component.x" } }), undefined)
  items.push({ event: "cmp:show", eventInfo: { path: "component.y" } })
  assert.equal(cursor.state_at({ event: "cmp:show", eventInfo: { path: "component.y" } }), undefined)
  assert.equal(errors.length, 1)
})

test("cursor: a throwing on_error does not escape either", () => {
  const node = {}
  node.self = node
  const cursor = create_history_cursor(() => [{ x: node }, { event: "e" }], {
    on_error: () => {
      throw new Error("logger broke")
    },
  })
  assert.equal(cursor.state_at({ event: "e" }), undefined)
})

test("merge: Dates and class instances are values, kept as they are (lodash merge, used by ACDL, does the same)", () => {
  class Price {
    constructor(v) {
      this.v = v
    }
  }
  const when = new Date(0)
  const price = new Price(5)
  const result = merge({ a: { keep: 1 } }, { a: { when, price } })
  assert.equal(result.a.when, when)
  assert.equal(result.a.price, price)
  assert.equal(result.a.keep, 1)
})

test("merge: objects without a prototype and from another realm are merged deeply", () => {
  const bare = Object.assign(Object.create(null), { b: 2 })
  assert.deepEqual({ ...merge({ x: { a: 1 } }, { x: bare }).x }, { a: 1, b: 2 })
  const foreign = vm.runInNewContext("({ x: { b: 2 } })")
  assert.deepEqual(merge({ x: { a: 1 } }, foreign), { x: { a: 1, b: 2 } })
})

test("merge: circular data is rejected at once with a clear error, not a stack overflow", () => {
  const node = {}
  node.self = node
  assert.throws(
    () => merge({}, { node }),
    (error) => !(error instanceof RangeError) && /circular/i.test(error.message)
  )
  const list = []
  list.push(list)
  assert.throws(() => merge({}, { list }), /circular/i)
})

test("merge: the same object twice (not circular) is fine", () => {
  const shared = { v: 1 }
  assert.deepEqual(merge({}, { a: shared, b: shared, c: [shared, shared] }), {
    a: { v: 1 },
    b: { v: 1 },
    c: [{ v: 1 }, { v: 1 }],
  })
})
