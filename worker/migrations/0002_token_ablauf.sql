ALTER TABLE account ADD COLUMN expires TEXT;  -- Ablauf des Tokens laut GitHub (ISO), NULL wenn unbekannt oder nie
ALTER TABLE account ADD COLUMN reminded TEXT; -- letzte Erinnerung: Ablauf und Stufe
