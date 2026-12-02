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

## 2. Režimi rada i preporuke za hardver

Režim rada možete promeniti u bilo kom trenutku u panelu **Podešavanja / Settings** (`Obrada` / `Cloud API`):

| Režim rada | Najbolji izbor za | Preporučena konfiguracija |
| :--- | :--- | :--- |
| **100% Oflajn (Lokalni AI)** | Poverljive snimke klijenata, intervjue pod NDA ugovorom i rad bez troškova API-ja | **4 GB VRAM:** `Gemma 3 4B (Q4_K_M)` ili `Qwen 3 4B`<br>**8 GB VRAM:** `Gemma 4 E4B (QAT Q4_0)` ili `Gemma 3 4B (Q8_0)`<br>**12 GB+ VRAM:** `Gemma 4 12B` ili `Gemma 3 12B` |
| **Hybrid Turbo (GPU + Cloud API)** | Brzu obradu više fajlova (do **28x brže od snimka**) i najprirodniji stil prevoda | Lokalni GPU Whisper (`Large V3 Turbo Q5_0`) + **DeepSeek API** (`deepseek-chat`) ili bilo koji OpenAI-kompatibilni HTTPS servis |
| **Samo transkripcija (Bez LLM-a)** | Titlove na izvornom jeziku kada prevođenje ili lektura nisu potrebni | `Whisper Large V3 Turbo (Q5_0)` na GPU-u ili `Whisper Medium (Q5_0)` na računarima bez zasebne grafičke kartice |

- **Sekvencijalna zaštita VRAM memorije:** U oflajn režimu Whisper i lokalni LLM se nikada ne učitavaju u VRAM istovremeno — Whisper završava rad i oslobađa 100% memorije grafičke kartice pre nego što se pokrene `llama-server`.
- **Pametna paketna (Batch) obrada:** Kod više fajlova u oflajn režimu prvo se transkribuju svi snimci, a zatim se jedan zagrejan lokalni LLM koristi za ceo niz; u Cloud režimu GPU transkripcija narednog fajla teče paralelno dok se prethodni fajl prevodi.

---

## 3. Media Bin, magnetni tajmlajn za više klipova i 6 kartica Podešavanja

- **Podržani audio i video formati:** `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.opus`, `.mp4`, `.mkv`, `.webm`.
- **Direktan uvoz titlova:** Prevucite postojeće `.srt` ili `.vtt` fajlove radi prevođenja, srpske lekture, preslovljavanja, skraćivanja prebrzih titlova ili doterivanja tajminga na tajmlajnu.
- **Media Bin priprema i režimi `Sekvenca (Sequence)` vs. `Paket (Batch)`:**
  - Uvezeni fajlovi ulaze u **Media Bin** (gornji levi panel) gde se u pozadini pokreće **Intake Probe** analiza (broj govornika, jezik, tema i predloženo obraćanje) **bez automatskog ubacivanja na prazan tajmlajn**.
  - **Režim `Sekvenca` (Magnetni tajmlajn za više klipova):** Označite više snimaka (`Klik`, `Ctrl+Klik`, `Shift+Klik`) i prevucite ih za ručku — ili kliknite **`+ Tajmlajn`** — da biste višedelne snimke (`01.mp3`, `02.mp3`, …) spojili uzastopno na Kanal 1. Prevlačenjem blokova na Kanalu 1 menjate redosled magnetno (podrazumevano bez praznina, uz `Delete`/`×` za uklanjanje), a klikom na **`Pokreni sekvencu`** FFmpeg spaja klipove u jedan neprekidan `16 kHz` tok za transkripciju i prevod preko prelaza bez kidanja rečenica.
  - **Režim `Paket (Batch)` (Nezavisni fajlovi):** Prebacite zaglavlje Media Bin panela na **`Batch`** kada obrađujete nepovezane snimke koji treba da ostanu odvojeni projekti i posebni fajlovi titlova.
