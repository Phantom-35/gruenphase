# Grünphase

Zeigt offene Pull Requests aus allen Repos und mergt die grünen mit einem Klick.

    npm start    # http://localhost:48231
    npm test

Online: https://phantom-35.github.io/gruenphase/ (jeder Push auf `main` testet und veröffentlicht)

Kein Build, keine Abhängigkeiten. Ausgeliefert wird nur der Ordner `public/`.

- `public/github.js`: GitHub-Zugriff und die Regeln, wann gemergt werden darf
- `public/app.js`: Oberfläche
- `public/demo.js`: Beispieldaten

Gemergt wird mit der Methode, die im Repo voreingestellt ist. Direkt vor jedem Merge
wird der PR neu geprüft: gleicher Commit, Tests grün, kein Konflikt.

## Sicherheit

- Pull Requests aus Forks lassen sich hier nicht mergen, nur auf GitHub öffnen.
- Im Repo und auf der Website liegt kein Token. Jeder gibt seinen eigenen ein.
- Der Token ist ein klassischer GitHub-Token mit dem Recht `repo`. Er liegt im
  `localStorage` des Geräts und geht nur an `api.github.com`.
- Alle Pages-Seiten unter `phantom-35.github.io` teilen sich diesen Speicher.
  Dort deshalb keine Seiten mit fremden Skripten veröffentlichen.
