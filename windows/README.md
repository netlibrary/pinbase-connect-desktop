# Windows build

Run `npm test` and `npm run build:windows` on Windows x64 with Node.js 22+, npm, Windows Installer, the .NET Framework 4.8 developer tools and [WiX 3.14.1](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm). Set `WIX_BIN` to the extracted folder containing `candle.exe` and `light.exe`. The build needs the folders of the official Node.js ZIP and of the WebView2 package: `npm run build:windows -- -NodeFolder <folder> -WebViewFolder <folder>`, see [Included Node.js](#included-nodejs) and [Included WebView2 files](#included-webview2-files). The default build requires [release signing](#release-signing). The local self-check loads the embedded JavaScript modules, verifies the tray menu and draws every window once without showing it. It does not start a helper or touch a pairing.

The installed executable embeds the receiver and extracts the modules under the current user's local application data. It runs the Node.js in `Program Files\nodejs` if that is version 22 or later, otherwise the included one, see [Included Node.js](#included-nodejs). The tray uses a WPF window hosted by the Windows Forms process. Its XAML and Pinbase wordmark are bundled with the executable. The .NET UI talks to its own hidden Node process over redirected input and output. The default browser confirms the PC through a one-time loopback redirect. Connect returns candidate folders after verifying the local device credential. Local approvals come only from the desktop dialog. Keep one helper per device running.

The Windows build exercises notification preferences, activation, tray buttons and windows on the compiled app with an isolated registry and a recording notification sink (`NotificationTests.cs`, `ApprovalTests.cs`, `FolderTests.cs`). Each request owns its own entry until confirmation, cancellation or expiry.

The app puts the worker into a Windows job object that ends with the app (`Job.cs`). However the app ends, the worker and everything it started end too. Sign-in windows and the installer of an update are started by the app itself and stay outside. `JobTests.cs` kills a stand-in for the app and expects no process to be left.

Claude Code runs in a job object of its own inside that one. The worker starts it as `Pinbase Agent Connector.exe --run <program> <arguments>`. This process passes the streams and the exit code through and holds the job. Once it ends, everything Claude Code started ends, also what no longer has a living parent.

## Agents and folders

| Direction | Message |
| --- | --- |
| to the app | `agents{items:[{tool, state, waiting, login:{exe, args}}]}` with `checking`, `missing`, `login`, `old`, `failed` or `ready`. An agent that is not in the list is not shown |
| to the app | `ask{id, request, title, folder, pick, expires, claudeAvailable}`, `cancel{request}` |
| to the app | `folders{claudeAvailable, items:[{id, title, folder, codex, claude}]}`, `claude` is `null`, `read` or `edit` |
| to the app | `folderSaved{id, activate}`, or `saveError{id}` and `folderError{id}` |
| to the app | `finishing{items:[{tool, title}]}` after `stop`, for as long as tasks are running |
| to the worker | `agentsCheck{path}` |
| to the worker | `allow{id, request, folder, codex, claude}`, `deny{id, request}`, `folderSave{id, codex, claude}` |

`agentsCheck` is sent after connecting, with every request, on opening the menu and every three seconds while `AgentsDialog` is open. Its `path` comes from the settings of Windows, because a running app never learns about a PATH that changed. Sign-in runs in a console window of its own. The addresses of the guides are fixed in `Agents.cs`.

`FolderDialog` handles a request and the change of a folder that is already allowed. One request is shown at a time, and closing it declines. After new content, clicks count only after a second. No button reacts to Enter. The window stays until the worker answers: `activate` asks for one more click in Pinbase, an error of a request ends it, and an error of a change keeps the choice. With both agents off, it asks once more before the approval ends. An agent that is missing or too old cannot be chosen, but one that was allowed before can be taken away. One that is not signed in is not suggested.

After a new connection `AgentsDialog` opens once no request is waiting. The question about starting with Windows comes after all of these windows are closed.

## Chats

The window of the chats works without a connection to Pinbase. It has three parts:

| Part | Where |
| --- | --- |
| Window | `ChatHost.cs` with `ChatFrame.cs` (frame and title bar), `ChatPage.cs` (what it shows) and `FolderPicker.cs` |
| Page | `chat/ui`, built into the app and shown in WebView2. `site.json` lists its files, their types and the content security policy |
| Core | `chat/main.mjs` in a Node.js process and a job object of its own. It owns the chats and starts the agents |

`build.ps1` embeds every file below `chat` except `*.test.mjs`, `chat/test` and `chat/PLAN.md`. The app extracts the core next to the other modules. The npm and ZIP archives do not contain the chats.

`ChatPage.cs` shows the page if it is compiled with `/define:WEBVIEW` and the WebView2 assemblies, which `-WebViewFolder` does. Without it the window only shows a note. Such a build is for trying out the rest: it needs `-Unsigned` and gets no `SHA256SUMS`. The same note appears on a PC without the WebView2 Runtime, which Windows 11 includes. If a virus scanner has taken away or blocked one of the three files of WebView2, the note asks to install the app again. If WebView2 is there but does not start, for example because its folder cannot be used, the note offers another try.

The page has no network. Four switches of the browser see to that, because no rule of the page can stop WebRTC. One of them is there for names only: without it, WebRTC over TCP asked Windows for the address of a server, and the name of that server could carry what a drawing had read. WebView2 ignores `--force-webrtc-ip-handling-policy`, which Chrome knows, and needs `--webrtc-ip-handling-policy`.

`ConnectDesktop` starts over with every new connection. `ChatHost` lives longer: `Leave` closes the window before the message loop ends, `Enter` opens it again in the next one, and the core keeps running in between. The core starts with the first line of the page. Ten minutes after the window was closed it ends, unless a chat still works or waits or the local AI is being downloaded. If it ends by itself, the page starts over and gets a new one. The third time within five minutes the page waits for the user, and a window that is opened again tries once more.

A page or browser that has crashed starts over at once. The third time within five minutes the window shows a note with **Try again** instead. WebView2 tells when the page has taken no click or key for about 16 seconds. The window then asks the page, and only if there is no answer for another ten seconds the page starts over. The core and its chats go on, and the page gets back what the core has of it, also what was typed up to half a second before. A drawing that hangs does not stop the page, because every drawing has a process of its own. If that process crashes, or if the drawing sends the page more than 500 messages within a second, the page says that it cannot be shown. It tries again when the view or a drawing changes. The browser keeps such a process for up to ten seconds after the drawing is gone, so scrolling through 40 topics takes up to 41 of them for a moment.

Everything goes as one line of JSON. Lines of the page are untrusted. The app reads only those that begin with `{"host":"` and wraps the ones that begin with `{"id":` as `{"page":"…"}`. It drops everything else and lines over 1 MiB.

| Direction | Message |
| --- | --- |
| page to app | `pick{id, kind, for}` with `folder` or `files`, `paste{id, for}`, `url{url}`, `zoom{value}`, `ready`, `retry` |
| app to page | `{on:"core"}` after the core has ended, `{on:"down"}` if it ended too often, `{on:"show", chat}`, `{on:"broken", urls}` after the process of these drawings has crashed |
| app to core | `picked{id, kind, for, paths}`, `path{value}`, `consoleEnd{agent}`, `file{id, path}`, `quit` |
| core to app | `state{working, asking, loading}`, `notice{kind, chat, title}`, `console{agent, exe, args}`, `file{id, status, type, headers, body}` |

All other lines of the core go to the page as they are. The page never learns a path from the app: the core checks what was picked and answers.

While drawings are open, the core watches their folder. Windows then refuses to rename or delete a folder above it, such as the project folder. This works again once the drawings are closed.

A click into a drawing cannot change the clipboard: `document.execCommand` does nothing there. What somebody copies from a drawing with Ctrl+C or the menu is up to the drawing, as in any browser.

WebView2 keeps its data in `webview2` in the app's data folder. After a crash, its reports in `EBWebView\Crashpad\reports` can hold parts of a chat. They are not sent to Microsoft, and the app deletes them whenever the page opens or closes. One that is written while the window closes stays until the next time.

`window.txt` in the app's data folder holds the place of the window and the size of the page. `chats.used` appears next to it with the first chat, or when somebody chooses to go without a connection. Once it exists, a start by hand opens the chats and does not ask for a connection. After an update the installer starts the app with `--autostart`, like Windows does, and no window opens. A second start sets the event `Local\Pinbase.ConnectDesktop.Chats`, and the running app opens the window.

`ChatTests.cs` covers all of this with a page and a core that stand in for the real ones. It also runs a copy of itself without each of the files of WebView2. It runs on a desktop of its own that nobody sees and never reads the clipboard.

`PageTests.cs` shows the real page in WebView2 with the real core, whose agents only pretend (`chat/test/serve.mjs`). It types, clicks and pastes with messages of Windows, lets hostile drawings try to get out, look up names, copy and flood the page, crashes the page, the browser and a drawing, lets the page hang, takes the folder of WebView2 away, and checks that no process is left, also not of an Ollama that the chats have started. It has a window station of its own, so the clipboard, mouse and keyboard of the user are out of reach. It cannot try what needs a real screen or keyboard: dragging the window, the snap menu, keys of a browser such as F5, and a screen reader. Check these by hand before a release.

## Project tools

The paired worker receives time-limited requests through the regular device poll. After local confirmation it creates a per-system profile in `%LOCALAPPDATA%\Pinbase\Connect Desktop\mcp`, encrypted for the Windows user. The server receives a digest. The stable stdio bridge checks the working directory and uses the profile to contact the fixed Pinbase MCP endpoint. Configuration tools and tray events carry no bearer token. A successful check confirms MCP access through that bridge. Already running chats may need to reopen the project.

## Agent access

`agent-access.mjs` creates one access for both agents in `%LOCALAPPDATA%\Pinbase\Connect Desktop\access`, encrypted for the Windows user and bound to the pairing. Heartbeats carry its SHA-256 only, and only after the file was read back. The server answers with `active`, `waiting`, `expired`, `locked` or `mismatch`. Work starts only with `active`. Without an answer to this field, idle processes close and a running task finishes. The file is never deleted, only replaced after a new pairing.

Codex gets the access through a variable with a random name for each start. It never appears in arguments or output, and commands of the agent see an empty value.

Claude Code always uses this access. It starts `access-helper.mjs`, which reads the encrypted file and prints the headers for `/mcp/desktop`, together with the grant of the one folder. The arguments only name the file.

The server renames its tools. `pinbase.mjs` is the only place that knows the names. Before each task the app asks the server with `tools/list` and uses the newest name it offers, and the permissions cover both.

With `PINBASE_AGENTS_KEY_CODEX` or the former `PINBASE_MEMORY_KEY_CODEX` set, only Codex uses that key, and `agentAccess` says so in `tools`. The worker asks Pinbase itself before the first start and whenever Codex cannot reach it. Only HTTP 401 counts as an invalid key, and then Codex starts in no folder for 30 minutes.

## Stopping a run

The server names the delivery to stop. `process-tree.mjs` ends the process of exactly that delivery and everything it started, checked by process ID and start time. The end is reported once all of them are gone. Codex is asked to interrupt the turn first and has ten seconds. For Claude Code in the terminal, running processes are noted next to the pairing in `<id>.runs`. The next start ends those whose Pinbase Desktop is gone. If Claude Code itself is gone by then, it ends the commands Claude Code started up to the last time it was seen running, noted every two seconds. Later ones are left alone, because Windows may have given the process ID to another program.

## Hook lists

`hooks.mjs` reads the lists only while **Show hooks** is on. Both switches of the dialog are stored in the app's data folder and belong to one pairing. A new pairing starts with them off. Every heartbeat carries their state, and the server drops the last list when **Show hooks** is off. Only a clearly recognised program and its script are named; an unclear command is sent without either. A list is sent only if the server answered with `hooks: true`. Codex reports its hooks through the `hooks/list` request of its app server, so registered and trusted stay separate. It answers for each folder on its own, and where hooks are switched off it lists nothing and says nothing about it. The worker therefore also asks for the Codex folder itself, outside the projects. If own entries are in the file but not listed there, all hooks are off (`off`). If they are only missing for a connected project, its `.codex/config.toml` switches them off (`offIn`). IDs are keyed with a random value that never leaves the PC, which means the server cannot test guesses about a command. While the file with the switches is in use by another program, nothing is saved and the heartbeat does not say that they are off, because the server would drop the list and end waiting orders. The file is read again before every heartbeat.

### Runs

`hook-runs.mjs` keeps the journal in `%USERPROFILE%\.pinbase\hook-runs`, not in AppData, because a packaged app sees its own copy of that folder. There are nine files, one per UTC day: seven full days reach back into an eighth, and the file of tomorrow is empty. One line is `time id tool moment result` and never holds a path, a command or a rule. Only the worker creates the folder, and only while **Show hooks** is on. It deletes the folder when that is switched off, as soon as the server no longer knows the pairing, and at a start without a pairing. Quitting keeps it. The hooks append to files that exist. The worker only empties the file of tomorrow.

| Hook | Who writes | Result |
| --- | --- | --- |
| Protection hooks | the check itself | `stopped`, `passed`, `error` |
| Own commands | a second handler beside the command | `started` |
| Notice | the worker, after the app sent `noticed` | `done` |
| Schedules | the worker, for each new last start | `started` |

The journal is a report, not a proof: every program of this user can write to it. A line in any other form is ignored. The list carries at most 100 rows of the last seven days. `stopped` and `error` stay single, the others are counted per day. Errors beyond the newest 40 are counted per day as well. If more than 100 rows are left, errors go in first, then the last row of every hook, tool and moment, then stops, then the rest. New rows of `stopped` and `error` go out with the next round, the rest with the regular list.

The new fields, protection hooks and runs are sent only if the server answered with `hookGuards: true`. An older server would refuse the whole list.

## Hook orders

A second switch, **Accept hooks from Pinbase**, lets the server send orders. It needs **Show hooks** and is stored with the same pairing. Orders arrive with the heartbeat and wait in their own queue. `off`, `on` and `delete` carry only IDs and run directly. A `set` order opens `HookDialog` and is written only after a yes there. So do `off` and `delete` of a protection hook, everything that takes out or puts back an entry that did not come from Pinbase except `on`, `restore`, and `keep` if the list could not show the whole difference. The record on this PC decides what is one, not the order. The yes sends back the hash of what was shown: order, commands and file content. If anything differs by then, the dialog shows the new state and asks again. The server must accept `begin` before a file is touched.

One dialog is open at a time and every waiting order has a row in the tray menu. The dialog has no default button, its focus starts on the heading and Escape closes it. Closing sends nothing. For one second after its content changed, its buttons take no click, because that click may have been meant for something else. Commands are laid out in full and only the body scrolls. If it does not fit, the yes stays disabled until the body was scrolled to its end once, and a hint above the buttons says so. That does not apply to "Let me know", whose lines Pinbase Desktop writes itself. New content starts at its top again. A failed result keeps its window; the same order asks again only after it was closed.

**That wasn’t me** does not wait in the queue. The worker switches accepting off at once and runs nothing that was queued before, then it saves the switch and reports to the server. The dialog says that it is off after the worker sent `hooks` with `accept: false`, which it does only once that is saved. `refuseError` means that it is off but not saved yet. The worker tries again with every heartbeat. The settings window shows the switch as off in both cases.

The next heartbeat then says `hookOrders: false`, and the server ends all waiting orders. That happens even if accepting is on again by then, also after a restart, so nothing that was open at the click can run later. The heartbeat after that takes new orders.

A command is one line. U+0020 is its only blank, and all other whitespace, control, format and default ignorable characters and U+2800 are refused. Letters that Windows draws as nothing are shown with their number, such as ‹U+1700›. `commandAllowed` in `hook-orders.mjs` holds the full rule, which the web and the server check as well.

A program is written with its full path. A batch file or `cmd` starts through `cmd.exe --% /d /c "set NoDefaultCurrentDirectoryInExePath=1&…"`, because batch files often name their programs without a path and `cmd` would look for them in the open project first. The line reads the same in cmd, Windows PowerShell and PowerShell 7. Both apps append their own code on a new line, which `--%` does not reach. A path with `% ^ & !` is refused as `program`.

`hook-file.mjs` replaces only the span of an own entry and leaves all other bytes as they are. `own-hooks.json` in the app's data folder holds the confirmed entries and belongs to one pairing. After a new pairing, older entries count as not from Pinbase. If a new protection hook replaces such an old check, the worker reads the old list from its line without running it (`listOf` in `hook-guard.mjs`). `dropped` holds the rules that the new list does not contain, and the dialog shows them as no longer protected or stopped. With `unread`, the line was not exactly in the format of Pinbase, and the dialog says that it cannot tell. While the file is in use by another program, no order runs and no list is sent. A record with damaged content is renamed to `own-hooks.<time>.damaged.json`, and a new one starts. The full command stays in this record and in the two hook files. The hook list sends its short form.

A hook file can be in use right after it was written, for example by a virus scanner. The worker then reads it again for two seconds. If that does not help, the order stays open in the record, its dialog keeps saying that it is being written, and no other order runs and no list is sent until a later heartbeat can read the file. That also holds after a restart.

For each app, the list says what became of a managed hook:

| State | Meaning |
| --- | --- |
| `on`, `off` | The confirmed entry is in the file, or it was taken out by `off` |
| `changed` | The confirmed entry is no longer in the file as it was written. `delete` drops it from the record and leaves the file alone. `restore` and `keep` see below |
| `old` | The last `set` worked for the other app but not for this one, which keeps the entry it had. `off`, `on` and `delete` work on that entry. The state stays, even while the entry is turned off, until a `set` works. An entry whose `node.exe` is gone has this state too |

An entry changed by hand is sent with the ID of its hook as long as it is certain that it is ours. A check, a notice hook and the note of an own command carry a proof in their text. Without one, the place decides: the entry stands where the own entry was, and nothing else in that list changed since the last look. The record keeps hashes of the lists for this. From then on the entry is followed by its new content. Once the worker has seen that the entry is gone, a different one that comes to that place later is not taken for it. If other entries changed as well, it could be somebody else's, so it is sent without an ID and counts as new.

`hook-compare.mjs` tells how such an entry differs from the recorded one. The list only names what Pinbase already shows of a hook, and `hidden` for the rest: a changed argument is said to have changed, never shown. `restore` puts the recorded entry back at its place; what somebody else added to it goes on as an entry of its own. `keep` writes nothing into the file. It takes the entry into the record, but only if `groupsFor` would write exactly the same for some definition, so that switching it off and on or a later change loses nothing. For a check only its list and its time limit may differ, with at least 10 seconds. `mark` ties a `keep` to the content that was shown. It is an HMAC with a key that stays on this PC.

The ready-made notice hook runs `node` with a one-line script that writes two words, such as `claude done`, to a local named pipe. Folder approvals take priority. The worker receives `noticed` only when Desktop hands an allowed message to Windows. Windows may still silence it, for example during Do not disturb.

### Windows notifications

The Start menu shortcut, the running process and the toast notifier share the app ID `Pinbase.Desktop`. The shortcut supplies the Pinbase Desktop name and icon. Each start also writes both to `HKCU\Software\Classes\AppUserModelId\Pinbase.Desktop`, for an app that runs without the shortcut; uninstalling removes the key. Before the first message of a sender, Windows answers the question for its setting with `0x80070490`, which does not count as turned off. The x64 build uses the Windows Runtime metadata from `System32\WinMetadata`. On an installed test system, verify that the sender and icon match the shortcut after both a fresh installation and an upgrade. Test activation while the app is running.

The local `Notifications` value under `HKCU\Software\Pinbase\Agent Connector` stores the mode and pause deadline in UTC milliseconds. A missing value means important only. Muting and pausing suppress background prompts as well as toasts. Pending requests remain accessible from the menu until they expire. No message is queued for replay. Uninstall removes the value and upgrades preserve it.

`ApprovalTests.cs` also covers these dialogs without showing a window. The self-check draws every state once.

## Installation and updates

The installer places the [MIT license](../LICENSE) next to the executable as `LICENSE.txt`. The ZIP and npm archives include the same text as `LICENSE`. Keep the copyright and permission notice with redistributed copies.

The public EXE contains the per-user MSI. It installs under `%LOCALAPPDATA%\Pinbase Agent Connector` and adds a Start menu shortcut. Keep the MSI UpgradeCode and component ID stable across releases. Pairing, local permissions and the admin configuration remain outside the program directory. A manual install asks the user to close an existing instance. Running the installer of the version that is already in place brings back missing files.

At startup, every four hours and on opening the menu after 15 minutes, the app checks `https://pinbase.app/agent-connector.json`. Only a newer stable version enables the button. On click the app checks the manifest again, verifies the GitHub download against the published SHA-256 and embedded version, waits for current tasks, then starts the installer. Windows Installer handles rollback. A failed download leaves the existing process running.

The former version is removed after the new files are in place (`afterInstallExecute`). Files that did not change stay untouched, and a failure brings all of the former version back. This needs strict component IDs: never give a file a new component or an existing component a new ID.

### Included Node.js

The installer puts `node.exe` and its license into `%LOCALAPPDATA%\Pinbase\Node`. Hooks and project tools name the full path of Node.js in the files of Claude Code and Codex, so this path must stay the same in every release. It has no blank of its own, because a line for Codex would need a short name then.

An installed Node.js 22 or later in `Program Files` comes first. Only an administrator can change it, and entries written before keep matching. The included one can be changed by every program of the user, so **Protect files** also protects it when it runs the check. An entry for project tools counts as ours with either of the two. Lines that name an installed Node.js stop working when the user removes it. Pinbase marks such a hook as not up to date, and saving it again writes the path that is there now. Setting project tools up again replaces their entry.

A chat can still run the included `node.exe` during an update. With the same Node.js version the file is not touched. With a new one, Windows moves the old file away, deletes it at the next restart and reports 3010. The setup starts the app then, because the new version is in place.

The build takes `-NodeFolder` with the unpacked official ZIP for x64. `windows/node.json` pins the version and the SHA-256 of `node.exe` and `LICENSE`. Take the first one from the signed `SHASUMS256.txt` of the release (`win-x64/node.exe`), and compute the second one from the ZIP after checking the ZIP against the same file. The build stops if a value is empty or differs, or if `node.exe` is not signed by the OpenJS Foundation. `-Unsigned -TrialNodeExe <path> -TrialNodeSha256 <hash>` builds with any other `node.exe` for trying it out. That installer has no license text, gets no `SHA256SUMS` and must not be published.

### Included WebView2 files

The app needs three files from the package `Microsoft.Web.WebView2` next to its executable. The WebView2 Runtime itself belongs to Windows. `-WebViewFolder` takes the folder of the unpacked package from `https://www.nuget.org/packages/Microsoft.Web.WebView2`. `windows/webview2.json` pins the version, the SHA-256 of the package and of each file. The build stops if a file differs or a program is not signed by Microsoft.

For a new version, check the package with `dotnet nuget verify` or compare its SHA-512 with the one nuget.org shows, then enter the new values. Its license asks for its text to go along, so the installer adds `LICENSE-WebView2.txt` and `NOTICE-WebView2.txt`.

An update replaces these files together with the executable, after the app has ended. With the same version they are not touched.

### Large installers

Versions up to 1.9.2 load at most 16 MB in 90 seconds. An installer with Node.js is larger, so they need a small release in between. Build it with `-WithoutNode`. Everyone who runs such a version has Node.js installed. Newer versions load up to 64 MB in ten minutes and read `next` in the manifest:

```json
{ "version": "<small>", "sha256": "<small>", "next": { "version": "<large>", "sha256": "<large>" } }
```

The outer entry stays on the small release. `next` always names the newest one and needs a higher version. On GitHub the large release must be the one marked as latest, because the README links to it. `UpdateTests.exe --published` checks both entries.

### Start with Windows

After the first connection the app asks once whether it should start with Windows. Without a yes nothing is written. The menu changes it later. The entry is `Pinbase Desktop` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` with `--autostart`. With it, the app opens no window by itself: without a connection the welcome window waits for a click on the icon. If Pinbase cannot be reached yet, a saved connection is tried again every 15 seconds. If the user turned the entry off in Windows (`StartupApproved\Run`), the app never changes that and opens the Windows settings instead. Uninstalling runs the app with `--forget-autostart`, an update does not. `AutostartTests.cs` uses a registry of its own in a temporary file.

## Optional Pinbase Admin access (1.4.0)

Pinbase Desktop can show **Open Pinbase Admin** in the notification area. The paired computer must receive a current confirmation for the verified Connect administrator. An older backend, a regular account or a computer without local configuration shows no Admin item.

On the authorized PC, put one OpenSSH destination (an existing alias or `user@host`) in `%LOCALAPPDATA%\Pinbase\Connect Desktop\admin-target.txt` and restart the app. Use a target already trusted by Windows OpenSSH with noninteractive sign-in. Keep all SSH credentials and host verification in OpenSSH. Never put passwords, options or keys in this file. Remove the file and restart to disable the local entry.

Opening Admin starts a loopback-only forward for port 5100. The tray opens the default browser after checking the dashboard title. Sign in to the dashboard as usual. If the port is busy, close the other application or tunnel first. Pinbase Desktop only manages its own SSH process. Choose **Disconnect Admin** to close the tunnel. It also closes on exit, loss of pairing, failed device contact or expiry of the 90-second permission check. Closing the browser alone leaves the tunnel open.

## Windows icon

Run `node brand/scripts/buildBrand.mjs --desktop` from the directory containing the brand, frontend and desktop repositories to regenerate the icon and the transparent tray-menu wordmark. The compiler embeds `windows/pinbase.ico` as the icon of the executable. Windows uses it for the tray and the dialogs as well. The 32-bit ICO uses a transparent background. The P fills about 89% of each frame’s height. Small frames (16, 20, 24, 32, 40 and 48 px) use the toolbar geometry and gradient for light and dark backgrounds. Large frames (64, 96, 128 and 256 px) use the full mark. Frames through 64 px use BGRA with an AND mask. Larger frames use PNG.

The build checks verify transparent backgrounds and mark height for the shell icon and all ten sizes in the file.

Check the built EXE in Explorer at small and large icon sizes. Firefox on Windows can show its generic executable symbol in the downloads list even when the file has a custom icon.

## Release

- Use the approved commit for the version in `package.json`. Check the package version against `node device.mjs --version`.
- Use the matching set in `dist`. Verify the SHA-256 for the ZIP matches `frontend/src/p_connect/pinbaseConnectDesktop.ts`. If signing the executable, refresh its checksum afterward.
- After release approval, attach `Pinbase-Connect-Desktop.exe`, `pinbase-connect-desktop-<version>.zip`, `pinbase-connect-desktop-<version>.tgz` and `SHA256SUMS` to the corresponding GitHub release. The product name is Pinbase Desktop. The repository is netlibrary/pinbase-connect-desktop and the package is @pinbase/connect-desktop.
- Verify downloads before deploying the frontend. Publish the exact EXE SHA-256 and three-part version in `frontend/public/agent-connector.json` together with the web download links. Verify the live manifest against the GitHub release. The backend must support desktop status reports and approval requests before the desktop flow is enabled.
- Set the published version, ZIP checksum and user-facing highlights in the frontend together. Deploy the backend fields for desktop version reporting before querying them in Connect, the dashboard and the inbox. An unreported version does not imply a failed connection.
- Run `dist\UpdateTests.exe --published <version>` with the current live version before the release and with the new version after publishing the manifest. This exercises the native .NET download, TLS, redirect, digest and package checks without starting an installation.

### Moving the release repository

1. Keep the installer name `Pinbase-Connect-Desktop.exe`. Test the signed transition build on Windows 11 with Smart App Control enabled. Check a fresh installation and an upgrade from 1.8.1, including the saved connection and folder approvals. Publish the approved release under `netlibrary/pinbase-connect-desktop`.
2. Before renaming the repository, give installed clients time to update and verify the manual download instructions in both languages. Clients through 1.8.1 cannot follow a repository move. They may need to run the new installer once from [Downloads](https://pinbase.app/en/downloads). Keep the original repository address available during any ongoing certificate review.
3. Rename the existing repository to `netlibrary/pinbase-desktop`. Leave the old name unused so [GitHub can redirect existing links](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository). The transition build accepts one HTTP 301 to the exact same tag and filename under the new name, then one HTTP 302 or 303 to a GitHub release asset. The manifest never follows redirects.
4. Run the transition build's `UpdateTests.exe --published <version>` again after the move. Check the EXE, ZIP and npm archive against the published checksums. Update Git remotes, repository metadata, download links, handbook and icon build paths. The backend pins an older npm archive. Update its URL in both the package manifest and lockfile, then verify the archive against the same integrity hash. Keep package names, service names, installer identifiers and release filenames stable.
5. Point subsequent builds directly at the new repository. Verify a fresh installation and an update from the transition build. Keep the old repository name available for the redirect.

## Release signing

Use the Windows SDK SignTool on PATH and a trusted code signing certificate in the build user's personal Windows store. Select its public thumbprint with PINBASE_SIGNER_THUMBPRINT. The build signs and verifies the app, the embedded MSI and the final setup/update executable, in that order. Each requires a trusted signature and an RFC 3161 timestamp. A failed build never authorizes publishing files from dist. Verify the signed package on a clean Windows 11 system with Smart App Control enabled, including initial installation, tray launch and update. Never turn protection off for this test.

`windows/build.ps1 -Unsigned` builds without a certificate, for trying the app on a PC with Smart App Control off. All other checks still run. Without the switch the build fails if a signature is missing.

### Protection hooks

`hook-guard.mjs` builds the one-line check for **Protect files** and **Stop commands**, `hook-rules.mjs` holds the rules. The web and the server have copies of the rules, and `vectors.json` is the common test. The check starts with a mark such as `'pinbase protect 1'`. With it, an old check from an earlier pairing is found, reported and replaced when the same kind is set up again. An update of the app never changes an existing entry. New code is written only with the next `set`.

Codex gets a line of at most 8,000 characters. If a list makes it longer, the order fails before a dialog opens. The dialog shows every rule and closes the full line behind **Technical details**, which does not have to be read before a yes.

For Claude Code, the list says `skipped` if the user's settings are no valid JSON or if an entry under `PreToolUse` or `PermissionRequest` has a wrong shape. Claude Code then leaves out the whole file. An own order gives `damaged` in that case. For Codex, `skipped` follows its warning about the user's hook file. `off` means that own entries are in the file while Codex lists no hook of the user and gives no warning.

Putting back an older version of the app is not supported. It would switch off and delete protection hooks without asking.
