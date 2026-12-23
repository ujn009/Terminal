/**
 * editor.js: the window for writing a custom indicator. It checks the script as
 * you type and shows what it gives on the chart it was opened from.
 */
import { h, icon } from "./dom.js";
import { reference } from "./engine.js";
import { EXAMPLES, GROUPS, LIBRARY, asMyOwn, customIndicators, load } from "./library.js";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 7 });

/**
 * @param {object} options
 * @param {string} options.title  the chart, such as "BTC 15m"
 * @param {() => object[]} options.candles
 * @param {(id: string) => void} options.onSave
 * @param {string} [options.id]  the custom indicator to edit; leave out to write a new one
 * @param {string} [options.source]  text to start a new one from
 * @param {boolean} [options.isOnChart]
 * @param {HTMLElement} [options.returnTo]  gets the focus back afterwards
 */
export function openEditor({ title, candles, onSave, id, source, isOnChart = false, returnTo }) {
  const saved = id ? customIndicators.list().find((x) => x.id === id) : null;
  let unchanged = saved?.source ?? source ?? EXAMPLES[0].source;
  let checkTimer = 0;

  /* ---------------- the script ---------------- */

  const gutter = h("div", { class: "ci-gutter", "aria-hidden": "true" });
  const code = h("textarea", {
    class: "ci-code", wrap: "off", autocapitalize: "off", autocomplete: "off", "aria-label": "Script",
    "aria-describedby": "ci-editor-result", value: unchanged,
    oninput: () => {
      drawGutter();
      clearTimeout(checkTimer);
      checkTimer = setTimeout(check, 250);
    },
    onscroll: () => (gutter.scrollTop = code.scrollTop),
    onkeydown: onKey,
  });
  code.spellcheck = false;
  const result = h("p", { class: "ci-result", id: "ci-editor-result", role: "status" });

  function drawGutter(errorLine) {
    const count = code.value.split("\n").length;
    gutter.replaceChildren(...Array.from({ length: count }, (_, k) => h("span", { class: k + 1 === errorLine ? "is-error" : "" }, String(k + 1))));
    gutter.scrollTop = code.scrollTop;
  }

  /** Checks the script and says what it draws. Returns the line of any problem. */
  function check() {
    clearTimeout(checkTimer);
    let { script, error } = load(code.value);
    let output = null;
    if (script) {
      try {
        output = script.run(candles());
      } catch (failure) {
        error = failure;
      }
    }
    drawGutter(error?.line);
    result.classList.toggle("is-error", Boolean(error));
    if (error) {
      result.textContent = `Line ${error.line}: ${error.message}`;
      return error.line;
    }
    const latest = output.plots.map((plot) => {
      const value = plot.values[plot.values.length - 1];
      return `${plot.title} ${value === undefined || Number.isNaN(value) ? "has no value yet" : number.format(value)}`;
    });
    const marks = output.shapes.map((shape) => `${shape.title || "Marks"} ×${shape.bars.length}`);
    const drawn = ["lines", "boxes", "labels"].flatMap((kind) => (output.drawings[kind].length ? [`${output.drawings[kind].length} ${kind}`] : []));
    const place = script.overlay ? "on the price chart" : "in its own panel";
    result.textContent = [`Works, ${place}. Now on ${title}: ${[...latest, ...marks, ...drawn].join(", ") || "nothing to show yet"}.`, ...script.notes.map((note) => `${note}.`)].join(" ");
    return 0;
  }

  function toTop() {
    code.focus();
    code.setSelectionRange(0, 0);
    code.scrollTo(0, 0);
  }

  /** Types into the script so Ctrl+Z still works. */
  function type(text) {
    code.focus();
    document.execCommand("insertText", false, text);
    check();
  }

  function onKey(event) {
    if ((event.ctrlKey || event.metaKey) && (event.key === "Enter" || event.key === "s")) {
      event.preventDefault();
      save();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    const line = code.value.slice(0, code.selectionStart).split("\n").pop();
    const indent = /^ */.exec(line)[0].length + (/^\s*(if|else)\b|=>\s*$/.test(line) ? 4 : 0);
    document.execCommand("insertText", false, `\n${" ".repeat(indent)}`);
  }

  /* ---------------- starting points and reference ---------------- */

  const startFrom = h(
    "select",
    {
      class: "ci-input", id: "ci-start",
      onchange: (event) => {
        const [kind, k] = event.target.value.split(":");
        const text =
          kind === "example" ? EXAMPLES[k].source : asMyOwn(LIBRARY[k].source);
        code.focus();
        code.select();
        type(text);
        unchanged = code.value;
        toTop();
      },
    },
    source && h("option", { value: "", disabled: true, selected: true }, "Built-in indicator"),
    h("optgroup", { label: "Examples" }, EXAMPLES.map((x, k) => h("option", { value: `example:${k}` }, x.name))),
    GROUPS.map((group) =>
      h("optgroup", { label: group }, LIBRARY.flatMap((x, k) => (x.group === group ? [h("option", { value: `library:${k}` }, x.name)] : []))),
    ),
  );

  const groups = reference().map(({ group, items }, index) => {
    const rows = items.map((item) => {
      const button = h("button", { type: "button", class: "ci-help-item", onclick: () => insert(item.insert) },
        h("code", {}, item.signature), h("span", {}, item.doc));
      return { button, text: `${item.signature} ${item.doc}`.toLowerCase() };
    });
    return { rows, isOpen: index === 0, box: h("details", { open: index === 0 }, h("summary", {}, group), rows.map((r) => r.button)) };
  });
  const find = h("input", {
    type: "search", class: "ci-input", placeholder: "Find a function", "aria-label": "Find a function",
    oninput: () => {
      const wanted = find.value.trim().toLowerCase();
      for (const { rows, box, isOpen } of groups) {
        for (const { button, text } of rows) button.hidden = !text.includes(wanted);
        box.hidden = rows.every(({ button }) => button.hidden);
        box.open = wanted ? true : isOpen;
      }
    },
  });
  const help = h("aside", { class: "ci-help", "aria-label": "Functions you can use" }, find, groups.map((g) => g.box));

  /** Drops a value into the formula being typed, or gives it a line of its own. */
  function insert(text) {
    const at = code.selectionStart;
    const before = code.value.slice(0, at).split("\n").pop();
    const isWholeLine = /^(plot|hline|bgcolor|fill|line\.|label\.|box\.|var )|^\w+ = |^\[/.test(text);
    if (!isWholeLine && /([-+*/%<>=?:(,[]|\b(and|or|not))\s*$/.test(before)) {
      type(text);
      return;
    }
    const lineEnd = code.value.indexOf("\n", at);
    code.setSelectionRange(lineEnd < 0 ? code.value.length : lineEnd, lineEnd < 0 ? code.value.length : lineEnd);
    const line = isWholeLine ? text : `my_${/[\w]+(?=\(|$)/.exec(text)[0]} = ${text}`;
    type(before.trim() ? `\n${line}` : line);
  }

  /* ---------------- saving and closing ---------------- */

  const actions = h("div", { class: "ci-actions" });
  const saveLabel = isOnChart ? "Save changes" : "Save and add to chart";

  function showActions() {
    actions.replaceChildren(
      h("button", { type: "button", class: "ci-button", onclick: askToClose }, "Cancel"),
      h("button", { type: "button", class: "ci-button ci-primary", onclick: save }, saveLabel),
    );
  }

  function save() {
    const errorLine = check();
    if (errorLine) {
      const start = code.value.split("\n").slice(0, errorLine - 1).join("\n").length + (errorLine > 1 ? 1 : 0);
      const end = code.value.indexOf("\n", start);
      code.focus();
      code.setSelectionRange(start, end < 0 ? code.value.length : end);
      return;
    }
    try {
      onSave(customIndicators.save({ id, source: code.value }));
      dialog.close();
    } catch {
      result.classList.add("is-error");
      result.textContent = "This browser blocked saving. Allow site data for this page, then save again.";
    }
  }

  function askToClose() {
    if (code.value === unchanged) {
      dialog.close();
      return;
    }
    const keep = h("button", { type: "button", class: "ci-button", onclick: () => { showActions(); code.focus(); } }, "Keep editing");
    actions.replaceChildren(
      h("span", { class: "ci-actions-text" }, "Discard what you've written?"),
      keep,
      h("button", { type: "button", class: "ci-button ci-danger", onclick: () => dialog.close() }, "Discard"),
    );
    keep.focus();
  }

  /* ---------------- the window ---------------- */

  const dialog = h(
    "dialog",
    {
      class: "ci ci-editor", "aria-labelledby": "ci-editor-title",
      oncancel: (event) => {
        event.preventDefault();
        askToClose();
      },
      onclose: () => {
        clearTimeout(checkTimer);
        dialog.remove();
        returnTo?.focus();
      },
    },
    h("header", { class: "ci-editor-head" },
      h("h2", { id: "ci-editor-title" }, saved ? `Edit ${saved.name}` : "New custom indicator"),
      !saved && h("div", { class: "ci-start" }, h("label", { htmlFor: "ci-start" }, "Start from"), startFrom),
      h("button", { type: "button", class: "ci-icon", "aria-label": "Close", title: "Close", onclick: askToClose }, icon("close"))),
    h("div", { class: "ci-editor-main" }, h("div", { class: "ci-code-box" }, gutter, code), help),
    h("footer", { class: "ci-editor-foot" }, result, actions),
  );

  showActions();
  document.body.append(dialog);
  dialog.showModal();
  check();
  toTop();
}
