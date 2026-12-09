/**
 * Tests for xdmtracker with a tracking definition that arrives AFTER init.
 *
 * A site that starts acdl_helper itself (data layer without consent) gets the
 * definition from the tag manager only after consent:
 *
 *   site:  acdl_helper({ plugins: { xdmtracker: { autoTrack: true }, … } })
 *   Tags:  acdl_helper.xdmtracker.define({ events, defaults })
 *
 * The fake data layer below keeps every pushed event and replays them to a
 * listener registered with scope "all" / "past" — the ACDL contract the start-up
 * autoTrack already relies on. `emit()` pushes one raw event (top-level
 * event/eventInfo, no $type) and delivers it to every registered listener.
 *
 * See DOCS/FEATURES/xdmtracker-late-definition.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import xdmtracker from "../src/plugins/xdmtracker/index.js"
import { make_logger } from "./helpers.js"

/** Wait one macrotask, so a deferred listener registration has run. */
const flush = () => new Promise((r) => setTimeout(r, 0))

function setup(config, { with_alloy = true } = {}) {
  const sent = []
  global.window = with_alloy
    ? { alloy: (cmd, payload) => (sent.push(payload), Promise.resolve({ propositions: [] })) }
    : {}
  const logger = make_logger()
  const history = []
  const listeners = []
  const acdl = {
    add_event_listener: (evt, handler, opts) => {
      listeners.push({ evt, handler, opts })
      if (opts && (opts.scope === "all" || opts.scope === "past")) history.forEach((e) => handler(e))
    },
    push: () => {},
    remove_event_listener: () => {},
  }
  const context = {
    logger,
    config,
    acdl,
    catch: (event) => ({
      get: () => (event && event.message && event.$type ? { title: event.message.eventInfo.path } : undefined),
    }),
  }
  const plugin = xdmtracker().impl(context)
  const emit = (name, path) => {
    const e = { event: name, eventInfo: { path: path || "page" } }
    history.push(e)
    listeners.forEach((l) => l.handler(e))
  }
  const install_alloy = () => {
    global.window.alloy = (cmd, payload) => (sent.push(payload), Promise.resolve({ propositions: [] }))
  }
  return { api: plugin.provider, init: plugin.init, sent, logger, listeners, emit, install_alloy }
}

const DEFINITION = {
  events: {
    "app:page-load": { pageView: true, events: ["event1"] },
    "cmp:click": { events: ["event2"] },
  },
}

/** "pageView" / "link" per sent payload, in send order. */
const kinds = (sent) => sent.map((p) => (p.xdm.web.webPageDetails?.pageViews ? "pageView" : "link"))

// ── Characterization: what must NOT change ───────────────────────────────────

test("start-up definition + autoTrack: one scope:all listener after init, earlier events replayed", async () => {
  const { sent, listeners, emit } = setup({ ...DEFINITION, autoTrack: true })
  emit("app:page-load")
  assert.equal(listeners.length, 0, "registration is deferred out of init")
  await flush()
  assert.equal(listeners.length, 1)
  assert.deepEqual(listeners[0].opts, { scope: "all" })
  assert.deepEqual(kinds(sent), ["pageView"], "the event before registration is replayed")
  emit("cmp:click", "button")
  assert.deepEqual(kinds(sent), ["pageView", "link"])
})

test("start-up definition: init() reports a missing Web SDK", () => {
  const { init, logger } = setup({ ...DEFINITION, autoTrack: true }, { with_alloy: false })
  init()
  assert.equal(logger.calls.error.length, 1)
  assert.match(logger.calls.error[0].join(" "), /alloy\.js\) is missing/)
})

test("start-up definition: a later define() replaces it and registers no second listener", async () => {
  const { api, listeners, logger } = setup({ ...DEFINITION, autoTrack: true })
  api.define({ events: { "app:page-load": { pageView: true } } })
  await flush()
  assert.equal(listeners.length, 1)
  assert.ok(logger.calls.warning.some((a) => /overwriting/.test(a[0])))
})

