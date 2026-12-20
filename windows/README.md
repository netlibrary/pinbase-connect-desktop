# Windows build

Run `npm test` and `npm run build:windows` on Windows x64 with Node.js 22+, npm and the .NET Framework 4.8 developer tools. No signing certificate is used by this build. The local self-check loads the embedded JavaScript modules, verifies the tray menu and constructs a hidden dialog. It does not start a helper or touch a pairing.

The portable executable embeds the receiver and extracts the modules under the current user's local application data. It requires the standard x64 installation of Node.js. The .NET UI talks to its own hidden Node process over redirected input and output. The default browser confirms the PC through a one-time loopback redirect. Connect returns candidate folders after verifying the local device credential. Local approvals come only from the desktop dialog. Keep one helper per device running.

## Windows icon

The compiler embeds `windows/pinbase.ico` directly. Windows uses this resource for the executable, tray and dialogs. The 32-bit ICO places the blue P on a white rounded square. Use the light-background artwork from `pinbase-brand/aktuell` with `tab-symbol.svg` at 16, 20, 24, 32, 40 and 48 px and `marke-verlauf.svg` at 64, 96, 128 and 256 px. The mark is centered at 75% of the tile height. Frames through 64 px use BGRA with an AND mask. Larger frames use PNG.

Check the built EXE in Explorer at small and large icon sizes. Firefox on Windows can show its generic executable symbol in the downloads list even when the file has a custom icon.

## Release

- Use the approved commit for the version in `package.json`. Check the package version against `node device.mjs --version`.
- Use the matching set in `dist`. Verify the SHA-256 for the ZIP matches `frontend/src/p_connect/pinbaseConnectDesktop.ts`. If signing the executable, refresh its checksum afterward.
- After release approval, attach `Pinbase-Connect-Desktop.exe`, `pinbase-connect-desktop-<version>.zip`, `pinbase-connect-desktop-<version>.tgz` and `SHA256SUMS` to the corresponding GitHub release. The product name is Pinbase Connect Desktop. The repository is netlibrary/pinbase-connect-desktop and the package is @pinbase/connect-desktop.
- Verify downloads before deploying the frontend. The backend must support desktop status reports and approval requests before the desktop flow is enabled.
