# Pinbase Agent

[Deutsch](README.de.md) · [Connect](https://pinbase.app/app/connect) · [Downloads](https://github.com/netlibrary/pinbase-agent/releases)

Receive a task on a computer or VM and run it in a confirmed project folder with Codex or Claude Code. The browser can close after pairing. Keep the computer and **one copy of the agent** running. Sent tasks wait in Pinbase when it is offline.

## Before you begin

- Install Node.js 22 or newer and sign in to the selected CLI as the user who will run the agent. Its executable must be on that user's PATH.
- Connect the CLI to Pinbase Memory using **Memory → Agent access**. Start a session in the project folder on the target machine and confirm the workspace in Memory.
- Use only machines and folders you trust. Tasks may edit files under the CLI's existing permissions. The CLI can access resources outside the working folder if its permissions allow this.

## Pair a computer

1. Open **Connect → Your computers → Connect computer**. Select the computer, folders and CLI. With **Agent chat**, review the generated text, then paste it into your local agent chat on that machine. Confirm the installation there. For a manual setup follow steps 2 and 3.
2. With **Manual**, download the [versioned ZIP](https://github.com/netlibrary/pinbase-agent/releases/tag/v1.1.0) and `machine.json`. Check the ZIP against `SHA256SUMS` with `Get-FileHash` on Windows, `shasum -a 256` on macOS or `sha256sum` on Linux. Extract it outside your projects and place `machine.json` beside `device.mjs`. The file lists candidate paths and local approvals. Keep it private.
3. In the extracted directory, check the paths and approvals, then start the agent. No dependency installation is needed.

```sh
node device.mjs --version
node device.mjs machine.json --check
node device.mjs machine.json --remember
```

4. Enter the pairing code **only in your own Pinbase Connect tab** within ten minutes. Keep it out of chats and logs. Verify that the selected folders are online. In **Memory → Project overview**, create a task and choose this computer.

`--check` validates the configuration format and lists folders without making a connection. Confirm the CLI login and actual folder access separately. On Windows the agent checks the Codex sandbox before receiving tasks. An online agent does not guarantee that the CLI can reach services on the host.

## Test the connection

In Connect, open your computer, select an enabled folder and choose **Send test task**. This sends a real task and may use your CLI allowance. The agent is asked to confirm the project and working folder without changing files. A successful reply confirms this route, not access to other services.

For Codex, check the CLI sign-in and Pinbase Memory tools under the same OS user. If a folder check fails, verify the path and sandbox access without disabling isolation. A changed folder list requires a new configuration. The agent sends short diagnostic codes, never raw error messages. Older servers may show only a general warning.

## Permissions and data

- The agent polls `https://api.pinbase.app/mcp/computer` over outbound HTTPS. It sends workspace and availability information. It matches returned IDs against the local list. The connected CLI receives a reference and retrieves the task through Pinbase Memory after claiming it. The CLI's own provider processes its inputs.
- Only enabled workspaces can receive tasks. The optional Codex `taskApprovals` list contains workspace IDs. It allows matching Pinbase session and task calls for the active turn. It requires the existing `PINBASE_MEMORY_KEY_CODEX` in the agent process environment. Never put secrets in the manifest, a prompt or a service file. Other approvals and sandbox limits still apply. Claude Code uses its existing permissions.
- To stop new tasks, disable the folder in Connect. A running task may continue. To revoke local approvals, remove the corresponding IDs from `taskApprovals` and restart. For newly discovered folders missing from the file, review a fresh configuration and pair again.
- `--remember` stores a device credential in the current user's `~/.pinbase/connect`. Without it, a new pairing ends with the process. Do not copy credentials between computers. Normal device mode needs no inbound port. The optional `pinbase-codex.mjs` is a separate, temporary localhost bridge for the browser's direct-start option.

## Linux VM

Use a dedicated non-root user and a separate checkout. Select the VM's own workspace in Connect. Transfer its configuration securely and pair in a terminal first. The desktop app can stay closed. For an optional [systemd user service](https://man7.org/linux/man-pages/man1/systemctl.1.html), stop the foreground process with Ctrl+C after connecting. Adapt the supplied example to your Node path, CLI PATH, working directory and service environment. The example expects the files under `~/pinbase-agent`. Recheck access as the service user.

```sh
mkdir -p ~/.config/systemd/user
cp pinbase-agent.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pinbase-agent.service
systemctl --user status pinbase-agent.service
```

For operation after logout, check with your administrator whether [user lingering](https://man7.org/linux/man-pages/man1/loginctl.1.html) is enabled. Never run two receivers against the same pairing.

## Update or remove

Stop the process after any active task finishes. For the example service use `systemctl --user disable --now pinbase-agent.service`. To update, verify and extract a new release, retain your configuration and start again as the same user. Existing devices do not update automatically. To remove, disconnect in Connect, stop the agent, run `node device.mjs machine.json --forget` as the original user and remove the installation, configuration and any service you installed.

## Development

Run `npm test` in the repository to exercise the protocol and permission checks with synthetic data. Report problems without sharing tokens, pairing codes, project paths or task contents. Download releases from [netlibrary/pinbase-agent](https://github.com/netlibrary/pinbase-agent/releases).
