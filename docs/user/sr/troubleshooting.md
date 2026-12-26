🌐 [English](../en/troubleshooting.md) | **Srpski** · [← Nazad na README](../../../README.sr.md) · [Korisnički vodič](guide.md)

# EasySRT Studio — Rešavanje problema i FAQ

Brza rešenja za GPU ubrzanje, memoriju lokalnih AI modela, bezbednost API ključeva, reprodukciju zvuka i prijavu grešaka.

---

## 1. GPU ubrzanje (Windows CUDA i Linux Vulkan)

- **Windows NVIDIA grafička kartica radi preko procesora (CPU) umesto CUDA ubrzanja:**
  - EasySRT Studio već sadrži sve potrebne CUDA 12.4 biblioteke — **nije** potrebno instalirati veliki NVIDIA CUDA Toolkit, već samo noviji **NVIDIA Game Ready ili Studio drajver (`>= 550.54`)**.
  - Ažurirajte NVIDIA drajver, ponovo pokrenite EasySRT Studio i u **Podešavanjima (Settings)** proverite da li je prepoznat vaš VRAM nivo.
- **Linux GPU ubrzanje prijavljuje nedostatak biblioteka (`libvulkan.so.1`) ili pogrešno prikazuje CPU:**
  - Instalirajte sistemski Vulkan paket vaše distribucije (npr. `sudo apt install libvulkan1 mesa-vulkan-drivers` na Ubuntu/Debian sistemima ili `vulkan-icd-loader` na Arch Linux-u).
  - Detekcija na Linux-u sada prepoznaje i `libggml-cuda.so` / `libggml-cuda.so.*` (kao i `libggml-vulkan.so*`). Čak i ako GPU binarni fajl ne može da se pokrene, EasySRT Studio automatski prelazi na ispravan CPU režim kako se transkripcija ne bi prekinula.

---

## 2. Memorija lokalnih AI modela (VRAM), stabilnost dugih poslova i brzina

- **Laptop grafičke kartice sa 4 GB VRAM-a (npr. RTX 3050 4 GB) ostaju bez memorije:**
  - U Čarobnjaku za podešavanje izaberite **`Gemma 3 4B IT (Q4_K_M)`** ili **`Qwen 3 4B (Q4_K_M)`**.
  - EasySRT Studio automatski skalira kontekst za `llama-server` prema VRAM nivou (`4096` uz `-fitc 4096` za `8 GB+` VRAM; `3072` uz `-fitc 2048` donju granicu za `4 GB` i CPU) uz kvantizovani KV keš (`-ctk q8_0 -ctv q8_0`). Starije `2048` konfiguracije se automatski nadograđuju na `8 GB+` karticama. Ako drugi programi zauzimaju GPU memoriju, program automatski prelazi na CPU (`-ngl 0`).
- **Sprečavanje grešaka presečenog JSON-a kod dvočasovnih lokalnih poslova:**
  - Za `localLlama`, efektivni `batch_size` je automatski ograničen na `1..=12` (Cloud ostaje `1..=50`, podrazumevano `25`). Ako lokalni model ipak preseče odgovor, program spasava sve završene parove titlova, ponovo šalje samo nedostajuće ID-jeve, koristi tekstualni rezervni upit za jedan titl i po potrebi čuva izvorni tekst uz upozorenje `"translation_fallback"` kako dugi snimci ne bi pali.
- **Srpski snimak je pokrenuo `SR → SR` poliranje umesto prevoda na engleski:**
  - Kada `Auto-detect` prepozna isti jezik kao izabrani **Ciljni jezik** (`sr` == `sr`), EasySRT Studio prikazuje oznaku **`SR → SR • Poliranje`** u Media Bin listi i u **Podešavanja → Obrada**, uz dugme **`Prevedi na EN`** jednim klikom.
- **Spora oflajn obrada na računarima bez zasebne grafičke kartice:**
  - Prebacite se na **`Hybrid Turbo (GPU/CPU + Cloud API)`** za trenutno prevođenje u oblaku ili izaberite **`Whisper Medium (Q5_0)`** za bržu lokalnu CPU transkripciju.

---

## 3. Cloud API ključevi, 11 provajdera, troškovi i sopstveni serveri

- **Gde se čuvaju moji API ključevi?**
  - Ključevi se čuvaju odvojeno po provajderu za svih **11 Cloud provajdera** (uz očuvanje postojećih `DeepSeek` i `CustomOpenAi` unosa pri nadogradnji) prvenstveno u sistemskom trezoru (**Windows Credential Manager**, **Linux Keyring** ili **macOS Keychain**).
  - Ako sistemski trezor nije dostupan, ključ ostaje samo u RAM memoriji tokom sesije, osim ako izričito ne uključite šifrovani lokalni trezor (`.credentials.json` zaštićen pomoću Windows DPAPI-ja ili lokalne autentifikovane enkripcije).
