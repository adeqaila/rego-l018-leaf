// The tables that make the design table-driven (DESIGN.md "The registry"). Each leaf's module fills its own entries as
// it loads (src/modules.js loads every one), and the lexer, the parser, the compiler and the evaluator read them, so a
// leaf's pull request replaces its own files and touches no other leaf's. A key is defined once: a second definition
// is a wiring bug and throws as the module loads.
//
//   lexeme    a character the lexer core does not know ('$') -> lex(scanner) -> token
//   syntax    table 'term' | 'comprehension' | 'literal' | 'infix' | 'logic', key -> parse(p, ...) -> node
//   node      AST kind -> evaluate(node, env) -> iterable (DESIGN.md "Evaluation")
//   match     term kind -> match(term, value, env) -> iterable of Env
//   special   builtin name -> evaluate(call, env) -> iterable of Env (a builtin that binds variables)
//   builtin   builtin name -> {fn} | {relation} (DESIGN.md "Builtins")
//   rule      rule kind -> the evaluator of a rule set of that kind (DESIGN.md "Rules")
//   hook      'extent' | 'merge' | 'with-function' -> the hook of that name (DESIGN.md "Documents")
//   stage     compile stage name (STAGES, in the order core/compile.js runs them) -> stage(program)

import { catalogueEntry } from './catalogue.js';
import { InternalError } from './errors.js';
import { ASSIGN, UNIFY } from './syntax.js';

const SYNTAX_TABLES = ['term', 'comprehension', 'literal', 'infix', 'logic'];
const HOOKS = ['extent', 'merge', 'with-function'];

/** The compile stages, in the order core/compile.js runs them (DESIGN.md "Compile stages"). */
export const STAGES = Object.freeze([
  'imports', 'modules', 'locals', 'declarations', 'annotations', 'conflicts', 'functions', 'safety', 'recursion', 'types',
]);
const TABLES = ['lexeme', ...SYNTAX_TABLES, 'node', 'match', 'special', 'builtin', 'rule', 'hook', 'stage'];
const tables = new Map(TABLES.map((t) => [t, new Map()]));

function define(table, key, entry) {
  const map = tables.get(table);
  if (map === undefined) throw new InternalError(`no registry table ${table}`);
  if (map.has(key)) throw new InternalError(`${table} ${key} is defined twice`);
  const callable = typeof entry === 'function' || (entry !== null && typeof entry === 'object');
  if (!callable) throw new InternalError(`${table} ${key}: not a function`);
  map.set(key, entry);
}

const read = (table, key) => tables.get(table).get(key);

/** Registers the lexer of tokens that start with the character `ch`. */
export function defineLexeme(ch, lex) {
  if (typeof ch !== 'string' || ch.length !== 1) throw new InternalError(`lexeme ${ch}: one character`);
  define('lexeme', ch, lex);
}

/** The lexer of tokens starting with `ch`, or undefined. */
export const lexemeOf = (ch) => read('lexeme', ch);

/** Registers a parse function: `table` one of term, comprehension, literal, infix, logic. */
export function defineSyntax(table, key, parse) {
  if (!SYNTAX_TABLES.includes(table)) throw new InternalError(`no syntax table ${table}`);
  define(table, key, parse);
}

// A keyword right before `.` is a name, not the keyword (`some.foo`, `true.foo`: DESIGN.md "The grammar's
// edges", L018-ref-heads). The literal forms of these keywords are other leaves' entries, so the registry
// answers their parse function wrapped: a `.` touching the keyword reads the literal as a ref term instead,
// and anything else goes to the leaf's own function exactly as registered.
const KEYWORD_REF_LITERALS = new Set(['some', 'not', 'every', 'true', 'false', 'null']);

function keywordRefLiteral(p, start) {
  p.reset({ pos: p.pos - 1, wildcardCount: p.wildcardCount });
  let term = p.parseTerm(0);
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    const fnName = op.value === ':=' ? ASSIGN : UNIFY;
    const fn = { kind: 'Ref', text: fnName, head: { kind: 'Var', name: fnName, text: fnName }, path: [] };
    term = { kind: 'Call', text: p.text(start), fn, args: [term, p.parseTerm(0)], target: null, infix: op.value };
  }
  return { kind: 'Expr', text: p.text(start), term, negated: false, with: [] };
}

