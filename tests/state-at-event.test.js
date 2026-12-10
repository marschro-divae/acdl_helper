/**
 * xdmtracker autoTrack — events replayed at define() resolve the node's state AT the event, not at define().
 *
 * A site that starts acdl_helper itself gets the definition from the tag manager only after consent; events
 * pushed before (a scroll, an accordion toggled before the visitor accepts) are replayed then. Resolving them
 * with the CURRENT state sent the last value for every one of them (scroll 25 → 50 → 75 % → three
 * "ScrollDepth-75"). The history cursor (src/core/lib/history.js, from jentis) folds the data layer array up
 * to each replayed event; live events are not in the array yet and keep the current state, which is exact.
 *
 * The fake data layer mirrors ACDL as observed in AEM (DOCS/FEATURES/jentis-bridge §7.5/§7.6): `push` merges
 * the state and calls the listeners, THEN appends the item to the array; a scope:"all" listener gets the
 * items already in the array first. The real core `catch` (event_catcher) resolves the node.
 *
 * See DOCS/FEATURES/xdmtracker-late-definition.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import xdmtracker from "../src/plugins/xdmtracker/index.js"
import event_catcher from "../src/core/lib/event_catcher.js"
import { merge, get_path } from "../src/core/lib/history.js"
import { make_logger } from "./helpers.js"

const flush = () => new Promise((r) => setTimeout(r, 0))

function setup(config = { autoTrack: true }) {
  const sent = []
  const listeners = []
  const logger = make_logger()
  let state = {}
  const dl = []
  dl.getState = (path) => {
    const node = path ? get_path(state, path) : state
    return node === undefined ? undefined : merge(undefined, node) // ACDL hands out copies
  }
  dl.push = (item) => {
    const { event: _event, eventInfo: _info, ...data } = item
    state = merge(state, data)
    if (item.event) listeners.forEach((l) => l.handler({ ...item })) // listeners get a copy, before the append
    Array.prototype.push.call(dl, item)
  }
  global.window = { adobeDataLayer: dl, alloy: (cmd, payload) => (sent.push(payload), Promise.resolve({})) }

  const acdl = {
    add_event_listener: (evt, handler, opts) => {
      listeners.push({ evt, handler, opts })
      if (opts && opts.scope === "all") Array.from(dl).filter((i) => i.event).forEach((i) => handler({ ...i }))
    },
    push: () => {},
    remove_event_listener: () => {},
  }
  const context = { logger, config, acdl, catch: event_catcher({ logger }) }
  const plugin = xdmtracker().impl(context)
  return { api: plugin.provider, sent, dl, logger }
}

const DEFINITION = {
  events: {
    "page:scroll": { webInteractionName: (cmp) => `ScrollDepth-${cmp.percentScrolled}` },
    "accordion:toggle": { webInteractionName: (cmp) => `Accordion ${cmp.accordionState}` },
  },
}
const names = (sent) => sent.map((p) => p.xdm.web.webInteraction.name)
const scroll = (dl, percent) =>
  dl.push({ event: "page:scroll", eventInfo: { path: "page.page-1" }, page: { "page-1": { percentScrolled: percent } } })
const toggle = (dl, open) =>
  dl.push({
    event: "accordion:toggle",
    eventInfo: { path: "component.accordion-1-item-0" },
    component: { "accordion-1-item-0": { accordionState: open ? "open" : "closed" } },
  })

test("replayed events carry the state they were pushed with — scroll 25 → 50 → 75 before define()", async () => {
  const { api, sent, dl } = setup()
  await flush()
  scroll(dl, 25)
  scroll(dl, 50)
  scroll(dl, 75)
  assert.equal(sent.length, 0)

  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["ScrollDepth-25", "ScrollDepth-50", "ScrollDepth-75"])
})

test("a node changed twice before define() — open, then closed — is replayed as open, closed", async () => {
  const { api, sent, dl } = setup()
  await flush()
  toggle(dl, true)
  toggle(dl, false)
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(names(sent), ["Accordion open", "Accordion closed"])
})

test("events after define() are live and resolve the current state", async () => {
  const { api, sent, dl } = setup()
  await flush()
  scroll(dl, 25)
  api.define(DEFINITION)
  await flush()
  scroll(dl, 50)
  toggle(dl, true)
  toggle(dl, false)
  assert.deepEqual(names(sent), ["ScrollDepth-25", "ScrollDepth-50", "Accordion open", "Accordion closed"])
})

test("resolving a replayed event leaves the data layer's state untouched (catch adds dlh:* on a copy)", async () => {
  const { api, dl } = setup()
  await flush()
  toggle(dl, true)
  api.define(DEFINITION)
  await flush()
  assert.deepEqual(dl.getState("component.accordion-1-item-0"), { accordionState: "open" })
})
