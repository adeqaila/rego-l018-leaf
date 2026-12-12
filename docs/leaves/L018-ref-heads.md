# L018-ref-heads

General ref heads: `p.q[x].r := v`, `p[x][y] contains z`, variables anywhere in a head
(DESIGN.md "Rules and documents").

A ref rule set stands at the ground prefix of its rules' heads (`p[q].r` in `package test`
stands at `test.p`). Every answer of a rule's body puts one entry at the full head path under
that prefix: the dynamic segments are object keys, an assignment — or a bare head's `true` —
is the value at the end of the path, and a `contains` head makes the end of the path a set of
its key values. Head terms are read in the shared head order (dynamic terms first), so a
segment may be a variable the body binds, an `input` ref, a call, or a collection.

Answers and rules merge into one object. The documents of child rule-tree nodes merge in
beside the generated keys: a child document may fill an empty place, agree with a whole value
already there, union with a `contains` set, or merge key by key into places head segments
made. Two different values for one place, or a value injected inside another rule's whole
value, are `eval_conflict_error` (`object keys must be unique`). No answer at all and no child
document is undefined. A builtin error drops its answer unless strict builtin errors are on;
reading the rule set's own value is the recursion error.

A keyword right before `.` is a name, not the keyword: `true.foo`, `some.foo`, `not.foo`
parse as refs in heads, bodies and terms. The five keywords whose rule-head form the parser
core intercepts before a dot can be seen — `default`, `else`, `import`, and a following rule
headed `if` or `in` after a bodyless rule — still fail to parse; that interception is in
`src/parser/` (L003-parser), outside this leaf's owned paths and `src/core/**`.
