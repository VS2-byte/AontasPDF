# Informativa sulla Privacy — AontasPDF (Windows Desktop)

**Ultimo aggiornamento:** 31 Dicembre 2026

AontasPDF per Windows (applicazione desktop Electron x64) è progettata con architettura **100% locale e offline**.

## 1. Raccolta dei dati
- **Nessuna raccolta di dati personali:** AontasPDF non raccoglie, non trasmette e non archivia su server esterni documenti, scansioni, nomi di file, testi estratti o riconosciuti tramite OCR, immagini, firme, metadati o dati di utilizzo.
- **Nessun account, pubblicità, analytics o telemetria:** l'applicazione non include SDK pubblicitari, sistemi di tracciamento, analytics né segnalazione automatica dei crash.
- **Nessun servizio cloud o AI remota:** tutte le conversioni, unioni, anteprime di stampa A4, scansioni prospettiche, filtri d'immagine, riconoscimenti OCR e modifiche PDF avvengono esclusivamente in locale sul computer dell'utente.

## 2. Assenza di connessioni di rete e risorse incluse
- L'applicazione funziona integralmente offline (anche in modalità aereo fin dal primo avvio) e non effettua richieste di rete:
  - La Content Security Policy (`connect-src 'self' blob: data:`, `worker-src 'self' blob:`) e il caricamento locale tramite protocollo interno `app://local/` impediscono qualsiasi connessione verso domini esterni.
  - Electron blocca a livello di sessione tutte le richieste di rete in uscita (`webRequest.onBeforeRequest`), le navigazioni esterne (`will-navigate`) e l'apertura di nuove finestre (`setWindowOpenHandler`). Non è presente alcun meccanismo di aggiornamento automatico in background.
  - Tutti i motori e modelli necessari sono inclusi nel pacchetto locale dell'applicazione: worker, cMap, font standard, profili ICC e moduli WASM di **PDF.js**, oltre a worker, core WASM LSTM e dizionari linguistici Italiano (`ita`) e Inglese (`eng`) di **Tesseract.js** (`cacheMethod: 'none'`).

## 3. Tutela dei file originali, memoria e archiviazione locale
- **Integrità dei file originali:** i file sorgente selezionati o trascinati dall'utente vengono aperti in sola lettura in memoria e non vengono mai modificati o sovrascritti. Nello strumento *Scansiona*, le pagine PDF che contengono già testo digitale vettoriale vengono preservate intatte senza essere convertite in immagine salvo esplicito consenso dell'utente.
- **Elaborazione in RAM:** i documenti, le miniature di scansione e i flussi PDF vengono elaborati nella memoria RAM del PC (la dimensione massima dei lotti dipende dalla memoria disponibile sul computer) e i relativi `Blob` / `ObjectURL` vengono revocati al termine dell'uso o alla chiusura della sessione.
- **Preferenze locali:** nel `localStorage` dell'applicazione viene salvata esclusivamente la scelta del tema grafico (`aontas_theme`: `dark` o `light`). Nessun nome di file, percorso o contenuto documentale viene salvato in `localStorage`, `IndexedDB` o file di log.

## 4. Rimozione metadati, sanitizzazione, oscuramento e cifratura
- **Rimozione metadati ed EXIF:** l'opzione *"Rimuovi metadati ed EXIF"* è attiva per impostazione predefinita sia in *Unisci & Converti* sia in *Scansiona*, e azzera i campi PDF (`Title`, `Author`, `Subject`, `Keywords`, `Creator`, `Producer`, dizionario `Info` e stream XMP `Metadata`) oltre ai metadati EXIF/GPS delle immagini ricodificate via canvas.
- **Sanitizzazione contenuti importati:** i documenti HTML, Markdown, SVG e DOCX/ODT vengono sanitizzati localmente bloccando script, gestori di eventi e riferimenti a URL remoti.
- **Oscuramento irreversibile (Redaction):** nel *Lettore & Modificatore*, le pagine contenenti riquadri di oscuramento vengono rasterizzate e le censure nere vengono fuse direttamente nei pixel dell'immagine prima dell'esportazione, eliminando il testo sottostante dal file PDF salvato.
- **Protezione con password (AES-256):** quando attivata dall'utente, il PDF esportato viene cifrato localmente con standard **AES-256** (`/V 5`, `/R 6`, `/CFM /AESV3`). Se la cifratura non va a buon fine o la password è vuota, l'esportazione viene bloccata senza salvare file non protetti.
