# Creating and extending modules

Medli Amp discovers modules by filesystem convention. There is no central registry to update. Modules can either be bundled core modules in this repository or external packages maintained and released independently.

## Backend module structure

Create an immediate child directory under `src/modules/` containing `index.ts`:

```text
src/modules/example/index.ts
```

After compilation, TypeScript preserves this structure as `dist/modules/example/index.js`. The module manager searches each module directory for `index.js` and then `index.ts`.

The entry must default-export a valid `ModuleDefinition`, or export it as `moduleDefinition`.

## Module definition

The contract is declared in `src/core/types.ts`:

```ts
interface ModuleDefinition {
  id: string;
  name: string;
  version: string;
  description: string;
  category: ModuleCategory;
  navLabel?: string;
  init(ctx: ModuleContext): void | Promise<void>;
  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
  health?(): ModuleHealth | Promise<ModuleHealth>;
}
```

Supported categories are:

- `apps`
- `files`
- `network`
- `devices`
- `intelligence`
- `system`

Module IDs must match `^[a-z0-9][a-z0-9_-]*$`. IDs must start with a lowercase letter or digit and may contain lowercase letters, digits, hyphens, and underscores.

## Minimal backend example

```ts
import type { ModuleContext, ModuleDefinition } from '../../core/index.js';

let ready = false;

const exampleModule: ModuleDefinition = {
  id: 'example',
  name: 'Example',
  version: '0.1.0',
  description: 'Example Medli Amp module.',
  category: 'apps',
  navLabel: 'Example',

  init(ctx: ModuleContext): void {
    ready = true;

    ctx.router.get('/', (request) => {
      request.json({
        module: ctx.moduleId,
        message: 'Example module is running',
      });
    });

    ctx.logger.info(`Initialized with data directory ${ctx.dataDir}`);
  },

  start(): void {
    // Start timers, subprocesses, sockets, or integrations here.
  },

  stop(): void {
    // Release everything created by start().
  },

  health() {
    return ready
      ? { status: 'healthy' }
      : { status: 'degraded', message: 'Not initialized' };
  },
};

export default exampleModule;
```

Because this repository uses NodeNext ESM, local TypeScript imports use `.js` extensions. TypeScript resolves them against `.ts` source files and preserves valid imports in compiled JavaScript.

## Module context

`init()` receives:

```ts
interface ModuleContext {
  moduleId: string;
  router: ScopedRouter;
  events: EventBusLike;
  logger: ModuleLogger;
  dataDir: string;
  config: Readonly<ServerConfig>;
}
```

For a module with ID `example`, this provides:

| Resource       | Value                               |
| -------------- | ----------------------------------- |
| API namespace  | `/api/modules/example`              |
| Data directory | `data/modules/example`              |
| Logger scope   | `mod:example`                       |
| Event bus      | Shared across the application       |
| Configuration  | Shallow frozen server configuration |

The data directory is created before `init()` runs.

## Registering routes

The scoped router supports `get`, `post`, `put`, `patch`, and `delete`.

```ts
ctx.router.get('/items/:id', (request) => {
  const id = request.params['id'] ?? '';
  const filter = request.query.get('filter');

  request.json({ id, filter });
});
```

This produces:

```text
GET /api/modules/example/items/:id
```

A request context exposes:

- `req` and `res`: Node request and response objects
- `params`: decoded path parameters
- `query`: `URLSearchParams`
- `body`: parsed JSON, text, or `undefined`
- `json(data, status?)`
- `text(data, status?)`
- `error(message, status?)`

For a streaming body, disable automatic buffering:

```ts
ctx.router.post(
  '/upload',
  async (request) => {
    // Read or pipe request.req directly.
  },
  { rawBody: true },
);
```

Module route handlers are callable only while the module is running. Otherwise, the manager responds with HTTP `503`.

## Lifecycle guidance

### `init()`

Use `init()` for one-time setup:

- Register routes
- Create required directories
- Load durable state
- Define event behavior

Initialization should be as close to idempotent as possible. If initialization fails, the manager may retry it later. Routes cannot currently be removed, so avoid registering routes or listeners before an operation likely to throw.

### `start()`

Use `start()` for active resources:

- Timers
- Child processes
- File watchers
- Sockets
- External service connections

### `stop()`

Release everything acquired by `start()`. A stopped module keeps its registered routes, but the manager blocks requests until it starts again.

### `health()`

Return one of:

```ts
{ status: 'healthy' }
{ status: 'degraded', message: 'Explanation' }
{ status: 'stopped', message: 'Explanation' }
{ status: 'error', message: 'Explanation' }
```

Optional `details` can expose structured metrics:

```ts
health() {
  return {
    status: 'healthy',
    details: {
      connectedClients: 3,
      lastSyncAt: new Date().toISOString(),
    },
  };
}
```

If `health()` is omitted, a running module is considered healthy.

## Events

Publish events with:

```ts
ctx.events.emit('example:changed', { itemId: '123' });
```

