# AontasPDF

**AontasPDF** è un'applicazione desktop per **Windows (x64)** basata su Electron per unire, convertire, leggere, modificare, oscurare e scansionare documenti PDF, con riconoscimento ottico del testo (**OCR**) integrato in **Italiano** e **Inglese**.

Progettata con un principio non negoziabile: **100% locale e privata**. Nessun documento, nome di file, immagine o metadato lascia mai il computer; l'applicazione funziona interamente offline (anche in modalità aereo fin dal primo avvio) e blocca attivamente qualsiasi richiesta di rete.

---

## Funzionalità principali

### 1. Unisci & Converti
- **Importazione multi-formato e da cartelle**: trascina singoli file o intere cartelle/sottocartelle ricorsive. Formati supportati:
  - Documenti PDF (`.pdf`, con selezione opzionale di intervalli di pagine e rotazione)
  - Documenti di testo e Office: `.docx`, `.odt`, `.txt`, `.md`, `.html`, `.htm` e file di codice sorgente
  - Fogli di calcolo: `.xlsx`, `.xls`, `.csv`, `.ods`
  - Presentazioni: `.pptx`, `.odp`
  - Immagini: `.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.svg`
- **Controllo impaginazione**: formato pagina (`A4`, `US Letter`, dimensioni originali, adatta al contenuto), orientamento (`Auto`, `Verticale`, `Orizzontale`), margini e profilo di qualità immagini (`300 DPI` stampa, `150 DPI` digitale, `96 DPI` leggero o personalizzato).
- **Numerazione e filigrana**: numerazione progressiva (`Pagina X di Y`, numeri arabi o numeri romani `I, II, III...`) e filigrana testuale personalizzabile (testo, colore, opacità, disposizione centrata o ripetuta).
- **Sicurezza e privacy**: rimozione automatica di metadati PDF ed EXIF/GPS (attiva di default) e protezione opzionale con password tramite crittografia locale **AES-256**.

### 2. Scansiona & OCR Locale (IT / EN)
- **Scansione automatica mista**: accetta contemporaneamente fotografie e file PDF multipagina senza mai modificare i file originali.
- **Geometria e filtri**: rilevamento automatico dei 4 bordi del foglio, raddrizzamento, ritaglio e correzione prospettica; 4 filtri selezionabili (*Colore Magico*, *B&N* a soglia adattiva, *Scala di grigi*, *Originale*).
- **Gestione bordi incerti**: se il contrasto o la geometria del foglio non sono affidabili, la pagina **non viene ritagliata** automaticamente e viene contrassegnata per l'eventuale regolazione manuale dei 4 angoli nell'ispettore **Prima / Dopo**.
- **Tutela del testo digitale nativo**: le pagine PDF che contengono già testo digitale vettoriale vengono rilevate e mantenute intatte senza rasterizzarle in immagine, salvo consenso esplicito dell'utente.
- **OCR locale offline**: motore **Tesseract.js** WebAssembly con modelli linguistici **Italiano (`ita`)** e **Inglese (`eng`)** inclusi nel pacchetto locale; incorpora nel PDF esportato il livello di testo selezionabile e ricercabile (`Ctrl+F`).
- **Grandi lotti**: elaborazione non bloccante con barra di avanzamento e pulsante **Annulla** immediato anche oltre 100 pagine.

### 3. Lettore & Modificatore PDF
- Visualizzazione multipagina con miniature, zoom, rotazione e apertura diretta tramite associazione file di Windows.
- Strumenti di annotazione: evidenziatore, penna a mano libera, caselle di testo, rettangoli, cerchi, timbri rapidi e **firma grafica** disegnabile.
- **Oscuramento irreversibile (Redaction)**: fonde permanentemente i riquadri neri nei pixel della pagina rasterizzata, eliminando qualsiasi testo o livello sottostante dal file esportato.
- Stampa diretta comprensiva delle annotazioni applicate.

### 4. Anteprima & Stampa A4
- Conversione e impaginazione tipografica locale in formato A4 per documenti Office, OpenDocument, PDF e testo, pronta per la finestra di stampa di sistema.

### 5. Strumenti PDF
- **Dividi PDF**: estrazione di pagine singole o intervalli multipli in un archivio `.zip`.
- **Comprimi PDF**: riduzione del peso del file con tre livelli di compressione.
- **Organizza & Ruota**: riordino visuale, rotazione a 90° ed eliminazione pagine su documenti di qualsiasi lunghezza.
- **Converti in Immagini**: esportazione ad alta risoluzione di tutte le pagine in `.jpg` dentro un archivio `.zip`.
- **Estrai Testo**: estrazione immediata del testo digitale pagina per pagina con copia negli appunti o salvataggio `.txt`.

### 6. Interfaccia Desktop
- Layout con barra laterale rapida, temi **Chiaro** e **Scuro** (con memorizzazione locale della scelta) e usabilità verificata anche a finestra ridotta (`1280×720`) e con scaling DPI di Windows al `150%`.

---

## Privacy e Sicurezza (Zero Rete)