- **Pozadinska analiza snimka (Intake Probe):** Tiho procenjuje broj govornika, jezik, temu i ton obraćanja (`Vi` ili `ti`) u pozadini i automatski staje u deliću sekunde čim pokrenete obradu.
- **6 kartica Podešavanja (`Obrada`, `Titlovi`, `Modeli`, `Izvoz`, `Opšte`, `Privatnost`):**
  - **`Obrada`:** Pregledan raspored u 2 kolone za izvorni/ciljni jezik, srpsko pismo (`Latinica` / `Ćirilica`), stil prevoda (`Prirodni` / `Formalni`), trodelni izbor obraćanja (**`Auto` | `Persiranje (Vi)` | `Neformalno (ti)`** uz diskretnu oznaku `Probe: Vi` / `Probe: ti` kada je aktivan `Auto`), kompaktnu matricu prekidača (**LLM lektura**, **Novi titl pri promeni govornika**, **Ispravka izvornog transkripta**, **Uklanjanje poštapalica** i prekidač **Dijaloške crte (`- `)** koji je podrazumevano **uključen** i može se isključiti po želji), kao i sklopivu fioku **Zajednički pojmovnik (Whisper + LLM)**.
  - **Zajednički pojmovnik, sačuvani profili i imena iz naziva fajla:** Unesite ili nalepite više pojmova odvojenih zarezom ili novim redom (`pojam1, Izvor => Prevod`) na jednom mestu kako bi ih koristili i Whisper u početnom promptu (bez fonetskog kvarenja imena) i LLM prevodilac. Sačuvajte ponovno upotrebljive **Profile pojmovnika** (izbor, čuvanje/ažuriranje i brisanje direktno u fioci Zajedničkog pojmovnika) za različite emisije ili klijente. EasySRT Studio takođe automatski izdvaja vlastita imena i akronime iz naziva uvezenih audio/video fajlova i prosleđuje ih Whisper-u i prevodiocu uz niži prioritet u odnosu na vaš ručni pojmovnik.
  - **`Titlovi`:** Profili `Standard` (`2 × 42`), `Reels / Shorts` (`1 × 20`) ili `Custom` (`1–4` balansirana reda), brojčane granice znakova/redova/CPS/trajanja i `Fit CPS (N)`.
  - **`Modeli` i `Izvoz`:** Izbor Oflajn ili Cloud AI režima u kartici **`Modeli`**, odnosno izbor `.SRT`/`.VTT`/`.TXT` formata, UTF-8 BOM-a, dvostrukog izvoza i načina izvoza za više klipova (**`Jedinstvena sekvenca`** naspram **`Podeljeno po klipu`**) u kartici **`Izvoz`**.
  - **`Opšte` i `Privatnost`:** Jezik interfejsa, podrazumevano pismo, putanja skladišta, sačuvane sesije, provera ažuriranja i prijava greške nalaze se u **`Opšte`**, dok su svi GDPR/ZZPL prekidači telemetrije i pregled JSON primera izdvojeni u posebnu karticu **`Privatnost`**.

---

## 4. Cinema dvostruki editor, tajmlajn i prečice na tastaturi

Radni prostor spaja paralelni editor za **Original** i **Prevod** (tamne Cinema kartice bez okvira i suvišnih klizača, uz nezavisnu veličinu fonta i automatsko čuvanje na svakih `600 ms`) sa trokanalnim striming **Magnetnim Waveform tajmlajnom**:

- **Magnetni Kanal 1 (`MP3 / Audio`) i precizna reprodukcija:** Prevucite snimke iz Media Bin liste na Kanal 1 da biste spojili višedelne fajlove bez razmaka, promenili im redosled magnetno ili uklonili klip (`Delete` / `×`). Reprodukcija bez čujnog prekida prelazi sa klipa na klip putem Web Audio unapred zakazivanja (kraći snimci) ili lokalnog `127.0.0.1` HTTP/1.1 Range striming servera (duži audio/video snimci).
- **Prati plejhed (`Follow Playhead`) i zadržavanje titla preko pauza:** Podrazumevano aktivno dugme na traci tajmlajna automatski skroluje pregled tokom uvećanja (`100%–2000%`) i zadržava aktivni titl prikazan i preko kratkih pauza bez treperenja na „Nema aktivnog titla“.
- **Ekskluzivni `Space` transport:** Pritiskom na `Space` / `Shift+Space` van tekstualnih polja uvek pokrećete/zaustavljate tajmlajn (čak i ako je fokus bio na dugmetu ili preko virtuelne tastature), dok modalni dijalozi normalno zadržavaju fokus tastature.

| Prečica / Akcija | Dejstvo |
| :--- | :--- |
| `Space` | Pusti / Pauziraj zvuk na trenutnoj poziciji markera |
| `Shift + Space` | Pusti snimak od samog početka (`00:00.000`) |
| `←` / `→` | Pomeri marker unazad / unapred za 1 frejm (`40 ms`) |
| `Shift + ←` / `Shift + →` | Skoči unazad / unapred za `1 sekundu` |
| `↑` / `↓` | Pređi na sledeći / prethodni titl i odmah ga preslušaj |
| `C` | Preseci titl tačno na poziciji markera (uz čist razmak disanja od `80 ms`) |
| `Alt + 1` / `Alt + 2` | Fokusiraj polje **Original** (`Alt+1`) ili **Prevod** (`Alt+2`) aktivnog titla |
| `Ctrl + S` / `Ctrl + Enter` | Sačuvaj izmenu u polju za tekst (`Ctrl + Enter` ujedno vraća fokus na tajmlajn) |
| `Esc` | Izađi iz polja za tekst nazad na prečice tajmlajna |
| `Ctrl + Z` / `Ctrl + Y` | Opozovi (Undo) / Ponovi (Redo) izmene teksta i tajmlajna (`Ctrl + Shift + Z` takođe ponavlja) |
| **Točkić miša na tajmlajnu** | Glatko zumiranje oko kursora od **100% do 2000%** |
| **Prevlačenje leve / desne ivice titla** | Precizno podešavanje početka i kraja titla direktno prema zvučnom talasu |

