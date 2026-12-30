# Server für Fem-client

Zeigt Kosmetik und Emotes anderen Spielern mit Fem-client und führt die Freundesliste. Läuft im kostenlosen Tarif von Cloudflare Workers.

## Einrichten

In Cloudflare unter „Workers & Pages“ ein neues Projekt aus diesem Repository anlegen:

- Name: `fem-client-server`
- Root directory: `server`
- Build command: leer
- Deploy command: `npx wrangler deploy`

Danach spielt Cloudflare jede Änderung in diesem Ordner von selbst ein. Schlüssel oder Passwörter braucht der Server nicht.

## Was er weiß

- Kosmetik, Emotes und wer in der Nähe ist, nur solange die Verbindung steht. Zwei Spieler erfahren nur dann voneinander, wenn beide sich gegenseitig in der Nähe haben.
- Dauerhaft nur für Konten mit eingeschalteter Freundesliste: die Konto-Nummer, wann das Konto zuletzt da war, Freundschaften und gesperrte Konten. Nach einem Jahr ohne Besuch wird das gelöscht, im Spiel geht es jederzeit über „Meine Daten löschen“.
- Auf welchem Server jemand spielt, erfahren nur bestätigte Freunde. Gespeichert wird es nicht.

## Anmeldung

Der Spieler unterschreibt ein Zufallswort mit dem Chat-Schlüssel, den Minecraft für das Konto von Mojang bekommt. Der Server prüft beide Unterschriften mit Mojangs öffentlichen Schlüsseln. Zugangsdaten von Microsoft oder Minecraft kommen nie hier an.

Liefert Mojang die öffentlichen Schlüssel nicht an Cloudflare aus, gelten die aus `src/schluessel.js`. Stand 30.12.2026 antwortet Mojang dort mit 403, die Reserve ist also in Gebrauch. Ob das noch so ist, zeigt `/status`. Tauscht Mojang seine Schlüssel, muss die Datei neu gefüllt werden, sonst kann sich niemand mehr anmelden. Weitere Schlüssel nimmt der Server aus der Variablen `SCHLUESSEL`: eine JSON-Liste mit den Schlüsseln aus `playerCertificateKeys` von `https://api.minecraftservices.com/publickeys`.

## Ausprobieren

`npm install`, dann `npm test` oder `npm run dev`.
