/**
 * menu.js: the panel for adding, tuning and removing a chart's indicators.
 */
import { h, icon } from "./dom.js";
import { openEditor } from "./editor.js";
import { SOURCES, TIMEFRAMES, resolveInput } from "./engine.js";
import { GROUPS, LIBRARY, asMyOwn, customIndicators, describe, findIndicator, load, newIndicator } from "./library.js";

const SOURCE_NAMES = {
  close: "Close", open: "Open", high: "High", low: "Low", hl2: "High-low average", hlc3: "High-low-close average",
  ohlc4: "Open-high-low-close average", volume: "Volume",
};

const TIMEFRAME_NAMES = {
  "": "Same as chart", 1: "1 minute", 2: "2 minutes", 3: "3 minutes", 5: "5 minutes", 15: "15 minutes", 30: "30 minutes",
  60: "1 hour", 240: "4 hours", D: "1 day", W: "1 week", M: "1 month",
};
/** What a second control on the same row is called, for screen readers. */
const CONTROL_NAMES = { bool: "on or off", int: "number", float: "number", color: "colour", text: "style", source: "source", timeframe: "timeframe" };
/** With more settings than this, only the first group starts open. */
const MANY_SETTINGS = 12;

const shortName = (item) => item.short ?? /indicator\("([^"]+)"/.exec(item.source)?.[1] ?? "";

let lastClosed = { anchor: null, at: 0 };
let fieldCount = 0;

/**
 * @param {object} options
 * @param {HTMLElement} options.anchor  what the menu opens next to
 * @param {string} options.title  the chart, such as "BTC 15m"
 * @param {import("./library.js").ActiveIndicator[]} options.active
 * @param {(next: import("./library.js").ActiveIndicator[]) => void} options.onChange
 * @param {() => object[]} options.candles  the chart's candles, for previews
 * @param {string} [options.focus]  uid whose settings start open
 * @param {(active: import("./library.js").ActiveIndicator[]) => () => void} [options.onCopyToAll]
 *   copies the list to every chart and returns a function that undoes it
 */
