CREATE TABLE account (
  login TEXT PRIMARY KEY,
  token TEXT NOT NULL, -- AES-GCM-verschlüsselt, Schlüssel liegt als Secret im Worker
  seen TEXT            -- schon gemeldete Ergebnisse (JSON), NULL vor dem ersten Lauf
);
CREATE TABLE device (
  endpoint TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