test("manual mode: track() before any definition logs an error and sends nothing", () => {
  const { api, sent, logger } = setup({})
  api.track({ message: { event: "app:page-load", eventInfo: { path: "page" } }, $type: "adobe-client-data-layer:event" })
  assert.equal(sent.length, 0)
  assert.ok(logger.calls.error.some((a) => /not defined/.test(a[0])))
})

test("manual mode: define() never registers a listener", async () => {
  const { api, listeners } = setup({})
  api.define(DEFINITION)
  await flush()
  assert.equal(listeners.length, 0)
})

// ── New: autoTrack without a start-up definition waits for define() ──────────

test("autoTrack without a definition registers no listener before define()", async () => {
  const { listeners } = setup({ autoTrack: true })
  await flush()
  assert.equal(listeners.length, 0)
})

test("events before define() are replayed in order once the definition arrives", async () => {
  const { api, sent, emit, logger } = setup({ autoTrack: true })
  await flush()
  emit("app:page-load")
  emit("cmp:show", "teaser")
  emit("cmp:click", "button")
  assert.equal(sent.length, 0, "nothing is sent without a definition")
  assert.equal(logger.calls.error.length, 0, "no 'not defined' error per event")

  api.define(DEFINITION)
  await flush()
  assert.deepEqual(kinds(sent), ["pageView", "link"], "page view first, undefined cmp:show ignored")
})

test("events after define() are tracked live", async () => {
  const { api, sent, emit } = setup({ autoTrack: true })
  api.define(DEFINITION)
  await flush()
  emit("app:page-load")
  emit("cmp:click", "button")
  assert.deepEqual(kinds(sent), ["pageView", "link"])
})

test("one listener, ever: a second define() replaces the definition only", async () => {
  const { api, sent, emit, listeners } = setup({ autoTrack: true })
  emit("app:page-load")
  api.define(DEFINITION)
  api.define({ events: { "cmp:click": { events: ["event3"] } } })
  await flush()
  assert.equal(listeners.length, 1)
  assert.equal(sent.length, 0, "the page load is not in the replacing definition")
  emit("cmp:click", "button")
  assert.equal(sent.length, 1, "each event sent once")
})

test("an invalid define() registers nothing; the next valid one does", async () => {
  const { api, sent, emit, listeners, logger } = setup({ autoTrack: true })
  emit("app:page-load")
  api.define({ defaults: {} })
  await flush()
  assert.equal(listeners.length, 0)
  assert.ok(logger.calls.error.some((a) => /requires config\.events/.test(a[0])))
  api.define(DEFINITION)
  await flush()
  assert.equal(listeners.length, 1)
  assert.deepEqual(kinds(sent), ["pageView"])
})

test("without a start-up definition, init() does not report a missing Web SDK", () => {
  const { init, logger } = setup({ autoTrack: true }, { with_alloy: false })
  init()
  assert.equal(logger.calls.error.length, 0)
})

test("the first valid define() reports a missing Web SDK, once", async () => {
  const { init, api, logger } = setup({ autoTrack: true }, { with_alloy: false })
  init()
  api.define(DEFINITION)
  api.define(DEFINITION)
  assert.equal(logger.calls.error.length, 1)
  assert.match(logger.calls.error[0].join(" "), /alloy\.js\) is missing/)
})

test("the Web SDK present at define() → no error, replay sends", async () => {
  const { init, api, sent, emit, logger, install_alloy } = setup({ autoTrack: true }, { with_alloy: false })
  init()
  emit("app:page-load")
  install_alloy() // Tags loaded the Web SDK after consent
  api.define(DEFINITION)
  await flush()
  assert.equal(logger.calls.error.length, 0)
  assert.deepEqual(kinds(sent), ["pageView"])
})

test("manual mode without a start-up definition: the Web SDK is checked at define(), not at init()", () => {
  const { init, api, logger } = setup({}, { with_alloy: false })
  init()
  assert.equal(logger.calls.error.length, 0)
  api.define(DEFINITION)
  assert.equal(logger.calls.error.length, 1)
})