- **Anthropic (`Claude`) ili osvežavanje `/models` liste ne uspeva:**
  - Anthropic koristi nativni Messages API (`x-api-key` + `anthropic-version: 2023-06-01`). Koristite **Testiraj konekciju** u **Podešavanja → Modeli** za merenje kašnjenja i bezbednu dijagnostiku HTTP grešaka bez izlaganja ključeva. OpenRouter dodatno lokalno kešira cene po tokenu u `model_pricing_cache.json`.
- **Prilagođeni model prikazuje `— (unpriced)` u kartici Potrošnja i troškovi:**
  - Nepoznati modeli nikada ne prikazuju izmišljenu cenu. Unesite sopstvene ulazne/izlazne cene `$/1M` u **Podešavanja → Modeli → Potrošnja i troškovi** (čuvaju se lokalno u `config.json`). Svi fajlovi potrošnje (`usage_ledger.json`) ostaju isključivo lokalno (`0600` na Unix-u) i nikada se ne šalju.
- **Zašto je moj prilagođeni (Custom OpenAI) URL odbijen?**
  - Radi bezbednosti (`SEC-H2` SSRF zaštita), udaljeni serveri moraju koristiti **`https://`** (lokalne adrese `http://127.0.0.1` i `localhost` su dozvoljene za Ollama / LM Studio), ne smeju sadržati lozinke u URL-u (`user:pass@host`), blokiraju privatne/link-local/IMDS opsege i ne prate HTTP preusmeravanja.

---

## 4. Reprodukcija zvuka, višeklipni tajmlajn i kontrole prozora

- **Duži MP3 / audio snimci zastajkuju ili ne premotavaju tačno na Linux WebKitGTK sistemima:**
  - Duži audio i video fajlovi se strimuju preko lokalnog `127.0.0.1` HTTP/1.1 byte-range (`206 Partial Content`) servera zaštićenog tokenom sesije i proverom `Origin` zaglavlja, bez `blob:` bafera ili kopiranja celih fajlova kroz IPC.
  - MP3 fajlovi bez `Xing` / `Info` / `VBRI` tabele za premotavanje se bez gubitka kvaliteta remuksuju pomoću FFmpeg-a (`-c:a copy -write_xing 1`) kako bi GStreamer `playbin3` premotavao precizno i preko 25 minuta trajanja. Proverite da li je `ffmpeg` instaliran na Linux-u (ili pokrenite **Podešavanja → Modeli → Manager**).
- **Zvučni talas ili reprodukcija ne kreću, ili se zvuk pokreće u pozadini kada je pauziran:**
  - Proverite da li je instaliran sistemski `ffmpeg`. EasySRT Studio montira `<audio>` element tek po potrebi, resetuje `navigator.mediaSession` dok je pauziran (`MPRIS` / Windows `SMTC` izolacija) i suspenduje Web `AudioContext` pri pauzi kako sistemski tasteri ili alati za diktiranje ne bi slučajno pokrenuli pauzirani snimak.
- **Prelazi između klipova u sekvenci, promena redosleda ili izvoz Podeljeno po klipu:**
  - Višedelni klipovi (`01.mp3`, `02.mp3`, …) na Kanalu 1 lepe se magnetno (`gapBeforeMs = 0`) i FFmpeg ih spaja u jedan `16 kHz` WAV tok pre transkripcije kako rečenice na spojevima ne bi bile presečene.
  - Ako promenite redosled ili obrišete klip *nakon* što su titlovi već generisani, potvrdite dijalog (ili ponovo pokrenite **Pokreni sekvencu**) da bi tajming ostao usklađen sa Kanalom 1. Za odvojene titlove po svakom originalnom snimku od `00:00:00,000`, izaberite režim izvoza **`Podeljeno po klipu`**.
  - Na veoma dugim projektima (`> 180` vidljivih titlova), tajmlajn automatski virtuelizuje prikaz na HiDPI canvas pregled — zumirajte točkićem miša ili klizačem na traci tajmlajna za pojedinačne ručice.
- **Windows 11 prevlačenje prozora bez okvira, uklapanje uz taskbar i prečice za zum / `Space`:**
  - Prevucite bilo koji prazan deo gornje trake (`38 px`) levim tasterom miša da biste pomerili prozor, ili kliknite dvaput na prazan deo zaglavlja za maksimizovanje/vraćanje. Vraćeni prozor ograničava podrazumevanu visinu (`720 px`) kako se na laptopovima (`1366×768` / `1280×800`) ne bi podvlačio ispod Windows 11 taskbara.
  - Zumirajte tajmlajn od **100% do 2000%** pomoću **točkića miša** iznad tajmlajna ili dugmadi **`-` / `+` i klizača za zum** na traci tajmlajna. Taster `Space` / `Shift+Space` van polja za unos teksta (uključujući virtuelne/ekranske tastature) uvek upravlja reprodukcijom tajmlajna.
