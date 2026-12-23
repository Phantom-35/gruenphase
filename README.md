# Grünphase

Zeigt offene Pull Requests aus allen Repos und mergt die grünen mit einem Klick.

    npm start    # http://localhost:48231
    npm test

Läuft auf Cloudflare Workers und lässt sich auf iPhone, Android und PC als App installieren.
Kein Build, keine Abhängigkeiten.

- `public/`: die App. `github.js` enthält die Regeln, wann gemergt werden darf
- `public/advice.js`: Empfehlung pro PR und der Auftrag für „An Claude senden“
- `worker/`: Server für Mitteilungen. Sieht jede Minute nach und schickt Web Push

Gemergt wird mit der Methode, die im Repo voreingestellt ist. Direkt vor jedem Merge
wird der PR neu geprüft: gleicher Commit, Tests grün, kein Konflikt.

Schließen, „Tests neu starten“ und „Trotzdem mergen“ (solange Tests noch laufen) fragen vorher nach. Neu starten geht nur bei GitHub Actions.
„An Claude senden“ öffnet claude.ai/code mit fertigem Auftrag, abgeschickt wird er erst dort von Hand.
Im Konto lässt sich der Knopf ausblenden.

Läuft der Token ab, erinnert der Server 7, 3 und 1 Tag vorher per Mitteilung, die App zeigt
einen Hinweis. Das Datum kennt nur der Server, deshalb geht das nur mit eingeschalteten Mitteilungen.

## Veröffentlichen

Jeder Merge auf `main` geht von selbst online: Cloudflare Workers Builds führt `npm test` aus
und veröffentlicht nur, wenn alles grün ist. Vor dem Commit `npm run version` ausführen, das zählt
die Version hoch, die unten in der App steht. Sonst schlägt ein Test fehl.

Von Hand geht es mit `npm run deploy`.

Einmalig beim Einrichten: `account_id`, `database_id` und `ALLOWED_LOGIN` in `wrangler.jsonc`
anpassen, dann `npx wrangler d1 migrations apply gruenphase --remote` und
`node worker/keys.mjs | npx wrangler secret bulk`.

## Sicherheit

- Pull Requests aus Forks lassen sich hier nicht mergen, nur auf GitHub öffnen.
- Im Repo liegt kein Token und kein Schlüssel.
- Der Token ist ein klassischer GitHub-Token mit dem Recht `repo`. Er liegt im
  `localStorage` des Geräts und geht nur an `api.github.com`.
- Nur wer Mitteilungen einschaltet, speichert den Token auch auf dem Server: verschlüsselt
  mit AES-GCM, der Schlüssel ist ein Worker-Secret. Der Server liest damit nur. Ohne
  angemeldetes Gerät wird der Token gelöscht.
- Der Server nimmt nur das GitHub-Konto aus `ALLOWED_LOGIN` an.
