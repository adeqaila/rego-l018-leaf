// L018-ref-heads: general ref heads (DESIGN.md "Rules and documents"). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (module, query = 'data.test.p', extra = {}) => rego({ modules: [module], query, ...extra });
const value = (module, query, extra) => JSON.parse(run(module, query, extra))[0]?.expressions[0].value;

test('a variable segment keys the object, the last segment holds the value', () => {
  const m = 'package test\np[q].r := 0 if { q := "a" }\np[q].r := 1 if { q := "b" }';
  assert.deepEqual(value(m), { a: { r: 0 }, b: { r: 1 } });
});

test('two dynamic segments nest, contains makes a set at the end', () => {
  const m = 'package test\np[q][s] contains i if { q := "a"; s := "r"; i := 1 }\np[q][s] contains i if { q := "a"; s := "r"; i := 2 }';
  assert.deepEqual(value(m), { a: { r: [1, 2] } });
});

test('a bare head is true at the end of the path', () => {
  assert.deepEqual(value('package test\np[q].r if { q := "a" }'), { a: { r: true } });
});

test('the segment may come from input', () => {
  const m = 'package test\np[input.x].r := 1';
  assert.deepEqual(value(m, 'data.test.p', { input: '{"x":"a"}' }), { a: { r: 1 } });
});

test('no answer is undefined, not an empty object', () => {
  assert.equal(run('package test\np[q].r := 1 if { q := "a"; false }'), '[]');
});

test('child documents merge beside generated keys and union with contains sets', () => {
  const m = 'package test\np[q] contains "x" if { q := "a" }\np.a contains "y"\np.b.r := 3';
  assert.deepEqual(value(m), { a: ['x', 'y'], b: { r: 3 } });
});

test('a child key inside a generated place merges, inside a whole value conflicts', () => {
  assert.deepEqual(
    value('package test\np[q].r.s := 1 if { q := "a" }\np.a.t := 9'),
    { a: { r: { s: 1 }, t: 9 } },
  );
  assert.throws(
    () => run('package test\np[q].r := {"s": 1} if { q := "a" }\np.a.r.t := 9'),
    (err) => err.code === 'eval_conflict_error' && err.message === 'object keys must be unique',
  );
});

test('two answers giving one place different values conflict', () => {
  assert.throws(
    () => run('package test\np[q].r := 1 if { q := "a" }\np[q].r := 2 if { q := "a" }'),
    (err) => err.code === 'eval_conflict_error',
  );
});

test('a builtin error drops its answer unless strict', () => {
  const m = 'package test\np[q].r := 1 if { q := "a" }\np[q].r := 2 if { q := "b"; x := 1 / 0 }';
  assert.deepEqual(value(m), { a: { r: 1 } });
  assert.throws(() => run(m, 'data.test.p', { strict: true }), (err) => err.code === 'eval_builtin_error');
});

test('reading its own value is the recursion error', () => {
  assert.throws(
    () => run('package test\np[q].r := data.test.p.a.r if { q := "a" }'),
    (err) => err.code === 'rego_recursion_error',
  );
});

test('a keyword before a dot is a name in a head, a body and a term', () => {
  const m = 'package test\ntrue.foo contains "a"\nsome.foo contains "b"\np := true.foo\nq if { some.foo == {"b"} }';
  assert.deepEqual(value(m, 'data.test'), { true: { foo: ['a'] }, some: { foo: ['b'] }, p: ['a'], q: true });
});

test('an in head after a contains rule is a name, membership stays the operator', () => {
  const m = 'package test\nin.foo contains "a"\nin.foo contains "c" if { true }\np := in.foo';
  assert.deepEqual(value(m, 'data.test'), { in: { foo: ['a', 'c'] }, p: ['a', 'c'] });
  // `x in in.foo`: the first `in` stays membership, the second is the ref head's name.
  assert.equal(value('package test\nin.foo contains "a"\np if { "a" in in.foo }'), true);
});

test('equal number keys are one key, first spelling stands', () => {
  const m = 'package test\np[q].r := 1 if { q := 1.0 }\np[q].r := 1 if { q := 1 }';
  assert.deepEqual(value(m), { '1.0': { r: 1 } });
});
