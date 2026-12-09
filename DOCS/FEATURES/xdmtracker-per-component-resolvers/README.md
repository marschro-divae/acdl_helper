# xdmtracker — per component: link name, beacon and skip (`webInteractionName`, `documentUnloading`, `skip`)

> **Status:** ✅ Feature in **v1.13.0** (2026-12-09).
> **Plugin:** [`src/plugins/xdmtracker`](../../../src/plugins/xdmtracker)
> **Type:** additive — static values and the defaults are unchanged
> **First consumer:** Fraport company homepage (CHP-650)

---

## 1. Problem

Every click on an authored link arrives as **one** data layer event, `cmp:click` (Core Components collector);
the component is told apart by the node's `@type`. A definition can already pick counters and variables per
component — `events` / `eVars` / `props` items are resolvers that return `undefined` for other types — but the
link name (`xdm.web.webInteraction.name`, the Custom Link report) and `documentUnloading` were fixed per event.

The Fraport company homepage moves from AppMeasurement with one Tags rule per click type to the data layer and
one definition. Its reports use one link name per click type (`CTA Click`, `Navigation Link Click`, …, about 15
names on `cmp:click` alone); with a fixed name they would collapse into one.

The same event mixes links that leave the page with controls that stay on it (image overlay, load more,
download). `documentUnloading: true` (beacon) is needed for the first; for the second it would only cost: the
Web SDK sends to `/collect` without reading the response, so errors and the Edge response never show in the
console or Assurance. Fixed per event, one of the two is always wrong.

And `cmp:click` comes from every element marked `data-cmp-clickable` — on the first consumer also from shared
markup (every rich-text link, in the footer 170 per page; download buttons of two components), while the reports
count only some types. A definition entry for `cmp:click` sends a hit for **every** click, so each unmapped click is
a billable link hit without a counter. Restricting the markers instead would put analytics decisions into shared
Java and HTL; the data layer should stay complete and the definition decide.

## 2. Solution

Both fields also accept a resolver `(cmp) => value`, resolved like every other value (`lib/resolve.js`: the merged
state of the referenced node; an error is logged and yields `undefined`).

- **`webInteractionName`:** `undefined`, `null` or `''` → the event key, as an absent name; other values are
  coerced to `String`. Page views never build `webInteraction`, so a resolver there is not called.
- **`documentUnloading`:** `undefined` or `null` → the call's `send_opts`, then `false`, as an absent option;
  other values are coerced to a boolean. The node knows no DOM, so the consumer decides per component (e.g. a
  table by `@type`): `true` for links that may leave the page in the same tab. When unsure, `true` — a needless
  beacon loses only the response, a missing one can lose the hit.
- Multi-target: both stay semantic / send fields (last layer wins); the winning value is resolved.
- **`skip`** (new event field, boolean or resolver): `true` → nothing is sent for this event and node, to no target
  (`track()` returns `undefined`, or `{}` with targets); logged at info. Only `true` skips — the semantics of the
  jentis plugin's `skip`; a throwing resolver is logged and the event is sent. Evaluated once per event, before
  targets (not per target overlay).

## 3. Rejected

- **Name via `xdmPairs` (`web.webInteraction.name`)** — `build_payload` sets the name *after* the XDM layers, so
  a pair is overwritten; reordering would change behavior for every existing definition.
- **A separate data layer event per click type** (re-pushing `cmp:click` as `link:cta` …) — duplicates events in
  the data layer to work around a mapping limit.
- **`onBeforeEventSend` in the Web SDK extension** — moves mapping logic out of the definition.

Rejected for `skip`: a resolver returning a sentinel from `events` (couples two concerns), and per-target skip
(no consumer; targets already have `false` / `optIn`).

## 4. Tests

`tests/per-component-resolvers.test.js`: per field the resolver value, fallbacks (empty results, throwing
resolver), coercion, and through `track()` against the referenced node; page views untouched by the name
resolver; `skip`: per node, only `true`, throwing, static, with targets. The static forms and the defaults stay
locked in `tests/payload.test.js`. **428 tests.**