Subscribe with:

```ts
const unsubscribe = ctx.events.on<{ itemId: string }>(
  'example:changed',
  async (payload) => {
    ctx.logger.info(`Item changed: ${payload.itemId}`);
  },
);
```

`on()` returns an unsubscribe callback. Listener failures are logged and isolated by the event bus.

Event listeners registered in `init()` remain active while a module is stopped. If subscriptions should follow the running lifecycle, retain their unsubscribe callbacks and establish or remove them in `start()` and `stop()`.

The manager publishes `module:started`, `module:stopped`, and `module:error` events.

## Optional frontend view

To add a dashboard page, create:

```text
public/modules/example/view.js
```

The module manager detects this file and advertises it through `GET /api/modules`. The dashboard then adds a sidebar entry and dynamically imports the view.

A minimal view is:

```js
let activeContainer = null;

export async function mount(container, ctx) {
  activeContainer = container;

  container.innerHTML = `
    <div class="widget-card">
      <div class="widget-header">
        <h2 class="widget-title"></h2>
      </div>
      <pre class="example-output">Loading...</pre>
    </div>
  `;

  container.querySelector('.widget-title').textContent = ctx.module.name;

  const response = await fetch(ctx.apiBase);
  const result = await response.json();
  container.querySelector('.example-output').textContent = JSON.stringify(
    result,
    null,
    2,
  );
}

export function unmount() {
  if (activeContainer) {
    activeContainer.innerHTML = '';
    activeContainer = null;
  }
}
```

`mount(container, ctx)` receives:

```js
{
  module: moduleSummary,
  apiBase: '/api/modules/example'
}
```

Use `unmount()` to clear timers, close connections, remove document-level listeners, and release other resources when the user navigates away.

A separate HTML fragment is optional. The Files module fetches `public/modules/files/view.html`, but UI discovery requires only `view.js`.

Frontend files are served directly and are not compiled or bundled. Reuse shared classes from `public/styles.css`, add global styles there, or load module-specific CSS from the view.

## External module packages

External modules are immediate child directories of `INSTALLED_MODULES_DIR`, which defaults to `data/installed-modules`. Core modules such as `files` and `media-player` remain bundled in this repository and continue to use the structure described above.

Each external directory must be a built, self-contained Node.js package:

```text
data/installed-modules/example/
├── package.json
├── dist/
│   └── index.js
└── public/
    ├── view.js
    └── view.css
```

Its `package.json` must declare the Medli manifest:

```json
{
  "name": "@example/medli-module-example",
  "version": "1.0.0",
  "type": "module",
  "main": "./dist/index.js",
  "peerDependencies": {
    "medli-amp": ">=0.1.0"
  },
  "medli": {
    "apiVersion": 1,
    "id": "example",
    "server": "./dist/index.js",
    "ui": "./public/view.js"
  }
}
```

`ui` is optional. Both entry paths must remain inside the package directory and must name existing files. The manifest ID must match the backend definition ID, and the package version must match the definition version. Packages with an unsupported `apiVersion` are skipped.

TypeScript packages can import the public contract from the application package:

```ts
import type {
  ModuleContext,
  ModuleDefinition,
} from 'medli-amp/module-api';
```

Build external TypeScript before installing it; the external loader executes the declared JavaScript entry and does not compile packages. Include all runtime dependencies in the package installation or bundle them into the server entry.

External UI files are served under `/installed-modules/<id>/`. The directory containing the declared `ui` entry is mounted, allowing sibling CSS and assets to be loaded using relative URLs. Core UI files continue to be served under `/modules/<id>/`.

To install a package manually, extract or clone its release into its own child directory and restart Medli Amp:

```sh
mkdir -p data/installed-modules
# Place the built package at data/installed-modules/example
npm start
```

Application deployments may replace `dist/` and `public/` without replacing `data/installed-modules/`, so external packages and module runtime data survive core application updates. External modules execute in the main Node.js process and must be treated as trusted code.

## Module checklist

1. Create `src/modules/<id>/index.ts`.
2. Export a valid `ModuleDefinition`.
3. Keep API routes relative to the provided scoped router.
4. Store persistent files under `ctx.dataDir`.
5. Release active resources in `stop()`.
6. Provide a useful `health()` result.
7. Optionally create `public/modules/<id>/view.js`.
8. Clean up browser-side resources in `unmount()`.
9. Run `npm run typecheck` and `npm run build`.
10. Confirm the module appears in `GET /api/modules`.

## Limitations to account for

- Modules share one process and are not security sandboxes.
- Startup order is alphabetical, with no dependency declarations.
- A module should tolerate dependent services not being ready.
- Route registration cannot be undone.
- Event contracts are convention-based.
- JavaScript modules loaded outside TypeScript receive only shallow runtime validation.
- External modules are trusted code and are not process or filesystem sandboxes.
- Installation, update, and removal are currently manual; the API reports external modules as removable so a future management UI can expose those operations.
