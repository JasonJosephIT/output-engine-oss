# Running the engine on both machines, and driving the PC from the Mac

The engine runs on a Windows PC (`engine-pc` below) and on the Mac. Each one listens on `127.0.0.1:4317` only and wants the bearer token in `~/.config/output-engine/engine-token`. The Mac app can drive the PC's engine through an SSH tunnel.

## Start the engine at login

Run once from the repo, on each machine:

| | Windows PC | Mac |
|---|---|---|
| Install | `node server.js --install` | `node server.js --install` |
| Check | `node server.js --status` (`--json` for JSON) | `node server.js --status` |
| Remove | `node server.js --uninstall` | `node server.js --uninstall` |
| How | Task Scheduler task `OutputEngine`, at logon, for you | launchd agent `com.outputengine.engine`, KeepAlive |
| Log | `~/.config/output-engine/engine.log` | `~/Library/Logs/output-engine.log` |

Set `OE_PORT` or `DATA_DIR` in the same shell before `--install` to bake them in. Only those (and the Mac's `PATH`) are written. API keys stay in `keys.env`, never in the task or plist.

On Windows the task runs `wscript.exe` on `~/.config/output-engine/start-engine.vbs`, which starts `start-engine.cmd` with no window. If `--install` says "Access is denied", run it once from an elevated terminal. `--uninstall` removes the task, but a running engine keeps going until you sign out or end `node.exe`.

## Drive the PC's engine from the Mac

Needs: `ssh engine-pc` works from the Mac (an entry in `~/.ssh/config`; Windows OpenSSH Server on the PC), and the PC's engine is installed and running.

```sh
scripts/connect-from-mac.sh
```

It does three things:

1. Copies the PC's `engine-token` with `scp` into `~/.config/output-engine/remote-engine-pc-token` (mode 0600, never printed).
2. Opens `ssh -f -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4318:127.0.0.1:4317 engine-pc`, or reuses a tunnel that already reaches the engine.
3. Starts the Mac app with `OE_PORT=4318 OE_TOKEN_FILE=~/.config/output-engine/remote-engine-pc-token`. Quitting the app closes the tunnel the script opened.

Port 4318 leaves a Mac engine on 4317 alone. Quit a running local app first: the app is single-instance.

Options: `OE_REMOTE_HOST` (default `engine-pc`), `OE_LOCAL_PORT` (4318), `OE_REMOTE_PORT` (4317), `OE_APP_CMD` (default `npm start` in `app/`). `--no-app` leaves the tunnel open for other clients; `--close` closes it.

If the app can't reach the engine, its terminal says why: the tunnel is down, or the token was refused (rerun the script to fetch it again).

### Why this is safe

The engine serves `/api` and `/mcp` to a `Host` of `127.0.0.1:<any port>` or `localhost:<any port>`, so a tunnelled request on 4318 gets in. Every other host name or address is refused (DNS rebinding stays blocked). Any `Origin` on the engine routes is refused. The bearer token is still required. `GET /`, which embeds the token, only answers on the engine's own port. Tests: `test/tunnel-host.test.js`.

## Keep the Mac copy of the code current

The Mac runs its own checkout. Update it with `git pull`, then restart the Mac engine (`node server.js --install` again reloads it).
