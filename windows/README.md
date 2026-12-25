# Windows build

Run `npm test` and `npm run build:windows` on Windows x64 with Node.js 22+, npm, Windows Installer, the .NET Framework 4.8 developer tools and [WiX 3.14.1](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm). Set `WIX_BIN` to the extracted folder containing `candle.exe` and `light.exe`. No signing certificate is used by this build. The local self-check loads the embedded JavaScript modules, verifies the tray menu and constructs a hidden dialog. It does not start a helper or touch a pairing.

The installed executable embeds the receiver and extracts the modules under the current user's local application data. It requires the standard x64 installation of Node.js. The tray uses a WPF window hosted by the Windows Forms process. Its XAML and Pinbase wordmark are bundled with the executable. The .NET UI talks to its own hidden Node process over redirected input and output. The default browser confirms the PC through a one-time loopback redirect. Connect returns candidate folders after verifying the local device credential. Local approvals come only from the desktop dialog. Keep one helper per device running.

The Windows build exercises the notification click and tray buttons on the compiled app with hidden test dialogs. Each request owns its own entry until confirmation, cancellation or expiry. Test clicks only record which dialog would receive focus.

## Project tools

The paired worker receives time-limited requests through the regular device poll. After local confirmation it creates a per-system profile in `%LOCALAPPDATA%\Pinbase\Connect Desktop\mcp`, encrypted for the Windows user. The server receives a digest. The stable stdio bridge checks the working directory and uses the profile to contact the fixed Pinbase MCP endpoint. Configuration tools and tray events carry no bearer token. A successful check confirms MCP access through that bridge. Already running chats may need to reopen the project.

## Hook lists

`hooks.mjs` reads the lists only while **Show hooks** is on. The switch is stored in the app's data folder and belongs to one pairing. A new pairing starts with it off. Every heartbeat carries its state, and the server drops the last list when it is off. Only a clearly recognised program and its script are named; an unclear command is sent without either. A list is sent only if the server answered with `hooks: true`. Codex reports its hooks through the `hooks/list` request of its app server, so registered and trusted stay separate. IDs are keyed with a random value that never leaves the PC, which means the server cannot test guesses about a command.

## Installation and updates

The installer places the [MIT license](../LICENSE) next to the executable as `LICENSE.txt`. The ZIP and npm archives include the same text as `LICENSE`. Keep the copyright and permission notice with redistributed copies.

The public EXE contains the per-user MSI. It installs under `%LOCALAPPDATA%\Pinbase Agent Connector` and adds a Start menu shortcut. Keep the MSI UpgradeCode and component ID stable across releases. Pairing, local permissions and the admin configuration remain outside the program directory. A manual install asks the user to close an existing instance.

At startup, every four hours and on opening the menu after 15 minutes, the app checks `https://pinbase.app/agent-connector.json`. Only a newer stable version enables the button. On click the app checks the manifest again, verifies the GitHub download against the published SHA-256 and embedded version, waits for current tasks, then starts the installer. Windows Installer handles rollback. A failed download leaves the existing process running.

## Optional Pinbase Admin access (1.4.0)

Pinbase Desktop can show **Open Pinbase Admin** in the notification area. The paired computer must receive a current confirmation for the verified Connect administrator. An older backend, a regular account or a computer without local configuration shows no Admin item.

On the authorized PC, put one OpenSSH destination (an existing alias or `user@host`) in `%LOCALAPPDATA%\Pinbase\Connect Desktop\admin-target.txt` and restart the app. Use a target already trusted by Windows OpenSSH with noninteractive sign-in. Keep all SSH credentials and host verification in OpenSSH. Never put passwords, options or keys in this file. Remove the file and restart to disable the local entry.

Opening Admin starts a loopback-only forward for port 5100. The tray opens the default browser after checking the dashboard title. Sign in to the dashboard as usual. If the port is busy, close the other application or tunnel first. Pinbase Desktop only manages its own SSH process. Choose **Disconnect Admin** to close the tunnel. It also closes on exit, loss of pairing, failed device contact or expiry of the 90-second permission check. Closing the browser alone leaves the tunnel open.

## Windows icon

Run `node brand/scripts/buildBrand.mjs --desktop` from the directory containing the brand, frontend and desktop repositories to regenerate the icon and the transparent tray-menu wordmark. The compiler embeds `windows/pinbase.ico` directly. Windows uses this resource for the executable, tray and dialogs. The 32-bit ICO uses a transparent background. The P fills about 89% of each frame’s height. Small frames (16, 20, 24, 32, 40 and 48 px) use the toolbar geometry and gradient for light and dark backgrounds. Large frames (64, 96, 128 and 256 px) use the full mark. Frames through 64 px use BGRA with an AND mask. Larger frames use PNG.

The pairing dialog reads the embedded ICO frames directly. It displays the 40 px frame at 100% scaling and downsamples the next larger frame for intermediate sizes. The hidden build check verifies transparent backgrounds and mark height for the shell icon, all ten embedded sizes and intermediate sizes up to 160 px.

Check the built EXE in Explorer at small and large icon sizes. Firefox on Windows can show its generic executable symbol in the downloads list even when the file has a custom icon.

## Release

- Use the approved commit for the version in `package.json`. Check the package version against `node device.mjs --version`.
- Use the matching set in `dist`. Verify the SHA-256 for the ZIP matches `frontend/src/p_connect/pinbaseConnectDesktop.ts`. If signing the executable, refresh its checksum afterward.
- After release approval, attach `Pinbase-Connect-Desktop.exe`, `pinbase-connect-desktop-<version>.zip`, `pinbase-connect-desktop-<version>.tgz` and `SHA256SUMS` to the corresponding GitHub release. The product name is Pinbase Desktop. The repository is netlibrary/pinbase-connect-desktop and the package is @pinbase/connect-desktop.
- Verify downloads before deploying the frontend. Publish the exact EXE SHA-256 and three-part version in `frontend/public/agent-connector.json` together with the web download links. Verify the live manifest against the GitHub release. The backend must support desktop status reports and approval requests before the desktop flow is enabled.
- Set the published version, ZIP checksum and user-facing highlights in the frontend together. Deploy the backend fields for desktop version reporting before querying them in Connect, the dashboard and the inbox. An unreported version does not imply a failed connection.
- Run `dist\UpdateTests.exe --published 1.6.2` with the current live version before the release and with the new version after publishing the manifest. This exercises the native .NET download, TLS, redirect, digest and package checks without starting an installation.

## Release signing

Use the Windows SDK SignTool on PATH and a trusted code signing certificate in the build user's personal Windows store. Select its public thumbprint with PINBASE_SIGNER_THUMBPRINT. The build signs and verifies the app, the embedded MSI and the final setup/update executable, in that order. Each requires a trusted signature and an RFC 3161 timestamp. A failed build never authorizes publishing files from dist. Verify the signed package on a clean Windows 11 system with Smart App Control enabled, including initial installation, tray launch and update. Never turn protection off for this test.