- **Prečice ne reaguju na srpskoj ćirilici (`ЉЊЕРТЗ`) ili su paneli preuski:**
  - Svih **22 studijske prečice** koriste fizički kod tastera (`KeyboardEvent.code`), pa rade identično na latiničnom i ćiriličnom rasporedu. Prečice možete menjati, pretraživati, brisati ili resetovati u **Podešavanja → Prečice**.
  - Kliknite dvaput na bilo koju od 4 linije podele da resetujete samo taj klizač, ili izaberite **`Uravnotežen`**, **`Fokus na editor`**, **`Fokus na tajmlajn`** (ili **Vrati podrazumevano**) u **Podešavanja → Opšte**.
- **Šta se dešava ako se program zatvori ili računar restartuje usred posla?**
  - Svaka transkripcija i svaka prevedena grupa titlova automatski se čuvaju u lokalnom folderu `checkpoints/` (dok se ručne izmene u editoru čuvaju posle `600 ms`). Ponovo otvorite program i nastavite rad iz **Podešavanja → Opšte → Sačuvane sesije** bez ponavljanja već obrađenih delova.

---

## 5. Prijava grešaka i garancija privatnosti

- **Kako da prijavim grešku ili pošaljem predlog za novu funkciju?**
  - Kliknite na dugme za prijavu greške / predloga u donjem podnožju (footeru) aplikacije.
- **Da li se moji audio snimci, tekstovi titlova, API ključevi ili evidencionik troškova šalju uz izveštaj?**
  - **Nikada.** Dijagnostički modul automatski uklanja korisničko ime računara, lokalne putanje, bearer tokene, `x-api-key` zaglavlja i API ključeve svih podržanih provajdera (`sk-ant-`, `sk-or-`, `sk-`, `gsk_`, `xai-`, `fw_`, `tgp_v1_`, `AIza...`, `hf_` i GitHub tokene), nikada ne prilaže snimke niti tekst titlova i nikada ne uključuje `usage_ledger.json` ni `model_pricing_cache.json`. Ako radite bez interneta, izveštaj možete sačuvati lokalno i sami pregledati pre slanja. Pogledajte [`PRIVACY.md`](../../../PRIVACY.md) za sve detalje.

---

## 6. Automatsko ažuriranje, pojmovnici i isključivanje telemetrije (`DO_NOT_TRACK` / `EASYSRT_TELEMETRY_URL`)

- **Kako da u potpunosti blokiram telemetriju, sinhronizaciju pojmovnika i pozadinsku proveru ažuriranja preko okruženja?**
  - Pokrenite EasySRT Studio sa promenljivom okruženja **`DO_NOT_TRACK=1`** ili **`EASYSRT_TELEMETRY_URL=off`** (prihvata i `""`, `none` ili `disabled`).
  - Oba prekidača trenutno blokiraju slanje izveštaja o padovima, metrika brzine, strukturnih brojača i parova za obuku, isključuju automatsku 24-časovnu proveru ažuriranja i pozadinsku Read-Only sinhronizaciju pojmovnika (ugrađeni oflajn paketi ostaju dostupni), i preusmeravaju ručnu proveru ažuriranja direktno na GitHub Releases (`github.com`) umesto na `easysrt-telemetry.ig-systems.rs`.
- **Kako da isključim automatsku 24h proveru ažuriranja ili sinhronizaciju pojmovnika u aplikaciji?**
  - Otvorite **Podešavanja → Privatnost** i isključite opciju **Automatski proveravaj ažuriranja pri pokretanju (jednom u 24h)** (`autoCheckUpdates`) ili **Sinhronizuj globalne domenske pojmovnike (Read-Only)** (`autoSyncGlobalGlossaries`). Kada postoji nova verzija pri pokretanju (a Čarobnjak je zatvoren), **UpdaterModal** se automatski otvara jednom u 24 sata.
- **Zašto je automatsko slanje izveštaja o padovima isključeno nakon nadogradnje sa starije verzije?**
  - Svi nivoi telemetrije i izveštaji o padovima zahtevaju izričit pristanak (`privacyConsentVersion >= 1`). Otvorite **Podešavanja → Privatnost**, pregledajte tačan primer JSON-a i uključite samo ono što želite da delite.
- **Šta ako je proksi nedostupan na mojoj mreži?**
  - Pozadinski updater u Rust-u automatski prelazi sa `easysrt-telemetry.ig-systems.rs/v1/update/latest.json` na `https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json` uz identičnu `minisign` proveru potpisa. Globalni pojmovnici automatski koriste lokalni keš i ugrađene oflajn početne pakete (`basketball`, `medical`, `tech_ai`).
