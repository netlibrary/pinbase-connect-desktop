# Pinbase Desktop

Claude tasks and MCP setup require the standalone Claude Code CLI. The Claude desktop app alone is insufficient. Run `winget install Anthropic.ClaudeCode` in PowerShell with WinGet. In a new terminal check `claude --version`, run `claude` and sign in. On Windows, Pinbase Desktop shows whether Claude Code was found and is signed in, and helps you with the rest. Smart App Control may block the Windows installer. Leave protection enabled.

[Deutsch](README.de.md) · [Pinbase Agents](https://pinbase.app/app/agents/systems/computers) · [MIT license](LICENSE) · [Downloads](https://github.com/netlibrary/pinbase-connect-desktop/releases)

Receive a task from Pinbase Agents on a computer or VM and run it in a confirmed project folder with Codex or Claude Code. The browser can close after pairing. Keep the computer and **one copy of the agent** running. Sent tasks wait in Pinbase when it is offline.

Starting with 1.5.0, the agent reports its version to Pinbase during connection checks so Pinbase Agents can recommend updates. Updates are manual. After the last task finishes, stop the running app or service and start the new version with the same user and configuration.

## Chat window on Windows

Since version 1.12 you can also work right on your PC in Pinbase Desktop, with Claude Code, Codex or a local AI through Ollama. You don’t need to connect to Pinbase for that. Click the Pinbase icon in the system tray and choose **Open chats**. Pick a folder and an AI and write what should happen. You see every step and decide before files are changed or programs run. Pinbase only stores these chats on your PC. The [guide](https://pinbase.app/en/docs/agents/chat-window) covers all features.

## Set up project tools on Windows

Pinbase Desktop replaces Pinbase Agent Connector. Existing pairings and folder approvals are retained. The installer filename remains `Pinbase-Connect-Desktop.exe`.

1. Connect the MCP service in **Pinbase Connect** and grant Pinbase Agents access.
2. In **Agents → Project → Tools**, select the tools for each system, check the project path and start setup on the paired computer. You have 30 minutes to confirm locally. No task approval is required.
3. Review the project, tools and access in Desktop. You can reopen the request from the tray. An existing MCP server with the same name is preserved. Choose a separate entry if offered.
4. Open a new project chat. Desktop checks the tool list. For the official read-only Context7 tools it also sends a sample Vue documentation query. Other services are not called for a test action.

Codex needs a trusted project and uses `.codex/config.toml`. Claude Code uses local project settings. Desktop adds a stdio command with a machine-specific path and profile ID. Keep that entry local. Credentials are stored outside the project using Windows DPAPI. Revoke access in Agents before removing the corresponding Codex block or running `claude mcp remove --scope local pinbase-tools` in the project (use `pinbase-tools-2` for the alternative entry).

## Before you begin

- Sign in to Codex or Claude Code as the user who will run the agent. Pinbase Desktop for Windows brings Node.js along. For the terminal, install Node.js 22 or newer. The CLI must be on that user's PATH. On Windows, Pinbase Desktop 1.3.1 and later look for codex.exe on PATH first, then in the Codex app registered for that user. If you install Codex or Claude Code later, open the menu of Pinbase Desktop and it finds them without a restart. The Windows app does not require any changes to PATH.
- On Windows, Pinbase Desktop 1.9.2 and later set up Codex's access to Pinbase themselves once you enable a folder. You no longer need the variable `PINBASE_AGENTS_KEY_CODEX` (formerly `PINBASE_MEMORY_KEY_CODEX`) there. If it is set, Codex still uses it. Claude Code always uses the access of the app.
- Connect the CLI to Pinbase Agents using **Agents → Agent access**. Start a session in the project folder on the target machine and confirm the workspace in Pinbase Agents.
- Use only machines and folders you trust. Tasks may edit files under the CLI's existing permissions. The CLI can access resources outside the working folder if its permissions allow this.

## Windows with Codex and Claude Code

1. Download [Pinbase Desktop for Windows](https://github.com/netlibrary/pinbase-connect-desktop/releases/latest/download/Pinbase-Connect-Desktop.exe) and confirm the installation for your Windows account. The app opens automatically. Use the Start menu to open it again. It requires 64-bit Windows 10 or 11.
2. Click **Connect to Pinbase**. Sign in if needed and check the PC name before you select **Confirm connection** in your browser. Only confirm connections you started on this PC. The app loads your projects. It automatically detects a valid saved connection in the same Windows account.
3. Pinbase Desktop shows whether Codex and Claude Code are ready on this PC and helps you install them and sign in. One is enough. You can add the other later from the menu.
4. Click **Choose folder**, or **Go to my projects** in the browser. Choose **Enable** or **Allow** next to a folder, then check the path on your PC within two minutes and choose who can work there: Codex, Claude Code or both. For Claude Code you also choose **Read only** or **Change files**. If the window then asks you to choose **Enable** once in Pinbase, click it there again. Expand a project to see more folders.
5. When the folder shows **Ready**, you can send an optional real test task. The readiness check uses no AI credits.

After the first connection the app asks whether it should start with Windows. You can change this at any time in the menu under **Start with Windows**.

**Windows notifications**

Click the Pinbase icon in the system tray and select **Notifications**. Your choice applies to your Windows account on this computer.

- **Important only** is the default. You see questions, approvals and problems.
- **All** also tells you when an agent has replied if you have set up the **Let me know** hook.
- **Muted** turns off pop-ups and sounds from Pinbase Desktop. You can still open pending approvals in the menu until they expire.

Select **Pause for 1 hour** to return to your chosen setting at the time shown, even after a restart. Choose **Resume notifications** to end the pause early. Skipped messages are never replayed. Your hooks stay as they are.

Check the Pinbase icon for connection status. If you have approved folders and Pinbase remains unreachable for at least five minutes, the app warns you once per outage when notifications are on. It keeps trying to reconnect. Folder approvals take priority.

**Can’t see the window?** In version 1.6.2 or later, click the Windows notification or select **Open folder approval** for your project from the Pinbase icon in the system tray. Check the path and confirm it in the window. Closing the window without allowing declines the request. On earlier versions, use **Alt + Tab** to find the window. If the two minutes have passed, select **Allow** again in Pinbase.

**Stop** in the chat ends the current reply in version 1.9.2 and later, along with the commands the agent started. Whatever Claude Code starts always ends with the task, also in the background. Changes already made remain. You can then continue in the same chat.

Both agents can work at the same time in different folders. In the same folder, one waits until the other has finished.

**Disable** in Pinbase ends the approval on the PC as well. If you enable the folder again, the PC asks again. To change who can work in a folder, or to end its approval, select **Folders** and then **Change** in the system tray. Keep the app running to receive tasks. **Quit** in the menu takes no new tasks and waits until running ones have finished. The menu names what it waits for. You can still stop them in Pinbase.

**If the connection stalls** – Reopen your browser from the desktop app. The browser uses a one-time return address on `127.0.0.1` on your PC. The window stays open until you confirm. If the PC is missing, verify your workspace in Pinbase Agents. Disconnect an existing PC only if you intend to replace its connection.

### Load project rules in Claude Code

1. Open the Pinbase icon in the Windows system tray and choose **Claude Code**. Once you are signed in to Claude Code, choose **Set up Pinbase** under **Agents on this PC**.
2. Review the changes, select **Approve in browser** and confirm the projects in Pinbase. Windows protects access for your user account. You do not need to copy a key.
3. Under **Folders**, approve the project folder for Claude Code if you have not already done so. Start a new Claude Code chat in that folder. Your first message loads project rules. Resuming the chat keeps the same session.

Desktop adds the `pinbase-agents` MCP server and five hooks to your Claude profile. Three of them report the computer, approved folder and last contact time. The other two wait beside an open chat and wake it when it is asked in Coordination. An earlier setup gets them once with the update. The hooks do not send your prompts or transcripts. The browser approval controls project access. Folder permissions stay the same.

With **Reply in Coordination without asking** checked, Desktop adds exactly two rules to `permissions.allow`: `mcp__pinbase-agents__messages_read` and `mcp__pinbase-agents__message_send`. It is checked during setup. You can change it at any time under **Manage Pinbase access**. An update never sets it on its own. Removing the access takes along only the rules that Desktop added.

If Pinbase is already set up, check the existing entries with `/mcp` and `/hooks` in Claude Code. Desktop leaves them in place. Choose **Manage Pinbase access** → **Remove access and hooks** to revoke the access created by Desktop. Other entries and any entries you edited are kept.

Desktop keeps its own program files for this in your user folder and updates them when a newer version starts. If one of them was changed by hand, it leaves all of them as they are and tells you once per version.

## Agent chat, terminal and server

**Claude Code in the terminal:** Set Pinbase up in Claude Code for all projects. An entry for a single project does not count for tasks. If the terminal reports such an entry, run `claude mcp add --transport http --scope user pinbase-agents https://api.pinbase.app/mcp`, open `claude` and sign in there under `/mcp`. With the connector from claude.ai you do not need this.

For unattended Codex tasks, approve the selected folders during setup.

1. Open **Agents → Agent systems → Manage computers → Connect computer**. Select the computer, folders and CLI. With **Agent chat**, review the generated text, then paste it into your local agent chat on that machine. Confirm the installation there. For a manual setup follow steps 2 and 3.
2. With **Manual**, download the [versioned ZIP](https://github.com/netlibrary/pinbase-connect-desktop/releases/latest) and `machine.json`. Check the ZIP against `SHA256SUMS` with `Get-FileHash` on Windows, `shasum -a 256` on macOS or `sha256sum` on Linux. Extract it outside your projects and place `machine.json` beside `device.mjs`. The file lists candidate paths and local approvals. Keep it private.
3. In the extracted directory, check the paths and approvals, then start the agent. No dependency installation is needed.

```sh
node device.mjs --version
node device.mjs machine.json --check
node device.mjs machine.json --remember
```

4. Enter the pairing code **only in your own Pinbase Agents tab** within ten minutes. Keep it out of chats and logs. Verify that the selected folders are online. In **Agents → Project overview**, create a task and choose this computer.

`--check` validates the configuration format and lists folders without making a connection. Confirm the CLI login and actual folder access separately. On Windows the agent checks the Codex sandbox before receiving tasks. An online agent does not guarantee that the CLI can reach services on the host.

## Test the connection

In Pinbase Agents, open your computer, select an enabled folder and choose **Send test task**. This sends a real task and may use your CLI allowance. The agent is asked to confirm the project and working folder without changing files. A successful reply confirms this route, not access to other services.

For Codex, check the CLI sign-in and Pinbase Agents tools under the same OS user. If a folder check fails, verify the path and sandbox access without disabling isolation. In terminal mode, a changed folder list requires a new configuration. The agent sends short diagnostic codes, never raw error messages. Older servers may show only a general warning.

## Replies in the same chat

Pinbase Desktop 1.8.0 opens an outbound connection to `wss://api.pinbase.app/graphql/agents`. It receives a signal to check a specific approved workspace. The task and reply still travel over authenticated HTTPS. If the network blocks WebSockets, Desktop checks for work periodically.

For new tasks, the Windows app remembers the local Codex or Claude Code chat in your user profile. The terminal version does this for saved pairings (`--remember`). The file `~/.pinbase/connect/<id>.chats` contains IDs and verification data. In the Windows app, Claude Code has its own file, `<id>.claude.chats`. They contain no messages or credentials. The next sync removes entries for completed tasks and revoked workspaces.

After a restart, a reply can reach the same chat once Pinbase Desktop is running again and the original chat is still available to the same user in the approved folder. If the association is missing, for instance on a task from an older version, you decide whether to hand it over to a new chat in Pinbase Agents.

In version 1.9.2 and later you can ask a chat to pass a task to another tool or computer in the same project. The agent suggests it in Pinbase. It only starts once you send it there.

## Discussion in the chat you already have

When an agent is asked in the Coordination of a project, the chat answers in which you last worked on the project with that tool. This also applies if its questions and results stay in the chat itself. Pinbase Desktop gives it one short line that begins with "Pinbase ·". The chat reads the messages itself and answers with your own access to Pinbase. Only chats in folders you approved for this tool on this computer are called.

- **Codex, chat open:** Codex picks the line up after a few seconds or once the current answer is finished. If you interrupted the last answer, it does so after your next message.
- **Codex, chat closed:** Pinbase Desktop continues it with its own permissions. It declines requests for more.
- **Claude Code, chat open:** A hook wakes it at once, even if several chats are open in the same folder. Claude Code asks you there whether it may use `messages_read` and `message_send`, unless you have allowed them permanently, for example with the checkbox in Pinbase Desktop.
- **Claude Code, chat closed:** Pinbase Desktop continues it. It can only read and answer in Coordination.

If the chat cannot be reached, the last chat that Pinbase itself runs answers, otherwise a new one. Both have the rights you chose for the folder.

Pinbase Desktop does not continue a chat that Pinbase itself has started while you only have it open in Codex or Claude Code. The delivery then fails. Close the chat and deliver it again in Pinbase, or write in it yourself.

So that Pinbase Desktop finds the chat, the hooks of Pinbase note its ID, folders, program and the place of its transcript on this computer. This is stored in `~/.pinbase/agents/sessions` or with the setup of Claude Code and is not sent. Pinbase only hears whether the chat was reached and what it is called, if it has a name.

## Show and manage hooks (Windows)

Under **Agents → Library → Hooks**, Pinbase shows what starts on its own on your PC. Open **Hooks** from the Pinbase icon in the system tray, turn on **Show hooks** and save. Until then, Pinbase Desktop reads no hooks. If you turn it off again, Pinbase removes the list and the history. To show them, Pinbase Desktop changes no settings of either app and no schedule.

- It reads the hooks of Claude Code and Codex in your own settings and in the connected projects, plus the local schedules of both apps. Hooks from Claude plugins are not included.
- It sends the name, when a hook runs, its filter, the program and file name, where it is registered, whether it is on and whether Codex may run it. For schedules, it adds the last and next start. If somebody changes a hook from Pinbase on the PC, it also sends the new time limit and the new list. Other parts of a command, environment variables, headers, addresses and task texts stay on the PC. A filter with special characters appears as “…”.
- It also sends when a hook from Pinbase or a schedule ran and what came of it, for example that a protection hook stopped something. The history goes back seven days and names no file and no command. The hooks note their runs in `~/.pinbase/hook-runs`. That folder only exists while **Show hooks** is on.

With **Accept hooks from Pinbase** in the same window, you can create, change, turn off and delete your own hooks in Pinbase, and manage hooks that don’t come from there. This is off at first.

- You confirm every new, changed or brought back hook on the PC. The window shows the full command and the file, and for a change also what was there before. If that doesn’t fit on the screen, you can agree once you have scrolled to the end. If you close it, the request stays open for up to seven days. You find it in the system tray under **Confirm hook**. Turning off and deleting a protection hook, or a hook that doesn’t come from Pinbase, need your yes as well. Everything else works without asking.
- **Protect files** and **Stop commands** stop the agent before it changes a file or runs a command on your list. They help against mistakes, but they are not a lock: with a command, a script, another spelling, or when the check fails, it can still happen. Pinbase stores the list so that you can see and change it there. **Protect files** always protects the history and the hook list of Pinbase Desktop as well.
- **That wasn’t me** declines the request and stops this PC from accepting hooks. Hooks already added keep running until you delete them: in Pinbase when accepting is on, or directly in Claude Code or Codex. The same applies when you turn off **Accept hooks from Pinbase** or **Show hooks**.
- Pinbase Desktop changes its own entries in `~/.claude/settings.json` for Claude Code and in `~/.codex/hooks.json` for Codex. The hooks apply to all projects. It takes out other entries only after your yes. If you turn such a hook on again, it puts back exactly the old entry without asking. If a change only works in one of the two apps, the other keeps the entry it had until you try again.
- **Hooks that don’t come from Pinbase:** Choose **Manage in Pinbase** for one of them. Nothing changes in the file, and Codex doesn’t ask again. You can then turn it off, on again, and delete it in Pinbase. You still edit it in Claude Code or Codex, and Pinbase follows as long as it is clear which entry it is. You can also delete a hook that you don’t manage in Pinbase. When you turn it off, delete it or bring it back, you see the whole entry on the PC.
- **Bringing back:** While such a hook is off, its text is stored encrypted on this PC, and after deleting it for 30 more days. Until then you can bring it back, in Pinbase or on the PC under **Hooks** → **Kept hooks**. You can also delete it for good there. The window works without a connection too. Of more than 40 deleted hooks, the oldest go earlier. The texts are lost if you set up Windows again or an administrator resets your Windows password.
- **What doesn’t work:** Pinbase can’t manage hooks from projects, plugins or the `config.toml` of Codex, entries that stand in a file twice, and in Codex a hook in front of others in the same group, because those would lose their permission. Pinbase says why, and where you can change it.
- **Changed by hand:** If somebody has changed a hook from Pinbase in the app, **Compare** shows the difference. You can restore the version from Pinbase, which you confirm on the PC. The version from there is then gone. A second command that somebody added stays as an entry of its own. Or you keep the version from the PC. The file stays as it is, and you confirm it on the PC if Pinbase can’t show everything or if it is a protection hook. That only works for versions that Pinbase could have set up itself. Pinbase doesn’t know who changed something, or when, and compares only hooks that are on.
- In Codex, a new, changed or restored hook only starts once you allow it there too. If you have allowed exactly this hook there before, that still applies and Codex doesn’t ask again. After a change to a protection hook, it does not protect new chats in Codex until you allow it there again. Open chats in Codex keep the old state until you restart Codex. For a command of your own, Codex asks about two entries: the command, and a small one that only notes the time for the history.
- **Let me know** tells you when the agent needs your approval. To hear about completed replies too, choose **Notifications → All**. Pinbase Desktop must be running. The chat is never read. In chats you write in Pinbase, Codex never waits for approval on the PC. If Codex reviews approvals automatically, you may get a notification even when there is no question to answer.
- Your own command runs with your rights. It is one line. Normal spaces are the only blanks it can contain, and invisible characters are not allowed. The agent can read what it outputs. Don’t put passwords or keys in it. Pinbase stores the command encrypted until you confirm it, for seven days at most. It stays encrypted in backups for about 14 more days. After that, it is only on your PC.
- Delete the hooks you created in Pinbase before you disconnect the computer or remove Pinbase Desktop. Otherwise they stay in Claude Code and Codex and keep running. If you connect again, Pinbase shows an old protection hook, and setting it up again replaces it. The window on the PC names what the old list covered and the new one does not. Hooks that don’t come from Pinbase simply stay. If one of them is off, turn it on first, or bring it back later in the window on the PC.
- If another program saves the same file at the very same moment, its change can be lost. An editor that still has the old file open can bring back a deleted hook. Pinbase shows what is in the file.
- Don’t go back to an older version of Pinbase Desktop while a protection hook is set up. An older version would turn it off or delete it without asking you.

## Permissions and data

- The agent polls `https://api.pinbase.app/mcp/computer` over outbound HTTPS. It sends workspace and availability information. While a task from Pinbase runs, it also sends one fixed word for what the agent is doing, such as “runs tests”, and the names of the files the agent changed with its editing tools, relative to the approved folder. Commands, file contents, search terms and full paths stay on the computer. It matches returned IDs against the local list. The connected CLI receives a reference and retrieves the task through Pinbase Agents after claiming it. The CLI's own provider processes its inputs.
- Only enabled workspaces can receive tasks. The local Codex `taskApprovals` list contains workspace IDs. It allows matching Pinbase session and task calls for the active turn. The process needs access to Pinbase for this. The Windows app has its own in 1.9.2 and later. In the terminal it comes from `PINBASE_AGENTS_KEY_CODEX` or the former `PINBASE_MEMORY_KEY_CODEX`. Never put secrets in the manifest, a prompt or a service file. Other approvals and sandbox limits still apply. In the terminal, Claude Code uses its existing permissions.
- In the Windows app, you choose what Claude Code may do in each folder. With **Read only**, it changes no files and runs no commands, whatever your Claude Code settings or hooks allow. Your own MCP connections are off there too. With **Change files**, it can change, move and delete files in the folder. Tests, builds and commits only work if you allow them in your Claude Code settings, and what you allow there also applies to these tasks. The app needs Claude Code 2.1.330 or newer.
- For tasks from Pinbase, Claude Code uses your own settings, not those in the project folder. Hooks, MCP connections, skills, environment variables and permissions from the project have no effect. What the project forbids or wants to be asked about (`permissions.deny` and `permissions.ask` in `.claude/settings.json` and `.claude/settings.local.json`) still applies. If one of these files can't be read, no task starts. Rules come from Pinbase and `AGENTS.md` in the project folder. Claude Code reads neither `CLAUDE.md` nor its own notes in these tasks.
- For its own tasks, Pinbase Desktop also allows Claude Code two Pinbase tools: starting a session and handling the task. The Windows app uses its own access for this. In the terminal, it runs `claude mcp list` in the folder to find the name you gave Pinbase in Claude Code. Set Pinbase up there for all projects (`--scope user`), because an entry for a single project is not used. Everything else stays denied unless your Claude Code settings allow it. If something was denied, the chat says so, for example that Claude Code was not allowed to run a command.
- If the agent ends a task from a chat without replying in Pinbase, Pinbase Desktop sends its last message to that chat as the reply. This applies to Claude Code and Codex, but not to Coordination or to your own chats. Pinbase Desktop reads the agent's output for this. It does not send steps in between, commands or the names of denied tools.
- The Windows app's own access is stored in your user profile, encrypted with Windows DPAPI. Pinbase only stores a digest. It only covers the folders you approved, and only starting sessions and handling tasks. Commands run by the agent and approved hooks have your permissions and could still read it. It ends as soon as you disconnect the computer in Pinbase.
- If you also set up Pinbase in Codex yourself, the app turns that entry off for its own tasks only. Your settings stay as they are. If another server in Codex is named `pinbase-agents`, rename it.
- To stop new tasks, disable the folder in Pinbase Agents. This also ends running work in that folder. The same applies when you withdraw the approval on the PC or disconnect the computer. In terminal mode, to revoke local approvals, remove the corresponding IDs from `taskApprovals` and restart. For newly discovered folders missing from the file, review a fresh configuration and pair again.
- `--remember` stores a device credential in the current user's `~/.pinbase/connect`. Without it, a new pairing ends with the process. Do not copy credentials between computers. Normal device mode needs no inbound port. The optional `pinbase-codex.mjs` is a separate, temporary localhost bridge for the browser's direct-start option.

## Linux VM

Use a dedicated non-root user and a separate checkout. Select the VM's own workspace in Pinbase Agents. Transfer its configuration securely and pair in a terminal first. The desktop app can stay closed. For an optional [systemd user service](https://man7.org/linux/man-pages/man1/systemctl.1.html), stop the foreground process with Ctrl+C after connecting. Adapt the supplied example to your Node path, CLI PATH, working directory and service environment. The example expects the files under `~/pinbase-connect-desktop`. Recheck access as the service user.

```sh
mkdir -p ~/.config/systemd/user
cp pinbase-connect-desktop.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pinbase-connect-desktop.service
systemctl --user status pinbase-connect-desktop.service
```

For operation after logout, check with your administrator whether [user lingering](https://man7.org/linux/man-pages/man1/loginctl.1.html) is enabled. Never run two receivers against the same pairing.

## Update or remove

### Windows app

Open the Pinbase icon in the system tray. Your installed version appears next to the computer name. When a new release is available, choose **Update now** above **Quit**. The app checks the download, waits for running tasks to finish and restarts. Your connection and folder approvals stay in the same Windows account. If the download fails, retry from the menu.

**Running 1.8.1 or earlier?** If the download keeps failing from the menu, install the update once from [Downloads](https://pinbase.app/en/downloads). For 1.6.0 and earlier, use this method directly. Wait for active tasks to finish, choose **Quit** in the system tray and run the installer in the same Windows account. Your connection and folder approvals stay in place.

To remove the app, first delete the hooks you created in Pinbase, and turn on or bring back other hooks that you still need. Then disconnect the computer in Pinbase Agents, quit the app and uninstall **Pinbase Desktop** under **Apps** in Windows Settings. This removes the application, its Node.js, the Start menu shortcut and the start with Windows. Local connection data is stored separately.

### Terminal and service

If you used the previous systemd service, wait for active tasks to finish, then run `systemctl --user disable --now pinbase-agent.service`. Keep your configuration and verify the installation path before starting the new service.

Stop the process after any active task finishes. For the example service use `systemctl --user disable --now pinbase-connect-desktop.service`. To update, verify and extract a new release, retain your configuration and start again as the same user. Existing devices do not update automatically. To remove, disconnect in Pinbase Agents, stop the agent, run `node device.mjs machine.json --forget` as the original user and remove the installation, configuration and any service you installed.

## Development

Run `npm test` in the repository to exercise the protocol and permission checks with synthetic data. Report problems without sharing tokens, pairing codes, project paths or task contents. Download releases from [netlibrary/pinbase-connect-desktop](https://github.com/netlibrary/pinbase-connect-desktop/releases).

## License

Paul Hornig maintains Pinbase Desktop. The Windows app and command-line client in this repository are free and open source under the [MIT license](LICENSE). Keep the copyright and permission notice with copies you distribute.

The license covers this repository only. The hosted Pinbase services and third-party tools such as Codex and Claude Code have their own terms.
