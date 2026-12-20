# Pinbase Connect Desktop

[English](README.md) · [Connect](https://pinbase.app/app/connect) · [Downloads](https://github.com/netlibrary/pinbase-connect-desktop/releases)

Pinbase Connect Desktop empfängt Aufträge auf deinem Rechner oder deiner VM. Codex oder Claude Code bearbeitet sie im bestätigten Projektordner. Nach der Kopplung kannst du den Browser schließen. Auf dem Zielrechner muss eine Instanz des Agenten laufen. Ist er offline, warten gesendete Aufträge in Pinbase.

## Vorbereitung

Du brauchst Node.js ab Version 22 und eine angemeldete Codex- oder Claude-Code-CLI. Der Benutzer, der den Agenten startet, muss sie über den Suchpfad erreichen können. Richte Pinbase Memory unter **Gedächtnis → Agenten-Zugang** ein. Starte im Projektordner auf dem Zielrechner eine Sitzung und bestätige den Arbeitsort im Gedächtnis.

Verwende nur vertrauenswürdige Rechner und Ordner. Aufträge können Dateien ändern. Welche Ressourcen auch außerhalb des Arbeitsordners erreichbar sind, hängt von den Rechten der CLI ab.

## Windows mit Codex

1. Wähle in [Connect](https://pinbase.app/app/connect) **Rechner verbinden**, deinen PC und den gewünschten Projektordner. Weitere Arbeitsordner findest du unter dem Projektnamen. Eine Freigabe gilt nur für den jeweils angezeigten Arbeitsort.
2. Lade unter **Windows · Codex** die Anwendung und die Einrichtungsdatei herunter. Die Windows-App setzt Windows 10 oder 11 (x64) und Node.js ab Version 22 im Standardinstallationsordner voraus. Starte `Pinbase-Connect-Desktop.exe` und wähle `Pinbase-Connect.pinbase` aus. Die Datei enthält deine Ordnerliste und erteilt keine lokalen Freigaben.
3. Gib den Code aus dem Fenster innerhalb von zehn Minuten auf deiner Connect-Seite ein. Im Infobereich lässt sich der Code erneut anzeigen. Beim Wechsel vom bisherigen Helfer beendest du zuerst dessen Prozess nach dem letzten Auftrag. Eine gespeicherte Kopplung wird im selben Benutzerkonto weiterverwendet.
4. Wähle **Freigeben** beim gewünschten Ordner und bestätige den angezeigten Pfad am PC innerhalb von zwei Minuten. Für einen bisher unbekannten Arbeitsort wählst du den Ordner zusätzlich direkt am Rechner aus. Ein Neustart ist dafür nicht nötig.
5. Connect prüft die Anmeldung in Codex, den Ordner, den Zugriff auf das Gedächtnis und die lokale Freigabe. Diese Prüfung verbraucht kein KI-Kontingent. Sobald **Einsatzbereit** erscheint, kannst du optional einen echten Testauftrag senden.

**Deaktivieren** beendet die Zustellung neuer Aufträge. Unter **Lokale Freigaben** im Infobereich kannst du die Freigabe für einen Ordner widerrufen. Bestätige nur eigene Anfragen. Zum Wechsel der Einrichtungsdatei wähle **Einrichtung öffnen**. Danach bestätigst du die gewünschten Ordner erneut. Die lokale Konfiguration liegt unter `%LOCALAPPDATA%\Pinbase\Connect Desktop`. Die App muss laufen, damit Aufträge ankommen.

## Agentenchat, Terminal und Server

Für unbeaufsichtigte Codex-Aufträge muss die lokale Freigabe bei der Einrichtung bestätigt sein.

1. Öffne **Connect → Deine Rechner → Rechner verbinden**. Wähle den Rechner, die Ordner und dein Werkzeug. Bei **Agentenchat** prüfst du den Einrichtungstext und fügst ihn auf dem Zielrechner in deinen Chat ein. Bestätige dort die Installation. Für die manuelle Einrichtung folge den Schritten 2 und 3.
2. Unter **Manuell** lädst du das [ZIP-Archiv](https://github.com/netlibrary/pinbase-connect-desktop/releases/tag/v1.2.0) und `machine.json` herunter. Vergleiche die Prüfsumme mit `SHA256SUMS`. Das geht mit `Get-FileHash` unter Windows, `shasum -a 256` unter macOS oder `sha256sum` unter Linux. Entpacke das Archiv außerhalb deiner Projekte. Lege `machine.json` neben `device.mjs`. Die Datei enthält mögliche Arbeitsordner und lokale Freigaben. Behandle sie vertraulich.
3. Öffne im entpackten Ordner ein Terminal. Prüfe die Ordner und Freigaben, bevor du den Agenten startest. Zusätzliche Pakete brauchst du nicht.

```sh
node device.mjs --version
node device.mjs machine.json --check
node device.mjs machine.json --remember
```

4. Gib den Kopplungscode innerhalb von zehn Minuten **nur in deinem eigenen Pinbase Connect** ein. Teile ihn nicht im Chat. Prüfe, ob die ausgewählten Ordner online sind. Erstelle unter **Gedächtnis → Projektübersicht** einen Auftrag und wähle den Rechner aus.

`--check` prüft das Dateiformat und listet Ordner ohne Netzwerkverbindung auf. Prüfe Anmeldung und Ordnerzugriff gesondert. Unter Windows prüft der Agent vor dem Empfang die Codex-Sandbox. Auch wenn der Rechner online ist, können lokale Dienste für die Sandbox unerreichbar sein.

## Verbindung testen

Öffne in Connect deinen Rechner, wähle einen aktivierten Ordner und klicke auf **Testauftrag senden**. Der echte Auftrag kann Kontingent bei deinem KI-Anbieter verbrauchen. Der Agent soll Projekt und Arbeitsordner ohne Dateiänderungen bestätigen. Eine erfolgreiche Antwort bestätigt diesen Weg. Andere Dienste können eigene Freigaben benötigen.

Prüfe für Codex Anmeldung und Pinbase Memory unter demselben Betriebssystemkonto. Prüfe bei Ordnerproblemen Pfad und Sandbox-Zugriff und lass die Isolation aktiv. Ändert sich die Ordnerliste im Terminalbetrieb, brauchst du eine neue Konfiguration. Der Agent übermittelt kurze Fehlercodes ohne den Wortlaut lokaler Fehler. Ältere Server zeigen eventuell nur eine allgemeine Warnung.

## Freigaben und Daten

- Der Agent fragt über ausgehende HTTPS-Verbindungen bei `https://api.pinbase.app/mcp/computer` an. Er übermittelt Arbeitsort und Verfügbarkeit und vergleicht zurückgegebene Kennungen mit der lokalen Liste. Die CLI erhält zunächst eine Referenz. Den Auftragstext erhält sie nach der Übernahme über Pinbase Memory. Der jeweilige KI-Anbieter verarbeitet die Eingaben.
- Nur aktivierte Ordner empfangen Aufträge. Die lokale Codex-Liste `taskApprovals` enthält Arbeitsort-IDs. Damit darf der Agent im laufenden Chat den passenden Pinbase-Sitzungsstart und Aufrufe zum zugestellten Auftrag bestätigen. Dazu braucht der Prozess den vorhandenen Zugang über `PINBASE_MEMORY_KEY_CODEX`. Keine Schlüssel in Konfiguration, Chat oder Dienstdatei eintragen. Weitere Freigaben und die Sandbox bleiben bestehen. Claude Code nutzt die bestehenden Rechte.
- Zum Stoppen neuer Aufträge deaktiviere den Ordner in Connect. Laufende Arbeit kann weitergehen. Im Terminalbetrieb entferne zum lokalen Widerruf die IDs aus `taskApprovals` und starte den Agenten neu. Fehlen neue Ordner in der lokalen Liste, prüfe die aktualisierte Konfiguration und kopple den Rechner erneut.
- Mit `--remember` liegt die Geräteanmeldung im Benutzerprofil unter `~/.pinbase/connect`. Ohne diese Option bleibt eine neue Kopplung nur während der Laufzeit erhalten. Kopiere keine Zugangsdaten zwischen Rechnern. Im normalen Betrieb ist kein eingehender Port nötig. `pinbase-codex.mjs` ist eine separate, temporäre Verbindung über localhost für den Direktstart im Browser.

## Linux-VM

Verwende einen eigenen Benutzer ohne Administratorrechte und eine eigene Projektkopie. Wähle in Connect den Arbeitsort der VM. Übertrage die Konfiguration geschützt und kopple die VM im Terminal. Die Desktop-App kann geschlossen bleiben.

Für den optionalen [systemd-Benutzerdienst](https://man7.org/linux/man-pages/man1/systemctl.1.html) beende nach der Kopplung den Prozess mit Strg+C. Passe Node-Pfad, Suchpfad zur CLI, Arbeitsordner und Dienstumgebung an. Das Beispiel erwartet die Dateien unter `~/pinbase-connect-desktop`. Prüfe den Zugriff unter dem Dienstbenutzer.

```sh
mkdir -p ~/.config/systemd/user
cp pinbase-connect-desktop.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pinbase-connect-desktop.service
systemctl --user status pinbase-connect-desktop.service
```

Für den Betrieb nach der Abmeldung kläre mit dem Administrator, ob [Linger](https://man7.org/linux/man-pages/man1/loginctl.1.html) aktiviert ist. Starte pro Kopplung nur einen Agenten.

## Update und Entfernung

Bei einem Wechsel von einer früheren Version des systemd-Dienstes deaktiviere zuerst den bisherigen Dienst mit `systemctl --user disable --now pinbase-agent.service`, sobald alle Aufträge abgeschlossen sind. Übernimm deine Konfiguration und prüfe den Installationspfad, bevor du den neuen Dienst startest.

Lass laufende Aufträge fertig werden und stoppe den Agenten. Für den Beispieldienst verwende `systemctl --user disable --now pinbase-connect-desktop.service`. Beim Update das neue Paket prüfen und entpacken, die Konfiguration behalten und den Agenten unter demselben Benutzer starten. Es gibt kein automatisches Update.

Zum Entfernen die Verbindung in Connect trennen, den Agenten stoppen und im ursprünglichen Benutzerkonto `node device.mjs machine.json --forget` ausführen. Anschließend den Installationsordner, die Konfiguration und den gegebenenfalls eingerichteten Dienst entfernen.

Die Tests im Repository laufen mit `npm test` und synthetischen Daten. Veröffentliche in Fehlerberichten keine Zugangsdaten, Kopplungscodes, Projektpfade oder Auftragsinhalte.
