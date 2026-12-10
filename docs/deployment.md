# Deployment and operations

Medli Amp is designed to run as a compiled Node.js application, including on Android through Termux and PM2.

## Local production-style run

Build and start the compiled application:

```sh
npm install
npm run build
npm start
```

The default address is `http://127.0.0.1:8800`. This loopback-only default prevents accidental network exposure.

Validate changes before deployment:

```sh
npm run typecheck
npm run build
npm run security:check
```

## Termux deployment

Configure SSH access to the Termux device through an SSH host alias named `phoneserver`. On the device, install Node.js 24 or newer and start the SSH server:

```sh
pkg install nodejs openssh
sshd
```

For the first deployment, run:

```sh
npm run termux:setup
```

This builds and copies the application, installs PM2 when necessary, and interactively asks for the initial administrator credentials and the absolute paths of the TLS certificate and private key on the Termux device. It creates and saves the `medli-amp` PM2 process. The optional Termux:Boot integration writes `~/.termux/boot/medli-amp.sh`; it takes effect after the separate Termux:Boot Android app is installed and opened once.

The PM2 dump contains the process environment, including the authentication password. Protect the Termux account and its `~/.pm2` directory.

For later deployments, run:

```sh
npm run termux:deploy
```

The deployment command:

1. Deletes the local `dist/` directory.
2. Compiles TypeScript.
3. Removes remote `dist/` and `public/` directories.
4. Copies `dist/`, `public/`, `package.json`, and `package-lock.json` to `~/medli-amp/`.
5. Restarts the `medli-amp` process through PM2 with `HOST=0.0.0.0`, `ALLOW_INSECURE_NETWORK=true`, and `--update-env`.

The setup script creates the required `medli-amp` PM2 process with `AUTH_USERNAME`, `AUTH_PASSWORD`, `TLS_CERT`, and `TLS_KEY`. Because deployment enables LAN listening, the certificate must be valid for the address clients use to reach the device. Medli Amp refuses direct network binding without TLS.

## Persistent data warning

The deployment command intentionally leaves the remote `data/` directory untouched. Back up production data separately before deployments and upgrades; do not include it in routine application artifact transfers.

## Termux telemetry

Battery data requires:

- A Termux environment
- The Termux:API application
- The `termux-api` package, which provides `termux-battery-status`

If battery telemetry is unavailable, the dashboard continues to operate and reports battery data as unavailable.

## Logging

Logs are written to standard output and error with this structure:

```text
<timestamp> [<level>] [<scope>] <message>
```

Core logs use the `core` scope. Module logs use `mod:<module-id>`.

Set `LOG_LEVEL` to one of:

- `debug`
- `info`
- `warn`
- `error`

When running under PM2, use PM2's standard log commands to inspect output.

## Health and module operations

Check server health:

```sh
curl http://localhost:8800/api/health
```

Inspect module status and health:

```sh
curl http://localhost:8800/api/modules
```

Control an individual module:

```sh
curl -X POST http://localhost:8800/api/modules/files/stop
curl -X POST http://localhost:8800/api/modules/files/start
curl -X POST http://localhost:8800/api/modules/files/restart
```

During graceful process shutdown, running modules are stopped in reverse registration order.

## HTTPS

Set both certificate paths before starting the server:

```sh
TLS_CERT=/path/to/cert.pem \
TLS_KEY=/path/to/key.pem \
npm start
```

If TLS is terminated by a reverse proxy, leave Medli Amp in HTTP mode, keep its default `127.0.0.1` binding, and let only the proxy accept network traffic.

## Security

Medli Amp provides SQLite-backed authentication with signed JWT browser sessions, Bearer tokens, and HTTP Basic support for API clients, but does not implement roles or per-module authorization. It binds only to `127.0.0.1` by default. An authenticated user can:

- Read system and module information
- Start, stop, and restart modules
- Use every enabled module API
- Upload and delete files through the Files module

Recommended precautions:

1. Prefer a private VPN for remote access, or use an authenticated HTTPS reverse proxy.
2. Keep `HOST=127.0.0.1` so only local software can reach Medli Amp directly.
3. Set both `AUTH_USERNAME` and `AUTH_PASSWORD` on the first run to create the initial user and protect all dashboard and API requests.
4. Direct network binding requires `ALLOW_INSECURE_NETWORK=true`, built-in authentication, and application-level TLS.
5. Use a long, random password and HTTPS whenever traffic crosses a network.
6. Do not install untrusted modules; modules execute in the main process with Node.js permissions.
7. Restrict filesystem permissions for the application and its data directory.
8. Back up `data/` before deployment or upgrades.

## Operational limitations

- A module crash or resource leak can affect the whole server process.
- Module dependencies and startup ordering are not modeled.
- Database initialization creates the current schema, but versioned migrations are not yet implemented.
- Frontend assets are served directly without hashing or bundling.
- Static assets do not currently set explicit cache-control headers.
- The setup and deployment commands assume an SSH host alias named `phoneserver` exists; later deployments also assume `npm run termux:setup` has created the PM2 process.
