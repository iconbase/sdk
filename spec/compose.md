# Composition expressions — the specification

The **primary** way to say how a composed icon comes out. One line of text: **an expression says
how an icon is composed**, and the URL is that expression.

The older form (`/draw/<kind>?<params>`) still works — see §7.

- An expression is one segment of a path: no spaces, no `?` `&` `;` — and in a URL the `#` of a
  style suffix is written `%23`
- The same expression always produces the same image

> 中文版:[compose.zh.md](compose.zh.md)

## 1. The notation

| Notation | Meaning |
| --- | --- |
| `cat:concept` | An icon id (one of the library's) |
| `( … )` | Grouping |
| `[ … ]` | **Put inside** — the right side is looked up as an icon first, and is text if there is no such icon |
| `{ … }` | **Forced text** |
| `@id` | **Forced icon** |
| `#(style)` | **Style** — this icon in that palette (`aws:ecs#(macaron)`) |
| `^` `^^` `_` `__` | A badge: upper right / upper left / lower right / lower left |
| `--` `\|\|` | Layout: side by side / stacked |
| `tri:(…)(…)(…)` | **Box**: three shapes as a triangle (one on top, two below) |
| `square:(…)(…)(…)(…)` | **Box**: four shapes as a square (two by two) |

## 2. The grammar

```ebnf
expr    ::= term ( rel term )*
rel     ::= '||' | '--' | inside
inside  ::= '[' expr ']' | '{' text '}'
term    ::= atom corner*
atom    ::= '(' expr ')' | id | text
text    ::= '{' text_body '}'
corner  ::= ( '^^' | '__' | '^' | '_' ) leaf
leaf    ::= text | '@' id | id
id      ::= category ':' concept
```

A word is read whole — `^` and `_` inside it are only read as badges when the word is **not**
an icon in the library. The parser hands the word over as it is; the compiler, which knows the
library, decides.

**Binding and precedence**, tightest first:

1. A badge attaches to the **atom right before it** (`a^b` puts the badge on `b`)
2. `inside` (`a[b]`)
3. The layouts `--` and `||` (loosest)

So a badge on a whole group needs brackets: `(a[b])^1`. In `a[b]^1` the badge is on `b`.

**How a leaf is typed** — the general rule:

| Leaf | Meaning |
| --- | --- |
| `{…}` | Forced text |
| `@id` | Forced icon |
| Anything else (a bare word) | **Looked up as an icon first** — if the library has it, it is an icon; if not, it is text |

So `a--infra:server` puts an icon on the right, `a--hello` puts the text "hello" there, and
`a--{infra:server}` puts the text "infra:server" there.

**The icon comes first, always.** A word is looked up as an icon *before* it is read as
base-plus-badge — so `aws:ecs_1` is the icon `aws:ecs_1` if the library has one, and only
becomes `aws:ecs` with a badge when it does not. Write `aws:ecs_{1}` to be explicit about the
badge.

**A badge can hold an icon**, and does not need the `@`: `a^noto:1st-place-medal` is a badge
showing that icon (the rule above decides it). `{noto:1st-place-medal}` would be the text
instead.

**A group can carry a badge**: `(a[b])^1` is the composed `a[b]` with a badge.

**A style belongs to one icon**: `aws:ecs#(macaron)` is that icon in the macaron palette.
Different parts may use different styles; the ones without a style use the global one
(`?palette=`).

## 3. The semantics

Every expression reduces to one of the engine's kinds plus parameters. **No kind changed** — the
expression is sugar.

| Expression | Kind | Parameters |
| --- | --- | --- |
| `id` | `icon` | `icon=id` |
| `id^leaf` | `badge` | `icon=id`, `ru=leaf` (upper right) |
| `id^^leaf` | `badge` | `icon=id`, `lu=leaf` (upper left) |
| `id_leaf` | `badge` | `icon=id`, `rl=leaf` (lower right) |
| `id__leaf` | `badge` | `icon=id`, `ll=leaf` (lower left) |
| `frame{text}` | `in` | `icon=frame`, `text=text` |
| `frame[icon]` | `in` | `icon=frame`, `in=icon` |
| `a--b` (two icons) | `stack` | `icons=a,b`, `layout=h` |
| `a\|\|b` (two icons) | `stack` | `icons=a,b`, `layout=v` |
| `a--{text}` | `icon-text` | `icon=a`, `text=text` |
| `{text}--a` | `text-icon` | `icon=a`, `text=text` |
| `a\|\|{text}` | `icon-text-v` | `icon=a`, `text=text` |

**The middle slot** (frame or not):

- The outer icon is a **frame or base** (it declares a content area, `data-inner`)
  → the content goes into that area (the `in` kind)
- The outer icon is anything else → the content is pressed into the middle (the `c` badge, with
  a bubble behind it)

In one sentence: **frames take content inside, everything else takes it in the middle.**

**How many icons stack**: `--` and `||` take up to five (the engine's stack went from a fixed
two to two to five).

**Badge content**: text or an icon — the general rule decides which, so `@id` is not needed
(`a^noto:1st-place-medal` is a badge showing that icon). A badge can only sit on an icon, never
on text.
**One badge per corner** — the same notation twice is an error (`a^1^2`).

**Nesting**: a bracketed expression is composed first and then used as the icon
(`(a[b])^1` puts a badge on the result of composing `a` and `b`).

## 4. Validation

Four checks run before parsing:

| | Limit | Why |
| --- | --- | --- |
| Characters | Only `a-z 0-9 : - _ ^ [ ] { } ( ) \| @ . + =` and percent-encoding; `#` only inside a style suffix | Everything else means something else to a URL, a proxy or a cache (`?` `&` `;` smuggle parameters) |
| Length | ≤ 300 characters | A long expression is a denial-of-service vector |
| Depth | ≤ 8 levels | The parser recurses; deep nesting blows the stack |
| Notation | One badge per corner; the id must be in the library | See §5 |

**Decoding happens once** — the parser decodes each token as it reads it (the URL layer must not
decode the whole segment first). That way `%20` and `%3A` reach the parser as they are, a colon
inside text stays a colon, and double decoding has nowhere to happen.

## 5. What is an error, and what is said

| Case | Message |
| --- | --- |
| No icon in the expression | `表达式里至少要有一枚图标` |
| Unclosed bracket | `括号没合上:…` |
| The same corner twice | `一角一枚:…` |
| Not a frame icon | The engine's own: 「不是框型/底座图标」 |
| An id that is not in the library (with a colon) | **It becomes text** (the general rule: no icon means text) — you can see it at once |
| Two things that cannot be laid out together | `这两种排不了:…` |

**A mistyped id does not fail** — it turns into a piece of text. That is part of the general
rule.

## 6. The conformance cases

`spec/compose-vectors.json` — expressions and the kind and parameters they must reduce to. Both
implementations (TypeScript and Rust) run the same file: that is the only guarantee that one
set of rules does not drift between them.

```json
{ "expr": "infra:server^2", "kind": "badge", "params": { "icon": "infra:server", "ru": "2" } }
```

## 7. The relation to the old form

| | Old form | Expression |
| --- | --- | --- |
| Shape | `/draw/badge?icon=infra:server&rl=2` | `/draw/infra:server^2` |
| Parameters | Query string | One segment of the path |
| The kind | Written out | **Read off the structure** |
| A composed id | `infra:server?rl=2` | `infra:server^2` |

**The id of a composed icon is that expression** — `infra:server^2` is not just an address, it is
the name of the icon: it works as the base of another composition, it fits in `ids=`, it goes
anywhere a key goes.

The old form is a **compatibility layer**, recorded here and nowhere else (addresses already in
use do not break), but:

- **New addresses, the documentation and the prompts for agents all use expressions**
- `/draw/<kind>?<params>` and `/draw/<expression>` share one path — an expression holds at
  least one icon, so it always contains a colon, while a kind is one of a few fixed words: they
  never collide
- Style parameters (`theme=` `scale=` `ink=` `px=`) still travel in the query string — the
  expression has no `?` and no `&`, so nothing can be smuggled through it

## 8. Examples

```
infra:server                    one icon
infra:server^2                  a badge on the upper right
infra:server^@aws:ec2           the badge is an icon
infra:server_2                  a badge on the lower right
infra:server^^2                 a badge on the upper left
infra:server__2                 a badge on the lower left
(frame:whiteboard)[infra:api]   an icon inside a frame
frame:whiteboard{Hello}         text inside a frame
infra:server{API}               not a frame icon → text in the middle
infra:server--aws:ec2           side by side
infra:server||aws:ec2           stacked
infra:server--{prod}            text on the right
{prod}--infra:server            text on the left
infra:server||{prod}            text below
(infra:server[aws:ec2])^NEW     a badge on the composed result
infra:server--aws:ec2--infra:api   three in a row
infra:server^noto:1st-place-medal  a badge that is an icon
aws:ecs#(macaron)               that icon in the macaron palette
infra:server#(macaron)^2        that icon in that palette, with a badge
tri:(dev:architecture)(infra:server)(common:lock)   three as a triangle
square:(infra:server)(infra:api)(infra:disk)(infra:db)  four as a square
```