export function openIndicatorMenu({ anchor, title, active, onChange, candles, focus, onCopyToAll }) {
  // The click that closes an open menu lands on its button too; don't reopen it.
  if (lastClosed.anchor === anchor && performance.now() - lastClosed.at < 300) return;

  let list = active.filter((x) => findIndicator(x.id));
  let openUid = focus ?? null;
  let deleting = null;
  let undoCopy = null;

  const status = h("p", { class: "ci-unseen", role: "status" });
  const activeSection = h("section", { class: "ci-section" });
  const ownSection = h("section", { class: "ci-section" });
  const librarySection = h("div");
  const search = h("input", {
    type: "search", class: "ci-input ci-search", placeholder: `Search ${LIBRARY.length} indicators`,
    "aria-label": "Search indicators", oninput: renderLibrary,
  });
  const body = h("div", { class: "ci-menu-body" }, activeSection, search, ownSection, librarySection);
  const menu = h(
    "div",
    { class: "ci ci-menu", popover: "auto", role: "dialog", "aria-label": `Indicators on ${title}` },
    h(
      "header",
      { class: "ci-menu-head" },
      h("h2", {}, "Indicators"),
      h("span", { class: "ci-dim" }, title),
      iconButton("close", "Close", () => menu.hidePopover()),
    ),
    body,
    status,
  );

  const change = (next) => {
    list = next;
    undoCopy = null;
    onChange(next);
  };
  const instanceOf = (uid) => list.find((x) => x.uid === uid);

  /* ---------------- what's on this chart ---------------- */

  function renderActive() {
    const copyButton =
      onCopyToAll && list.length > 0 &&
      h("button", { type: "button", class: "ci-link", onclick: toggleCopy }, undoCopy ? "Undo copy" : "Copy to all charts");
    activeSection.replaceChildren(
      h("div", { class: "ci-section-head" }, h("h3", {}, "On this chart"), copyButton),
      list.length
        ? h("ul", { class: "ci-list" }, list.map(activeRow))
        : h("p", { class: "ci-note" }, "Nothing yet. Pick one below and it appears here."),
    );
  }

  function toggleCopy() {
    if (undoCopy) {
      undoCopy();
      undoCopy = null;
      status.textContent = "The other charts are back as they were";
    } else {
      undoCopy = onCopyToAll(list);
      status.textContent = "Copied to all charts";
    }
    renderActive();
    activeSection.querySelector(".ci-link").focus();
  }

  function activeRow(instance) {
    const { uid } = instance;
    const isOpen = uid === openUid;
    const name = describe(instance);
    const label = h("span", { class: "ci-row-name" }, name);
    const swatches = h("span", { class: "ci-swatches", "aria-hidden": "true" });
    const repaint = () => {
      label.textContent = describe(instanceOf(uid));
      const colors = plotsOf(instanceOf(uid)).map((plot) => plot.color.slice(0, 7));
      swatches.replaceChildren(...[...new Set(colors)].slice(0, 3).map((color) => h("i", { style: `background:${color}` })));
    };
    repaint();
    return h(
      "li",
      { class: instance.hidden ? "is-hidden" : "" },
      h(
        "div",
        { class: "ci-row" },
        h(
          "button",
          { type: "button", class: "ci-row-main", "aria-expanded": String(isOpen), "data-uid": uid, onclick: () => toggleSettings(uid) },
          swatches, label, icon("settings"),
        ),
        iconButton(instance.hidden ? "hidden" : "eye", `${instance.hidden ? "Show" : "Hide"} ${name}`, () => {
          change(list.map((x) => (x.uid === uid ? { ...x, hidden: !x.hidden } : x)));
          renderActive();
          activeSection.querySelector(`[data-uid="${uid}"]`)?.focus();
        }),
        iconButton("close", `Remove ${name}`, () => {
          const at = list.findIndex((x) => x.uid === uid);
          change(list.filter((x) => x.uid !== uid));
          renderActive();
          const rows = activeSection.querySelectorAll("[data-uid]");
          (rows[Math.min(at, rows.length - 1)] ?? search).focus();
          status.textContent = `${name} removed`;
        }),
      ),
      isOpen && settings(uid, repaint),
    );
  }

  function toggleSettings(uid) {
    openUid = openUid === uid ? null : uid;
    renderActive();
    activeSection.querySelector(`[data-uid="${uid}"]`)?.focus();
  }

  /** The indicator's lines on this chart, each with the colour it is drawn in. */
  function plotsOf(instance) {
    const { script } = load(findIndicator(instance.id).source);
    try {
      return script.run(candles().slice(-300), instance.inputs).plots.map((plot, k) => ({
        ...plot,
        color: instance.colors[k] ?? plot.color,
      }));
    } catch {
      return [];
    }
  }

  function settings(uid, repaint) {
    const instance = instanceOf(uid);
    const { source, name } = findIndicator(instance.id);
    const isOwn = instance.id.startsWith("custom:");
    const { script } = load(source);
    const edit = (patch) => {
      change(list.map((x) => (x.uid === uid ? { ...x, ...patch(x) } : x)));
      repaint();
      markInactive();
    };
    /** Every setting's control, by its key. */
    const controls = new Map();
    /** Greys out settings that do nothing right now, because of how another one is set. */
    function markInactive() {
      const inactive = script.inactive(instanceOf(uid).inputs);
      for (const [key, element] of controls) {
        element.disabled = inactive.has(key);
        element.closest(".ci-field").classList.toggle("is-inactive", element.disabled);
      }
    }

    const valueOf = (input) => resolveInput(input, instance.inputs[input.key]);
    const onEdit = (input, value) => edit((x) => ({ inputs: { ...x.inputs, [input.key]: value } }));
    const groups = new Map();
    for (const row of rowsOf(script.inputs)) {
      const group = row[0].group ?? "";
      groups.set(group, [...(groups.get(group) ?? []), field(row, valueOf, onEdit, controls)]);
    }
    markInactive();
    const inputs = [...groups].map(([group, rows], k) =>
      group
        ? h("details", { class: "ci-group", open: k === 0 || script.inputs.length <= MANY_SETTINGS }, h("summary", {}, group), rows)
        : rows,
    );
    const plots = plotsOf(instance);
    const colors = plots.flatMap((plot, k) =>
      plot.colors || plot.hidden
        ? []
        : [colorField(plots.length === 1 ? "Colour" : plot.title, plot.color, (color) => edit((x) => ({ colors: { ...x.colors, [k]: color } })))],
    );

    return h(
      "div",
      { class: "ci-settings" },
      inputs.flat(),
      colors.length > 0 && h("div", { class: "ci-colors" }, colors),
      h(
        "div",
        { class: "ci-settings-foot" },
        h("button", { type: "button", class: "ci-button", onclick: () => (isOwn ? editOwn(instance.id) : customise(uid, name, source)) },
          isOwn ? "Edit script" : "Make my own version"),
        h("button", {
          type: "button", class: "ci-link",
          onclick: () => {
            edit(() => ({ inputs: {}, colors: {} }));
            renderActive();
            activeSection.querySelector(`[data-uid="${uid}"]`)?.focus();
          },
        }, "Reset"),
      ),
    );
  }

  /* ---------------- what can be added ---------------- */

  function renderLibrary() {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const isMatch = (item) => {
      const text = `${item.name} ${shortName(item)} ${item.keywords ?? ""} ${item.group ?? "custom own"}`.toLowerCase();
      return words.every((word) => text.includes(word));
    };
    const saved = customIndicators.list();
    const own = saved.filter(isMatch);
    const groups = GROUPS.map((group) => [group, LIBRARY.filter((x) => x.group === group && isMatch(x))]).filter(([, items]) => items.length);

    ownSection.replaceChildren(
      h(
        "div",
        { class: "ci-section-head" },
        h("h3", {}, "Your own"),
        h("button", { type: "button", class: "ci-button ci-primary", onclick: writeNew }, icon("plus"), "New"),
      ),
      own.length
        ? h("ul", { class: "ci-list" }, own.map(ownRow))
        : h("p", { class: "ci-note" }, saved.length ? "None of yours match." : "Write your own rules, lines and buy/sell arrows with a short script."),
    );
    librarySection.replaceChildren(
      ...groups.map(([group, items]) =>
        h("section", { class: "ci-section" },
          h("div", { class: "ci-section-head" }, h("h3", {}, group)),
          h("ul", { class: "ci-list" }, items.map((item) => h("li", {}, h("div", { class: "ci-row" }, addButton(item)))))),
      ),
      groups.length ? "" : h("p", { class: "ci-note" }, `No built-in indicator matches “${search.value.trim()}”.`),
    );
  }

  function addButton(item) {
    const hint = h("span", { class: "ci-dim" }, item.group ? shortName(item) : "");
    return h("button", {
      type: "button", class: "ci-row-main", "aria-label": `Add ${item.name}`,
      onclick: () => {
        add(item.id);
        hint.textContent = "Added";
        setTimeout(() => (hint.textContent = item.group ? shortName(item) : ""), 1200);
      },
    }, h("span", { class: "ci-row-name" }, item.name), hint);
  }

  function ownRow(item) {
    if (deleting === item.id) {
      return h("li", {}, h("div", { class: "ci-row ci-confirm" },
        h("span", { class: "ci-row-name" }, `Delete ${item.name}?`),
        h("button", { type: "button", class: "ci-button ci-danger", onclick: () => removeOwn(item) }, "Delete"),
        h("button", { type: "button", class: "ci-button", onclick: () => askToDelete(null) }, "Keep")));
    }
    return h("li", {}, h("div", { class: "ci-row" },
      addButton(item),
      iconButton("edit", `Edit ${item.name}`, () => editOwn(item.id)),
      iconButton("remove", `Delete ${item.name}`, () => askToDelete(item.id))));
  }

  function askToDelete(id) {
    deleting = id;
    renderLibrary();
    (ownSection.querySelector(".ci-danger") ?? ownSection.querySelector("button")).focus();
  }

  function removeOwn(item) {
    deleting = null;
    if (list.some((x) => x.id === item.id)) change(list.filter((x) => x.id !== item.id));
    customIndicators.remove(item.id);
    renderActive();
    renderLibrary();
    status.textContent = `${item.name} deleted`;
    ownSection.querySelector("button").focus();
  }

  function add(id) {
    const before = ownSection.getBoundingClientRect().top;
    const added = newIndicator(id, list);
    openUid = null;
    change([...list, added]);
    renderActive();
    // Keep the row under the pointer still, so several can be added in a row.
    body.scrollTop += ownSection.getBoundingClientRect().top - before;
    status.textContent = `${describe(added)} added`;
  }

  /* ---------------- writing scripts ---------------- */

  const edit = (options) => {
    menu.hidePopover();
    openEditor({ title, candles, returnTo: anchor, ...options });
  };
  const writeNew = () => edit({ onSave: (id) => change([...list, newIndicator(id, list)]) });
  const editOwn = (id) => {
    const isOnChart = list.some((x) => x.id === id);
    edit({ id, isOnChart, onSave: () => isOnChart || change([...list, newIndicator(id, list)]) });
  };
  const customise = (uid, name, source) =>
    edit({
      source: asMyOwn(source),
      onSave: (id) => change(list.map((x) => (x.uid === uid ? { ...x, id } : x))),
    });

  /* ---------------- opening and placing ---------------- */

  const pane = anchor.closest("[data-chart]");

  function place() {
    const isSheet = innerWidth < 640;
    menu.classList.toggle("is-sheet", isSheet);
    menu.style.left = menu.style.top = "";
    if (isSheet) return;
    const button = anchor.getBoundingClientRect();
    const box = pane?.getBoundingClientRect() ?? button;
    const width = menu.offsetWidth;
    let left = button.left;
    let top = button.bottom + 6;
    // Beside the chart when there's room, so you can see what you're changing.
    if (box.right + width + 14 < innerWidth) [left, top] = [box.right + 6, box.top];
    else if (box.left - width - 14 > 0) [left, top] = [box.left - width - 6, box.top];
    menu.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8))}px`;
  }

  menu.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "closed") return;
    lastClosed = { anchor, at: performance.now() };
    removeEventListener("resize", place);
    pane?.classList.remove("ci-editing");
    setTimeout(() => menu.remove());
  });

  renderActive();
  renderLibrary();
  document.body.append(menu);
  menu.showPopover();
  place();
  addEventListener("resize", place);
  pane?.classList.add("ci-editing");

  const first = openUid && activeSection.querySelector(".ci-settings input, .ci-settings select");
  if (first) first.focus();
  else if (matchMedia("(pointer: fine)").matches) search.focus();
}

/* ---------------- form controls ---------------- */

function iconButton(name, label, onclick) {
  return h("button", { type: "button", class: "ci-icon", "aria-label": label, title: label, onclick }, icon(name));
}

/** Settings as rows. One without a name of its own shares the row of the setting before it. */
function rowsOf(inputs) {
  const rows = [];
  for (const input of inputs) {
    const last = rows[rows.length - 1];
    const isSameLine = input.isUnnamed && input.inline && last?.[0].inline === input.inline && last[0].group === input.group;
    if (isSameLine) last.push(input);
    else rows.push([input]);
  }
  return rows;
}

function field([main, ...others], valueOf, onEdit, controls) {
  const id = `ci-field-${(fieldCount += 1)}`;
  const make = (input, props) => {
    controls.set(input.key, control(input, valueOf(input), (value) => onEdit(input, value), props));
    return controls.get(input.key);
  };
  return h("div", { class: "ci-field", title: main.tooltip },
    h("label", { htmlFor: id }, main.label),
    h("div", { class: "ci-controls" },
      make(main, { id }),
      others.map((input) => make(input, { "aria-label": `${main.label}, ${CONTROL_NAMES[input.type]}` }))));
}

function control({ type, options, min, max, step, default: start }, value, onEdit, props) {
  if (type === "bool") {
    return h("input", { ...props, type: "checkbox", class: "ci-check", checked: value, onchange: (e) => onEdit(e.target.checked) });
  }
  if (type === "color") {
    const alpha = value.slice(7);
    return h("input", { ...props, type: "color", class: "ci-swatch", value: value.slice(0, 7), oninput: (e) => onEdit(e.target.value + alpha) });
  }
  const choices = { source: SOURCES, timeframe: [...new Set([...TIMEFRAMES, start])] }[type] ?? options;
  if (choices) {
    const names = { source: SOURCE_NAMES, timeframe: TIMEFRAME_NAMES }[type] ?? {};
    return h("select", { ...props, class: "ci-input", onchange: (e) => onEdit(e.target.value) },
      choices.map((x) => h("option", { value: x, selected: x === value }, names[x] ?? x.replace(/^[a-z]/, (c) => c.toUpperCase()))));
  }
  if (type === "text") return h("input", { ...props, type: "text", class: "ci-input", value, oninput: (e) => onEdit(e.target.value) });
  return h("input", {
    ...props, type: "number", class: "ci-input ci-number", min, max, step, value,
    inputmode: type === "int" ? "numeric" : "decimal",
    oninput: (e) => {
      const n = e.target.valueAsNumber;
      const isUsable = Number.isFinite(n) && (min === null || n >= min) && (max === null || n <= max);
      e.target.setAttribute("aria-invalid", String(!isUsable));
      if (isUsable) onEdit(type === "int" ? Math.round(n) : n);
    },
  });
}

function colorField(label, value, onEdit) {
  return h("label", { class: "ci-color" }, control({ type: "color" }, value, onEdit, {}), label);
}
