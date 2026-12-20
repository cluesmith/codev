# The Work and Attention views, for another page

`@cluesmith/codev` ships the Work and Attention views of Tower's dashboard as a built folder,
`workspace-views/`, so another page can show the same Attention widget instead of copying it. This
file ships in that folder as its `README.md`; its source is `docs/workspace-views.md` in the Codev
repository.

```ts
import { DecisionsView, DecisionCard, DecisionsHostProvider } from '@cluesmith/codev/workspace-views/index.js';
import type { DecisionsViewHost } from '@cluesmith/codev/workspace-views/host.js';
import '@cluesmith/codev/workspace-views/styles.css';
import '@cluesmith/codev/workspace-views/default-theme.css';
```

The package has no `exports` map, so these are plain file paths. The folder is ES modules with a
`.d.ts` beside each entry. It bundles everything the views run (the markdown renderer, DOMPurify,
the builder helpers) except React and React DOM, which stay your page's own copy (`^19`). Its
declarations carry the shapes they name, so a consumer type-checks with only React's types
installed. The folder has the version of the `@cluesmith/codev` it ships in.

## What installing brings

`@cluesmith/codev` is the Codev CLI. Installing it for the views also installs the CLI's
dependencies, native ones included (`better-sqlite3`, `node-pty`), and runs install scripts:

- the package's `preinstall` stops an install on native Windows when the Node version has no
  prebuilt native binaries; it does nothing on any other platform;
- the package's `postinstall` restores the executable bit on the CLI's own shell scripts and
  `node-pty`'s helper, checks on native Windows that the native modules load, and prints a notice
  when `~/.codev` holds settings under retired names. It writes nothing outside the installed
  packages;
- the native dependencies' own scripts fetch or build their binaries.

None of this is needed for the views. They work when installed with scripts off
(`npm install --ignore-scripts`), and the release checks install them exactly that way. React and
React DOM are optional peer dependencies of the package: a CLI install installs no React and warns
about none; a page that uses the views brings its own.

## Browser only

The views render only in a browser: the DOM is what parses and sanitizes each item's markdown.
Importing them needs no DOM, so a server build can import them; rendering one on a server throws
an error that says the views must be mounted on the client, rather than showing the markdown
unsanitized or an empty card. In a server-rendering framework, render them from a client component
that is not rendered on the server: use the framework's way of loading a component without server
rendering, or mount the views only after the component reaches the browser:

```tsx
const [inBrowser, setInBrowser] = useState(false);
useEffect(() => setInBrowser(true), []);
return inBrowser ? <DecisionsView host={host} isActive /> : null;
```

## The host

The views fetch nothing, store nothing and read no location: everything they read or do goes
through a host object your page implements (`DecisionsViewHost`, `WorkViewHost`; see `host.d.ts`).
`host.js` also exports, as types, the shapes of the routes below.

- `DecisionsView` takes the host as a prop. Pass the same host object on every render.
- `DecisionCard` shows one item outside the view (a page listing items from several workspaces);
  render it inside a `DecisionsHostProvider` with its own `useRulingState` store per document.
- A control renders only when the host provides its action, so a host without `openExternal`
  shows links in items as inert text, one without `showImage` does not enlarge images, and one
  without `ask` shows no `Ask its architect` and no box to ask an item's architect a question (the
  questions and answers already on it still show).

