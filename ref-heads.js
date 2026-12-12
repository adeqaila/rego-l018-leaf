// L018-ref-heads: General ref heads: `p.q[x].r := v`, `p[x][y] contains z`, variables anywhere in a head
// (DESIGN.md "Rules and documents"). A ref rule set stands at the ground prefix of its rules' heads; every
// answer of a rule's body puts one entry at the full head path under that prefix: the dynamic segments are
// object keys, an assignment (or a bare head's `true`) is the value at the end of the path, and a `contains`
// head makes the end of the path a set of its key values. Answers and rules merge into one object, the
// documents of child rule-tree nodes merge in beside them, and two different values for one place — or a
// value injected inside another rule's whole value — are OPA's eval_conflict_error. No answer at all, and no
// child document, is undefined.

import { treeNodeAt } from '../compiler/modules.js';
import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody } from '../core/eval.js';
import { defineRule, defineSyntax } from '../core/registry.js';
import { headValues } from '../core/rule-values.js';
import { refPathText } from '../core/text.js';
import { equal, isObject, isSet, keyOf, objectOf, setOf } from '../core/value.js';
import { nodeDocument } from '../eval/eval/rules.js';

// Rule sets being computed under each context, in entry order: re-entering one is the recursion error.
const computing = new WeakMap();

const conflict = () => regoError(CODES.evalConflict, 'object keys must be unique');

// One place in the object being built: the keys below it that head segments made, and the leaf a rule or a
// child document put exactly here — a whole value, or the members of a `contains` set.
const place = () => ({ below: new Map(), leaf: null });

function childPlace(node, key) {
  const id = keyOf(key);
  let entry = node.below.get(id);
  if (entry === undefined) {
    entry = [key, place()];
    node.below.set(id, entry);
  }
  return entry[1];
}

// Puts `leaf` ({value} or {members}) at the end of `path` under `root`, making places for the segments.
function insert(root, path, leaf) {
  let node = root;
  for (const key of path) {
    if (node.leaf !== null) throw conflict();
    node = childPlace(node, key);
  }
  if (node.below.size > 0) throw conflict();
  if (node.leaf === null) {
    node.leaf = leaf;
    return;
  }
  if ('members' in node.leaf && 'members' in leaf) node.leaf.members.push(...leaf.members);
  else if ('value' in node.leaf && 'value' in leaf && equal(node.leaf.value, leaf.value)) return;
  else throw conflict();
}

// Merges a child node's whole document into the place for its key. A document may fill an empty place, agree
// with a whole value already there, union with a `contains` set, or merge key by key into places head
// segments made; anything else would inject into a rule's value, which OPA refuses.
function mergeDocument(node, doc) {
  if (node.leaf !== null) {
    if ('members' in node.leaf && isSet(doc)) node.leaf.members.push(...doc.values());
    else if ('value' in node.leaf && equal(node.leaf.value, doc)) return;
    else throw conflict();
    return;
  }
  if (node.below.size === 0) {
    node.leaf = isSet(doc) ? { members: [...doc.values()] } : { value: doc };
    return;
  }
  if (!isObject(doc)) throw conflict();
  for (const [key, value] of doc.entries()) mergeDocument(childPlace(node, key), value);
}

function materialize(node) {
  if (node.leaf !== null) {
    return 'members' in node.leaf ? setOf(node.leaf.members) : node.leaf.value;
  }
  if (node.below.size === 0) return undefined;
  return objectOf([...node.below.values()].map(([key, below]) => [key, materialize(below)]));
}

// The head segments after the ground prefix: the part of the path this rule set's object is keyed by.
function dynamicPath(rule) {
  const path = rule.ref.path;
  let at = 0;
  while (at < path.length && path[at].kind === 'Scalar') at += 1;
  return path.slice(at);
}

const isBuiltinError = (err) => err instanceof RegoError
  && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);

// A builtin's failure inside one answer makes that answer undefined, not the rule set: what was collected
// before it stands and the rest still runs, unless strict builtin errors stop the query.
function guarded(ctx, run) {
  try {
    run();
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    ctx.builtinErrors.push(err);
    if (ctx.strict) throw err;
  }
}

function collectRule(rule, ctx, root) {
  const segments = dynamicPath(rule);
  const contains = (rule.kind === 'ref' || rule.kind === 'set') && rule.key !== null;
  const leafTerm = contains ? rule.key : rule.value;
  const terms = leafTerm === null ? segments : [...segments, leafTerm];
  guarded(ctx, () => {
    for (const env of evalBody(rule.body, Env.of(ctx))) {
      guarded(ctx, () => {
        for (const values of headValues(terms, env)) {
          const path = values.slice(0, segments.length);
          const leaf = contains
            ? { members: [values[segments.length]] }
            : { value: leafTerm === null ? true : values[segments.length] };
          insert(root, path, leaf);
        }
      });
    }
  });
}

function refValue(rs, ctx) {
  const active = computing.get(ctx) ?? new Map();
  computing.set(ctx, active);
  if (active.has(rs)) {
    const entered = [...active.keys()];
    const cycle = entered.slice(entered.indexOf(rs)).concat(rs)
      .map((s) => refPathText(s.path)).join(' -> ');
    throw regoError(CODES.recursion, `rule ${refPathText(rs.path)} is recursive: ${cycle}`);
  }
  active.set(rs, true);
  try {
    const root = place();
    for (const rule of rs.rules) {
      if (rule.args === null) collectRule(rule, ctx, root);
    }
    const node = treeNodeAt(ctx.program.tree, rs.path);
    if (node !== undefined) {
      for (const child of node.children.values()) {
        const doc = nodeDocument(child, ctx);
        if (doc !== undefined) mergeDocument(childPlace(root, child.key), doc);
      }
    }
    return materialize(root);
  } finally {
    active.delete(rs);
  }
}

// `true.foo`, `false.foo`, `null.foo`: a keyword scalar right before `.` is a ref head's name, not the
// scalar (DESIGN.md "The grammar's edges"). The parser core reads the scalar first and hands the `.` here as
// the tightest infix; anything but that one shape is the parse error it was before.
function parseKeywordDot(p, left, dot) {
  const prev = p.peek(-2);
  const seg = p.peek();
  const keyword = left.kind === 'Scalar' && ['true', 'false', 'null'].includes(left.text);
  if (!keyword || prev === undefined || dot.start !== prev.end || !p.adjacent()
    || (seg.type !== 'ident' && seg.type !== 'keyword')) {
    p.fail('unexpected token "."');
  }
  p.next();
  const ref = {
    kind: 'Ref',
    text: `${left.text}.${seg.text}`,
    head: { kind: 'Var', name: left.text, text: left.text },
    path: [{ kind: 'Scalar', value: seg.value, text: seg.text }],
  };
  return p.parseRef(ref);
}

defineSyntax('infix', '.', parseKeywordDot);
defineRule('ref', { value: refValue });
