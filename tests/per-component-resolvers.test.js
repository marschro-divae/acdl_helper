/**
 * Per-component resolvers for link semantics (1.13.0): one data layer event (e.g. `cmp:click`) can carry a link
 * name and a beacon decision per component. The static forms and the defaults are locked in payload.test.js.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { build_payload } from "../src/plugins/xdmtracker/lib/payload.js"
import xdmtracker from "../src/plugins/xdmtracker/index.js"
import { make_logger } from "./helpers.js"

const NAMES = { "site/components/cta": "CTA Click", "site/components/nav/link": "Navigation Link Click" }
const by_type = cmp => NAMES[cmp["@type"]]

test("a resolver gets the component state and sets the link name", () => {
  const p = build_payload("cmp:click", { webInteractionName: by_type }, { "@type": "site/components/cta" }, {}, null, make_logger())

  assert.equal(p.xdm.web.webInteraction.name, "CTA Click")
  assert.equal(p.xdm.web.webInteraction.type, "other")
})

test("a resolver returning undefined, null or '' falls back to the event key", () => {
  for (const value of [undefined, null, ""]) {
    const p = build_payload("cmp:click", { webInteractionName: () => value }, {}, {}, null, make_logger())
    assert.equal(p.xdm.web.webInteraction.name, "cmp:click", `resolver returned ${JSON.stringify(value)}`)
  }
})

test("a non-string result is coerced to a string", () => {
  const p = build_payload("x:y", { webInteractionName: () => 42 }, {}, {}, null, make_logger())

  assert.equal(p.xdm.web.webInteraction.name, "42")
})

test("a throwing resolver logs an error and falls back to the event key", () => {
  const log = make_logger()
  const p = build_payload(
    "cmp:click",
    {
      webInteractionName: () => {
        throw new Error("boom")
      },
    },
    {},
    {},
    null,
    log
  )

  assert.equal(p.xdm.web.webInteraction.name, "cmp:click")
  assert.equal(log.calls.error.length, 1)
})

test("page views ignore the resolver (no webInteraction)", () => {
  let called = false
  const p = build_payload(
    "page:load",
    {
      pageView: true,
      webInteractionName: () => {
        called = true
        return "never"
      },
    },
    {},
    {},
    null,
    make_logger()
  )

  assert.equal(p.xdm.web.webInteraction, undefined)
  assert.equal(called, false)
})

test("track() resolves the name against the node the event references", () => {
  const sent = []
  global.window = { alloy: (cmd, payload) => (sent.push(payload), Promise.resolve({})) }
  const nodes = { "component.nav-1": { "@type": "site/components/nav/link" } }
  const context = {
    logger: make_logger(),
    catch: event => ({ get: () => nodes[event.message.eventInfo.path] }),
  }
  const api = xdmtracker().impl(context).provider
  api.define({ events: { "cmp:click": { webInteractionName: by_type, events: ["event27"] } } })

  api.track({ message: { event: "cmp:click", eventInfo: { path: "component.nav-1" } } })

  assert.equal(sent.length, 1)
  assert.equal(sent[0].xdm.web.webInteraction.name, "Navigation Link Click")
})

// ── documentUnloading ────────────────────────────────────────────────────────────────────────────────────────

const NAVIGATES = { "site/components/cta": true, "site/components/gallery/overlay": false }
const navigates = cmp => NAVIGATES[cmp["@type"]]

test("documentUnloading resolver: true for a navigating link, false for a button", () => {
  const link = build_payload("cmp:click", { documentUnloading: navigates }, { "@type": "site/components/cta" }, {}, null, make_logger())
  const button = build_payload(
    "cmp:click",
    { documentUnloading: navigates },
    { "@type": "site/components/gallery/overlay" },
    {},
    null,
    make_logger()
  )

  assert.equal(link.documentUnloading, true)
  assert.equal(button.documentUnloading, false)
})

test("documentUnloading resolver returning undefined / null falls back to send_opts, then false", () => {
  for (const value of [undefined, null]) {
    const resolver = () => value
    assert.equal(build_payload("x", { documentUnloading: resolver }, {}, { documentUnloading: true }, null, make_logger()).documentUnloading, true)
    assert.equal(build_payload("x", { documentUnloading: resolver }, {}, {}, null, make_logger()).documentUnloading, false)
  }
})

test("documentUnloading resolver results are coerced to a boolean", () => {
  assert.equal(build_payload("x", { documentUnloading: () => "yes" }, {}, {}, null, make_logger()).documentUnloading, true)
  assert.equal(build_payload("x", { documentUnloading: () => 0 }, {}, { documentUnloading: true }, null, make_logger()).documentUnloading, false)
})

test("a throwing documentUnloading resolver logs an error and falls back to send_opts", () => {
  const log = make_logger()
  const p = build_payload(
    "x",
    {
      documentUnloading: () => {
        throw new Error("boom")
      },
    },
    {},
    { documentUnloading: true },
    null,
    log
  )

  assert.equal(p.documentUnloading, true)
  assert.equal(log.calls.error.length, 1)
})

test("track() resolves documentUnloading against the node the event references", () => {
  const sent = []
  global.window = { alloy: (cmd, payload) => (sent.push(payload), Promise.resolve({})) }
  const nodes = {
    "component.cta-1": { "@type": "site/components/cta" },
    "component.overlay-1": { "@type": "site/components/gallery/overlay" },
  }
  const context = {
    logger: make_logger(),
    catch: event => ({ get: () => nodes[event.message.eventInfo.path] }),
  }
  const api = xdmtracker().impl(context).provider
  api.define({ events: { "cmp:click": { documentUnloading: navigates } } })

  api.track({ message: { event: "cmp:click", eventInfo: { path: "component.cta-1" } } })
  api.track({ message: { event: "cmp:click", eventInfo: { path: "component.overlay-1" } } })

  assert.deepEqual(
    sent.map(p => p.documentUnloading),
    [true, false]
  )
})

// ── skip ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A tracker whose `catch` resolves `eventInfo.path` against `nodes`; `targets` optional (multi-org). */
function tracker(nodes, targets) {
  const sent = []
  const record = name => (cmd, payload) => (sent.push({ instance: name, payload }), Promise.resolve({}))
  global.window = { alloy: record("alloy"), volkswagen: record("volkswagen") }
  const logger = make_logger()
  const context = {
    logger,
    config: targets ? { targets } : {},
    catch: event => ({ get: () => nodes[event.message.eventInfo.path] }),
  }
  const api = xdmtracker().impl(context).provider
  const click = path => api.track({ message: { event: "cmp:click", eventInfo: { path } } })
  return { api, click, sent, logger }
}