- **Nessuna connessione esterna**: l'app carica l'interfaccia esclusivamente tramite protocollo interno `app://local/`, applica una Content Security Policy restrittiva (`default-src 'self'`, senza domini remoti) e cancella a livello di sessione Electron (`webRequest.onBeforeRequest`) qualunque richiesta verso l'esterno, navigazione web o apertura di finestre esterne.
- **Nessuna telemetria o AI cloud**: zero analytics, zero SDK pubblicitari, zero account, zero crash reporter, zero download di modelli o font a runtime. Tutti i worker, cMap, font standard e moduli WASM di PDF.js e Tesseract.js sono inclusi localmente.
- **Pulizia metadati**: la rimozione di metadati PDF (`Author`, `Creator`, `Producer`, `Title`, `Info`, stream XMP) e dati EXIF/GPS delle immagini è attiva per impostazione predefinita.
- Consulta i dettagli completi in [`PRIVACY.md`](./PRIVACY.md).

---

## Installazione su Windows

1. Scarica l'installer **`AontasPDF-Setup-1.0.0.exe`** dalla sezione [**Releases**](https://github.com/VS2-byte/AontasPDF/releases) di questo repository.
2. *(Consigliato)* Verifica in PowerShell che l'impronta **SHA-256** del file scaricato coincida con quella pubblicata nelle note della release:
   ```powershell
   Get-FileHash ".\AontasPDF-Setup-1.0.0.exe" -Algorithm SHA256
   ```
3. Avvia l'installer per completare l'installazione locale su Windows 10 o Windows 11 (64-bit).

### Avviso Windows Defender SmartScreen (installer non firmato)
Poiché AontasPDF è un progetto indipendente open-source distribuito gratuitamente, l'eseguibile **non è firmato con un certificato commerciale di Code Signing** a pagamento.

Al primo avvio dell'installer, Windows Defender SmartScreen potrebbe mostrare la schermata blu **"PC protetto da Windows"**:
1. Assicurati di aver scaricato l'installer **esclusivamente** da `https://github.com/VS2-byte/AontasPDF` e verifica il checksum **SHA-256**.
2. Clicca su **Ulteriori informazioni** (*More info*).
3. Clicca su **Esegui comunque** (*Run anyway*) per procedere con l'installazione.

*(In alternativa puoi ispezionare il codice sorgente e compilare autonomamente l'eseguibile seguendo le istruzioni qui sotto).*

---

## Compilazione e Test dai Sorgenti

### Prerequisiti
- **Sistema operativo**: Windows 10 o Windows 11 (x64)
- **Node.js**: versione 20 LTS o superiore (con `npm`)

### Comandi principali

```powershell
# 1. Clona il repository ed entra nella cartella
git clone https://github.com/VS2-byte/AontasPDF.git
cd AontasPDF

# 2. Installa le dipendenze
npm install

# 3. Controllo dei tipi TypeScript
npm run typecheck

# 4. Esegui la suite di test funzionali e di sicurezza/privacy
npm test

# 5. Compila il bundle frontend e il processo Electron
npm run build
npm run build:electron

# 6. Esegui il test End-to-End nell'interfaccia Electron reale (con rete bloccata)
npm run test:e2e

# 7. Genera l'installer Windows (.exe NSIS x64) nella cartella release/
npm run dist:win
```

Durante `npm run build` lo script `prebuild` (`scripts/copy-pdfjs-assets.mjs`) copia automaticamente in locale tutti gli asset offline di `pdfjs-dist` e `tesseract.js` (`ita` + `eng`) dalla cartella `node_modules/`.

---

## Limiti noti

- **Formati binari legacy `.doc` e `.ppt` (Office 97–2003)**: non sono supportati direttamente. Quando vengono selezionati, AontasPDF mostra un avviso suggerendo di risalvarli nei formati moderni `.docx` o `.pptx` (oppure `.odt` / `.odp`).
- **Fedeltà di layout nei documenti Office complessi**: la conversione di `.docx`, `.odt`, `.pptx`, `.odp` e `.xlsx` avviene interamente in locale tramite librerie JavaScript integrate, senza richiedere Microsoft Office o LibreOffice installati. Impaginazioni avanzate (macro, SmartArt, grafici complessi o posizionamenti flottanti annidati) vengono convertite in una rappresentazione tipografica semplificata.
- **Capienza dipendente dalla RAM del PC**: tutte le elaborazioni avvengono in memoria locale senza server esterni; la dimensione massima e il numero di file/pagine gestibili in un singolo lotto dipendono dalla memoria RAM libera sul computer.
- **Rasterizzazione delle pagine con oscuramento**: per impedire qualsiasi recupero del testo censurato, le singole pagine su cui viene usato lo strumento *Oscura* vengono esportate come immagine raster ad alta risoluzione (le restanti pagine del documento rimangono vettoriali).
- **Piattaforma supportata**: l'applicazione è sviluppata e pacchettizzata esclusivamente per **Windows x64**.

---

## Licenza e Crediti

Distribuito con licenza **MIT** — consulta il file [`LICENSE`](./LICENSE). Le licenze dei componenti open-source di terze parti inclusi sono consultabili anche all'interno dell'applicazione (*Licenze & Privacy*).

**Crediti:** `VS2-byte & G.P`
