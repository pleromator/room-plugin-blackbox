# Black Box

Registratore di volo locale per Cloudroom. È l'unico registratore degli eventi dei thread di Cloudroom: storico persistente, ricerca ed export. Cockpit non li conserva più.

- **Icona:** `Archive`
- **Pannello:** `blackbox`
- **CLI:** `room-cli blackbox`
- **Tema:** terminale Ambra CRT, scanline CRT · UI kit condiviso (`shared/ui.tsx`)

## Cosa registra

Eventi thread (`created`, `active`, `idle`, `failed`, `archived`, `unarchived`, `deleted`), interazioni in attesa e coda messaggi (`queued`, `dispatched`, `cancelled`). Per ogni evento salva timestamp, livello, tipo, thread e dettaglio breve; nessun contenuto segreto o token.

- Retention: **7 giorni**
- Cap: **1500 record**
- Persistenza: KV locale Cloudroom (`blackbox_records_v1`)
- Realtime: `blackbox:event` e `blackbox:cleared`

## Pannello

- Ricerca full-text su testo, thread, tipo e dettaglio
- Filtri per livello (`info`, `ok`, `warn`, `error`) e per tipo evento
- Contatori: record totali, ultime 24h, errori 24h, avvisi 24h, thread distinti
- Click su un evento con thread per aprirlo
- Copia report, download `.log`, svuotamento con conferma

## CLI

```bash
room-cli blackbox status [--json]
room-cli blackbox events [--limit N] [--level all|info|ok|warn|error] [--kind K] [--query Q] [--json]
room-cli blackbox search <testo> [--limit N] [--level ...] [--kind K] [--json]
room-cli blackbox export [--format log|json|jsonl] [filtri]
room-cli blackbox clear [--json]
```

## Sviluppo

```bash
npx tsc --noEmit
npm test
# sorgente installato sul PC: ~/room-plugin-blackbox
```

Il sorgente sul PC si installa da `~/room-plugin-blackbox` con `~/.local/bin/room-cli plugin install . --yes` e si ricarica con `~/.local/bin/room-cli plugin reload blackbox`. Dopo modifiche UI/icona, ricaricare la finestra di Cloudroom.
