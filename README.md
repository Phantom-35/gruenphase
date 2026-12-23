# Grünphase

Zeigt offene Pull Requests aus allen Repos und mergt die grünen mit einem Klick.

    npm start    # http://localhost:4173
    npm test

Kein Build, keine Abhängigkeiten. Ausgeliefert wird nur der Ordner `public/`.

- `public/github.js`: GitHub-Zugriff und die Regeln, wann gemergt werden darf
- `public/app.js`: Oberfläche
- `public/demo.js`: Beispieldaten

Gemergt wird mit der Methode, die im Repo voreingestellt ist. Direkt vor jedem Merge
wird der PR neu geprüft: gleicher Commit, Tests grün, kein Konflikt.

Der Token ist ein klassischer GitHub-Token mit dem Recht `repo`. Er liegt im
`localStorage` des Geräts, deshalb gehört die App auf eine eigene (Sub-)Domain.
