# Architecture

This document describes how Medli Amp starts, serves requests, discovers modules, and loads module user interfaces.

## Overview

Medli Amp is a single-process TypeScript application built on Node.js APIs. It intentionally has no runtime package dependencies. Backend modules share the process but receive separate route namespaces, log scopes, data directories, and lifecycle state.

```mermaid
flowchart TD
    Main[src/main.ts] --> Config[Load configuration]
    Main --> HTTP[Create HTTP server]
    Main --> Events[Create event bus]
    Main --> Manager[Create module manager]

    Manager --> Discovery[Scan modules directory]
    Discovery --> Import[Import index.ts or index.js]
    Import --> Register[Register ModuleDefinition]
    Register --> Init[Initialize modules]
    Init --> Start[Start modules]

    HTTP --> CoreAPI[Core API routes]
    HTTP --> ModuleAPI[Scoped module routes]
    HTTP --> Static[Public static files]

    Browser[Browser dashboard] --> CoreAPI
    Browser --> ModuleAPI
    Browser --> Static
    Browser --> ModuleView[Dynamic module view]
```

## Startup sequence

`src/main.ts` is the application entry point. It performs these steps in order:

1. Loads environment-based configuration with `loadConfig()`.
2. Creates the core logger and shared `EventBus`.
3. Creates the HTTP or HTTPS server.
4. Creates the `ModuleManager`.
5. Registers core API routes.
6. Discovers modules from `config.modulesDir`.
7. Initializes every discovered module.
8. Starts every successfully initialized module.
9. Starts listening for requests.
10. Registers `SIGINT` and `SIGTERM` handlers.

During graceful shutdown, running modules are stopped in reverse registration order before the HTTP server closes.

## Core components

### Configuration

`src/core/config.ts` resolves runtime settings and derives default paths from its own location. This allows the same code to find `src/modules` during direct source execution and `dist/modules` after compilation.

See [Configuration](configuration.md) for all environment variables.

### HTTP server

`src/core/http.ts` implements a small router and static file server using Node's `http` and `https` modules. It supports:

- `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`
- Exact path segments and parameters such as `/:name`
- Query strings through `URLSearchParams`
- Buffered JSON or text request bodies
- Raw streaming request bodies
- JSON, text, and error response helpers
- Static files from `public/`
- HTTP and HTTPS

Routes registered through a module's scoped router are automatically prefixed with `/api/modules/<module-id>`.

The default buffered body limit is 1 MiB. Streaming handlers can bypass buffering with `{ rawBody: true }` and read `ctx.req` directly.

### Event bus

`src/core/event-bus.ts` wraps Node's `EventEmitter`. It isolates synchronous and asynchronous listener errors so one failing subscriber does not break a publisher or other subscribers.

`on()` returns an unsubscribe function. Event names and payloads are convention-based rather than represented by a shared typed event map.

The module manager emits:

- `module:started`
- `module:stopped`
- `module:error`

Modules can define and publish their own events. The Files module, for example, emits `files:uploaded` and `files:deleted`.

### Module manager

`src/core/module-manager.ts` owns discovery, registration, lifecycle state, route guarding, health evaluation, and summary generation.

Each registered module receives:

- A scoped router
- A module-specific logger
- The shared event bus
- A dedicated persistent data directory
- A read-only copy of server configuration

See [Creating and extending modules](modules.md) for the complete contract.

## Module lifecycle

```mermaid
stateDiagram-v2
    [*] --> registered
    registered --> initialized: init succeeds
    registered --> error: init fails
    initialized --> running: start succeeds
    initialized --> error: start fails
    running --> stopped: stop succeeds
    running --> error: stop fails
    stopped --> running: start succeeds
    error --> initialized: init retry succeeds
```

A running module without a custom `health()` hook is considered healthy. Stopped modules report stopped health, and modules in an error state report their last lifecycle error.

Module routes remain registered after a stop, but a guard returns HTTP `503` until the module is running again.

## Frontend architecture

The browser application uses plain HTML, CSS, and JavaScript:

- `public/index.html` defines the shell and fixed views.
- `public/app.js` loads telemetry and module summaries.
- `public/styles.css` provides shared styles.
- `public/modules/<id>/view.js` provides an optional module view.

The dashboard refreshes `/api/system` and `/api/modules` every five seconds. A module appears in the service tables whenever it is registered. It appears under Apps & Services in the sidebar only when its summary includes a UI entry.

Home is a configurable alias for one UI-capable module. The selected module ID is persisted as `HOME_MODULE_ID` in the settings table and defaults to `media-player` for backward compatibility. Selecting a module for Home does not remove its normal Apps & Services link.

The module manager determines the UI entry by checking for `public/modules/<id>/view.js`. The browser dynamically imports that file and calls its `mount()` export. When the user navigates away, it calls `unmount()` if provided.

Frontend assets are served directly; they are not transpiled or bundled.

## Built-in modules

### File Share

`src/modules/files/index.ts` is the complete reference module. It demonstrates persistent storage, streaming uploads and downloads, route parameters, path safety, custom events, logging, and health reporting.

Its optional view is implemented by:

- `public/modules/files/view.js`
- `public/modules/files/view.html`

### Media Player

`src/modules/media-player/index.ts` recursively discovers folders containing supported audio and video in File Share storage and serves media with HTTP byte-range support for browser playback and seeking. An optional raster image in each media folder is exposed as cover art, preferring conventional names such as `cover`, `folder`, `front`, or `poster`. The browser exposes a flat folder index and keeps its player mounted while switching between the index and a folder's contents.

Its browser player is implemented by:

- `public/modules/media-player/view.js`
- `public/modules/media-player/view.html`

## Isolation boundaries

Modules are isolated organizationally, not as a security boundary. All modules:

- Run in the same Node.js process
- Share memory and the event bus
- Can import Node APIs
- Can access filesystem paths outside their assigned data directories
- Can affect process stability and shared resources

Only trusted module code should be installed.

## Current design constraints

- Modules are loaded alphabetically by directory name; dependency ordering is not modeled.
- Discovery scans only immediate child directories.
- Routes cannot be unregistered.
- Re-running a failed `init()` can duplicate routes or listeners if initialization was only partially completed.
- Event names and payloads are not centrally typed.
- Frontend module APIs are convention-based and unversioned.
- Module CSS is not discovered automatically.
- Runtime validation of imported definitions is intentionally shallow.
- There is no built-in authentication or authorization.
