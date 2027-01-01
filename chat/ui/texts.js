// Every text of the window as [German, English]. {n} is a count and always has two forms: 'one | many'.
export const texts = {
  'window.sidebarHide': ['Leiste einklappen', 'Collapse sidebar'],
  'window.sidebarShow': ['Leiste ausklappen', 'Expand sidebar'],

  'nav.label': ['Chats', 'Chats'],
  'nav.newChat': ['Neuer Chat', 'New chat'],
  'nav.search': ['Chats durchsuchen', 'Search chats'],
  'nav.projects': ['Projekte', 'Projects'],
  'nav.addProject': ['Projekt hinzufügen', 'Add project'],
  'nav.empty': ['Hier findest du später deine Chats.', 'Your chats will appear here.'],
  'nav.noMatch': ['Keine passenden Chats', 'No matching chats'],
  'nav.settings': ['Einstellungen', 'Settings'],
  'nav.help': ['Hilfe', 'Help'],
  'nav.helpLink': ['https://pinbase.app/handbuch', 'https://pinbase.app/en/docs'],

  'state.working': ['Arbeitet', 'Working'],
  'state.waiting': ['Wartet auf dich', 'Waiting for you'],
  'state.full': ['Voll', 'Full'],
  'state.paused': ['Angehalten', 'Paused'],
  'state.ended': ['Beendet', 'Ended'],
  'state.done': ['Antwort fertig', 'Answer ready'],

  'agent.claude': ['Claude Code', 'Claude Code'],
  'agent.codex': ['Codex', 'Codex'],
  'agent.local': ['Lokale KI', 'Local AI'],

  'project.rename': ['Projekt umbenennen', 'Rename project'],
  'project.remove': ['Projekt entfernen', 'Remove project'],
  'project.removeEmpty': ['„{name}“ entfernen? Der Ordner bleibt.', 'Remove “{name}”? The folder stays.'],
  'project.removeAsk': [
    '„{name}“ entfernen? {n} Chat wird gelöscht. Der Ordner bleibt. | „{name}“ entfernen? {n} Chats werden gelöscht. Der Ordner bleibt.',
    'Remove “{name}”? {n} chat will be deleted. The folder stays. | Remove “{name}”? {n} chats will be deleted. The folder stays.'
  ],

  'chat.more': ['Weitere Aktionen', 'More actions'],
  'chat.rename': ['Chat umbenennen', 'Rename chat'],
  'chat.delete': ['Chat löschen', 'Delete chat'],
  'chat.deleteAsk': ['Diesen Chat löschen? Die Dateien im Ordner bleiben.', 'Delete this chat? The files in the folder will stay.'],
  'chat.deleteKeeps': ['{agent} behält eine eigene Kopie auf diesem PC.', '{agent} keeps its own copy on this PC.'],
  'chat.workingFor': ['Arbeitet seit {n} Minute | Arbeitet seit {n} Minuten', 'Working for {n} minute | Working for {n} minutes'],
  'chat.stopped': ['Angehalten', 'Stopped'],

  'step.drawingViewed': ['Zeichnung angesehen', 'Viewed drawing'],
  'step.filesRead': ['{n} Datei gelesen | {n} Dateien gelesen', 'Read {n} file | Read {n} files'],
  'step.searched': ['Einmal gesucht | {n}-mal gesucht', 'Searched once | Searched {n} times'],
  'step.filesChanged': ['{n} Datei geändert | {n} Dateien geändert', 'Changed {n} file | Changed {n} files'],
  'step.programsStarted': ['{n} Programm gestartet | {n} Programme gestartet', 'Ran {n} program | Ran {n} programs'],
  'step.others': ['{n} weiterer Schritt | {n} weitere Schritte', '{n} more step | {n} more steps'],
  'step.failedCount': ['{n} Schritt fehlgeschlagen | {n} Schritte fehlgeschlagen', '{n} step failed | {n} steps failed'],
  'step.read': ['Gelesen', 'Read'],
  'step.search': ['Gesucht', 'Searched'],
  'step.changed': ['Geändert', 'Changed'],
  'step.created': ['Angelegt', 'Created'],
  'step.deleted': ['Gelöscht', 'Deleted'],
  'step.moved': ['Verschoben', 'Moved'],
  'step.started': ['Gestartet', 'Ran'],
  'step.web': ['Im Internet nachgesehen', 'Looked online'],
  'step.other': ['Erledigt', 'Done'],
  'step.failed': ['Fehlgeschlagen', 'Failed'],
  'step.declined': ['Abgelehnt', 'Declined'],
  'step.seconds': ['{seconds} s', '{seconds} s'],
  'step.added': ['{n} Zeile neu | {n} Zeilen neu', '{n} line added | {n} lines added'],
  'step.removed': ['{n} Zeile entfernt | {n} Zeilen entfernt', '{n} line removed | {n} lines removed'],
  'step.noOutput': ['Keine Ausgabe', 'No output'],
  'step.nothingFound': ['Nichts gefunden', 'Nothing found'],
  'cut.lines': ['{n} Zeile ausgelassen | {n} Zeilen ausgelassen', '{n} line left out | {n} lines left out'],
  'cut.text': ['Der Rest ist zu lang für die Anzeige', 'The rest is too long to show'],
  'slow.offline': ['Keine Verbindung, versucht es weiter', 'No connection, still trying'],
  'slow.busy': ['Gerade überlastet, versucht es weiter', 'Busy right now, still trying'],
  'slow.waiting': ['Wartet, bis ein anderer lokaler Chat fertig ist', 'Waiting for another local chat to finish'],

  'ask.file': ['Darf ich diese Datei ändern?', 'May I change this file?'],
  'ask.create': ['Darf ich diese Datei anlegen?', 'May I create this file?'],
  'ask.delete': ['Darf ich diese Datei löschen?', 'May I delete this file?'],
  'ask.move': ['Darf ich diese Datei verschieben?', 'May I move this file?'],
  'ask.files': ['Darf ich {n} Datei ändern? | Darf ich {n} Dateien ändern?', 'May I change {n} file? | May I change {n} files?'],
  'ask.program': ['Darf ich dieses Programm starten?', 'May I run this program?'],
  'ask.read': ['Darf ich diese Datei lesen?', 'May I read this file?'],
  'ask.other': ['Darf ich das benutzen?', 'May I use this?'],
  'ask.outside': ['Diese Datei liegt außerhalb deines Projektordners.', 'This file is outside your project folder.'],
  'ask.show': ['Frage ansehen', 'Show question'],
  'ask.allow': ['Erlauben', 'Allow'],
  'ask.decline': ['Ablehnen', 'Decline'],
  'ask.always': ['In diesem Chat immer erlauben', 'Always allow in this chat'],
  'ask.alwaysHint': [
    '„Immer“ gilt nur für Dateien in diesem Ordner. Vor dem Start von Programmen frage ich weiter.',
    '“Always” only covers files in this folder. I will still ask before running programs.'
  ],
  'ask.programHint': ['Vor jedem Programm frage ich neu.', 'I will ask before every program.'],
  'note.askRead': [
    'Codex liest Dateien mit Programmen. Deshalb fragt es hier auch beim Lesen.',
    'Codex reads files by running programs, so it also asks before reading here.'
  ],
  'note.ownRules': [
    'Was du in Codex dauerhaft erlaubt hast, läuft auch hier ohne Frage.',
    'Anything you have permanently allowed in Codex also runs here without asking.'
  ],
  'note.long': [
    'Ein Schritt war zu lang für eine Frage und wurde deshalb nicht ausgeführt.',
    'A step was too long to ask about, so it was not done.'
  ],
  'note.stale': [
    'Die Datei hat sich inzwischen geändert. Deine erlaubte Änderung wurde deshalb nicht gemacht.',
    'The file has changed in the meantime, so the change you allowed was not made.'
  ],
  'note.unchanged': ['Bei dieser Antwort wurde keine Datei geändert.', 'No file was changed for this answer.'],
  'note.programFailed': ['Das letzte Programm endete mit einem Fehler.', 'The last program ended with an error.'],

  'stuck.title': ['Die lokale KI kommt hier nicht weiter', 'The local AI is stuck'],
  'stuck.repeat': ['Sie hat dreimal dasselbe versucht und dann angehalten.', 'It tried the same thing three times and then stopped.'],
  'stuck.steps': ['Sie hat nach vielen Schritten angehalten.', 'It stopped after many steps.'],
  'stuck.time': ['Sie hat zu lange gebraucht.', 'It took too long.'],
  'stuck.talk': ['Sie kam zu keiner Antwort.', 'It could not find an answer.'],
  'stuck.unchanged': ['Geändert wurde nichts.', 'Nothing was changed.'],
  'stuck.changed': ['Schon geänderte Dateien bleiben so.', 'Files already changed stay as they are.'],
  'stuck.next': ['Beschreib die Aufgabe unten anders oder nimm {agent}.', 'Describe the task differently below or use {agent}.'],
  'stuck.nextAlone': ['Beschreib die Aufgabe unten anders.', 'Describe the task differently below.'],
  'stuck.switch': ['Mit {agent} weitermachen', 'Continue with {agent}'],
  'stuck.switchHint': [
    'Öffnet einen neuen Chat, nur mit deiner Aufgabe. Los geht es erst, wenn du sendest.',
    'Opens a new chat with your task only. Nothing starts until you send it.'
  ],

  'full.title': ['Dieser Chat ist voll', 'This chat is full'],
  'full.body': [
    'Die lokale KI hat angehalten. In einem neuen Chat geht es mit dieser Zusammenfassung weiter.',
    'The local AI has stopped. Continue in a new chat with this summary.'
  ],
  'full.bodyAgent': ['In einem neuen Chat geht es weiter.', 'Continue in a new chat.'],
  'full.plain': ['Öffnet einen neuen Chat mit deiner letzten Nachricht.', 'Opens a new chat with your last message.'],
  'full.task': ['Aufgabe:', 'Task:'],
  'full.done': ['Fertig:', 'Done:'],
  'full.open': ['Offen:', 'Still open:'],
  'full.hint': [
    'Du kannst sie im neuen Chat noch ändern. Los geht es erst, wenn du sendest.',
    'You can still edit it in the new chat. Nothing starts until you send it.'
  ],
  'full.continue': ['Mit Zusammenfassung weiter', 'Continue with summary'],
  'full.readOnly': ['Dieser Chat bleibt zum Nachlesen da', 'This chat stays here for reference'],

  'end.again': ['Noch einmal versuchen', 'Try again'],
  'end.continue': ['Weiter', 'Continue'],
  'end.newChat': ['In neuem Chat weiter', 'Continue in a new chat'],
  'end.login': ['Du bist bei {agent} nicht angemeldet', 'You are not signed in to {agent}'],
  'end.key': ['Anthropic hat den API-Schlüssel nicht angenommen', 'Anthropic did not accept the API key'],
  'end.loginDone': ['Du bist wieder angemeldet', 'You are signed in again'],
  'end.limit': [
    'Dein Kontingent bei {agent} ist aufgebraucht. Weiter geht es {time}.',
    'You have reached your {agent} limit. You can continue {time}.'
  ],
  'end.limitOpen': ['Dein Kontingent bei {agent} ist aufgebraucht.', 'You have reached your {agent} limit.'],
  'end.credit': ['Dein Guthaben bei {agent} ist aufgebraucht', 'Your {agent} credit is used up'],
  'end.busy': ['{agent} ist gerade überlastet.', '{agent} is overloaded right now.'],
  'end.offline': ['Keine Verbindung zu {agent}', 'No connection to {agent}'],
  'end.folder': ['Der Ordner {path} ist gerade nicht da. Wurde er verschoben?', 'The folder {path} is not there right now. Was it moved?'],
  'end.folderCheck': ['Erneut prüfen', 'Check again'],
  'end.lost': ['{agent} kennt diesen Chat nicht mehr. In einem neuen Chat geht es weiter.', '{agent} no longer has this chat. Continue in a new one.'],
  'end.input': ['Diese Nachricht ist zu lang. Kürze sie oder beginne einen neuen Chat.', 'This message is too long. Shorten it or start a new chat.'],
  'end.model': ['Das Modell von {agent} ist gerade nicht verfügbar', 'The {agent} model is not available right now'],
  'end.old': ['{agent} ist zu alt', '{agent} is too old'],
  'end.oldDone': ['{agent} ist wieder bereit', '{agent} is ready again'],
  'end.broken': ['Pinbase Desktop wurde mitten in der Arbeit beendet.', 'Pinbase Desktop was closed while working.'],
  'end.failed': ['Das hat nicht geklappt.', 'That did not work.'],
  'local.off': ['Die lokale KI läuft gerade nicht.', 'The local AI is not running.'],
  'local.gone': ['Die lokale KI muss noch einmal geladen werden.', 'The local AI needs to be downloaded again.'],

  'compose.label': ['Nachricht', 'Message'],
  'compose.more': ['Noch etwas dazu schreiben', 'Add something'],
  'compose.instead': ['Oder schreib, was anders sein soll', 'Or say what should be different'],
  'compose.rephrase': ['Aufgabe anders beschreiben', 'Describe the task differently'],
  'compose.task': ['Aufgabe beschreiben', 'Describe the task'],
  'compose.example': ['Zum Beispiel: Sortiere die Einkaufsliste nach Abteilung', 'For example: Sort the shopping list by department'],
  'compose.attach': ['Datei anhängen', 'Attach file'],
  'compose.detach': ['{name} entfernen', 'Remove {name}'],
  'compose.send': ['Senden', 'Send'],
  'compose.stop': ['Anhalten', 'Stop'],
  'compose.queued': ['Wird gesendet, sobald die Antwort fertig ist', 'Will be sent when the answer is done'],
  'compose.edit': ['Bearbeiten', 'Edit'],
  'compose.shared': ['In diesem Ordner ist noch ein anderer Chat beschäftigt oder wartet auf dich.', 'Another chat in this folder is still busy or waiting for you.'],
  'compose.used': ['Chat {percent} % voll', 'Chat {percent}% full'],
  'compose.usedShort': ['{percent} % voll', '{percent}% full'],
  'compose.usedHint': ['So viel vom Chat ist schon belegt', 'How much of the chat is already used'],

  'rights.label': ['Was die KI darf', 'What the AI may do'],
  'rights.read': ['Nur lesen', 'Read only'],
  'rights.ask': ['Fragt vor Änderungen', 'Asks before changes'],
  'rights.write': ['Darf Dateien ändern', 'Can change files'],
  'rights.readHint': ['Die KI ändert keine Dateien.', 'The AI will not change files.'],
  'rights.readCodex': ['Geht mit Codex nicht, weil es zum Lesen Programme startet.', 'Not possible with Codex because it runs programs to read files.'],
  'rights.stops': ['Hält die laufende Arbeit an', 'Stops the current work'],

  'new.project': ['Projekt', 'Project'],
  'new.folder': ['Ordner auf diesem PC', 'Folder on this PC'],
  'new.otherFolder': ['Anderen Ordner wählen', 'Choose another folder'],
  'new.folderFirst': ['Wähle zuerst einen Ordner.', 'Choose a folder first.'],
  'new.who': ['Mit wem?', 'Who do you want to work with?'],
  'new.claudeHint': ['Für kleine und große Aufgaben, mit deinem Claude-Konto.', 'For small and large tasks, with your Claude account.'],
  'new.openHint': ['Für kleine und große Aufgaben.', 'For small and large tasks.'],
  'new.codexHint': ['Für kleine und große Aufgaben, mit deinem ChatGPT-Konto.', 'For small and large tasks, with your ChatGPT account.'],
  'new.localHint': ['Für kleine Aufgaben mit wenigen Dateien. Der Chat bleibt auf diesem PC.', 'For small tasks with a few files. The chat stays on this PC.'],
  'new.what': ['Was soll passieren?', 'What should happen?'],
  'new.summaryFrom': ['Zusammenfassung aus „{chat}“. Du kannst alles ändern.', 'Summary from “{chat}”. You can change anything.'],
  'first.title': ['Dein erster Chat', 'Your first chat'],
  'first.folder': ['In welchem Ordner?', 'Which folder?'],
  'first.choose': ['Ordner wählen', 'Choose folder'],
  'first.chooseHint': ['Der Ordner wird dein erstes Projekt.', 'The folder becomes your first project.'],
  'first.name': ['Name des Projekts', 'Project name'],

  'start.ready': ['Alles bereit für deinen ersten Chat', 'Ready for your first chat'],
  'start.readyHint': ['Wähle einen Ordner und sag, was darin passieren soll.', 'Choose a folder and say what should happen in it.'],
  'start.welcome': ['Willkommen bei Pinbase Desktop', 'Welcome to Pinbase Desktop'],
  'start.welcomeHint': ['Für den Anfang genügt eine KI.', 'One AI is enough to get started.'],
  'start.begin': ['Ersten Chat beginnen', 'Start your first chat'],
  'start.needOne': ['Richte zuerst eine KI ein.', 'Set up an AI first.'],
  'start.onThisPc': ['Auf diesem PC', 'On this PC'],
  'start.claudeReady': ['Mit deinem Claude-Konto angemeldet', 'Signed in with your Claude account'],
  'start.codexReady': ['Mit deinem ChatGPT-Konto angemeldet', 'Signed in with your ChatGPT account'],
  'start.signedIn': ['Angemeldet', 'Signed in'],
  'start.signedInKey': ['Angemeldet, Abrechnung nach Verbrauch', 'Signed in, billed by usage'],
  'start.pcKey': ['Mit dem API-Schlüssel auf diesem PC, Abrechnung nach Verbrauch', 'With the API key on this PC, billed by usage'],
  'start.pcKeyFound': ['API-Schlüssel auf diesem PC gefunden', 'Found an API key on this PC'],
  'start.localHint': ['Für kleine Aufgaben, ganz ohne Konto. Download: etwa {size} GB.', 'For small tasks, no account needed. Download: about {size} GB.'],
  'start.stateReady': ['Bereit', 'Ready'],
  'start.checking': ['Wird geprüft', 'Checking'],
  'start.failed': ['Lässt sich gerade nicht prüfen. Pinbase versucht es weiter.', 'Can’t be checked right now. Pinbase keeps trying.'],
  'start.missing': ['Nicht auf diesem PC', 'Not on this PC'],
  'start.install': ['Installieren', 'Install'],
  'start.old': ['Version zu alt', 'Version too old'],
  'start.update': ['Aktualisieren', 'Update'],
  'start.signIn': ['Anmelden', 'Sign in'],
  'start.signing': [
    'Melde dich in dem Fenster an, das sich geöffnet hat. Pinbase sieht dein Passwort nicht.',
    'Sign in using the window that just opened. Pinbase does not see your password.'
  ],
  'start.openAgain': ['Erneut öffnen', 'Open again'],
  'start.cancel': ['Abbrechen', 'Cancel'],
  'start.step1': ['Schritt 1 von 2: Ollama installieren', 'Step 1 of 2: Install Ollama'],
  'start.setUp': ['Einrichten', 'Set up'],
  'start.off': ['Läuft gerade nicht', 'Not running'],
  'start.run': ['Starten', 'Start'],
  'start.loaded': ['{done} von {total} GB geladen', '{done} of {total} GB downloaded'],
  'start.space': ['Zu wenig Platz auf dem PC. Gebraucht werden etwa {size} GB.', 'Not enough space on this PC. About {size} GB are needed.'],
  'start.internet': ['Der Download ist abgebrochen. Prüfe deine Internetverbindung.', 'The download was interrupted. Check your internet connection.'],
  'start.setUpFailed': ['Der Download hat nicht geklappt. Versuch es noch einmal.', 'The download did not work. Please try again.'],
  'start.loadingLabel': ['Lokale KI wird geladen', 'Downloading local AI'],

  'account.title': ['Womit soll Claude Code arbeiten?', 'What should Claude Code work with?'],
  'account.hint': ['Die Wahl gilt für neue Chats. Ändern kannst du sie in den Einstellungen.', 'This applies to new chats. You can change it in the settings.'],
  'account.plan': ['Mit deinem Claude-Abo', 'With your Claude subscription'],
  'account.own': ['Mit deiner Anmeldung bei Claude Code', 'With your Claude Code sign-in'],
  'account.signIn': ['Dafür musst du dich noch anmelden.', 'You still need to sign in for this.'],
  'account.key': ['Mit dem API-Schlüssel auf diesem PC', 'With the API key on this PC'],
  'account.cost': ['Anthropic rechnet dabei jede Nachricht zusätzlich zum Abo ab.', 'Anthropic then bills every message on top of your subscription.'],
  'account.send': ['Speichern und senden', 'Save and send'],
  'account.gone': ['Der API-Schlüssel ist nicht mehr auf diesem PC', 'The API key is no longer on this PC'],
  'account.goneHint': ['Neue Chats können mit deinem Claude-Abo weitergehen.', 'New chats can go on with your Claude subscription.'],
  'account.goneChat': ['Dieser Chat hat damit gearbeitet.', 'This chat was working with it.'],
  'account.sendPlan': ['Mit deinem Claude-Abo senden', 'Send with your Claude subscription'],
  'account.usePlan': ['Mit deinem Claude-Abo weiter', 'Continue with your Claude subscription'],
  'account.marker': ['API-Schlüssel', 'API key'],
  'account.newChats': ['Neue Chats mit Claude Code', 'New chats with Claude Code'],
  'account.later': ['Wird vor der nächsten Nachricht gefragt', 'Asked before the next message'],

  'draw.title': ['Zeichnungen', 'Drawings'],
  'draw.close': ['Zeichnungen schließen', 'Close drawings'],
  'draw.all': ['Alle Zeichnungen', 'All drawings'],
  'draw.previous': ['Vorherige Datei', 'Previous file'],
  'draw.next': ['Nächste Datei', 'Next file'],
  'draw.fileOf': ['{at} von {total}', '{at} of {total}'],
  'draw.zoomOut': ['Verkleinern', 'Zoom out'],
  'draw.zoomIn': ['Vergrößern', 'Zoom in'],
  'draw.fit': ['Ganz anzeigen', 'Fit to view'],
  'draw.percent': ['{percent} %', '{percent}%'],
  'draw.full': ['Im ganzen Fenster zeigen', 'Show in full window'],
  'draw.back': ['Zurück zum Chat', 'Back to chat'],
  'draw.label': ['Zeichnung {name}', 'Drawing {name}'],
  'draw.versions': ['Stände', 'Versions'],
  'draw.current': ['Aktuell', 'Current'],
  'draw.none': ['Noch keine Zeichnungen in diesem Projekt', 'No drawings in this project yet'],
  'draw.noneHint': ['Bitte Claude Code oder Codex um einen Entwurf, dann siehst du ihn hier.', 'Ask Claude Code or Codex for a design and it will appear here.'],
  'draw.cannotShow': ['„{name}“ lässt sich hier nicht anzeigen.', '“{name}” cannot be shown here.'],

  'error.failed': ['Das hat nicht geklappt', 'That did not work'],
  'error.store': ['Speichern ging nicht. Ist noch Platz auf dem PC?', 'Could not save. Is there space left on this PC?'],
  'error.wide': ['Wähle einen einzelnen Ordner für dein Projekt', 'Choose a single folder for your project'],
  'error.long': ['Der Text ist zu lang', 'The text is too long'],
  'error.file.size': ['Datei zu groß. Leg sie in den Projektordner, dann geht es.', 'File too large. Put it in the project folder and try again.'],
  'error.file.sizeImage': ['Datei zu groß.', 'File too large.'],
  'error.file.type': ['Diese Datei geht hier nicht', 'This file cannot be used here'],
  'error.file.image': ['Die lokale KI kann keine Bilder ansehen.', 'The local AI cannot look at pictures.'],
  'error.file.outside': ['Die Datei muss im Projektordner liegen', 'The file must be in the project folder'],
  'error.file.many': ['Höchstens 10 Dateien', '10 files at most'],
  'error.file.total': ['Zusammen zu viel Text. Lass eine Datei weg.', 'Too much text in total. Leave one file out.'],
  'trouble.taken': ['Die Chats sind schon in einem anderen Fenster offen', 'The chats are already open in another window'],
  'trouble.down': ['Die Chats lassen sich gerade nicht öffnen.', 'The chats cannot be opened right now.'],
  'trouble.again': ['Erneut versuchen', 'Try again']
}

