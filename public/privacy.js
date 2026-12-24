// Datenschutzerklärung als reine Daten, app.js zeichnet sie. Ändert sich, was die App speichert oder verschickt, gehört das auch hierher.
// Wer Grünphase selbst betreibt, trägt unter OWNER sich selbst ein.
import { KEEP_DAYS } from './expiry.js';

export const OWNER = { name: 'Ben Griese', mail: 'phandevstudios@gmx.de' };
export const PRIVACY_DATE = '24. Dezember 2026';

// Wo Daten landen. optional: nur mit eingeschalteten Mitteilungen.
export const STATIONS = [
  { name: 'Dein Gerät', text: 'Hier liegen dein GitHub-Token und deine Einstellungen.' },
  { name: 'GitHub', text: 'Dort holt die App deine Pull Requests ab und mergt sie.' },
  { name: 'Server bei Cloudflare', text: 'Liefert die App aus. Bekommt den Token nur, wenn du Mitteilungen einschaltest.', optional: true },
  { name: 'Push-Dienst deines Browsers', text: 'Stellt Mitteilungen zu, kann sie aber nicht lesen.', optional: true },
];

// Ein Absatz ist ein Text, ein Array eine Liste, { text, href } ein Link.
export const SECTIONS = [
  ['Wer verantwortlich ist', [
    `${OWNER.name}. Schreib an diese Adresse, wenn du Fragen hast oder deine Rechte nutzen willst:`,
    { text: OWNER.mail, href: `mailto:${OWNER.mail}` },
    'Grünphase ist ein inoffizielles Werkzeug. Es ist nicht von GitHub und hat keine Verbindung zu GitHub.',
  ]],
  ['Auf deinem Gerät', [
    'Die App merkt sich im Speicher deines Browsers:',
    [
      'deinen GitHub-Token und, falls bekannt, wann er abläuft',
      'ausgeblendete Repos und deine Schalter in den Einstellungen',
      'ob du den Hinweis auf Mitteilungen weggeklickt hast',
      'eine Kopie der App selbst, damit sie auch bei schlechtem Netz startet',
      'die Anmeldung für Mitteilungen, wenn du sie einschaltest',
    ],
    'Meldest du dich ab, löscht die App den Token, sein Ablaufdatum und die ausgeblendeten Repos und beendet die Mitteilungen auf diesem Gerät. Die übrigen Einstellungen und die Kopie der App bleiben, bis du die Websitedaten im Browser löschst.',
    'Ohne diese Daten geht die App nicht oder vergisst deine Auswahl. Deshalb braucht sie dafür keine Einwilligung (§ 25 Abs. 2 Nr. 2 TDDDG). Cookies, Werbung und Besucherstatistik gibt es nicht.',
  ]],
  ['Wenn du die App öffnest', [
    'Die App liegt bei Cloudflare. Cloudflare verarbeitet dabei deine IP-Adresse und Angaben zu deinem Browser, sonst käme die Seite nicht bei dir an. Klappt eine Verbindung nicht, kann dein Browser das an Cloudflare melden.',
    'Spricht die App mit dem Server für Mitteilungen, entsteht ein Protokoll: Zeitpunkt, aufgerufene Adresse, Ergebnis, IP-Adresse, Browser, Netzanbieter und der ungefähre Ort, der zur IP-Adresse gehört. Der Token wird darin unkenntlich gemacht. Außerdem hält der Server fest, wie viele Mitteilungen er verschickt hat und welche Fehler auftraten.',
    'Das dient dazu, die App sicher zu betreiben und Fehler zu finden. Darin liegt das berechtigte Interesse (Art. 6 Abs. 1 Buchstabe f DSGVO).',
  ]],
  ['Wenn du dich mit GitHub verbindest', [
    'Die App fragt GitHub direkt von deinem Gerät aus. GitHub erhält deinen Token und deine IP-Adresse und liefert deinen Namen, dein Profilbild, deine Repos und die Pull Requests mit Tests und Änderungen. Mergen, Schließen, Neustarten und Aktualisieren löst du selbst aus. Nach einem Merge löscht die App den Branch, wenn das in den Einstellungen an ist.',
    'Dabei siehst du auch Namen anderer, etwa wer einen Pull Request erstellt hat. Grünphase zeigt sie nur an.',
    'Rechtsgrundlage ist Art. 6 Abs. 1 Buchstabe b DSGVO: Ohne diese Abfragen kann die App nicht tun, wofür du sie öffnest. Für Angaben über andere ist es das berechtigte Interesse, Pull Requests samt Urheber anzuzeigen (Buchstabe f). Was GitHub selbst speichert, verantwortet GitHub.',
  ]],
  ['Wenn du Mitteilungen einschaltest', [
    'Das ist freiwillig. Dann schickt die App deinen Token an den Server, und der fragt GitHub, wem er gehört. Zurzeit nimmt der Server nur das Konto des Betreibers an. Jeden anderen Token lehnt er ab und speichert ihn nicht.',
    'Für ein angenommenes Konto stehen in der Datenbank:',
    [
      'GitHub-Name, der verschlüsselte Token, sein Ablaufdatum, die letzte Erinnerung daran und wann du die App zuletzt geöffnet hast',
      'je Gerät die Adresse beim Push-Dienst, zwei Schlüssel für die Verschlüsselung und die ausgeblendeten Repos',
      'welche Pull Requests schon gemeldet wurden, mit Kennung, Commit und Ergebnis',
      'was du mit „Sobald grün“ vorgemerkt hast: Kennung, Commit, Ziel, Zeitpunkt, Zahl der Versuche und ob der Branch danach weg soll',
    ],
    'Der Server sieht jede Minute bei GitHub nach. Er mergt nur, was du vorgemerkt hast, und löscht danach den Branch, wenn du das eingestellt hast.',
    'Zugestellt werden Mitteilungen vom Push-Dienst deines Browsers: Apple, Google, Mozilla oder Microsoft. Der Dienst sieht, an welches Gerät und wann etwas geht. Der Inhalt, also Repo, Titel und Ergebnis, ist bis zu deinem Gerät verschlüsselt.',
    'Rechtsgrundlage ist Art. 6 Abs. 1 Buchstabe b DSGVO, weil du diese Funktion selbst einschaltest. Ausschalten kannst du sie jederzeit in den Einstellungen.',
  ]],
  ['Wenn du „An Claude senden“ nutzt', [
    'Der Knopf öffnet claude.ai von Anthropic. Im Link steht der Auftrag, den du vorher siehst und ändern kannst: Repo, Nummer, Branches und die Namen der roten Tests. Ohne deinen Klick geht nichts an Anthropic.',
  ]],
  ['Wann was gelöscht wird', [
    [
      'Mitteilungen aus: Die Daten dieses Geräts sind sofort weg. War es dein letztes, auch der Token und alles andere zu deinem Konto.',
      `App nicht mehr geöffnet: ${KEEP_DAYS} Tage nach dem letzten Öffnen löscht der Server alles. Du bekommst eine Mitteilung, und beim nächsten Öffnen geht es weiter.`,
      `Token abgelaufen: Der Server löscht ihn, sobald GitHub ihn ablehnt und du Bescheid weißt. Die Geräte bleiben höchstens bis zur Frist von ${KEEP_DAYS} Tagen, damit ein neuer Token sofort wieder für alle gilt.`,
      'Sicherungen der Datenbank und Protokolle: höchstens 7 Tage.',
    ],
    'Ist der Server beim Abmelden nicht erreichbar, sagt dir die App das. Lösch den Token dann bei GitHub, danach ist er überall wertlos.',
  ]],
  ['Empfänger und USA', [
    'Cloudflare arbeitet als Auftragsverarbeiter nach Art. 28 DSGVO. Die Datenbank liegt in Westeuropa, Protokolle können auch in anderen Ländern liegen. GitHub, Anthropic und die Push-Dienste verarbeiten Daten in eigener Verantwortung.',
    'Alle genannten Unternehmen sitzen in den USA oder gehören zu einem Unternehmen dort. Cloudflare, GitHub, Google und Microsoft nehmen am Datenschutzrahmen zwischen der EU und den USA teil. Apple und Mozilla nennen als Grundlage Standardvertragsklauseln der EU-Kommission. Zu Anthropic gelangen Daten nur, wenn du selbst dorthin wechselst.',
    'Mehr dazu bei den Unternehmen:',
    { text: 'Cloudflare', href: 'https://www.cloudflare.com/privacypolicy/' },
    { text: 'GitHub', href: 'https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement' },
    { text: 'Apple', href: 'https://www.apple.com/de/legal/privacy/de-ww/' },
    { text: 'Google', href: 'https://policies.google.com/privacy?hl=de' },
    { text: 'Mozilla', href: 'https://www.mozilla.org/de/privacy/firefox/' },
    { text: 'Microsoft', href: 'https://www.microsoft.com/de-de/privacy/privacystatement' },
    { text: 'Anthropic', href: 'https://www.anthropic.com/legal/privacy' },
  ]],
  ['Deine Rechte', [
    'Du kannst Auskunft über deine Daten verlangen, sie berichtigen, löschen oder einschränken lassen und sie in einem gängigen Format bekommen (Art. 15 bis 18 und 20 DSGVO).',
    'Verarbeitungen, die auf einem berechtigten Interesse beruhen, kannst du aus Gründen widersprechen, die sich aus deiner besonderen Situation ergeben (Art. 21 DSGVO). Eine E-Mail genügt.',
    'Du musst nichts angeben. Ohne Token kannst du die App nur mit Beispieldaten ausprobieren. Entscheidungen über dich trifft sie nicht automatisch.',
    'Außerdem kannst du dich bei einer Datenschutzaufsicht beschweren, zum Beispiel dort, wo du wohnst (Art. 77 DSGVO).',
    { text: 'Aufsichtsbehörden der Länder', href: 'https://www.bfdi.bund.de/DE/Service/Anschriften/Laender/Laender-node.html' },
  ]],
];
