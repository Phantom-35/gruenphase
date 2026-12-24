![Grünphase zeigt offene Pull Requests auf dem Handy: drei sind bereit, drei brauchen dich](docs/banner.png)

# Grünphase

Du hast viele Repos und ständig offene Pull Requests? Grünphase zeigt sie alle auf einer Seite,
sortiert nach „kann rein“, „läuft noch“ und „braucht dich“. Was grün ist, mergst du einzeln oder
alles auf einmal, am Handy und am PC.

Grünphase ist inoffiziell und nicht von GitHub.

*In English: Grünphase is a small installable web app that lists the open pull requests of all your
GitHub repos and merges the green ones in one tap. The interface is in German.*

## Ausprobieren

Du brauchst nur [Node.js](https://nodejs.org) 24 und Git. Es gibt nichts zu installieren und keinen Build.

```sh
git clone https://github.com/Phantom-35/gruenphase.git
cd gruenphase
npm start
```

Die App öffnet sich unter `http://localhost:48231`. Tippe auf **Mit Beispieldaten ausprobieren**,
dann kannst du alles anklicken, ohne Token und ohne echte Pull Requests.

## Was sie kann

<img src="docs/start.gif" alt="Startanimation: Das Logo zeichnet sich und geht in die Übersicht über" width="240" align="right">

- **Alle grünen mergen:** ein Knopf für alles, was bereit ist. Einzeln geht auch.
- **Mergen, sobald grün:** vormerken und Handy weglegen. Dein Server mergt, wenn alle Tests durch sind,
  und nur genau den Commit, den du gesehen hast. Dafür müssen Mitteilungen an sein.
- **Änderungen ansehen**, Zeile für Zeile, auch am Handy lesbar.
- **Sagen, was hängt:** Zu jedem Problem steht da, woran es liegt und was du am besten tust.
- **Branch aktualisieren**, wenn er veraltet ist. Nach dem Mergen wird er auf Wunsch gelöscht.
- **Repos ausblenden**, die dich gerade nicht interessieren, je Gerät.
- **Tests neu starten**, Pull Requests schließen und wieder öffnen.
- **Trotzdem mergen**, wenn Tests noch laufen und du nicht warten willst. Mit Rückfrage.
- **An Claude senden:** öffnet Claude Code mit einem fertigen Auftrag zum Reparieren. Abschicken
  musst du ihn selbst. Den Knopf kannst du ausblenden.
- **Verlauf:** die letzten 15 gemergten und geschlossenen Pull Requests als Branch-Graph.
- **Mitteilungen** auf iPhone, Android und PC, auch wenn die App zu ist.
- **Erinnerung**, bevor dein GitHub-Token abläuft, mit Link zum Erneuern.

<br clear="right">

![Grünphase am PC](docs/pc.png)

## Mit deinen Repos verbinden

1. [Token bei GitHub erstellen](https://github.com/settings/tokens/new?scopes=repo&description=Gr%C3%BCnphase).
   Das Recht `repo` ist schon angehakt.
2. Ablaufdatum wählen und den Token kopieren.
3. In der App einfügen und auf **Verbinden** tippen.

Der Token darf in deinen Repos schreiben. Gib ihn niemandem und trage ihn nur in eine Grünphase ein,
die du selbst betreibst.

## Selbst betreiben

Für Handy und Mitteilungen muss die App im Netz stehen. Sie läuft auf
[Cloudflare Workers](https://workers.cloudflare.com), du brauchst dort ein eigenes Konto.

1. Anmelden und Datenbank anlegen. Der zweite Befehl zeigt dir die `database_id`:

   ```sh
   npx wrangler login
   npx wrangler d1 create gruenphase
   ```

2. In [`wrangler.jsonc`](wrangler.jsonc) drei Werte durch deine ersetzen:

   | Wert | Was hinein gehört |
   | --- | --- |
   | `account_id` | deine Cloudflare-Konto-ID, zeigt `npx wrangler whoami` |
   | `database_id` | die ID aus Schritt 1 |
   | `ALLOWED_LOGIN` | dein GitHub-Name. Nur dieses Konto kann Mitteilungen einschalten |

   In [`public/privacy.js`](public/privacy.js) trägst du unter `OWNER` dich selbst ein und prüfst, ob die
   Datenschutzerklärung zu deinem Betrieb passt.

3. Tabellen anlegen, Schlüssel erzeugen und veröffentlichen:

   ```sh
   npx wrangler d1 migrations apply gruenphase --remote
   node worker/keys.mjs | npx wrangler secret bulk
   npm run deploy
   ```

   Die Schlüssel nur einmal erzeugen. Mit neuen Schlüsseln müssen alle Geräte die Mitteilungen
   noch einmal einschalten.

4. Die angezeigte Adresse öffnen und installieren: auf dem iPhone in Safari über
   **Teilen → Zum Home-Bildschirm**, auf Android im Browser-Menü über **App installieren**.
   Auf dem iPhone den Token erst in der installierten App eingeben.

Wer mag, verbindet das Repo im Cloudflare-Dashboard unter **Settings → Builds** mit dem Worker.
Mit `npm test` als Build-Befehl und `npx wrangler deploy` als Deploy-Befehl geht dann jeder Merge
auf `main` von selbst online, aber nur mit grünen Tests.

## Wann gemergt wird

Direkt vor jedem Merge wird der Pull Request noch einmal geprüft:

- Es ist noch derselbe Commit, den du gesehen hast.
- Die Tests sind grün, und es gibt keinen Konflikt.
- Er kommt nicht aus einem Fork. Solche Pull Requests öffnest du auf GitHub.

„Trotzdem mergen“ überspringt nur das Warten auf laufende Tests. Bei roten Tests geht es nicht.
Gemergt wird mit der Methode, die im Repo voreingestellt ist.

## Sicherheit

- Der Token liegt im `localStorage` deines Geräts und geht von dort an `api.github.com`.
- Nur wenn du Mitteilungen einschaltest, bekommt ihn auch dein Server. Dort liegt er mit AES-GCM
  verschlüsselt, der Schlüssel ist ein Worker-Secret. Damit liest der Server deine Pull Requests. Er mergt
  nur, was du mit „Sobald grün“ vormerkst, und löscht danach den Branch, wenn das eingeschaltet ist.
- Der Server löscht den Token, sobald kein Gerät mehr angemeldet ist, GitHub ihn ablehnt oder du die App
  90 Tage nicht geöffnet hast.
- Im Repo liegen kein Token und kein geheimer Schlüssel.

## Mitentwickeln

Reines JavaScript, HTML und CSS, ohne Framework und ohne Abhängigkeiten.

| Ort | Inhalt |
| --- | --- |
| `public/` | die App |
| `public/github.js` | Zugriff auf GitHub und die Regeln, wann gemergt werden darf |
| `public/advice.js` | Empfehlungen und der Auftrag für Claude |
| `public/privacy.js` | die Datenschutzerklärung. Speichert die App etwas Neues, gehört es dort hinein |
| `worker/` | Server für Mitteilungen und vorgemerkte Merges, sieht jede Minute nach |
| `test/` | Tests, starten mit `npm test` |

Hast du etwas in `public/` geändert, führe vor dem Commit `npm run version` aus. Das zählt die
Versionsnummer hoch, die unten in der App steht. Vergisst du es, schlägt ein Test fehl.

## Lizenz

[MIT](LICENSE). Du darfst den Code frei nutzen und ändern, solange der Lizenztext dabei bleibt.