const languages = ['de', 'en']
let index = 0

export const language = () => languages[index]
export function setLanguage(lang) {
  index = Math.max(0, languages.indexOf(lang))
}

export const number = (value, options) => new Intl.NumberFormat(language(), options).format(value)

/** The text of a key with its values filled in. Numbers are written in the language of the window. */
export function t(key, values = {}) {
  const [one, many] = texts[key][index].split(' | ')
  return (many && values.n !== 1 ? many : one).replace(/\{(\w+)\}/g, (_, name) =>
    typeof values[name] === 'number' ? number(values[name]) : values[name])
}

/** „Heute“, „Gestern“, „28. Dezember“, in another year „28. Dezember 2025“ */
export function day(at, now = Date.now()) {
  const date = new Date(at), today = new Date(now)
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000)
  const year = date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
  if (days !== 0 && days !== 1) return date.toLocaleDateString(language(), { day: 'numeric', month: 'long', year })
  const word = new Intl.RelativeTimeFormat(language(), { numeric: 'auto' }).format(-days, 'day')
  return word[0].toUpperCase() + word.slice(1)
}

/** „um 15:00 Uhr“, on another day „am Montag um 9:00 Uhr“ */
export function moment(at, now = Date.now()) {
  const date = new Date(at)
  const de = language() === 'de'
  const time = date.toLocaleTimeString(language(), { hour: 'numeric', minute: '2-digit' })
  const text = de ? `um ${time} Uhr` : `at ${time}`
  if (date.toDateString() === new Date(now).toDateString()) return text
  return `${de ? 'am' : 'on'} ${date.toLocaleDateString(language(), { weekday: 'long' })} ${text}`
}
