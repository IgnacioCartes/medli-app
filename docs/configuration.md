# Configuration

Medli Amp's startup configuration is read from environment variables. Runtime options exposed on the Settings page are persisted in `<DATA_DIR>/medli-amp.sqlite` and override their environment variable after they are saved.

## Environment variables

| Variable                 | Default                         | Description                                                    |
| ------------------------ | ------------------------------- | -------------------------------------------------------------- |
| `PORT`                   | `8800`                          | HTTP or HTTPS port, from 1 through 65535                       |
| `HOST`                   | `127.0.0.1`                     | Address on which the server listens                            |
| `DATA_DIR`               | `<project>/data`                | Persistent application data directory                          |
| `MODULES_DIR`            | `src/modules` or `dist/modules` | Directory scanned for bundled core modules                     |
| `INSTALLED_MODULES_DIR`  | `<project>/data/installed-modules` | Directory scanned for external module packages              |
| `PUBLIC_DIR`             | `<project>/public`              | Directory served as static browser content                     |
| `LOG_LEVEL`              | `info`                          | Minimum log level: `debug`, `info`, `warn`, or `error`         |
| `ALLOW_INSECURE_NETWORK` | `false`                         | Required acknowledgement when `HOST` is not a loopback address |
| `AUTH_USERNAME`          | unset                           | Initial login username for a fresh database                    |
| `AUTH_PASSWORD`          | unset                           | Initial login password for a fresh database                    |
| `TLS_CERT`               | unset                           | Path to a TLS certificate                                      |
| `TLS_KEY`                | unset                           | Path to the matching TLS private key                           |
| `FILES_MAX_UPLOAD_MB`    | `100`                           | Initial maximum file size accepted by the Files module         |

Invalid ports and log levels fall back to their defaults. Relative path variables are resolved against the process working directory. `FILES_MAX_UPLOAD_MB` must be a positive integer; it can be changed from the dashboard's Settings page, where the persisted value takes precedence on subsequent starts.

Medli Amp refuses to start on a non-loopback address unless `ALLOW_INSECURE_NETWORK=true`, the database contains at least one user, and both TLS variables are set. The acknowledgement does not add protection by itself.

On a fresh database, `AUTH_USERNAME` and `AUTH_PASSWORD` create the initial user. Providing only one causes startup to fail. Once a user exists, credentials are validated from `<DATA_DIR>/medli-amp.sqlite`; the seed variables are ignored and may be removed from the environment. Passwords are stored as salted `scrypt` hashes. Authentication protects the dashboard, static assets, core APIs, and all module APIs.

Both `TLS_CERT` and `TLS_KEY` must be set to enable HTTPS. Providing only one causes startup to fail.

## Examples

Examples use POSIX shell syntax, as used by Termux and the project's default shell.

### Change the port and log level

```sh
PORT=9000 LOG_LEVEL=debug npm start
```

### Bind only to the local machine

This is the default and is appropriate behind a private VPN or authenticated reverse proxy:

```sh
HOST=127.0.0.1 npm start
```

### Deliberately listen on the network

```sh
HOST=0.0.0.0 \
ALLOW_INSECURE_NETWORK=true \
AUTH_USERNAME=admin \
AUTH_PASSWORD='use-a-long-random-password' \
TLS_CERT=/path/to/cert.pem \
TLS_KEY=/path/to/key.pem \
npm start
```

Direct network binding requires built-in authentication and HTTPS. Prefer keeping the default loopback binding and providing access through a private VPN or authenticated HTTPS reverse proxy.

### Use custom storage and public directories

```sh
DATA_DIR=/srv/medli-amp/data \
PUBLIC_DIR=/srv/medli-amp/public \
npm start
```

### Enable authentication on loopback

```sh
AUTH_USERNAME=admin \
AUTH_PASSWORD='use-a-long-random-password' \
npm start
```

The first run creates the user in SQLite. Later runs authenticate from the database without requiring these environment variables. Unauthenticated browser requests are redirected to the Medli Amp sign-in page. Successful login creates a signed, 24-hour JWT in an HTTP-only, SameSite cookie. The 256-bit signing key is generated at `<DATA_DIR>/jwt-secret` on first startup and should be backed up with the rest of `DATA_DIR`. API clients may send the JWT as an `Authorization: Bearer <token>` header or use HTTP Basic credentials. Authentication must not be used over an unencrypted network connection.

### Enable HTTPS

```sh
TLS_CERT=/path/to/cert.pem \
TLS_KEY=/path/to/key.pem \
npm start
```

## Directory behavior

The application derives its root and module paths from the location of the running source file:

- Direct source execution discovers `src/modules`.
- Compiled execution discovers `dist/modules`.
- Both modes default to the project-level `data` and `public` directories.
- External packages are discovered under `<DATA_DIR>/installed-modules` by default. `INSTALLED_MODULES_DIR` can override this independently.

Each module receives a storage directory at:

```text
<DATA_DIR>/modules/<module-id>
```

The module manager creates it before calling the module's `init()` hook.

## Request size limits

Ordinary buffered request bodies are limited to 1 MiB. This setting is currently not exposed as an environment variable.

Routes that use `{ rawBody: true }` bypass generic body buffering and must enforce their own limits. The Files module does this with `FILES_MAX_UPLOAD_MB`.
