🌐 [English](../en/guide.md) | **Srpski** · [← Nazad na README](../../../README.sr.md) · [Rešavanje problema i FAQ](troubleshooting.md)

# EasySRT Studio — Korisnički vodič

Sve što vam je potrebno za instalaciju programa EasySRT Studio, izbor idealnog AI režima za vaš računar, obradu titlova na interaktivnom tajmlajnu i izvoz čistih fajlova spremnih za montažu i emitovanje.

---

## 1. Instalacija i prvo pokretanje

### Windows 10 / 11 (x64)
1. Preuzmite **`EasySRT.Studio_<version>_x64-setup.exe`** sa stranice [GitHub Releases](https://github.com/Gruya13/EasySRT-Studio/releases/latest) i pokrenite instalaciju.
2. Tokom instalacije program automatski postavlja FFmpeg, odgovarajuće Whisper komponente za vašu grafičku karticu (CUDA 12.4 GPU ili CPU), Silero VAD i podrazumevani **Whisper Large V3 Turbo (Q5_0)** model za prepoznavanje govora.
3. Pri prvom pokretanju **Čarobnjak za podešavanje (Setup Wizard)** prepoznaje memoriju vaše grafičke kartice (VRAM), nudi preuzimanje lokalnog modela ili unos Cloud API ključa i prikazuje korak **Privatnost i dobrovoljna telemetrija** (svi prekidači telemetrije su podrazumevano isključeni, uz pregled tačnog primera JSON-a).

### Linux (x64)
1. Preuzmite **`EasySRT.Studio_<version>_amd64.AppImage`**, dodelite dozvolu za izvršavanje (`chmod +x EasySRT.Studio_*.AppImage`) i pokrenite aplikaciju.
2. Uverite se da je `ffmpeg` instaliran na sistemu (ili preuzmite komponente direktno kroz **Settings → Setup Wizard**).
3. Za GPU ubrzanje na Linux-u (NVIDIA, AMD, Intel) možete izabrati Vulkan komponente u Čarobnjaku za podešavanje ili raspakovati opcioni paket `whisper-bin-ubuntu-vulkan-x64.tar.gz` sa stranice izdanja.

---

## 2. Režimi rada, 12 AI provajdera i evidencionik troškova

Između oflajn i Cloud režima možete se prebaciti u bilo kom trenutku prekidačem **`Lokalno | API`** u zaglavlju panela **Podešavanja** (strana `API` je zaključana dok ne unesete bar jedan Cloud ključ, a obe strane se zaključavaju tokom aktivnog batch posla). Kada imate `2+` podešenih provajdera, pored prekidača se prikazuje i brza padajuća lista **Provider Quick-Picker**.

| Režim rada | Najbolji izbor za | Preporučena konfiguracija |
| :--- | :--- | :--- |
| **100% Oflajn (Lokalni AI)** | Poverljive snimke klijenata, intervjue pod NDA ugovorom i rad bez troškova API-ja | **4 GB VRAM:** `Gemma 3 4B (Q4_K_M)` ili `Qwen 3 4B` (`3072` ctx / `-fitc 2048` donja granica)<br>**8 GB VRAM:** `Gemma 4 E4B (QAT Q4_0)` ili `Gemma 3 4B (Q8_0)` (`4096` ctx)<br>**12 GB+ VRAM:** `Gemma 4 12B` ili `Gemma 3 12B` (`4096` ctx) |
| **Hybrid Turbo (GPU + Cloud API)** | Brzu obradu više fajlova (do **28x brže od snimka**) i najprirodniji stil prevoda | Lokalni GPU Whisper (`Large V3 Turbo Q5_0`) + bilo koji od **11 Cloud provajdera** ispod |
| **Samo transkripcija (Bez LLM-a)** | Titlove na izvornom jeziku kada prevođenje ili lektura nisu potrebni | `Whisper Large V3 Turbo (Q5_0)` na GPU-u ili `Whisper Medium (Q5_0)` na računarima bez zasebne grafičke kartice |

- **11 podržanih Cloud provajdera (`Podešavanja → Modeli`):** **DeepSeek** (`deepseek-chat`), **OpenAI** (`gpt-4.1-mini`), **Anthropic** (nativni Messages API, `claude-sonnet-4-5`), **Gemini** (`gemini-2.5-flash`), **OpenRouter** (`google/gemini-2.5-flash` uz cene uživo), **Groq** (`llama-3.3-70b-versatile`), **Mistral** (`mistral-medium-latest`), **xAI** (`grok-3-mini`), **Together** (`meta-llama/Llama-3.3-70B-Instruct-Turbo`), **Fireworks** (`accounts/fireworks/models/deepseek-v3`) i **Custom OpenAI-kompatibilni** HTTPS serveri. Svaki provajder ima odvojen API ključ, combobox za modele (preporučeni + **Osveži modele** preko `GET /models` + ručni unos) i dugme **Testiraj konekciju**.
- **Lokalni evidencionik potrošnje i troškova:** Svaka LLM faza (`Prevod`, `Poliranje`, `Sažimanje CPS`, kontekst i klasifikacija teme) beleži se lokalno u `usage_ledger.json` (`0600` na Unix-u — nikada se ne šalje). U **Podešavanja → Modeli** možete pratiti **Danas**, **Ovaj mesec**, **Ukupno**, **Prosek / 10 min**, tabelu po provajderu i modelu, prilagođene cene `$/1M` i dugme **Resetuj statistiku**. Svaki red fajla prikazuje poslednju cenu (`~$0.004 • 12.4k tok` ili `Lokalno • $0`).
- **Sekvencijalna zaštita VRAM-a i otpornost dvočasovnih poslova:** Oflajn režim nikada ne učitava Whisper i lokalni LLM istovremeno. Lokalni `llama-server` automatski prilagođava kontekst (`4096` za `8 GB+` VRAM, `3072` sa `-fitc 2048` za `4 GB`/CPU), ograničava `batch_size <= 12`, spasava gotove parove iz isečenog JSON odgovora i prelazi na jednostavan upit za jedan titl (ili čuva izvorni tekst uz oznaku `translation_fallback`) kako dugi snimci nikada ne bi pali zbog jednog titla.
- **Pametna paketna (Batch) obrada:** Kod više fajlova u oflajn režimu prvo se transkribuju svi snimci, a zatim se jedan zagrejan lokalni LLM koristi za ceo niz; u Cloud režimu GPU transkripcija narednog fajla teče paralelno dok se prethodni fajl prevodi.

---

## 3. Media Bin, dvoredna lista i 7 kartica Podešavanja

- **Podržani audio i video formati:** `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.opus`, `.mp4`, `.mkv`, `.webm`.
- **Direktan uvoz titlova:** Prevucite postojeće `.srt` ili `.vtt` fajlove radi prevođenja, srpske lekture, preslovljavanja, skraćivanja prebrzih titlova ili doterivanja tajminga na tajmlajnu.
- **Media Bin priprema, dvoredni redovi i režimi `Sekvenca` vs. `Batch`:**
  - Uvezeni fajlovi ulaze u **Media Bin** (gornji levi panel) gde se u pozadini pokreće **Intake Probe** analiza **bez automatskog ubacivanja na prazan tajmlajn**. Svaki kompaktni **dvoredni red** prikazuje status i ime fajla u 1. redu, a metapodatke, oznake analize, cenu, broj titlova za proveru (`⚠ N`) i eventualno brzo prebacivanje **`SR → SR • Poliranje`** u 2. redu — uz lebdeću `:hover` traku akcija sa punom pozadinom.
  - Kada je u listi `4+` fajlova, automatski se prikazuje kompaktna traka za pretragu, filter i dugme **`Ukloni završene`**.
  - **Režim `Sekvenca` (Magnetni tajmlajn za više klipova):** Označite više snimaka (`Klik`, `Ctrl+Klik`, `Shift+Klik`) i prevucite ih za ručku — ili kliknite **`+ Tajmlajn`** — da biste višedelne snimke spojili uzastopno na Kanal 1, zatim kliknite **`Pokreni sekvencu`** za neprekidnu transkripciju i prevod preko prelaza.
  - **Režim `Batch` (Nezavisni fajlovi):** Prebacite zaglavlje Media Bin panela na **`Batch`** kada obrađujete nepovezane snimke koji treba da ostanu odvojeni projekti i posebni fajlovi titlova.
- **7 kartica Podešavanja (`Obrada`, `Titlovi`, `Modeli`, `Izvoz`, `Prečice`, `Opšte`, `Privatnost`):**
  - **`Obrada`:** Izvorni/ciljni jezik, srpsko pismo (`Latinica` / `Ćirilica`), stil prevoda (`Prirodni` / `Formalni`), trodelni izbor obraćanja (**`Auto` | `Persiranje (Vi)` | `Neformalno (ti)`** uz `Probe: Vi`/`ti`), matrica prekidača (**LLM lektura**, **Novi titl pri promeni govornika**, **Ispravka izvornog transkripta**, **Uklanjanje poštapalica**, **Dijaloške crte (`- `)** podrazumevano uključene) i upozorenje **`SR → SR • Poliranje`** sa dugmetom **`Prevedi na EN`** čim se prepoznati jezik poklopi sa ciljnim.
  - **Troslojni sistem pojmovnika:** U kartici **`Obrada`** važi strog redosled prioriteta: **(1) Vaš ručni pojmovnik / sačuvani profil** (uključujući pojmove dodate klikom na **`+ Pojmovnik`** posle ručne izmene), **(2) Globalni Read-Only domenski paket** (8 ekavskih paketa: *Košarka, Fudbal, Tenis, Tech/AI, Automobilizam, Gejming, Medicina, Biznis i finansije*; automatski se bira prema temi/transkriptu i filtrira na `<= 20` aktivnih termina uz oznaku `Global: Košarka • 8 termina`, kao i meni **„Uvezi starter paket ▾“** za oflajn šablone) i **(3) Dinamički AI mini-pojmovnik** (`<= 15` termina).
  - **`Titlovi`:** Profili `Standard` (`2 × 42`), `Reels / Shorts` (`1 × 20`) ili `Custom` (`1–4` balansirana reda), brojčane granice znakova/redova/CPS/trajanja, `Fit CPS (N)` i prekidač **`Automatski skrati preduge titlove (> max CPS)`** (`autoCondenseHighCps`, podrazumevano uključen za Cloud režim).
  - **`Modeli`:** Izbor od 11 Cloud provajdera sa zelenim tačkama za podešene ključeve, osvežavanje modela uživo, **Testiraj konekciju**, unos ključeva po provajderu i kartica **Potrošnja i troškovi**.
  - **`Izvoz`:** `.SRT`/`.VTT`/`.TXT`, UTF-8 BOM, dvostruki `.srt` i izbor **`Jedinstvena sekvenca`** vs. **`Podeljeno po klipu`**. Kada postoje titlovi preko `max_cps`, prozor za izvoz prikazuje neobavezujuću žutu traku sa dugmetom **`Fit CPS`** jednim klikom.
  - **`Prečice`:** Interaktivni snimač za sve **22 studijske akcije** sa pretragom, resetovanjem pojedinačne ili svih prečica, `×` uklanjanjem, proverom bezbednosti za unos teksta, automatskim rešavanjem konflikata i **fizičkim `KeyboardEvent.code` prepoznavanjem** za srpsku ćirilicu.
  - **`Opšte`:** Jezik interfejsa, podrazumevano pismo, putanja skladišta, sačuvane sesije, **3 gotova rasporeda panela** (`Uravnotežen`, `Fokus na editor`, `Fokus na tajmlajn`) + **Vrati podrazumevano**, provera ažuriranja i prijava greške.
  - **`Privatnost`:** Dobrovoljni GDPR/ZZPL prekidači telemetrije, pregled tačnog JSON primera, prekidač za **24h proveru ažuriranja** i prekidač **`Sinhronizuj globalne domenske pojmovnike (Read-Only)`** + dugme **Sinhronizuj odmah** sa brojem paketa i vremenom poslednje sinhronizacije.

---

## 4. Ravni `1px` NLE radni prostor, 4 promenljive linije i 22 prečice

Radni prostor koristi ravnu tamnu `#06070a` NLE estetiku sa oštrim `1px` ivicama, kontejnerski prilagodljivim karticama, automatskim čuvanjem na `600 ms`, striming **Magnetnim Waveform tajmlajnom** (`100%–2000%` zum oko kursora) i **4 nezavisna klizača za podelu panela**:

- **4 nezavisna klizača (Splitters):** Prevlačite granice između **(1) Fajlovi ↔ Podešavanja**, **(2) Gornji red ↔ Dvostruki editor**, **(3) Original ↔ Prevod** i **(4) Dvostruki editor ↔ Tajmlajn**. Svaki klizač podržava strelice (`16 px` korak), **dvoklik** za vraćanje samo te linije, ograničenje pri promeni veličine prozora i pamćenje u `localStorage`. Gotovi rasporedi su u **Podešavanja → Opšte**.
- **Brza ASR provera (`Proveri: N` i markeri na tajmlajnu):** Verovatnoće Whisper reči računaju pouzdanost svakog titla (`asrConfidence`) i izdvajaju sumnjive reči (`lowConfidenceWords`, do `5` reči). Koristite žutu oznaku **`Proveri: N`** i dugmad **`<` / `>`** u zaglavlju editora da skačete isključivo između sumnjivih titlova, pregledate označene reči u **Originalu** i kliknete **`Potvrdi OK`** (`Alt + Enter`) — ili ručno izmenite titl — da uklonite upozorenje. Sumnjivi titlovi imaju i diskretne **`4×4px` žute markere u uglu** na tajmlajnu.
- **Samoučeći čip `+ Pojmovnik`:** Ručna ispravka vlastitog imena ili pojma u polju **Prevod** prikazuje kratki čip **`+ Pojmovnik: "FS" → "Efes" [Dodaj] [×]`** iznad editora kako bi naredne serije odmah koristile tačan naziv.
- **Inline izbor obraćanja i ekskluzivni `Space`:** Prebacujte `Auto | Vi | ti` direktno pored `Prirodni | Formalni` u zaglavlju **Prevoda**. `Space` uvek upravlja reprodukcijom van tekstualnih polja (i poštuje otvorene dijaloge).

Svih **22 prečice** koriste fizički kod tastera (`KeyboardEvent.code`), pa rade identično i na **srpskoj ćirilici (`ЉЊЕРТЗ`)**, a mogu se prilagoditi u **Podešavanja → Prečice**:

| Grupa | Akcija | Podrazumevana prečica | Dejstvo |
| :--- | :--- | :--- | :--- |
| Reprodukcija | Pusti / Pauziraj | `Space` | Pokreni / pauziraj reprodukciju na markeru |
| Reprodukcija | Korak nazad / napred | `←` / `→` | Pomeri marker za 1 frejm (`40 ms`) |
| Reprodukcija | Skok nazad / napred | `Shift + ←` / `Shift + →` | Pomeri marker za `1 sekundu` |
| Navigacija | Prethodni / Sledeći titl | `↓` / `↑` | Pređi na prethodni / sledeći titl i preslušaj |
| Navigacija | Prethodni / Sledeći sporan titl | `Alt + ↑` / `Alt + ↓` | Skači između titlova označenih za proveru (`Proveri: N`) |
| Navigacija | Fokusiraj editor | `Alt + 2` | Fokusiraj polje **Prevod** aktivnog titla |
| Navigacija | Fokusiraj pretragu | `Ctrl + F` | Fokusiraj pretragu liste / titlova |
| Uređivanje | Preseci titl | `C` | Preseci titl na poziciji markera (`80 ms` razmak) |
| Uređivanje | Spoji titl | `Alt + M` | Spoji aktivni titl sa sledećim |
| Uređivanje | Obriši titl | `Alt + Backspace` | Obriši aktivni titl |
| Uređivanje | Potvrdi OK | `Alt + Enter` | Ukloni `low_asr_confidence` upozorenje |
| Uređivanje | Undo / Redo | `Ctrl + Z` / `Ctrl + Y` | Opozovi / ponovi izmene teksta i tajmlajna |
| Tok rada | Prati plejhed | `Alt + F` | Uključi / isključi automatsko praćenje na tajmlajnu |
| Tok rada | Fit CPS | `Alt + C` | Pokreni ciljano skraćivanje prebrzih titlova |
| Tok rada | Prevedi projekat | `Alt + T` | Pokreni prevođenje / poliranje aktivnog projekta |
| Tok rada | Sačuvaj projekat | `Ctrl + S` | Odmah sačuvaj izmene u checkpoint |
| Tok rada | Izvezi titlove | `Ctrl + E` | Otvori prozor za izvoz |

---

## 5. Srpski jezički alati i izvoz titlova

- **Dvoprozorska analiza podkasta (`> 5 min`):** Za snimke duže od `5 minuta`, pozadinska analiza uzima dva kratka uzorka — **`[Intro]`** (`0–18 s`) i **`[Main conversation]`** (`25 s` centrirano na `20%` trajanja) — kako formalan uvod ne bi nametnuo persiranje (`Vi`) dugom neformalnom podkastu.
- **Prošireno uklanjanje srpskih poštapalica i jače `SR → SR` poliranje:** Kada je uključeno **Uklanjanje poštapalica**, govorne poštapalice (`kako da kažem`, `da kažem`, `hoću da kažem`, `mislim da kažem`, `u suštini`, `na neki način`, `znači`, `ovaj`, `onaj`, `kako se zove` itd.) izostavljaju se i za `SR → SR` i za `SR → EN` bez gubitka bukvalnog značenja. `PolishSerbian` ispravlja Whisper greške u rodu/padežu/broju uz prirodnu ekavicu, dok **Ispravka izvornog transkripta** oporavlja fonetske greške kod stranog akcenta.
- **Trenutni prelaz `Prirodni` ↔ `Formalni` (`0 ms`) i ekavica / pismo:** Nezavisno čuvanje ručnih izmena po stilu, striktan ekavski standard i determinističko preslovljavanje **Latinica ↔ Ćirilica** uz pravilno pisanje digrafa (`Ljubav` ↔ `Љубав`, `LJUBAV` ↔ `ЉУБАВ`) i izuzetaka na granici prefiksa (`injekcija` → `инјекција`, `konjugacija` → `конјугација`, `Tanjug` → `Танјуг`).
- **Auto-Fit CPS i upozorenje pri izvozu:** Uključite **`Automatski skrati preduge titlove`** u **Podešavanja → Titlovi** kako bi program posle prevoda sam skratio samo neusaglašene grupe, ili kliknite **`Fit CPS`** direktno iz neobavezujuće žute trake u prozoru za izvoz.
- **Višeformati i višeklipni izvoz (`Jedinstvena sekvenca` vs. `Podeljeno po klipu`):** Izvezite **`.SRT`**, **`.VTT`** ili **`.TXT`** sa opcionim **UTF-8 BOM** i dvostrukim `.srt` fajlom, kao jednu sekvencu ili podeljeno po klipovima (`00:00:00,000`, `1..N`). Ako je Nivo 3 uključen, prozor za izvoz nudi dugme **„Preskoči za ovaj izvoz“**.

---

## 6. Privatnost, dobrovoljna telemetrija, sinhronizacija pojmovnika i ažuriranja

EasySRT Studio čuva audio i video snimke, kompletne transkripte, API ključeve i lokalni evidencionik troškova isključivo na vašem računaru (pogledajte [`PRIVACY.md`](../../../PRIVACY.md) za detaljne šeme i rokove čuvanja):

- **Izričit pristanak i bezbedna nadogradnja:** Sva tri opciona prekidača telemetrije (**Izveštaji o padovima**, **Anonimne metrike korišćenja i kvaliteta** i **Anonimizovani parovi prevoda**) su **podrazumevano isključena**. Korisnici starijih instalacija (`privacyConsentVersion: 0`) moraju potvrditi izbor u **Podešavanja → Privatnost** pre slanja bilo kog izveštaja o padu.
- **Podešavanja (`Privatnost`) i pregled tačnog JSON-a:** Upravljajte sa sva tri prekidača telemetrije, **24-časovnom proverom ažuriranja** i **Read-Only sinhronizacijom globalnih pojmovnika** u **Podešavanja → Privatnost**. Kliknite na **„Pogledaj tačan primer JSON-a“** da vidite tačan format i status prekidača `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off`.
- **Read-Only SHA-256 sinhronizacija pojmovnika:** Preuzima samo javne ekavske domenske pakete preko `GET`/`HEAD` (`SHA-256` provera pre upisa; nula korisničkih podataka se šalje). Ugrađeni početni paketi (`basketball`, `medical`, `tech_ai`) rade i bez interneta ili kada su pozadinski zahtevi blokirani.
- **Potpisano 24h automatsko ažuriranje (automatsko otvaranje obaveštenja):** Proverava nova izdanja jednom u 24 sata iz Rust pozadine (`easysrt-telemetry.ig-systems.rs/v1/update/latest.json`, uz rezervu na GitHub Releases) sa `minisign` proverom i bez čuvanja IP adresa. Kada postoji nova verzija pri pokretanju (a Čarobnjak je zatvoren), prozor **UpdaterModal** se automatski otvara jednom u 24 sata.