**Ruling.** `rule(request)` answers a `DecisionRuleResult` (Issue #2431): the document re-read after
the write; a refusal, whose reason the card shows under its words, keeping the word and note; an
`error`, for a failure known to have sent nothing, shown the same way; or
`{ kind: 'not-known', message }`, when the request may have reached Tower but no answer that can be
read came back (the connection dropped, or the body was neither the document nor a refusal). On
`not-known`, a `rule` that throws, or no answer within 30 seconds, the card says it is not known
whether the word was sent, with the host's `message` under that when it is not empty, and offers
Read again, which calls `read()` and never `rule()`. Answer `error` only when nothing can have been
sent. A host typed to return only the document, a refusal or an error compiles and works unchanged.
A page that shows cards outside the view hears of each ruling done through `useRulingState`'s optional
sixth argument, `{ onRulingDone }`, called once per commit with what was sent; `doneLine(sent, waiting)`
says it in the view's words (`Sent “wait”. 2 wait on you.`), and `nextFocusKey` and `focusIsFree`
choose where the focus goes, as the view does for its own list.

**Requests.** A Tower that takes requests carries, in its document, the workspace's open requests to
its `main` architect (`document.requests`). One `main` has answered waits on the owner: it is in the
view's waiting count and in a Requests group above the items. So is one whose message was dismissed
before `main` got it: the owner asks again, or ends it. One `main` is still answering is not
(#2295): the view counts it as responding, beside the waiting count ("1 waiting · 1 responding", each
only when it is not zero), and shows it in a Responding group below the items, saying "main is
responding". A host has nothing to do for this: the view counts what the document carries. Three host members,
all optional, act on requests:

- `sendRequest(body)` sends the owner's new request (`{ text, requestId }`) or a reply on one
  (`{ id, text, requestId }`). With it the view shows the form at its top, "Ask <workspace>'s main
  architect", and a reply box on each request.
- `endRequest(id)` ends a request. With it each request shows Done.
- `trackRequest(body)` tracks one (`{ id, answers }`). With it each open request shows Track, beside
  Done. The view fills `answers`, the number of answers it was showing, so pass the body on as it is.

Each answers a `DecisionRequestResult`: `{ kind: 'requests', id, requests }` with the workspace's
requests as Tower now has them, or a refusal or an error, as `rule` does. A host without them
shows the requests read-only: their threads, no form, no reply box, no buttons. So a host written
before them keeps working unchanged, and a Tower whose document has no `requests` shows neither the
form nor the group.

**Tracking.** A request the owner tracks is set aside: Tower moves it from `requests.open` to
`requests.tracked` until an architect answers it again, and it is never in both. The view shows those in a
collapsed Tracking group at its end, below Responding and above History (or Closed), each with its thread, reply box and Done, and
counts them nowhere else: neither as waiting nor as responding. One answered since is back in `open` with `trackedAt` set (an ISO-8601 time), and its card says
"Tracked". `requests.tracked` is `[]` when there are none and absent from a Tower older than Track;
the view then shows no Track and no group, whatever the host can send. A page that reads only
`requests.open` goes on working: it shows no request that is set aside, and its counts are right.

A page that shows cards outside the view (several workspaces' items in one list) keeps the replies
on a workspace's requests in the same `useRulingState` store as its items, through its optional
fifth argument, `{ requests, onRequests }`: the workspace's requests as last read (null while
none are read), and where to put the requests an action returns. A store called with four arguments
keeps nothing of requests, as before. A request needs no decisions file, so a store given the
requests keeps a reply when its `gone` is `'file-missing'`, and holds it only when the request
leaves them or `gone` is `'workspace-stopped'`. `RequestForm`, `useRequestForm` and `RequestCard`
are exported for such a page, with `requestTitle` (the first line of a request's first words) and
`waitsOnOwner` (its last word is the architect's, or its architect never got it), which name and count a request as the view does;
its opposite `isResponding` and `respondingLabel("main")` ("main is responding"); and
`attentionCounts({ waiting, stuck, responding })` ("1 waiting · 1 responding"; null with none to say;
`stuck` may be left out), with the short form `attentionCountsShort` for a menu, which say the counts
in the view's words.
Give `RequestCard` the `aside` prop for a request from `requests.tracked`: it then offers no Track.

**On ice.** The owner can set an open item aside without answering it (Spec 2496): parked, until a day or
until they say. Each item from a Tower that keeps ice carries `onIce`: `{ since, until }` (ISO-8601 times,
`until` null for "until the owner says") while it is on ice, else `null`; a Tower older than ice sends no
`onIce`. An item on ice waits on nobody: `isDecisionWaiting` (and so every count the view says) leaves it
out, and `isDecisionOnIce` says whether one is. Two host members, both optional, act on it:

- `iceItems(body)` puts items on ice (`{ ids, until? }`, `until` an instant in the future), all or none.
- `uniceItems(body)` brings them back (`{ ids }`).

Each answers a `DecisionRulingResult` with the document, as `rule` does. With both, and from a Tower whose
items carry `onIce`, a card that waits on the owner shows Put on ice and until… (a day field in place), a
card on ice shows since and until when and Bring back, the view shows Put on ice… above its item groups
(all open items, or one architect's, until I say or a day), and its items on ice leave their kind groups for
a collapsed On ice group directly above Tracking, each row opening to its card, from which it can still be
answered or asked about. Without them no control shows, and the items on ice are still listed under On ice,
uncounted, with no Bring back; an older Tower's items are never on ice. A page with its own list takes `OnIceGroup`,
`IceManyForm` (the batch's choices without a frame), `iceManyChoices`, `iceManyRequest`, `iceWhen`,
`untilOfDay` and `offersIce` from the package, and a store's handlers carry `ice` while the host has both
members.

**History.** Two host members, both optional, show what has ended in the workspace (Spec 2338):

- `history(q)` reads the workspace's History: the latest topics when `q` is empty, else those holding
  every word of `q`, newest first, at most fifty (`DECISIONS_HISTORY_LIMIT`). It answers a
  `DecisionHistoryResult`: `{ kind: 'topics', topics, more }`, `more` when there were more than those
  given; or a refusal or an error, as `rule` does. The view never sends a `q` longer than 200 characters
  (`DECISIONS_HISTORY_QUERY_MAX`).
- `historyTopic(key)` reads one topic's card, by the `key` an answer of `history` gave it. It answers a
  `DecisionHistoryTopicResult`: `{ kind: 'topic', topic }`, or a refusal or an error.

A host with both shows a collapsed History group at the view's very end, where the Closed list was: the
workspace's last fifty ruled items and ended requests, newest first, then the lines of `## Ruled` Tower's
record does not hold; each topic opens in place to the card it had, read-only; one box at its top
searches every topic on Tower, not only the fifty, and the rows narrow to the matches as the owner types. The group reads only
while it is open, counts nothing, and is closed on every load. A host with neither, or with one alone,
shows `## Ruled` as written under Closed, as before, so a host written before them keeps working
unchanged. A host that reads a Tower passes the two to `GET api/decisions/history` (below).

**Stuck terminals.** A Tower that judges them (Spec 2294) carries, in its document, the workspace's
terminals that cannot go on without a person (`document.stuck`, each a `StuckTerminal`): one at a
dialog, one whose agent asks permission, one whose messages have been held too long. The view lists
them in a Stuck group above every other group, oldest first, each with its agent, how long, why, what
to do there and how many messages are held for it, and counts them beside the waiting count, never in
it ("3 waiting · 2 stuck · 1 responding"). An item appears and goes by itself, so it has no ruling
box and no dismiss. `why` and `action` are Tower's words, as plain text; the view never reads them as
markup, and a page that shows them elsewhere must not either. One host member, optional, acts on them:

- `openSession(terminal)` shows that agent's session, where a person can answer it. With it each item
  whose terminal has a running session (`terminalId` is not null) shows Open. It gets the whole record,
  so a page finds the session by its `tabId` or its `terminalId`, whichever it uses.

A host without it shows the items with no Open, and a document with no `stuck` shows no group.
`StuckCard` is exported for a page that lists several workspaces' items: give it a `name` that says which
workspace ("alpha › main"). Such a page may show the session under its card (the Machine view does): the
optional `session` (type `StuckCardSession`) then turns Open into Close, with `aria-expanded` and
`aria-controls` naming the element the page shows the session in. While open, `said` stands for why it
is stuck once it no longer is (`cleared`), its session ended (`ended`) or another took its place
(`replaced`); the card then carries that state as `data-state`. Without `session` the card is as before.
A page that cannot show the session at all gives `openHref` in place of `onOpen` (Issue #2403): Open is
then a link, in a new tab, to that address, the agent's tab on its workspace's own page.

**Content policy.** A workspace image reaches the view as a `Blob` from `host.image()`, and the view
shows it through a `blob:` URL, or a `data:` URL for an SVG. A page with a Content-Security-Policy
must allow both: `img-src 'self' blob: data:`. An `http(s)` image in an item loads as the browser
loads it, so the page's policy decides whether it shows.

## Styles

`styles.css` holds the views' stylesheet and the markdown renderer's (an item's body and its
questions and answers), after the base the dashboard's page gives the views: on each view's
outermost element, the dark surface, font, size and colour below and a reset of margin, padding
and box sizing, all at zero specificity, so any rule of the views or of your page wins over it.

`DecisionsView` and `WorkView` fill their container's height and scroll inside it, as they fill a
tab on the dashboard: give the element that holds one a definite height. A `DecisionCard` sizes to
its content.

`default-theme.css` sets every token the views read, on `:root`, to the dashboard's dark look;
without it the views fall back to the same values. Override any token after importing it, on
`:root` or on an element that holds the views:

| Group | Tokens |
|---|---|
| Surfaces | `--codev-wv-bg`, `--codev-wv-bg-secondary`, `--codev-wv-bg-tertiary`, `--codev-wv-bg-hover`, `--codev-wv-border` |
| Text | `--codev-wv-fg`, `--codev-wv-fg-secondary`, `--codev-wv-fg-muted`, `--codev-wv-link`, `--codev-wv-on-accent` |
| Accent | `--codev-wv-accent`, `--codev-wv-accent-hover`, `--codev-wv-accent-tint`, `--codev-wv-accent-tint-hover`, `--codev-wv-accent-tint-border` |
| Status | `--codev-wv-status-active`, `--codev-wv-status-waiting`, `--codev-wv-status-waiting-tint`, `--codev-wv-status-error`, `--codev-wv-status-error-tint`, `--codev-wv-status-implementing` |
| Work view tags | `--codev-wv-tag-bug-bg`, `--codev-wv-tag-project`, `--codev-wv-tag-project-bg`, `--codev-wv-tag-spike`, `--codev-wv-tag-spike-bg` |
| Decision card (Issue #2443) | `--codev-wv-turn` (the person's turn: the send button, a decision's edge, the chosen word's edge), `--codev-wv-on-turn` (text on it), `--codev-wv-focus` (the focus ring), `--codev-wv-edge` (a control's edge), `--codev-wv-choice`, `--codev-wv-chosen` (a word at rest and chosen), `--codev-wv-box` (the box) |
| Type | `--codev-wv-font-family`, `--codev-wv-font-mono`, `--codev-wv-font-size-xxs`, `--codev-wv-font-size-xs`, `--codev-wv-font-size-sm`, `--codev-wv-font-size-md`, `--codev-wv-font-size-lg`, `--codev-wv-font-size-xl`, `--codev-wv-font-size-xxl` |

## Tower's decisions routes

A host that reads a Tower calls these routes under a workspace's base, `/workspace/<path>/`, where
`<path>` is the workspace's absolute path in base64url without padding. Requests carry whatever
authentication the host's connection to that Tower needs; the views never see them. The shapes are
declared in `@cluesmith/codev-types` and exported as types from `host.js`.

| Route | Answer |
|---|---|
| `GET api/decisions` | `DecisionsReadResponse`: `{ ok: true, document }` or `{ ok: false, code, message }` |
| `POST api/decisions/rule` with a `DecisionsRuleRequest` body | `DecisionsRuleResponse`: on success the document re-read from the file just written |
| `POST api/decisions/ask` with a `DecisionsAskRequest` body | the same, the question on its item. The view makes the `requestId` and sends the same one again after a failure, so pass the body on as it is |
| `GET api/decisions/image?path=<path as the item writes it>` | the image's bytes, or a refusal as JSON |
| `GET api/decisions/requests` | `DecisionsRequestsResponse`: `{ ok: true, requests }`, the workspace's requests, open and tracked. The view reads them inside `GET api/decisions`; a host need not call this |
| `POST api/decisions/requests` with a `DecisionsRequestBody` | `{ ok: true, id, requests }`: a new request to the workspace's `main` without `id`, the owner's reply on request `id` with one. The view makes the `requestId` and sends the same one again after a failure, so pass the body on as it is |
| `POST api/decisions/requests/done` with a `DecisionsRequestDoneBody` (`{ id }`) | `{ ok: true, id, requests }`: the request ended, and gone from `requests` |
| `POST api/decisions/requests/track` with a `DecisionsRequestTrackBody` (`{ id, answers? }`) | `{ ok: true, id, requests }`: the request tracked, in `requests.tracked` unless an answer came after the `answers` the view was showing, when it stays in `requests.open`. `answers` may be left out, and then covers every answer recorded |
| `POST api/decisions/ice` with a `DecisionsIceBody` (`{ ids, until? }`) | `DecisionsReadResponse`: the document, the items marked `onIce`. All or none: an id that is not one open item waiting on the owner refuses the whole body (`heading-missing`, `already-ruled`, `invalid-request`, or `item-unsettled` for one written moments ago). An item already on ice is left as it is |
| `POST api/decisions/unice` with a `DecisionsUniceBody` (`{ ids }`) | the same, the items brought back; one not on ice is left as it is |
| `GET api/decisions/history`, or `…?q=<text>` | `DecisionsHistoryResponse`: `{ ok: true, topics, more }`, the latest topics that have ended in the workspace, or those matching the text, at most fifty. It writes nothing. A `q` over 200 characters, a parameter given twice or one it does not know is refused `invalid-request` |
| `GET api/decisions/history?topic=<key>` | `DecisionsHistoryTopicResponse`: `{ ok: true, topic }`, one topic's card, by the `key` a list gave it; `not-found` for a key that is not this workspace's, or not ended |

**Refusal codes are an open set.** A Tower may answer a code your host does not know; show its
`message`, which is written for a person. The response types in `host.js` say so: `code` is one of
the codes this version knows or any other string, so a `switch` on it needs a `default`. A page that gathers decisions from many workspaces treats
`not-found`, `config-error` and `workspace-stopped` (a workspace that is not running) as nothing to
show for that workspace. The requests routes add `request-unknown` (no request of that id) and
`request-done` (the owner ended it, so nothing more is added to it), and answer `no-recipient` when
the workspace has no `main`. A workspace with a broken config, a retired `af-config.json` among them,
also reports `decisionsEnabled: false`, so a host that reads that first never asks it.

### `decisionsApi`: the version of these routes

A host reads a Tower's `decisionsApi` before it shows the Attention views:

- on the workspace state, `GET /workspace/<path>/api/state`, beside `decisionsEnabled`;
- on the machine-wide read, `GET /api/machine/decisions`, beside `generatedAt`, for a page that
  reads every workspace's decisions in one request.

The views in this folder are written for `decisionsApi` 1, which `host.js` exports as
`DECISIONS_API` for a host to compare with. A Tower raises the number only for a
change a host must know about (a route or field removed, or its meaning changed); a new optional
field, route or refusal code does not raise it. Requests, tracking and History are such additions: the version stays 1.
So is `terminalOverTunnel: true` on a workspace of the machine-wide read (Issue #2403): that Tower takes
the workspace's terminal sockets through Codev Cloud's tunnel without the key in the browser. The Machine
view's `DecisionsPanel` reads it itself. A page that draws `StuckCard`s on its own gives `onOpen` where it
can show the session (it was served with Tower's key, or the field is true) and `openHref` otherwise.

- **The number is the one your copy speaks:** show the views.
- **It is absent:** the Tower predates the field (Codev 4.0.0 or earlier). Its workspace routes,
  where it has them, are those of version 1: `api/decisions` and `api/decisions/rule` from Codev
  3.3.5, `api/decisions/image` from 3.3.8. The workspace state's `version` says which Codev the
  Tower runs. The machine-wide read is `GET /api/machine/decisions` from Codev 4.0.1, which serves
  the field from its first release; 4.0.0 served the same report at `GET /api/site/decisions`.
- **It is higher than your copy knows:** do not show the views against that Tower; say that the
  page needs a newer `@cluesmith/codev`. Do not guess at the change.
