# Pinbase Desktop

Für Claude-Aufträge und die Einrichtung von MCP-Werkzeugen benötigt Pinbase Desktop die eigenständige Claude-Code-CLI. Die Claude-App allein reicht dafür nicht. In PowerShell mit WinGet `winget install Anthropic.ClaudeCode` ausführen, im neuen Terminal `claude --version` prüfen, `claude` starten und anmelden. Unter Windows zeigt Pinbase Desktop, ob Claude Code gefunden wurde und angemeldet ist, und hilft dir weiter. Der Windows-Installer kann durch Smart App Control blockiert werden. Den Schutz eingeschaltet lassen.

[English](README.md) · [Pinbase Agents](https://pinbase.app/app/agents/systems/computers) · [MIT-Lizenz](LICENSE) · [Downloads](https://github.com/netlibrary/pinbase-connect-desktop/releases)

Pinbase Desktop empfängt Aufträge von Pinbase Agents auf deinem Rechner oder deiner VM. Codex oder Claude Code bearbeitet sie im bestätigten Projektordner. Nach der Kopplung kannst du den Browser schließen. Auf dem Zielrechner muss eine Instanz des Agenten laufen. Ist er offline, warten gesendete Aufträge in Pinbase.

Ab Version 1.5.0 meldet der Agent bei der Verbindungsprüfung seine Versionsnummer an Pinbase. Pinbase Agents kann damit passende Updates empfehlen. Es gibt keine automatische Installation. Beende nach dem letzten Auftrag die laufende App oder den Dienst und starte die neue Version mit demselben Benutzer und derselben Konfiguration.

## Chatfenster unter Windows

Ab Version 1.12 arbeitest du in Pinbase Desktop auch direkt am PC mit Claude Code, Codex oder einer lokalen KI über Ollama. Eine Verbindung mit Pinbase ist dafür nicht nötig. Klicke im Infobereich auf das Pinbase-Symbol und wähle **Chats öffnen**. Wähle einen Ordner und die KI und schreib, was passieren soll. Du siehst jeden Schritt und entscheidest, bevor Dateien geändert oder Programme gestartet werden. Pinbase speichert diese Chats nur auf deinem PC. Die [Anleitung](https://pinbase.app/handbuch/agents/chatfenster) beschreibt alle Funktionen.

## Projektwerkzeuge unter Windows einrichten

Pinbase Desktop ersetzt den Pinbase Agent Connector. Kopplung und Ordnerfreigaben bleiben beim Update erhalten. Die Installationsdatei heißt weiterhin `Pinbase-Connect-Desktop.exe`.

1. Verbinde den MCP-Dienst in **Pinbase Connect** und gib ihn für Pinbase Agents frei.
2. Wähle in **Agents → Projekt → Werkzeuge** die Werkzeuge pro Agentensystem. Prüfe den Ordner und starte die Einrichtung auf dem gekoppelten Rechner. Die Anfrage gilt 30 Minuten. Eine Freigabe für Aufträge ist dafür nicht nötig.
3. Prüfe in Desktop das Projekt, die Werkzeuge und die Rechte. Über das Symbol im Infobereich kannst du die Anfrage erneut öffnen. Bei einem Namenskonflikt bleibt der vorhandene Eintrag erhalten. Du kannst einen separaten Eintrag bestätigen.
4. Öffne einen neuen Chat im Projekt. Desktop prüft die Werkzeugliste. Für die offiziellen Context7-Lesewerkzeuge testet es zusätzlich eine Suche zur Vue-Dokumentation. Bei anderen Diensten führt der Test keine Werkzeuge aus.

Codex braucht ein vertrauenswürdiges Projekt und verwendet `.codex/config.toml`. Claude Code nutzt die lokalen Projekteinstellungen. Der neue Eintrag enthält einen lokalen Programmpfad und eine Profilkennung. Lass ihn auf dem Rechner. Die Zugänge werden außerhalb des Projekts mit Windows-Datenschutz (DPAPI) gespeichert. Widerrufe den Zugang in Agents und entferne bei Bedarf den zugehörigen Codex-Abschnitt oder führe im Projekt `claude mcp remove --scope local pinbase-tools` aus. Bei einem separaten Eintrag heißt der Server `pinbase-tools-2`.

## Vorbereitung

Du brauchst eine Anmeldung bei Codex oder Claude Code. Pinbase Desktop für Windows bringt Node.js mit. Für das Terminal installierst du Node.js ab Version 22. Die CLI muss im Suchpfad des Benutzers liegen, der den Agenten startet. Unter Windows sucht Pinbase Desktop ab 1.3.1 zuerst nach einer codex.exe im Suchpfad und dann in der für diesen Benutzer registrierten Codex-App. Installierst du Codex oder Claude Code später, öffne das Menü von Pinbase Desktop. Dann findet es sie ohne Neustart. Du musst den Windows-Suchpfad für die App nicht ändern.

Unter Windows richtet Pinbase Desktop ab 1.9.2 den Zugang von Codex zu Pinbase selbst ein, sobald du einen Ordner aktivierst. Die Variable `PINBASE_AGENTS_KEY_CODEX` (früher `PINBASE_MEMORY_KEY_CODEX`) brauchst du dort nicht mehr. Ist sie gesetzt, nutzt Codex sie weiter. Claude Code nutzt immer den Zugang der App.

Richte Pinbase Agents unter **Agents → Agenten-Zugang** ein. Starte im Projektordner auf dem Zielrechner eine Sitzung und bestätige den Arbeitsort in Pinbase Agents.

Verwende nur vertrauenswürdige Rechner und Ordner. Aufträge können Dateien ändern. Welche Ressourcen auch außerhalb des Arbeitsordners erreichbar sind, hängt von den Rechten der CLI ab.

## Windows mit Codex und Claude Code

1. Lade [Pinbase Desktop für Windows](https://github.com/netlibrary/pinbase-connect-desktop/releases/latest/download/Pinbase-Connect-Desktop.exe) herunter und bestätige die Installation für dein Windows-Konto. Die App startet danach automatisch. Später öffnest du sie über das Startmenü. Sie benötigt Windows 10 oder 11 (64 Bit).
2. Klicke auf **Mit Pinbase verbinden**. Melde dich bei Bedarf im Browser an und bestätige den Namen deines PCs mit **Verbindung bestätigen**. Bestätige nur eine Verbindung, die du auf diesem PC gestartet hast. Die App übernimmt die Projekte. Eine gültige gespeicherte Kopplung im selben Windows-Konto erkennt sie beim Start automatisch.
3. Pinbase Desktop zeigt, ob Codex und Claude Code auf diesem PC bereit sind, und hilft beim Installieren und Anmelden. Einer genügt. Den anderen holst du später im Menü nach.
4. Klicke auf **Ordner auswählen** oder im Browser auf **Zu meinen Projekten**. Wähle beim gewünschten Ordner **Aktivieren** oder **Freigeben**. Prüfe innerhalb von zwei Minuten den Pfad auf dem PC und wähle, wer dort arbeiten darf: Codex, Claude Code oder beide. Für Claude Code wählst du außerdem **Nur lesen** oder **Dateien ändern**. Bittet dich das Fenster danach, in Pinbase einmal **Aktivieren** zu wählen, klicke dort noch einmal darauf. Weitere Arbeitsordner findest du unter dem Projektnamen.
5. Sobald **Einsatzbereit** erscheint, kannst du optional einen echten Testauftrag senden. Die Prüfung davor verbraucht kein KI-Kontingent.

Nach der ersten Verbindung fragt die App, ob sie mit Windows starten soll. Im Menü änderst du das jederzeit unter **Mit Windows starten**.

**Benachrichtigungen in Windows**

Klicke im Infobereich auf das Pinbase-Symbol und dann auf **Benachrichtigungen**. Die Auswahl gilt für dein Windows-Konto auf diesem Rechner.

- **Nur wichtige** ist voreingestellt. Du siehst Rückfragen, Freigaben und Probleme.
- **Alle** meldet zusätzlich fertige Antworten, wenn der Hook **Bescheid geben** eingerichtet ist.
- **Stumm** schaltet Pop-ups und Töne von Pinbase Desktop aus. Offene Freigaben findest du bis zum Ablauf im Menü.

Mit **Für 1 Stunde pausieren** kehrt die gewählte Stufe zur angezeigten Uhrzeit zurück, auch nach einem Neustart. **Pause beenden** schaltet sie sofort wieder ein. Stille Meldungen werden nie nachgeholt. Die Hooks bleiben unverändert.

Den Verbindungsstatus siehst du am Pinbase-Symbol. Wenn du Ordner freigegeben hast und Pinbase mindestens fünf Minuten unerreichbar bleibt, warnt die App einmal pro Ausfall, sofern Meldungen eingeschaltet sind. Sie versucht weiter, die Verbindung herzustellen. Ordnerfreigaben haben Vorrang.

**Fenster nicht sichtbar?** Klicke ab Version 1.6.2 auf die Windows-Meldung oder wähle beim Pinbase-Symbol im Infobereich **Ordnerfreigabe öffnen** für dein Projekt. Prüfe den Pfad im Fenster und bestätige ihn dort. Schließt du das Fenster ohne Freigabe, gilt die Anfrage als abgelehnt. Bei älteren Versionen findest du das Fenster über **Alt + Tab**. Nach Ablauf der zwei Minuten kannst du in Pinbase erneut **Freigeben** wählen.

**Stoppen** im Chat beendet ab Version 1.9.2 die laufende Antwort samt den Befehlen, die der Agent gestartet hat. Was Claude Code startet, endet immer mit dem Auftrag, auch im Hintergrund. Schon gemachte Änderungen bleiben. Danach kannst du im selben Chat weiterschreiben.

In verschiedenen Ordnern arbeiten beide Agenten gleichzeitig. Im selben Ordner wartet einer, bis der andere fertig ist.

**Deaktivieren** in Pinbase beendet auch die Freigabe am PC. Aktivierst du den Ordner wieder, fragt der PC neu. Wer in einem Ordner arbeiten darf, änderst oder beendest du im Infobereich unter **Ordner** → **Ändern**. Die App muss laufen, damit Aufträge ankommen. **Beenden** im Menü nimmt keine neuen Aufträge mehr an und wartet, bis laufende fertig sind. Das Menü nennt, worauf es wartet. In Pinbase kannst du sie weiter stoppen.

**Falls die Verbindung ausbleibt** – Öffne den Browser erneut über die Desktop-App. Der kurze Wechsel zum lokalen Rechner erfolgt über eine einmalige Adresse auf `127.0.0.1`. Das Fenster bleibt bis zur Bestätigung geöffnet. Fehlt der PC in Pinbase Agents, prüfe dort den bestätigten Arbeitsort. Trenne eine bestehende Verbindung nur, wenn du sie wirklich ersetzen möchtest.

### Projektregeln in Claude Code laden

1. Öffne das Pinbase-Symbol im Windows-Infobereich und wähle **Claude Code**. Sobald du in Claude Code angemeldet bist, wähle unter **Agenten auf diesem PC** den Link **Pinbase einrichten**.
2. Prüfe, was Desktop ergänzen möchte. Wähle **Im Browser freigeben** und bestätige in Pinbase die gewünschten Projekte. Windows schützt den Zugang für dein Benutzerkonto. Du musst keinen Schlüssel kopieren.
3. Gib unter **Ordner** den passenden Projektordner für Claude Code frei, falls das noch fehlt. Öffne dort einen neuen Claude-Code-Chat. Mit der ersten Nachricht lädt Pinbase die Regeln. Beim Fortsetzen bleibt es dieselbe Sitzung.

Desktop trägt den MCP-Server `pinbase-agents` und fünf Hooks in dein Claude-Profil ein. Drei davon melden unter anderem den Rechner, den freigegebenen Ordner und den Zeitpunkt des letzten Kontakts. Die beiden anderen warten neben einem offenen Chat und wecken ihn, wenn er in der Abstimmung gefragt ist. Eine ältere Einrichtung bekommt sie mit dem Update einmal dazu. Die Hooks übertragen keine Eingaben oder Chatverläufe. Die Freigabe im Browser regelt den Projektzugriff. Deine Ordnerrechte bleiben gleich.

Mit dem Häkchen **In der Abstimmung ohne Nachfrage antworten** ergänzt Desktop in `permissions.allow` genau zwei Regeln, `mcp__pinbase-agents__messages_read` und `mcp__pinbase-agents__message_send`. Es ist bei der Einrichtung gesetzt. Unter **Pinbase-Zugang verwalten** änderst du es jederzeit. Ein Update setzt es nie von selbst. Beim Entfernen gehen nur die Regeln mit, die Desktop ergänzt hat.

Ist Pinbase schon eingerichtet, prüfe in Claude Code mit `/mcp` und `/hooks` die vorhandenen Einträge. Desktop überschreibt sie nicht. Über **Pinbase-Zugang verwalten** → **Zugang und Hooks entfernen** widerrufst du den von Desktop angelegten Zugang. Andere und nachträglich bearbeitete Einträge bleiben erhalten.

Dafür liegen eigene Programmdateien von Desktop in deinem Benutzerprofil. Startet eine neuere Version, bringt sie diese Dateien auf ihren Stand. Wurde eine davon von Hand geändert, lässt Desktop alle unverändert und sagt es dir einmal je Version.

## Agentenchat, Terminal und Server

**Claude Code im Terminal:** Richte Pinbase in Claude Code für alle Projekte ein. Ein Eintrag nur für ein Projekt gilt bei Aufträgen nicht. Meldet das Terminal so einen Eintrag, führe `claude mcp add --transport http --scope user pinbase-agents https://api.pinbase.app/mcp` aus, öffne `claude` und melde dich dort unter `/mcp` an. Mit dem Connector aus claude.ai ist das nicht nötig.

Für unbeaufsichtigte Codex-Aufträge muss die lokale Freigabe bei der Einrichtung bestätigt sein.

1. Öffne **Agents → Agentensysteme → Rechner verwalten → Rechner verbinden**. Wähle den Rechner, die Ordner und dein Werkzeug. Bei **Agentenchat** prüfst du den Einrichtungstext und fügst ihn auf dem Zielrechner in deinen Chat ein. Bestätige dort die Installation. Für die manuelle Einrichtung folge den Schritten 2 und 3.
2. Unter **Manuell** lädst du das [ZIP-Archiv](https://github.com/netlibrary/pinbase-connect-desktop/releases/latest) und `machine.json` herunter. Vergleiche die Prüfsumme mit `SHA256SUMS`. Das geht mit `Get-FileHash` unter Windows, `shasum -a 256` unter macOS oder `sha256sum` unter Linux. Entpacke das Archiv außerhalb deiner Projekte. Lege `machine.json` neben `device.mjs`. Die Datei enthält mögliche Arbeitsordner und lokale Freigaben. Behandle sie vertraulich.
3. Öffne im entpackten Ordner ein Terminal. Prüfe die Ordner und Freigaben, bevor du den Agenten startest. Zusätzliche Pakete brauchst du nicht.

```sh
node device.mjs --version
node device.mjs machine.json --check
node device.mjs machine.json --remember
```

4. Gib den Kopplungscode innerhalb von zehn Minuten **nur in deinem eigenen Konto unter „Pinbase Agents“** ein. Teile ihn nicht im Chat. Prüfe, ob die ausgewählten Ordner online sind. Erstelle unter **Agents → Projektübersicht** einen Auftrag und wähle den Rechner aus.

`--check` prüft das Dateiformat und listet Ordner ohne Netzwerkverbindung auf. Prüfe Anmeldung und Ordnerzugriff gesondert. Unter Windows prüft der Agent vor dem Empfang die Codex-Sandbox. Auch wenn der Rechner online ist, können lokale Dienste für die Sandbox unerreichbar sein.

## Verbindung testen

Öffne in Pinbase Agents deinen Rechner, wähle einen aktivierten Ordner und klicke auf **Testauftrag senden**. Der echte Auftrag kann Kontingent bei deinem KI-Anbieter verbrauchen. Der Agent soll Projekt und Arbeitsordner ohne Dateiänderungen bestätigen. Eine erfolgreiche Antwort bestätigt diesen Weg. Andere Dienste können eigene Freigaben benötigen.

Prüfe für Codex Anmeldung und Pinbase Agents unter demselben Betriebssystemkonto. Prüfe bei Ordnerproblemen Pfad und Sandbox-Zugriff und lass die Isolation aktiv. Ändert sich die Ordnerliste im Terminalbetrieb, brauchst du eine neue Konfiguration. Der Agent übermittelt kurze Fehlercodes ohne den Wortlaut lokaler Fehler. Ältere Server zeigen eventuell nur eine allgemeine Warnung.

## Antworten im selben Chat

Pinbase Desktop 1.8.0 verbindet sich ausgehend mit `wss://api.pinbase.app/graphql/agents`. Über diese Verbindung erfährt der Rechner, für welche Freigabe er neue Arbeit abrufen soll. Auftrag und Antwort laufen weiterhin über die angemeldete HTTPS-Verbindung. Wenn das Netzwerk WebSockets sperrt, ruft der Rechner regelmäßig selbst ab.

Für neue Aufträge merkt sich die Windows-App im Benutzerprofil, welcher lokale Codex- oder Claude-Code-Chat zum Auftrag gehört. Im Terminal gilt das für gespeicherte Kopplungen (`--remember`). Die Datei `~/.pinbase/connect/<id>.chats` enthält Kennungen und Prüfwerte. In der Windows-App hat Claude Code eine eigene, `<id>.claude.chats`. Nachrichten und Schlüssel stehen in keiner davon. Beim nächsten Abgleich entfallen Zuordnungen für abgeschlossene Aufträge und aufgehobene Freigaben.

Eine Antwort kann nach einem Neustart im selben Chat ankommen, wenn Pinbase Desktop wieder läuft und der ursprüngliche Chat unter demselben Benutzer im freigegebenen Ordner verfügbar ist. Fehlt die Zuordnung, etwa bei Aufträgen aus älteren Versionen, entscheidest du in Pinbase Agents über eine Übergabe an einen neuen Chat.

Ab Version 1.9.2 kannst du einen Chat bitten, eine Aufgabe an ein anderes Werkzeug oder einen anderen Rechner im selben Projekt abzugeben. Der Agent schlägt sie in Pinbase vor. Sie startet erst, wenn du sie dort sendest.

## Abstimmung im vorhandenen Chat

Wird ein Agent in der Abstimmung eines Projekts gefragt, antwortet der Chat, in dem du mit diesem Werkzeug zuletzt am Projekt gearbeitet hast. Das gilt auch, wenn seine Fragen und Ergebnisse direkt im Chat stehen. Pinbase Desktop gibt ihm dafür eine kurze Zeile, die mit „Pinbase ·“ beginnt. Der Chat liest die Nachrichten selbst und antwortet mit deinem eigenen Zugang zu Pinbase. Gerufen werden nur Chats in Ordnern, die du am PC für dieses Werkzeug freigegeben hast.

- **Codex, Chat offen:** Codex holt die Zeile nach einigen Sekunden ab oder sobald die laufende Antwort fertig ist. Hast du die letzte Antwort abgebrochen, erst nach deiner nächsten Nachricht.
- **Codex, Chat geschlossen:** Pinbase Desktop setzt ihn mit seinen eigenen Rechten fort. Rückfragen nach weiteren Rechten lehnt es ab.
- **Claude Code, Chat offen:** Ein Hook weckt ihn sofort, auch wenn im selben Ordner mehrere Chats offen sind. Claude Code fragt dich dort, ob es `messages_read` und `message_send` benutzen darf, solange du beides nicht dauerhaft erlaubt hast, etwa mit dem Häkchen in Pinbase Desktop.
- **Claude Code, Chat geschlossen:** Pinbase Desktop setzt ihn fort. Er kann dabei nur lesen und in der Abstimmung antworten.

Lässt sich der Chat nicht erreichen, antwortet der letzte Chat, den Pinbase selbst führt, sonst ein neuer. Für beide gelten die Rechte, die du für den Ordner gewählt hast.

Einen Chat, den Pinbase selbst begonnen hat, setzt Pinbase Desktop nicht fort, solange du ihn in Codex oder Claude Code nur offen hast. Die Zustellung schlägt dann fehl. Schließe den Chat und stelle sie in Pinbase neu zu, oder schreib selbst darin weiter.

Damit Pinbase Desktop den Chat findet, merken sich die Hooks von Pinbase auf diesem Rechner seine Kennung, seine Ordner, sein Programm und den Ort seines Verlaufs. Das steht in `~/.pinbase/agents/sessions` oder bei der Einrichtung von Claude Code und wird nicht gesendet. An Pinbase geht nur, ob der Chat erreicht wurde und wie er heißt, falls er einen Namen hat.

## Hooks anzeigen und verwalten (Windows)

Pinbase zeigt unter **Agents → Bibliothek → Hooks**, was auf deinem PC von selbst startet. Öffne dafür beim Pinbase-Symbol im Infobereich **Hooks**, schalte **Hooks anzeigen** ein und speichere. Vorher liest Pinbase Desktop keine Hooks. Schaltest du es wieder aus, entfernt Pinbase die Liste und den Verlauf. Für das Anzeigen ändert Pinbase Desktop keine Einstellungen der beiden Apps und keinen Zeitplan.

- Gelesen werden die Hooks von Claude Code und Codex in deinen eigenen Einstellungen und in den verbundenen Projekten, dazu die lokalen Zeitpläne beider Apps. Hooks aus Claude-Plugins sind nicht dabei.
- Gesendet werden Name, Zeitpunkt, Filter, Programm und Dateiname, wo der Hook eingetragen ist, ob er an ist und ob Codex ihn ausführen darf. Bei Zeitplänen kommen der letzte und der nächste Start dazu. Ändert jemand auf dem PC einen Hook aus Pinbase, gehen auch das neue Zeitlimit und die neue Liste an Pinbase. Weitere Teile eines Befehls, Umgebungsvariablen, Kopfzeilen, Adressen und Auftragstexte bleiben auf dem PC. Ein Filter mit Sonderzeichen erscheint als „…“.
- Dazu kommt, wann ein Hook aus Pinbase oder ein Zeitplan gelaufen ist und was dabei herauskam, zum Beispiel dass ein Schutz-Hook gestoppt hat. Der Verlauf reicht sieben Tage zurück und nennt keine Datei und keinen Befehl. Die Hooks notieren ihre Läufe in `~/.pinbase/hook-runs`. Den Ordner gibt es nur, solange **Hooks anzeigen** an ist.

Mit **Hooks aus Pinbase annehmen** im selben Fenster kannst du in Pinbase eigene Hooks anlegen, ändern, ausschalten und löschen und auch Hooks verwalten, die nicht von dort kommen. Der Schalter ist am Anfang aus.

- Jeden neuen, geänderten oder zurückgeholten Hook bestätigst du am PC. Das Fenster zeigt den ganzen Befehl und die Datei, bei einer Änderung auch den bisherigen Stand. Passt das nicht auf den Bildschirm, kannst du zustimmen, sobald du bis zum Ende gescrollt hast. Schließt du es, bleibt die Anfrage höchstens sieben Tage offen. Du findest sie im Infobereich unter **Hook bestätigen**. Auch das Ausschalten und Löschen bestätigst du hier, wenn es ein Schutz-Hook ist oder der Hook nicht aus Pinbase kommt. Alles andere geht ohne Nachfrage.
- **Dateien schützen** und **Befehle stoppen** halten den Agenten auf, bevor er eine Datei von deiner Liste ändert oder einen Befehl davon ausführt. Das hilft gegen Versehen, ist aber keine Sperre: Über einen Befehl, ein Skript, eine andere Schreibweise oder wenn die Prüfung ausfällt, kann es trotzdem passieren. Pinbase speichert die Liste, damit du sie dort sehen und ändern kannst. **Dateien schützen** schützt immer auch den Verlauf und die Merkliste von Pinbase Desktop.
- **Das war ich nicht** lehnt ab und schaltet das Annehmen auf diesem PC aus. Schon eingetragene Hooks laufen weiter, bis du sie löschst: in Pinbase, wenn das Annehmen an ist, oder direkt in Claude Code oder Codex. Das gilt auch, wenn du **Hooks aus Pinbase annehmen** oder **Hooks anzeigen** ausschaltest.
- Pinbase Desktop ändert seine eigenen Einträge in `~/.claude/settings.json` für Claude Code und in `~/.codex/hooks.json` für Codex. Die Hooks gelten für alle Projekte. Andere Einträge nimmt es nur nach deinem Ja heraus. Schaltest du so einen Hook wieder ein, setzt es ohne Nachfrage genau den alten Eintrag ein. Klappt eine Änderung nur in einer der beiden Apps, behält die andere ihren bisherigen Eintrag, bis du es noch einmal versuchst.
- **Hooks, die nicht aus Pinbase kommen:** Wähle bei einem davon **In Pinbase verwalten**. An der Datei ändert sich nichts, und Codex fragt nicht noch einmal. Danach kannst du ihn in Pinbase ausschalten, wieder einschalten und löschen. Bearbeiten kannst du ihn weiter in Claude Code oder Codex. Pinbase zieht nach, solange klar ist, welcher Eintrag es ist. Löschen kannst du auch einen Hook, den du nicht in Pinbase verwaltest. Beim Ausschalten, Löschen und Zurückholen siehst du am PC den ganzen Eintrag.
- **Zurückholen:** Solange so ein Hook aus ist, liegt sein Text verschlüsselt auf diesem PC, nach dem Löschen noch 30 Tage. So lange kannst du ihn zurückholen, in Pinbase oder am PC unter **Hooks** → **Aufbewahrte Hooks**. Dort kannst du ihn auch endgültig löschen. Das Fenster geht auch ohne Verbindung. Bei mehr als 40 gelöschten Hooks fallen die ältesten früher weg. Die Texte sind verloren, wenn du Windows neu einrichtest oder ein Administrator dein Windows-Passwort zurücksetzt.
- **Was nicht geht:** Nicht verwalten kann Pinbase Hooks aus Projekten, aus Plugins und aus der `config.toml` von Codex, Einträge, die doppelt in einer Datei stehen, und in Codex einen Hook, der in derselben Gruppe vor anderen steht, weil diese ihre Erlaubnis verlieren würden. Pinbase nennt den Grund und wo du ihn ändern kannst.
- **Von Hand geändert:** Hat jemand einen Hook aus Pinbase in der App geändert, zeigt **Vergleichen** den Unterschied. Du kannst den Stand aus Pinbase wiederherstellen, das bestätigst du am PC. Die Fassung von dort ist danach weg. Ein zweiter Befehl, den jemand dazugesetzt hat, bleibt als eigener Eintrag. Oder du übernimmst den Stand vom PC. Die Datei bleibt, wie sie ist. Am PC bestätigst du das, wenn Pinbase nicht alles zeigen kann oder es ein Schutz-Hook ist. Das geht nur mit einem Stand, den Pinbase auch selbst so einrichten könnte. Wer etwas geändert hat und wann, weiß Pinbase nicht. Verglichen werden nur Hooks, die an sind.
- In Codex startet ein neuer, geänderter oder wiederhergestellter Hook erst, wenn du ihn auch dort erlaubst. Hast du genau diesen Hook dort schon einmal erlaubt, gilt das weiter und Codex fragt nicht noch einmal. Nach einer Änderung an einem Schutz-Hook wirkt er in neuen Chats von Codex erst wieder, wenn du ihn dort erlaubst. Offene Chats in Codex behalten den alten Stand, bis du Codex neu startest. Bei einem eigenen Befehl fragt Codex nach zwei Einträgen: dem Befehl und einem kleinen, der nur die Uhrzeit für den Verlauf festhält.
- **Bescheid geben** meldet, wenn der Agent auf dein Ja wartet. Für fertige Antworten wähle zusätzlich **Benachrichtigungen → Alle**. Pinbase Desktop muss geöffnet sein. Der Chat wird nicht gelesen. In Chats, die du in Pinbase schreibst, wartet Codex nie auf ein Ja am PC. Prüft Codex Erlaubnisse automatisch, kann die Meldung auch ohne Rückfrage erscheinen.
- Ein eigener Befehl läuft mit deinen Rechten. Er ist eine Zeile. Als Leerraum sind nur normale Leerzeichen erlaubt, unsichtbare Zeichen nicht. Was er ausgibt, kann der Agent lesen. Schreibe keine Passwörter oder Schlüssel hinein. Pinbase speichert den Befehl verschlüsselt, bis du ihn bestätigst, höchstens sieben Tage. In Sicherungen bleibt er verschlüsselt rund 14 Tage länger. Danach steht er nur noch auf deinem PC.
- Lösche die Hooks, die du in Pinbase angelegt hast, bevor du den Rechner trennst oder Pinbase Desktop entfernst. Sonst bleiben sie in Claude Code und Codex stehen und laufen weiter. Verbindest du dich wieder, zeigt Pinbase einen alten Schutz-Hook an. Richtest du ihn neu ein, wird er ersetzt. Das Fenster am PC nennt dann, was die alte Liste abgedeckt hat und die neue nicht. Hooks, die nicht aus Pinbase kommen, bleiben einfach stehen. Ist einer davon aus, schalte ihn vorher ein oder hole ihn später im Fenster am PC zurück.
- Speichert ein anderes Programm dieselbe Datei genau im selben Moment, kann dessen Änderung verloren gehen. Ein Editor, der noch die alte Datei offen hat, kann einen gelöschten Hook zurückbringen. Pinbase zeigt, was in der Datei steht.
- Wechsle nicht zurück zu einer älteren Version von Pinbase Desktop, solange ein Schutz-Hook eingerichtet ist. Eine ältere Version würde ihn ohne Nachfrage ausschalten oder löschen.

## Freigaben und Daten

- Der Agent fragt über ausgehende HTTPS-Verbindungen bei `https://api.pinbase.app/mcp/computer` an. Er übermittelt Arbeitsort und Verfügbarkeit und vergleicht zurückgegebene Kennungen mit der lokalen Liste. Während eines Auftrags aus Pinbase sendet er außerdem ein festes Wort dafür, was der Agent gerade tut, etwa „führt Tests aus“, und die Namen der Dateien, die der Agent mit seinen Werkzeugen zum Bearbeiten geändert hat, ausgehend vom freigegebenen Ordner. Befehle, Dateiinhalte, Suchbegriffe und vollständige Pfade bleiben auf dem Rechner. Die CLI erhält zunächst eine Referenz. Den Auftragstext erhält sie nach der Übernahme über Pinbase Agents. Der jeweilige KI-Anbieter verarbeitet die Eingaben.
- Nur aktivierte Ordner empfangen Aufträge. Die lokale Codex-Liste `taskApprovals` enthält Arbeitsort-IDs. Damit darf der Agent im laufenden Chat den passenden Pinbase-Sitzungsstart und Aufrufe zum zugestellten Auftrag bestätigen. Dazu braucht der Prozess einen Zugang zu Pinbase. Die Windows-App hat ab 1.9.2 einen eigenen, im Terminal kommt er aus `PINBASE_AGENTS_KEY_CODEX` oder der früheren `PINBASE_MEMORY_KEY_CODEX`. Keine Schlüssel in Konfiguration, Chat oder Dienstdatei eintragen. Weitere Freigaben und die Sandbox bleiben bestehen. Im Terminal nutzt Claude Code die bestehenden Rechte.
- In der Windows-App wählst du je Ordner, was Claude Code darf. Bei **Nur lesen** ändert es keine Dateien und führt keine Befehle aus, egal was deine Einstellungen oder Hooks in Claude Code erlauben. Auch deine eigenen MCP-Verbindungen sind dort aus. Bei **Dateien ändern** kann es Dateien im Ordner ändern, verschieben und löschen. Tests, Builds und Commits gehen nur, wenn du sie in den Einstellungen von Claude Code erlaubst. Was dort erlaubt ist, gilt auch für diese Aufträge. Die App braucht Claude Code ab Version 2.1.330.
- Bei Aufträgen aus Pinbase gelten in Claude Code deine eigenen Einstellungen, nicht die aus dem Projektordner. Hooks, MCP-Verbindungen, Skills, Umgebungsvariablen und Erlaubnisse aus dem Projekt wirken nicht. Was das Projekt verbietet oder nachfragen will (`permissions.deny` und `permissions.ask` in `.claude/settings.json` und `.claude/settings.local.json`), gilt weiter. Ist eine dieser Dateien nicht lesbar, startet kein Auftrag. Regeln kommen aus Pinbase und aus der `AGENTS.md` im Projektordner. `CLAUDE.md` und eigene Notizen liest Claude Code bei diesen Aufträgen nicht.
- Für eigene Aufträge erlaubt Pinbase Desktop in Claude Code zusätzlich zwei Werkzeuge von Pinbase: eine Sitzung starten und den Auftrag bearbeiten. Die Windows-App nutzt dafür ihren eigenen Zugang. Im Terminal ermittelt Pinbase Desktop mit `claude mcp list` im Ordner, wie Pinbase bei dir in Claude Code heißt. Richte Pinbase dort für alle Projekte ein (`--scope user`), denn ein Eintrag nur für ein Projekt wird nicht genutzt. Alles andere bleibt abgelehnt, solange deine Einstellungen in Claude Code es nicht erlauben. Wurde etwas abgelehnt, steht das im Chat, zum Beispiel dass Claude Code einen Befehl nicht ausführen durfte.
- Beendet der Agent einen Auftrag aus einem Chat, ohne in Pinbase zu antworten, sendet Pinbase Desktop seine letzte Nachricht als Antwort an diesen Chat. Das gilt für Claude Code und Codex, nicht für die Abstimmung und nicht für deine eigenen Chats. Dafür liest Pinbase Desktop die Ausgabe des Agenten mit. Zwischenschritte, Befehle und die Namen abgelehnter Werkzeuge sendet es nicht.
- Der eigene Zugang der Windows-App liegt mit Windows-Datenschutz (DPAPI) verschlüsselt in deinem Benutzerprofil. Pinbase speichert nur einen Prüfwert. Er gilt nur für die Ordner, die du freigegeben hast, und nur für Sitzungsstart und Aufträge. Befehle des Agenten und erlaubte Hooks laufen mit deinen Rechten und könnten ihn trotzdem lesen. Trennst du den Rechner in Pinbase, endet er sofort.
- Hast du Pinbase in Codex zusätzlich selbst eingerichtet, schaltet die App diesen Eintrag nur für ihre eigenen Aufträge aus. Deine Einstellungen bleiben, wie sie sind. Heißt in Codex ein anderer Server `pinbase-agents`, benenne ihn um.
- Zum Stoppen neuer Aufträge deaktiviere den Ordner in Pinbase Agents. Laufende Arbeit in diesem Ordner endet dabei. Dasselbe gilt, wenn du die Freigabe am PC beendest oder den Rechner trennst. Im Terminalbetrieb entferne zum lokalen Widerruf die IDs aus `taskApprovals` und starte den Agenten neu. Fehlen neue Ordner in der lokalen Liste, prüfe die aktualisierte Konfiguration und kopple den Rechner erneut.
- Mit `--remember` liegt die Geräteanmeldung im Benutzerprofil unter `~/.pinbase/connect`. Ohne diese Option bleibt eine neue Kopplung nur während der Laufzeit erhalten. Kopiere keine Zugangsdaten zwischen Rechnern. Im normalen Betrieb ist kein eingehender Port nötig. `pinbase-codex.mjs` ist eine separate, temporäre Verbindung über localhost für den Direktstart im Browser.

## Linux-VM

Verwende einen eigenen Benutzer ohne Administratorrechte und eine eigene Projektkopie. Wähle in Pinbase Agents den Arbeitsort der VM. Übertrage die Konfiguration geschützt und kopple die VM im Terminal. Die Desktop-App kann geschlossen bleiben.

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

### Windows-App

Öffne das Pinbase-Symbol im Infobereich. Neben dem Rechnernamen steht die installierte Version. Sobald eine neue Version verfügbar ist, erscheint **Jetzt aktualisieren** über **Beenden**. Die App prüft den Download, wartet auf laufende Aufträge und startet neu. Die Ordnerfreigaben und die Verbindung bleiben im selben Windows-Konto erhalten. Bei einem fehlgeschlagenen Download kannst du es im Menü erneut versuchen.

**Version 1.8.1 oder älter?** Falls der Download im Menü wiederholt fehlschlägt, installiere das Update einmal über die [Downloadseite](https://pinbase.app/downloads). Bis einschließlich 1.6.0 nimmst du direkt diesen Weg. Warte, bis laufende Aufträge fertig sind, wähle im Infobereich **Beenden** und starte die heruntergeladene Datei im selben Windows-Konto. Die Verbindung und die Ordnerfreigaben bleiben erhalten.

Zum Entfernen löschst du zuerst die Hooks, die du in Pinbase angelegt hast. Andere Hooks, die du noch brauchst, schaltest du ein oder holst sie zurück. Dann trennst du den Rechner in Pinbase Agents, beendest die App und deinstallierst **Pinbase Desktop** in den Windows-Einstellungen unter **Apps**. Windows entfernt die Anwendung, ihr Node.js, den Startmenüeintrag und den Start mit Windows. Die lokalen Verbindungsdaten liegen getrennt vom Programm.

### Terminal und Dienst

Bei einem Wechsel von einer früheren Version des systemd-Dienstes deaktiviere zuerst den bisherigen Dienst mit `systemctl --user disable --now pinbase-agent.service`, sobald alle Aufträge abgeschlossen sind. Übernimm deine Konfiguration und prüfe den Installationspfad, bevor du den neuen Dienst startest.

Lass laufende Aufträge fertig werden und stoppe den Agenten. Für den Beispieldienst verwende `systemctl --user disable --now pinbase-connect-desktop.service`. Beim Update das neue Paket prüfen und entpacken, die Konfiguration behalten und den Agenten unter demselben Benutzer starten. Es gibt kein automatisches Update.

Zum Entfernen die Verbindung in Pinbase Agents trennen, den Agenten stoppen und im ursprünglichen Benutzerkonto `node device.mjs machine.json --forget` ausführen. Anschließend den Installationsordner, die Konfiguration und den gegebenenfalls eingerichteten Dienst entfernen.

Die Tests im Repository laufen mit `npm test` und synthetischen Daten. Veröffentliche in Fehlerberichten keine Zugangsdaten, Kopplungscodes, Projektpfade oder Auftragsinhalte.

## Lizenz

Paul Hornig entwickelt und pflegt Pinbase Desktop. Die Windows-App und der Kommandozeilen-Client in diesem Repository sind kostenlos und stehen unter der [MIT-Lizenz](LICENSE). Wenn du Kopien weitergibst, lege den Urheberrechts- und Lizenzhinweis bei.

Die Lizenz gilt nur für dieses Repository. Für die gehosteten Pinbase-Dienste und Werkzeuge anderer Anbieter wie Codex und Claude Code gelten eigene Bedingungen.
