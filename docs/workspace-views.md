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
  without `ask` shows no box to ask an item's architect a question (the questions and answers
  already on it still show).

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

**Refusal codes are an open set.** A Tower may answer a code your host does not know; show its
`message`, which is written for a person. The response types in `host.js` say so: `code` is one of
the codes this version knows or any other string, so a `switch` on it needs a `default`. A page that gathers decisions from many workspaces treats
`not-found`, `config-error` and `workspace-stopped` (a workspace that is not running) as nothing to
show for that workspace. A workspace with a broken config, a retired `af-config.json` among them,
also reports `decisionsEnabled: false`, so a host that reads that first never asks it.

### `decisionsApi`: the version of these routes

A host reads a Tower's `decisionsApi` before it shows the Attention views:

- on the workspace state, `GET /workspace/<path>/api/state`, beside `decisionsEnabled`;
- on the machine-wide read, `GET /api/machine/decisions`, beside `generatedAt`, for a page that
  reads every workspace's decisions in one request.

The views in this folder are written for `decisionsApi` 1, which `host.js` exports as
`DECISIONS_API` for a host to compare with. A Tower raises the number only for a
change a host must know about (a route or field removed, or its meaning changed); a new optional
field, route or refusal code does not raise it.

- **The number is the one your copy speaks:** show the views.
- **It is absent:** the Tower predates the field (Codev 4.0.0 or earlier). Its workspace routes,
  where it has them, are those of version 1: `api/decisions` and `api/decisions/rule` from Codev
  3.3.5, `api/decisions/image` from 3.3.8. The workspace state's `version` says which Codev the
  Tower runs. The machine-wide read is `GET /api/machine/decisions` from Codev 4.0.1, which serves
  the field from its first release; 4.0.0 served the same report at `GET /api/site/decisions`.
- **It is higher than your copy knows:** do not show the views against that Tower; say that the
  page needs a newer `@cluesmith/codev`. Do not guess at the change.
