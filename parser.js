/**
 * parser.js: reads the text of a Pine-style script into a tree for engine.js to run.
 */

/** A problem in a script, with its line so the editor can point at it. */
export class ScriptError extends Error {
  constructor(message, line = 1) {
    super(message);
    this.name = "ScriptError";
    this.line = line;
  }
}

/* ------------------------------------------------------------------ */
/* 1. Text to tokens                                                   */
/* ------------------------------------------------------------------ */

const KEYWORDS = new Set(["if", "else", "and", "or", "not", "true", "false", "var", "varip"]);
const TOKEN =
  /\s*(?:(\/\/.*)|(#[\da-f]{8}\b|#[\da-f]{6}\b)|((?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([a-z_]\w*(?:\.[a-z_]\w*)*)|(\.[a-z_]\w*)|(=>|:=|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|[-+*/%<>=?:(),[\]]))/iy;
const ESCAPES = { n: "\n", t: "\t" };

/* A line that ends or starts with one of these carries on the line before it. */
const JOINS_NEXT = new Set("+ - * / % < > <= >= == != ? : , = := += -= *= /= %=".split(" "));
const JOINS_PREVIOUS = new Set("+ - * / % < > <= >= == != ? : , ) ]".split(" "));

function tokenize(source) {
  const rows = source
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/\u00a0/g, " ")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .split("\n");
  const margin = Math.min(...rows.filter((r) => r.trim()).map((r) => r.length - r.trimStart().length));

  const tokens = [];
  const indents = [0];
  const brackets = [];

  rows.forEach((fullRow, index) => {
    const row = Number.isFinite(margin) ? fullRow.slice(margin) : fullRow;
    const line = index + 1;
    const found = [];
    let pos = 0;
    while (pos < row.length) {
      TOKEN.lastIndex = pos;
      const match = TOKEN.exec(row);
      if (!match) {
        const rest = row.slice(pos).trimStart();
        if (!rest) break;
        if (rest[0] === "#") throw new ScriptError("Colours need 6 digits, like #22d3ee", line);
        if (rest[0] === '"' || rest[0] === "'") throw new ScriptError("This text is missing its closing quote", line);
        throw new ScriptError(`Unexpected character "${rest[0]}"`, line);
      }
      pos = TOKEN.lastIndex;
      const [, comment, color, number, text, name, member, op] = match;
      if (comment !== undefined) break;
      if (color) found.push({ t: "color", v: color.toLowerCase(), line });
      else if (number) found.push({ t: "num", v: Number(number), float: /[.e]/i.test(number), line });
      else if (text) found.push({ t: "str", v: text.slice(1, -1).replace(/\\(.)/g, (_, c) => ESCAPES[c] ?? c), line });
      else if (name) found.push({ t: KEYWORDS.has(name) ? "kw" : "id", v: name, line });
      else if (member) found.push({ t: "dot", v: member.slice(1), line });
      else found.push({ t: "op", v: op, line });
    }
    if (!found.length) return;

    const first = found[0];
    const previous = tokens[tokens.length - 1];
    const joined =
      brackets.length > 0 ||
      (previous?.t === "op" && JOINS_NEXT.has(previous.v)) ||
      (previous?.t === "kw" && ["and", "or", "not"].includes(previous.v)) ||
      (first.t === "op" && JOINS_PREVIOUS.has(first.v)) ||
      (first.t === "kw" && ["and", "or"].includes(first.v));

    if (!joined) {
      if (previous) tokens.push({ t: "nl", line: previous.line });
      const indent = row.length - row.trimStart().length;
      if (indent > indents[indents.length - 1]) {
        indents.push(indent);
        tokens.push({ t: "indent", line });
      }
      while (indent < indents[indents.length - 1]) {
        indents.pop();
        tokens.push({ t: "dedent", line });
      }
      if (indent !== indents[indents.length - 1]) {
        throw new ScriptError("This line's indentation doesn't match the lines above it", line);
      }
    }

    for (const token of found) {
      if (token.t === "op" && (token.v === "(" || token.v === "[")) brackets.push(token);
      if (token.t === "op" && (token.v === ")" || token.v === "]")) {
        const open = brackets.pop();
        if (!open || (open.v === "(") !== (token.v === ")")) throw new ScriptError(`Unexpected "${token.v}"`, line);
      }
      tokens.push(token);
    }
  });

  if (brackets.length) {
    const open = brackets[brackets.length - 1];
    throw new ScriptError(`This "${open.v}" is never closed`, open.line);
  }
  const end = tokens.length ? tokens[tokens.length - 1].line : 1;
  tokens.push({ t: "nl", line: end });
  while (indents.pop() > 0) tokens.push({ t: "dedent", line: end });
  tokens.push({ t: "eof", line: end });
  return tokens;
}

/* ------------------------------------------------------------------ */
/* 2. Tokens to a syntax tree                                          */
/* ------------------------------------------------------------------ */

const ASSIGNMENTS = new Set(["=", ":=", "+=", "-=", "*=", "/=", "%="]);
const PRECEDENCE = {
  or: 1, and: 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6,
};
const UNSUPPORTED_WORDS = {
  import: "Libraries can't be imported here",
  export: "export isn't supported here",
  enum: "enum isn't supported. Use plain names instead, like UP = 1",
};

/** True when a statement ends with an indented block, which already used up its line end. */
const BLOCKS = new Set(["if", "switch", "for", "each", "while", "fn", "type"]);
const endsInBlock = (node) => BLOCKS.has(node.k) || (["set", "put", "do"].includes(node.k) && endsInBlock(node.expr));

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.at = 0;
  }
  peek(ahead = 0) {
    return this.tokens[Math.min(this.at + ahead, this.tokens.length - 1)];
  }
  next() {
    return this.tokens[this.at++];
  }
  is(type, value, ahead = 0) {
    const token = this.peek(ahead);
    return token.t === type && token.v === value;
  }
  assigns(ahead) {
    return this.peek(ahead).t === "op" && ASSIGNMENTS.has(this.peek(ahead).v);
  }
  /** True at a word like `for`, unless it's someone's own variable with that name. */
  isWord(word) {
    return this.is("id", word) && !this.assigns(1);
  }
  take(type, value) {
    return this.is(type, value) ? this.next() : null;
  }
  need(value, where = "") {
    return this.take("op", value) ?? this.fail(`Expected "${value}"${where}`);
  }
  name(expected) {
    return this.peek().t === "id" ? this.next().v : this.fail(expected);
  }
  fail(expected) {
    const token = this.peek();
    const found = token.v === undefined ? "the line ended" : `found "${token.v}"`;
    throw new ScriptError(`${expected}, but ${found}`, token.line);
  }

  program() {
    const body = [];
    while (this.peek().t !== "eof") {
      if (this.peek().t === "indent") {
        throw new ScriptError("This line is indented, but nothing above it starts a block", this.peek().line);
      }
      if (this.peek().t === "nl" || this.peek().t === "dedent") this.next();
      else body.push(...this.statementLine());
    }
    return body;
  }

  /** Calls `readLine` for each of the indented lines that follow. */
  indented(problem, line, readLine) {
    if (this.peek().t !== "nl" || this.peek(1).t !== "indent") throw new ScriptError(problem, line);
    this.next();
    this.next();
    while (this.peek().t !== "dedent" && this.peek().t !== "eof") {
      if (this.peek().t === "nl") this.next();
      else readLine();
    }
    if (this.peek().t === "dedent") this.next();
  }

  /** The indented lines under an `if`, `else`, `for`, `while` or `=>`. */
  block(owner) {
    const { t, line } = this.peek();
    if (this.is("op", ":")) throw new ScriptError(`Remove the ":" after ${owner}`, line);
    if (t !== "nl") throw new ScriptError(`Put what follows ${owner} on the next line, indented by 4 spaces`, line);
    const body = [];
    this.indented(`Indent the lines under ${owner} by 4 spaces`, line, () => body.push(...this.statementLine()));
    return body;
  }

  statementLine() {
    const found = [this.statement()];
    while (this.take("op", ",")) found.push(this.statement());
    if (!["nl", "dedent", "eof"].includes(this.peek().t) && !endsInBlock(found[found.length - 1])) {
      const token = this.peek();
      throw new ScriptError(`Unexpected "${token.v ?? "indent"}"`, token.line);
    }
    return found;
  }

  /** How many tokens a type's <float> or <string, pivot> takes up, or 0 when there isn't one. */
  typeArguments(ahead) {
    if (!this.is("op", "<", ahead)) return 0;
    let k = ahead + 1;
    while (this.peek(k).t === "id" || this.is("op", ",", k)) k += 1;
    return this.is("op", ">", k) ? k + 1 - ahead : 0;
  }

  /** Steps over a type written before a name, such as float, array<pivot> or line[]. */
  skipTypes() {
    while (this.peek().t === "id") {
      const isList = this.is("op", "[", 1) && this.is("op", "]", 2);
      const size = 1 + (isList ? 2 : this.typeArguments(1));
      if (this.peek(size).t !== "id") return;
      this.at += size;
    }
  }

  statement() {
    const { line } = this.peek();
    if (this.is("kw", "if") || ["switch", "for", "while"].some((word) => this.isWord(word))) return this.value();
    if (this.isWord("break") || this.isWord("continue")) return { k: this.next().v, line };
    if (this.is("id", "type") && this.peek(1).t === "id") return this.typeDefinition(line);
    // A method is a function that can also be written after its first value: x.f() for f(x).
    if (this.is("id", "method") && this.peek(1).t === "id") this.next();
    const word = this.peek();
    if (word.t === "id" && Object.hasOwn(UNSUPPORTED_WORDS, word.v) && this.peek(1).t !== "op") {
      throw new ScriptError(UNSUPPORTED_WORDS[word.v], line);
    }

    const persist = Boolean(this.take("kw", "var") ?? this.take("kw", "varip"));
    this.skipTypes();

    if (this.startsTuple()) return this.tuple(line);
    if (this.startsFunction()) return this.functionDefinition(line);
    if (this.peek().t === "id" && this.assigns(1)) {
      const name = this.next().v;
      const dot = name.lastIndexOf(".");
      if (dot > 0) return this.put({ k: "id", name: name.slice(0, dot), line }, name.slice(dot + 1), line);
      const op = this.next().v;
      return { k: "set", names: [name], op, persist, expr: this.value(), line };
    }
    if (persist) this.fail("Expected a name and a value after var");
    const expr = this.expression();
    if (expr.k === "member" && this.assigns(0)) return this.put(expr.base, expr.name, line);
    return { k: "do", expr, line };
  }

  /** Changing one field of an object: pivot.level := close */
  put(base, name, line) {
    const op = this.next().v;
    if (op === "=") throw new ScriptError(`Change ${name} with := instead of =`, line);
    return { k: "put", base, name, op, expr: this.value(), line };
  }

  /** What can follow "=": an ordinary expression, or a whole block such as if or switch. */
  value() {
    const { line } = this.peek();
    if (this.take("kw", "if")) return this.ifBlock(line);
    if (this.isWord("switch")) return this.switchBlock(line);
    if (this.isWord("for")) return this.forLoop(line);
    if (this.isWord("while")) {
      this.next();
      return { k: "while", test: this.expression(), body: this.block("while"), line };
    }
    return this.expression();
  }

  ifBlock(line) {
    const test = this.expression();
    const then = this.block("if");
    let otherwise = [];
    if (this.take("kw", "else")) {
      const elseLine = this.peek().line;
      otherwise = this.take("kw", "if") ? [this.ifBlock(elseLine)] : this.block("else");
    }
    return { k: "if", test, then, otherwise, line };
  }

  /** Lines of `value => result`. A line without a value is the fallback. */
  switchBlock(line) {
    this.next();
    const subject = this.peek().t === "nl" ? null : this.expression();
    const arms = [];
    this.indented("Indent the choices under switch by 4 spaces", line, () => {
      const test = this.is("op", "=>") ? null : this.expression();
      this.need("=>", " after each choice in switch");
      arms.push({ test, body: this.peek().t === "nl" ? this.block("=>") : this.statementLine() });
    });
    return { k: "switch", subject, arms, line };
  }

  /** for i = 0 to 9, for item in list, or for [index, item] in list. */
  forLoop(line) {
    this.next();
    const expected = "Write a loop as for i = 0 to 9, or for item in list";
    let index = null;
    if (this.take("op", "[")) {
      index = this.name(expected);
      this.need(",", " between the two names");
    }
    const name = this.name(expected);
    if (index) this.need("]");
    if (this.take("id", "in")) {
      return { k: "each", index, name, list: this.expression(), body: this.block("for"), line };
    }
    if (index || !this.take("op", "=")) this.fail(expected);
    const from = this.expression();
    if (!this.take("id", "to")) this.fail('Expected "to" and the last value');
    const to = this.expression();
    const by = this.take("id", "by") ? this.expression() : null;
    return { k: "for", name, from, to, by, body: this.block("for"), line };
  }

  typeDefinition(line) {
    this.next();
    const name = this.next().v;
    const fields = [];
    this.indented(`Indent the fields of ${name} by 4 spaces`, line, () => {
      this.take("kw", "varip");
      this.skipTypes();
      const field = this.name("Expected a field name");
      fields.push({ name: field, fallback: this.take("op", "=") ? this.expression() : null });
    });
    return { k: "type", name, fields, line };
  }

  /** True at [a, b] = ..., and not at a function's result such as [a, b]. */
  startsTuple() {
    if (!this.is("op", "[")) return false;
    let k = 1;
    while (this.peek(k).t === "id" || this.is("op", ",", k)) k += 1;
    return this.is("op", "]", k) && this.is("op", "=", k + 1);
  }

  tuple(line) {
    this.need("[");
    const names = [];
    do names.push(this.name("Expected a name inside [ ]"));
    while (this.take("op", ","));
    this.need("]");
    this.need("=");
    return { k: "set", names, op: "=", tuple: true, expr: this.value(), line };
  }

  startsFunction() {
    if (this.peek().t !== "id" || !this.is("op", "(", 1)) return false;
    let depth = 0;
    for (let k = 1; ; k++) {
      const token = this.peek(k);
      if (token.t === "eof" || token.t === "nl") return false;
      if (token.t === "op" && token.v === "(") depth += 1;
      if (token.t === "op" && token.v === ")" && --depth === 0) return this.is("op", "=>", k + 1);
    }
  }

  functionDefinition(line) {
    const name = this.next().v;
    this.need("(");
    const params = [];
    while (!this.take("op", ")")) {
      if (params.length) this.need(",", ` between the values of ${name}()`);
      this.skipTypes();
      const param = this.name(`Expected a name in ${name}()`);
      params.push({ name: param, fallback: this.take("op", "=") ? this.expression() : null });
    }
    this.need("=>");
    const body = this.peek().t === "nl" ? this.block(`${name}() =>`) : this.statementLine();
    return { k: "fn", name, params, body, line };
  }

  expression() {
    const test = this.binary(1);
    const mark = this.take("op", "?");
    if (!mark) return test;
    const yes = this.expression();
    this.need(":", " to finish the ? : choice");
    return { k: "cond", test, yes, no: this.expression(), line: mark.line };
  }

  binary(min) {
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      const level = token.t === "op" || token.t === "kw" ? PRECEDENCE[token.v] : undefined;
      if (!level || level < min) return left;
      this.next();
      left = { k: "bin", op: token.v, left, right: this.binary(level + 1), line: token.line };
    }
  }

  unary() {
    const { line } = this.peek();
    if (this.take("kw", "not")) return { k: "not", expr: this.binary(3), line };
    if (this.take("op", "-")) return { k: "neg", expr: this.unary(), line };
    if (this.take("op", "+")) return this.unary();
    let node = this.primary();
    for (;;) {
      if (this.take("op", "[")) {
        node = { k: "past", base: node, offset: this.expression(), line };
        this.need("]");
      } else if (this.peek().t === "dot") {
        const name = this.next().v;
        node = this.is("op", "(") ? { ...this.call(name, line), k: "method", base: node } : { k: "member", base: node, name, line };
      } else {
        return node;
      }
    }
  }

  primary() {
    const token = this.peek();
    const { line } = token;
    if (token.t === "num" || token.t === "str" || token.t === "color") {
      this.next();
      return { k: token.t, v: token.v, float: token.float, line };
    }
    if (this.take("kw", "true")) return { k: "bool", v: true, line };
    if (this.take("kw", "false")) return { k: "bool", v: false, line };
    if (this.is("kw", "if")) throw new ScriptError("Give if its own line, like x = if close > open. Inside a formula, use condition ? a : b", line);
    if (token.t === "id") {
      this.next();
      const size = this.typeArguments(0); // array.new<float>()
      if (size && this.is("op", "(", size)) this.at += size;
      if (this.is("op", "(")) return this.call(token.v, line);
      return token.v === "na" ? { k: "na", line } : { k: "id", name: token.v, line };
    }
    if (this.take("op", "(")) {
      const inner = this.expression();
      this.need(")");
      return inner;
    }
    if (this.take("op", "[")) {
      const items = [];
      while (!this.take("op", "]")) {
        if (items.length) this.need(",");
        items.push(this.expression());
      }
      return { k: "list", items, line };
    }
    return this.fail("Expected a value");
  }

  call(name, line) {
    this.need("(");
    const args = [];
    const named = {};
    while (!this.take("op", ")")) {
      if (args.length || Object.keys(named).length) {
        this.need(",", ` between the values of ${name}()`);
        if (this.take("op", ")")) break;
      }
      if (this.peek().t === "id" && this.is("op", "=", 1)) {
        const key = this.next().v;
        this.next();
        named[key] = this.expression();
      } else if (Object.keys(named).length) {
        throw new ScriptError(`In ${name}(), put unnamed values before the named ones`, this.peek().line);
      } else {
        args.push(this.expression());
      }
    }
    return { k: "call", name, args, named, line };
  }
}

/** The statements of a whole script. Throws a ScriptError when the text doesn't make sense. */
export const parseProgram = (source) => new Parser(tokenize(source)).program();
export const parseExpression = (text) => new Parser(tokenize(text)).expression();