---

## 5. Srpski jezički alati i izvoz titlova

- **Zaključano obraćanje na nivou projekta (`Auto` / `Persiranje (Vi)` / `Neformalno (ti)`):** Nezavisno birajte govorni ili formalni ton od persiranja (`Vi`) ili obraćanja na `ti`. Kada je izabran `Auto`, oznaka pozadinske analize (`Probe: Vi` / `Probe: ti`) zaključava isti registar kroz sve pakete prevoda kako dugi intervjui ili podkasti nikada ne bi mešali `Vi` i `ti`.
- **Spajanje mikro-titlova, zaštita prefiksa i uklanjanje kalkova:** Automatski spaja prekratke isečke istog govornika, čuva prefikse vezane za osnovu reči, uklanja ponovljene ASR eho linije, popravlja veliko slovo na granici titlova i primenjuje prirodnu srpsku rekciju glagola, vokativ stranih imena i pravopis zapeta (`I,`, `Tako da,`).
- **Trenutna promena stila `Prirodni` ↔ `Formalni` (`0 ms`):** Uporedite ili jednim klikom prebacite između živog govornog srpskog jezika (`Natural`) i zvaničnog/televizijskog registra (`Formal`). Keširane varijante se menjaju trenutno uz čuvanje vaših ručnih izmena za svaki stil posebno.
- **Ekavski standard i determinističko preslovljavanje `Latinica ↔ Ćirilica`:** Ugrađeni normalizator osigurava čist ekavski izgovor i preslovljava tekst uz pravilno pisanje digrafa (`Ljubav` ↔ `Љубав`, `LJUBAV` ↔ `ЉУБАВ`), morfološke izuzetke na granici prefiksa (`injekcija` → `инјекција`, `konjugacija` → `конјугација`, `Tanjug` → `Танјуг`) i netaknute HTML/ASS oznake i linkove.
- **Auto-Fit CPS jednim klikom:** Ciljano sažima samo one titlove koji prelaze dozvoljenu brzinu čitanja (`high_cps` / `line_too_long`), dok ostale titlove ne dira.
- **Višeformati i višeklipni izvoz (`Jedinstvena sekvenca` vs. `Podeljeno po klipu`):** Izvezite **`.SRT`**, **`.VTT`** ili čist **`.TXT`** transkript, uz opcioni **UTF-8 BOM** i opcioni dvostruki izvoz (prevedeni `.srt` + izvorni `.srt`). Kada sekvenca na tajmlajnu ima više klipova, izaberite **Jedinstvena sekvenca** (jedan neprekidan fajl od `00:00:00,000`) ili **Podeljeno po klipu** (automatska podela po granicama klipova sa vraćanjem vremena na `00:00:00,000` i rednim brojevima `1..N`). Ako ste uključili dobrovoljno deljenje anonimizovanih parova izmena, prozor za izvoz prikazuje broj izmenjenih titlova (maskiranih pomoću `[NAME]`/`[NUM]`) uz opciju **„Preskoči za ovaj izvoz“** jednim klikom.

---

## 6. Privatnost, dobrovoljna telemetrija i automatska ažuriranja

EasySRT Studio čuva audio i video snimke, kompletne transkripte i API ključeve isključivo na vašem računaru (pogledajte [`PRIVACY.md`](../../../PRIVACY.md) za detaljne šeme i rokove čuvanja):

- **Čarobnjak za podešavanje i prelazak sa `v0.4.0`:** Sva tri opciona prekidača telemetrije (**Izveštaji o padovima**, **Anonimne metrike korišćenja i kvaliteta** i **Anonimizovani parovi prevoda**) su **podrazumevano isključena**. Korisnici koji nadograđuju sa verzije `v0.4.0` moraju izričito potvrditi izbor u **Podešavanja → Privatnost** pre nego što bilo kakav izveštaj o padu bude poslat.
- **Podešavanja (`Privatnost`) i pregled tačnog JSON-a:** Promenite bilo koji od tri prekidača telemetrije ili prekidač za **24-časovnu proveru ažuriranja** u **Podešavanja → Privatnost**. Kliknite na **„Pogledaj tačan primer JSON-a“** da vidite tačan anonimizovani JSON format za svaki nivo (i da li su aktivni `DO_NOT_TRACK=1` ili `EASYSRT_TELEMETRY_URL=off`).
- **Preskakanje za pojedinačni izvoz:** Čak i ako ste uključili deljenje anonimizovanih parova izmena (Nivo 3), u prozoru za izvoz možete jednim klikom izabrati **„Preskoči za ovaj izvoz“** kada obrađujete poverljive materijale.
- **Potpisano 24h automatsko ažuriranje:** Proverava nova izdanja jednom u 24 sata iz Rust pozadine (`easysrt-telemetry.ig-systems.rs/v1/update/latest.json`, uz automatski prelazak na GitHub Releases ako je potrebno) uz `minisign` kriptografsku proveru i bez čuvanja IP adresa.
