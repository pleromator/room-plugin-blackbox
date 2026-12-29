# Black Box — panoramica

Black Box è il registratore di volo dell'operatore: risponde alla domanda “cosa è successo a questo thread nelle ultime ore/settimane?”. È l'unica fonte per gli eventi dei thread: Cockpit mostra solo metriche live e Runtime Pulse.

## Architettura

- `shared/format.ts`: tipi, filtri, pruning, statistiche, formattazione linee/report e JSONL; logica pura testata.
- `server.ts`: caricamento/salvataggio KV, sottoscrizione eventi Cloudroom, RPC e CLI.
- `app.tsx`: pannello laterale in stile terminale Ambra CRT con ricerca, filtri, feed e export.
- `shared/ui.tsx`: Hacker UI Kit condiviso — palette Ambra CRT, header, bottoni, card, pannelli, chip e banner.
- `test/blackbox.test.ts`: test su pruning, filtri, statistiche e formattazione.

## Confini con Cockpit

Cockpit è il cruscotto live (thread, host, storage, crediti, radar, limiti provider). Black Box è l'unico archivio degli eventi. I due plugin non condividono storage e non duplicano gli stessi dati.

## RPC

- `blackbox_get` → snapshot con record filtrati, statistiche e policy
- `blackbox_clear` → svuota il registratore e notifica la UI

## Dati

- Chiave KV: `blackbox_records_v1`
- Canali realtime: `blackbox:event`, `blackbox:cleared`
- Nessuna chiamata di rete e nessun Cloud Credits.
