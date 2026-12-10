/**
 * State of the data layer AT an event — for live and for replayed events alike. Used by `jentis` (every event)
 * and `xdmtracker` (autoTrack: events replayed at define() or after init), 1.13.0; moved here from jentis.
 *
 * Observed in AEM (ACDL 2.0.2, DOCS/FEATURES/jentis-bridge §7.5):
 * - `getState()` (also a listener's `this.getState`) returns the CURRENT state, so a replayed event would see
 *   later pushes;
 * - a listener receives a COPY of the pushed item — its position cannot be found by identity;
 * - the `adobeDataLayer` array keeps every data and event push (not function pushes), in push order, and
 *   events are delivered in that order (live and replayed);
 * - `push` updates the state and calls the listeners BEFORE it appends the item to the array (§7.6): a live
 *   event is not in the array yet when it is delivered — a replayed one is;
 * - merge rules: plain objects merge deeply, arrays merge by index, `undefined` and `null` delete the key.
 *
 * The cursor walks the array forward once, folding the state incrementally, and for each event moves on to
 * the next array item with the same `event` and `eventInfo`. Other scripts' pushes in between do not disturb
 * it; identical events are matched in order.
 *
 * A miss means a live event: the caller uses `this.getState()`, which is exact then. The event stays
 * **pending** — when its item is appended, it is folded but never matched, or the next identical event would
 * get this one's state. Pending events are found by content, not by position: a listener that pushes itself
 * (nested push) has its item appended before the outer one.
 *
 * Fails safe (1.13.1): data it cannot fold (a circular value, in the data or in an `eventInfo`) makes `state_at`
 * call `on_error` once and return `undefined` from then on — every caller then uses the current state, as before
 * 1.13.0. It never throws, so no event is lost.
 */
const MAX_PENDING = 100 // only reached if another script rewrites the array — then items never show up

export function create_history_cursor(get_items, { on_error } = {}) {
  let position = 0 // next array index not yet folded
  let state = {}
  let failed = false
  const pending = [] // live events whose item was not in the array yet

  return {
    /** State right after `event` was pushed (its own data included), or `undefined` if not found or failed. */
    state_at(event) {
      if (failed) return undefined
      try {
        return fold_to(event)
      } catch (error) {
        failed = true
        try {
          if (typeof on_error === "function") on_error(error)
        } catch (_logger_error) {
          // a broken logger must not break tracking
        }
        return undefined
      }
    },
  }

  function fold_to(event) {
    const items = get_items() || []
    for (let i = position; i < items.length; i++) {
      const item = items[i]
      state = apply_item(state, item)
      position = i + 1
      const live = pending.findIndex((pending_event) => same_event(item, pending_event))
      if (live >= 0) pending.splice(live, 1)
      else if (same_event(item, event)) return state
    }
    if (is_plain_object(event)) {
      pending.push(event)
      if (pending.length > MAX_PENDING) pending.shift()
    }
    return undefined
  }
}

/** Fold one array item into the state (copy-on-write: earlier returned states are never mutated). */
export function apply_item(state, item) {
  if (!is_plain_object(item)) return state
  const { event: _event, eventInfo: _event_info, ...data } = item
  return Object.keys(data).length ? merge(state, data) : state
}

/**
 * ACDL merge: deep for plain objects, by index for arrays, `undefined` / `null` delete. Returns a new value.
 * Like lodash `merge` (which ACDL uses), anything that is not a plain object or array — a `Date`, a class
 * instance, a DOM node — is a value and kept as it is (1.13.1; 1.13.0 turned it into a plain object). Circular
 * data throws at once (1.13.1; 1.13.0 overflowed the stack).
 */
export function merge(target, source) {
  return merge_value(target, source, [])
}

function merge_value(target, source, ancestors) {
  if (Array.isArray(source)) {
    enter(source, ancestors)
    const result = Array.isArray(target) ? target.slice() : []
    source.forEach((value, i) => {
      if (value === undefined || value === null) return
      result[i] = merge_value(result[i], value, ancestors)
    })
    ancestors.pop()
    return result
  }
  if (is_mergeable_object(source)) {
    enter(source, ancestors)
    const result = is_plain_object(target) ? { ...target } : {}
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined || value === null) delete result[key]
      else result[key] = merge_value(result[key], value, ancestors)
    }
    ancestors.pop()
    return result
  }
  return source
}

/** Guards a recursion: `value` already on the current path means circular data. */
function enter(value, ancestors) {
  if (ancestors.includes(value)) throw new Error("circular data in the data layer — cannot fold the state at the event")
  ancestors.push(value)
}

/** Read a dotted path (`component.teaser-1`) from a state. */
export function get_path(state, path) {
  if (typeof path !== "string" || !path) return undefined
  return path.split(".").reduce((node, key) => (is_plain_object(node) ? node[key] : undefined), state)
}

function same_event(item, event) {
  return (
    is_plain_object(item) &&
    is_plain_object(event) &&
    item.event === event.event &&
    stable_json(item.eventInfo) === stable_json(event.eventInfo)
  )
}

function stable_json(value, ancestors = []) {
  if (Array.isArray(value)) {
    enter(value, ancestors)
    const json = `[${value.map((v) => stable_json(v, ancestors)).join(",")}]`
    ancestors.pop()
    return json
  }
  if (is_plain_object(value)) {
    enter(value, ancestors)
    const json = `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable_json(value[k], ancestors)}`)
      .join(",")}}`
    ancestors.pop()
    return json
  }
  return JSON.stringify(value === undefined ? null : value)
}

function is_plain_object(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

/** A plain object — merged deeply: its prototype is `Object.prototype` (of any realm, e.g. an iframe) or `null`. */
function is_mergeable_object(v) {
  if (!is_plain_object(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === null || Object.getPrototypeOf(proto) === null
}