/** The parse function under `key` in `table`, or undefined. */
export const syntaxOf = (table, key) => {
  const fn = read(table, key);
  // The same name-before-a-dot rule for the `in` operator: a term that ends right before `in.foo` (the next
  // rule's head) must not swallow that head as membership, so the token is read as the name it is and the
  // term ends there. `x in xs` and `x in in.foo` keep the operator: their `in` is not right before a dot.
  if (table === 'infix' && key === 'in' && fn !== undefined) {
    return (p, left, op) => {
      const dot = p.peek();
      if (op.value === 'in' && dot.value === '.' && dot.start === op.end) {
        op.type = 'ident';
        p.reset({ pos: p.pos - 1, wildcardCount: p.wildcardCount });
        return left;
      }
      return fn(p, left, op);
    };
  }
  if (table !== 'literal' || fn === undefined || !KEYWORD_REF_LITERALS.has(key)) return fn;
  return (p, start) => (p.peek().value === '.' && p.peek().start === start.end
    ? keywordRefLiteral(p, start)
    : fn(p, start));
};

/** Registers the evaluator of AST nodes of `kind`. */
export const defineNode = (kind, evaluate) => define('node', kind, evaluate);

/** The evaluator of `kind`, or undefined. */
export const nodeOf = (kind) => {
  const fn = read('node', kind);
  if (kind === 'Ref' && fn !== undefined) {
    const obj = read('rule', 'object');
    if (obj !== null && typeof obj === 'object' && typeof obj.wrapRef === 'function') {
      return obj.wrapRef(fn);
    }
  }
  return fn;
};

/** Registers the matcher of terms of `kind` against a known value. */
export const defineMatch = (kind, match) => define('match', kind, match);

/** The matcher of `kind`, or undefined (core/eval.js match() then evaluates the term and compares). */
export const matchOf = (kind) => read('match', kind);

function catalogued(name) {
  if (catalogueEntry(name) === undefined) throw new InternalError(`builtin ${name} is not in the catalogue`);
}

/** Registers the evaluator of the builtin `name` as a special: it binds variables, so it sees the call's terms. */
export function defineSpecial(name, evaluate) {
  catalogued(name);
  if (read('builtin', name) !== undefined) throw new InternalError(`builtin ${name} is defined twice`);
  define('special', name, evaluate);
}

/** The special evaluator of the builtin `name`, or undefined. */
export const specialOf = (name) => read('special', name);

/** Registers the implementation of the builtin `name`: {fn} (a value function) or {relation} (a generator). */
export function defineBuiltin(name, impl) {
  catalogued(name);
  const forms = ['fn', 'relation'].filter((k) => impl?.[k] !== undefined);
  if (forms.length !== 1) throw new InternalError(`builtin ${name} needs exactly one of fn, relation`);
  if (read('special', name) !== undefined) throw new InternalError(`builtin ${name} is defined twice`);
  define('builtin', name, Object.freeze({ ...impl }));
}

/** The implementation of the builtin `name`, or undefined. */
export const builtinOf = (name) => read('builtin', name);

/** Registers the evaluator of rule sets of `kind`. */
export const defineRule = (kind, evaluator) => define('rule', kind, evaluator);

/** The evaluator of rule sets of `kind`, or undefined. */
export const ruleOf = (kind) => read('rule', kind);

/** Registers the hook `name`, one of extent, merge, with-function. */
export function defineHook(name, fn) {
  if (!HOOKS.includes(name)) throw new InternalError(`no hook ${name}`);
  define('hook', name, fn);
}

/** The hook `name`, or undefined. */
export const hookOf = (name) => read('hook', name);

/** Registers the compile stage `name`, a name of STAGES. */
export function defineStage(name, stage) {
  if (!STAGES.includes(name)) throw new InternalError(`no compile stage ${name}`);
  define('stage', name, stage);
}

/** The compile stage `name`, or undefined. */
export const stageOf = (name) => read('stage', name);

/** Every entry of every table, as [table, key, entry], in table order then registration order. */
export function registryEntries() {
  return TABLES.flatMap((t) => [...tables.get(t)].map(([key, entry]) => [t, key, entry]));
}