const CLICK_NODES = {
  "component.cta-1": { "@type": "site/components/cta" },
  "component.footer-link-1": { "@type": "site/components/footer/text/link" },
}
const TRACKED = { "site/components/cta": true }

test("skip: true sends nothing for this event, other nodes of the same event are sent", () => {
  const { api, click, sent, logger } = tracker(CLICK_NODES)
  api.define({ events: { "cmp:click": { skip: cmp => !TRACKED[cmp["@type"]], events: ["event25"] } } })

  click("component.footer-link-1")
  click("component.cta-1")

  assert.equal(sent.length, 1)
  assert.equal(sent[0].payload.xdm._experience.analytics.event1to100.event25.value, 1)
  assert.ok(logger.calls.info.some(a => /skipped/.test(a.join(" "))), "the skip is logged")
})

test("skip: only true skips — false, undefined and truthy non-booleans send", () => {
  for (const value of [false, undefined, null, 1, "yes"]) {
    const { api, click, sent } = tracker(CLICK_NODES)
    api.define({ events: { "cmp:click": { skip: () => value } } })
    click("component.cta-1")
    assert.equal(sent.length, 1, `skip returned ${JSON.stringify(value)}`)
  }
})

test("skip: a throwing resolver logs an error and the event is sent", () => {
  const { api, click, sent, logger } = tracker(CLICK_NODES)
  api.define({
    events: {
      "cmp:click": {
        skip: () => {
          throw new Error("boom")
        },
      },
    },
  })

  click("component.cta-1")

  assert.equal(sent.length, 1)
  assert.equal(logger.calls.error.length, 1)
})

test("skip: a static true skips (e.g. switching an event off without removing it)", () => {
  const { api, click, sent } = tracker(CLICK_NODES)
  api.define({ events: { "cmp:click": { skip: true } } })

  click("component.cta-1")

  assert.equal(sent.length, 0)
})

test("skip with targets: no target receives the event, track() returns an empty map", () => {
  const { api, click, sent } = tracker(CLICK_NODES, {
    aa: { instance: "alloy", primary: true },
    cja: { instance: "volkswagen" },
  })
  api.define({ events: { "cmp:click": { skip: cmp => !TRACKED[cmp["@type"]] } } })

  assert.deepEqual(click("component.footer-link-1"), {})
  assert.equal(sent.length, 0)

  click("component.cta-1")
  assert.deepEqual(sent.map(s => s.instance).sort(), ["alloy", "volkswagen"])
})
