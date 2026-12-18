# Medli Amp

Medli Amp is a lightweight local media server for Node.js and Android/Termux. It provides a browser-based audio and video library, uploads, seekable streaming, device telemetry, and an extensible module system without runtime package dependencies.

## Features

- Upload and organize local audio and video files
- Play media in the browser with byte-range streaming and seeking
- Discover every media-containing folder and automatically continue to the next item
- Support common MP3, FLAC, AAC, Ogg, Opus, WAV, MP4, and WebM formats
- Protect the library with SQLite-backed authentication
- Monitor system, CPU, memory, storage, battery, and network telemetry
- Extend the server with dynamically discovered backend and frontend modules
- Run over HTTP on loopback or HTTPS on a trusted local network

## Requirements

- Node.js 24 or newer
- npm
- Optional: Termux and Termux:API for Android deployment and battery telemetry

## Getting started

```sh
npm install
npm run build
npm start
```

Open `http://localhost:8800` in a browser. Medli Amp listens only on the local machine by default. The Termux deployment command explicitly enables LAN access so the phone can be reached from another device on the trusted network.

For development with Node's watch mode:

```sh
npm run dev
```

Other useful commands:

| Command                  | Purpose                                          |
| ------------------------ | ------------------------------------------------ |
| `npm run typecheck`      | Check TypeScript without writing build output    |
| `npm run build`          | Compile `src/` into `dist/`                      |
| `npm run security:check` | Report high-severity dependency vulnerabilities  |
| `npm start`              | Run the compiled application                     |
| `npm run start:native`   | Run `src/main.ts` directly                       |
| `npm run ssh`            | Connect to the configured `phoneserver` SSH host |
| `npm run termux:setup`   | Bootstrap the Termux PM2 process                 |
| `npm run termux:deploy`  | Build and deploy later application updates       |

## Project structure

```text
medli-amp/
├── src/
│   ├── main.ts              # Application bootstrap and core API
│   ├── core/                # HTTP, configuration, events, and module manager
│   └── modules/             # Backend modules discovered at startup
├── public/
│   ├── index.html           # Browser application shell
│   ├── app.js               # Dashboard behavior and UI module loader
│   ├── styles.css            # Shared styles
│   └── modules/             # Optional frontend module views
├── data/
│   ├── modules/             # Runtime data, separated by module ID
│   └── installed-modules/   # Independently maintained external modules
├── docs/                    # Detailed documentation
└── dist/                    # Compiled server output
```

## Media workflow

1. Open **Files** and upload audio or video into the library.
2. Create folders to organize albums, artists, shows, or films. Optionally add a JPEG, PNG, WebP, GIF, or AVIF image to a media folder for cover art.
3. Open **Media** to see every folder containing playable files, regardless of nesting depth.
4. Select a folder to browse its media while the persistent player remains available.
5. Use the native browser controls to seek, change volume, or enter fullscreen.

Media is stored under `data/modules/files/` by default. Runtime data is ignored by Git.

## How modules work

Each immediate child directory of `src/modules/` is a backend module. Its `index.ts` exports a `ModuleDefinition` containing metadata, an `init()` function, and optional lifecycle and health hooks.

A module with the ID `example` receives:

- API namespace: `/api/modules/example`
- Data directory: `data/modules/example`
- Scoped logger: `mod:example`
- Access to the shared event bus

If `public/modules/example/view.js` exists, the dashboard discovers it automatically and adds the module to the sidebar. Independently maintained packages can also be installed under `data/installed-modules/`; their declared UI assets are mounted automatically. No central registry needs to be edited.

See [Creating modules](docs/modules.md) for a complete example.

## Core API

| Route                           | Purpose                                         |
| ------------------------------- | ----------------------------------------------- |
| `GET /api/health`               | Process health and uptime                       |
| `GET /api/system`               | Device telemetry                                |
| `GET /api/modules`              | Module metadata, status, health, and UI entries |
| `POST /api/modules/:id/start`   | Start a module                                  |
| `POST /api/modules/:id/stop`    | Stop a module                                   |
| `POST /api/modules/:id/restart` | Restart a module                                |

## Documentation

- [Architecture](docs/architecture.md)
- [Creating and extending modules](docs/modules.md)
- [Configuration](docs/configuration.md)
- [Deployment and operations](docs/deployment.md)

## Security note

Medli Amp supports SQLite-backed authentication with a dedicated browser login and HTTP Basic access for API clients. On a fresh install, `AUTH_USERNAME` and `AUTH_PASSWORD` seed the initial user; passwords are stored as salted hashes. Medli Amp listens on `127.0.0.1` by default. Keep it behind a private VPN or authenticated HTTPS reverse proxy when possible. Direct network binding requires authentication, application-level TLS, and the explicit `ALLOW_INSECURE_NETWORK=true` acknowledgement. See [Deployment and operations](docs/deployment.md#security) for configuration and additional considerations.
