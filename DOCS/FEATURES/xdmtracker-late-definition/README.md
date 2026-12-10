# xdmtracker — definition attached later (after consent), earlier events replayed

> **Status:** ✅ Feature in **v1.12.0** (2026-12-09). Pending verification with the real Web SDK on the first consumer.
> **Plugin:** [`src/plugins/xdmtracker`](../../../src/plugins/xdmtracker)
> **Builds on:** [autoTrack (v1.9.0/1.9.1)](../xdmtracker-autotrack/), [config-time definitions (v1.8.0)](../xdmtracker-config-time-define/)
> **Type:** behavior change for `autoTrack` without a start-up definition (backward compatible for every documented setup)
> **First consumer:** Fraport company homepage (CHP-650)

---

## 1. Problem / motivation

Until now the library was started **by Adobe Tags** (MAN): the Tags rule calls
`acdl_helper({ plugins: { xdmtracker: { events, defaults, autoTrack: true }, … } })`, so
the data layer helper only exists once Tags is loaded — that is, after consent.

A site whose **data layer must work without consent and without a tag manager**
(Fraport CHP; the kit's standard) starts `acdl_helper` itself, at page load. The
tracking definition, however, belongs to Tags: it is loaded only after consent and
must stay changeable without an AEM release. That breaks three things today:

1. **The definition cannot be attached later without losing events.** With
   `autoTrack: true` and no start-up definition, the listener is registered right
   after init; every event before `define()` reaches `track_impl`, logs
   `xdmtracker not defined — call define() first` and is gone — above all the page
   load, which fires on page start, seconds before the user answers the banner.
2. **Error noise without consent.** `init()` reports a missing Web SDK
   (`alloy.js is missing`) on every page view without consent, although nothing is
   wrong: the Web SDK only comes with Tags.
3. **No way back.** Without the plugin in the start-up config nothing can add it
   later (plugins are fixed at init).

## 2. The solution

- **`autoTrack: true` without a start-up definition waits for `define()`.** The
  data-layer listener is registered on the **first valid** `define()` (deferred to a
  macrotask, as the start-up registration — see the autoTrack doc §2a), with
  `scope: "all"`. The data layer replays every event pushed before, **in order**,
  then delivers live events. Nothing is buffered by the plugin: ACDL already keeps
  the history.
- **The Web SDK is checked when there is something to send.** With a start-up
  definition, `init()` checks as before. Without one, the check runs once at the
  first valid `define()`.
- **One listener, ever.** A second `define()` only replaces the definition (as
  before) and never registers again; an invalid `define()` registers nothing.

Site start (no consent needed):

```javascript
acdl_helper({
  dependencies: ["cmp:loaded"],
  plugins: { page: {...}, xdmtracker: { autoTrack: true } },   // no definition yet
})
```

Tags, after consent (one rule):

```javascript
acdl_helper.xdmtracker.define({ defaults: {...}, events: {...} })   // replays earlier events
```

### Decisions

| Decision | Why |
|---|---|
| No new option — `autoTrack` without a definition means "wait for `define()`" | The old behavior in that case (register, then drop every event with an error until `define()`) is useless; no documented setup relies on it |
| Replay through ACDL `scope: "all"`, no plugin buffer | ACDL keeps the history; the start-up autoTrack already relies on the same replay |
| ~~Replayed events resolve the **current** component state~~ — **superseded in 1.13.0:** replayed events resolve the state **at the event** | 1.12.0 reported state that changed before consent as it was at `define()`; the Fraport review (2026-12-10) found scroll 25 → 50 → 75 % before consent sent three "ScrollDepth-75" and an accordion opened and closed sent "closed" twice. 1.13.0 shares the `jentis` history cursor (moved to `src/core/lib/history.js`): `autoTrack` folds the data layer array up to each replayed event and hands that state to `catch()` (`$get_state` on the wrapped event); live events keep `getState()`, which is exact for them |
| Web SDK check moves to `define()` only when there is no start-up definition | MAN-style setups (definition at start) keep their init check |

## 3. What didn't work (and why)

- **Starting the plugin later.** Plugins are fixed at `acdl_helper(config)`; adding
  one afterwards would need a second init path in the core.
- **Buffering events in the plugin until `define()`.** Duplicates what ACDL already
  keeps, needs a cap, and the start-up replay already proves `scope: "all"`.

## 4. Outcome

- **1.13.0, state at the event:** `tests/state-at-event.test.js` — a fake ACDL with the observed order (state
  merged, listeners called, then the item appended) and the real core `catch()`. Two tests red before (three
  "ScrollDepth-75"; "closed" twice), green after; live events and the untouched state locked. **432 tests**, lint
  clean. **Real AEM** (Fraport CHP, local author, CRX package 1.13.0, real Usercentrics + Tags Development, Edge
  requests aborted, 2026-12-10): an accordion row toggled twice before consent (pushed `closed`, then `open`) was
  replayed after accepting as event8 `closed`, then event7 `open`. The Usercentrics banner there covers the page and
  blocks wheel scrolling, so real pre-consent interaction is rare on that site.

- **Tests:** `tests/late-definition.test.js` — 5 characterization tests (start-up
  definition, manual mode; green before the change) and 9 for the new behavior (6 red
  before). Two older init-check tests now carry a start-up definition, because the
  check without one moved to `define()`; one multi-org test covers the `define()`-time
  check with named targets. **412 tests**, lint clean.
- **Real AEM data layer** (Fraport CHP, local author, dev build `1.12.0-dev`,
  2026-12-09): site start with `xdmtracker: { autoTrack: true }`, a Web SDK stub and
  `define()` later — once from page code, once from inside a data-layer listener
  (a tag-manager rule on a data-layer event). Both: before `define()` only the info
  line, no error; after it the page load replayed as a page view with its page state
  (`dlh:tenant`), then two live clicks tracked. The live subscription holds in both
  cases. Repeated with the release package `acdl_helper-1.12.0.zip`: same result.
- **Built chunks:** only `xdmtracker` (814) and the main bundle differ from 1.11.1.
- **Open:** verification with the real Web SDK and Assurance once the consumer's Tags
  property exists.

## 5. 1.13.1 — state at the event on data other than plain JSON

**Problem.** The 1.13.0 fix was verified with data layers of plain JSON (the first consumer's). Compared with the
commit before it, on other data it was worse: a circular value anywhere in the data layer (a node, or a DOM element
with framework back-references in an `eventInfo`) overflowed the stack inside the listener — the replayed event was
**lost**, where 1.12.0 sent it with the current state; a `Date` or class instance arrived as a plain object, where
`getState()` keeps it. `jentis` had the circular-value loss since 1.11.0.

**Solution.**

- The cursor fails safe: `create_history_cursor(get_items, { on_error })` catches any error while folding, calls
  `on_error` once and returns `undefined` from then on — both plugins then use the current state. One page with such
  data degrades to the 1.12.0 behaviour; nothing is lost.
- `merge` follows lodash `merge` (ACDL's): plain objects (prototype `Object.prototype` of any realm, or `null`) are
  merged deeply, anything else is a value. Circular data is detected on the recursion path and rejected at once
  (deterministic, no engine-dependent stack overflow); `stable_json` (event matching) does the same.

**Rejected.** A cycle-safe fold (keep circular values by reference, as lodash does) — more code in the path every
consumer runs, for data that is rare; failing safe to the 1.12.0 behaviour is enough. Copying `Date`s and instances
(as ACDL's `cloneDeep` does) — a resolver that mutates a value it is given is not a supported case.

**Outcome.** `tests/state-at-event-unusual-data.test.js`: 8 tests red against 1.13.0 (lost events, `Date`, no
stack overflow, cursor never throws), 3 characterization tests green before and after (prototype-less and
other-realm objects merged deeply, the same object twice is not circular). **443 tests**, lint clean.
