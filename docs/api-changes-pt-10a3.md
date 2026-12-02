# API Changes — PT-10a3

The approved-values list and P7: every written time or retention value
is the owner's (ADR-0214, section "Built in PT-10a3"). Production
readiness, part 2. **No API change**: no route, request, response,
stored value, setting, permission or migration changes, and no
application code. What changes is the policy engine, its lists, the
preflight and one step of CI's `infrastructure` job. Nothing is
applied, deployed or pushed. The repository keeps no OpenAPI file;
this summary is the change record.

## The owner's list

`infra/approved-values.json` is `[]`: the code plans no time, retry,
backup, retention or lifecycle value yet. Each later PR that writes
one adds its entry with the owner's answer cited from its own ADR.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
reads the provider's schema and refuses, as **P7**:

- a schema field of an allowlisted type missing from the generated
  `infra/policy/schema-fields.json`, or listed there and gone;
- a field the widened name lint flags that is classified in neither
  `time-fields.json` nor, with a reason, `not-time.json`;
- a time field written, or planned not null, with no entry;
- a `value` entry not written as its constant in the resource block,
  or not planned as listed; an `absent` or `fixed` entry written;
- a stale entry; an entry whose cited lines do not hold its id and,
  outside the id, its value as a token of its own, or cite a
  proposal; a field listed twice (one id may name several fields); an
  entry of any other shape;
- a `timeouts` block, written or planned.

**P1** also refuses an API planned with `disable_on_destroy` other
than `false`, and one with no planned values, such as a destroy.
`--fields <schema.json>` prints the field list. With one file named it
exits 2; a schema it cannot read is refused with one fixed line.

To regenerate the list after a provider upgrade, from the plan of
`docs/api-changes-pt-10a1.md`:

```bash
tofu providers schema -json > schema.json
node <repository>/infra/policy/check-plan.ts --fields schema.json \
  > fields.json
```

then review `fields.json` and copy it over
`infra/policy/schema-fields.json`.

## The preflight

No root file (the `.tf` files, the lock file and
`ci-fixture.tfvars`) may hold a template or heredoc anywhere in its
text, comments included: any `${` (also `$${` and `${~`), `%{` (also
`%%{`), `~}` or `<<` is refused as a template interpolation, a
template directive, a template strip marker or a heredoc. So no
quoted string spans lines; a code line ending inside a string is
still refused, as a second guard. A `location` or `region` key
spelled with a `\u` or `\U` escape or parentheses must hold the
text `var.region` alone, on one line or across lines HCL reads as one
(an open `(`). A code line starting with `=>` is refused as "a for
expression's => not on its key's line", so a for expression's key
and its arrow share a line, where the key is read. An iterator named
`var` (`for var`, `for k, var` with any key name, also across lines,
or `iterator = var`) is refused, since `var.region` inside it is the
iterator's. Not read: a key computed by an expression, such as
`(local.k)`, `lower("LOCATION")`, `zipmap`, `jsondecode`, an index,
a conditional or a for expression's key iterator (TODO).

## The CI job

**Check the policies** mounts the schema CI already writes and passes
it to each run; its limit stays 3 minutes. A second fragment,
`tests/infra/negative/timeouts.tf.fragment`, must be refused by P7
alone. Still 11 checks.

## Tests

- `tests/infra/policy.test.ts`: each P7 refusal above on the good plan
  with one change; the field list equals the schema fixture's
  (`tests/infra/fixtures/schema-good.json`, the real schema cut to
  `google_project_service`, its description fields dropped); the lint
  flags each name of the plan and the security review; P1 refuses
  `disable_on_destroy` true and null, and a destroy; the CLI's
  `--fields` output is the committed list.
- `tests/infra/preflight.test.ts`: a key spelled with an escape or
  parentheses, on one line and across an open `(`, is refused; each
  template and heredoc form is refused by kind (both rechecks' cases,
  the `#` and `//` cases, `$${`, `%{`, `%%{`, heredocs with and
  without a strip marker, a `${` in a comment), with a line ending
  inside a string where one does, and a template in the fixture or
  the lock file; a for expression's key apart from its `=>` (key
  alone on its line, key then `=>` on the next, a parenthesised key
  with a comment line before `=>`, an escaped key) and each iterator
  named `var` are refused; an escaped key holding
  `var.region`, an escaped `\u0024{`, a call spanning lines and code
  spanning lines whose every line closes its strings pass.
- `tests/container-images.test.ts`: the step's new lines, word for
  word.
