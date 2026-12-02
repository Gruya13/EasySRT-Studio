🌐 [English](../en/troubleshooting.md) | **Srpski** · [← Nazad na README](../../../README.sr.md) · [Korisnički vodič](guide.md)

# EasySRT Studio — Rešavanje problema i FAQ

Brza rešenja za GPU ubrzanje, memoriju lokalnih AI modela, bezbednost API ključeva, reprodukciju zvuka i prijavu grešaka.

---

## 1. GPU ubrzanje (Windows CUDA i Linux Vulkan)

- **Windows NVIDIA grafička kartica radi preko procesora (CPU) umesto CUDA ubrzanja:**
  - EasySRT Studio već sadrži sve potrebne CUDA 12.4 biblioteke — **nije** potrebno instalirati veliki NVIDIA CUDA Toolkit, već samo noviji **NVIDIA Game Ready ili Studio drajver (`>= 550.54`)**.
  - Ažurirajte NVIDIA drajver, ponovo pokrenite EasySRT Studio i u **Podešavanjima (Settings)** proverite da li je prepoznat vaš VRAM nivo.
- **Linux GPU ubrzanje prijavljuje nedostatak biblioteka (`libvulkan.so.1`):**
  - Instalirajte sistemski Vulkan paket vaše distribucije (npr. `sudo apt install libvulkan1 mesa-vulkan-drivers` na Ubuntu/Debian sistemima ili `vulkan-icd-loader` na Arch Linux-u).
  - Čak i ako GPU binarni fajl ne može da se pokrene, EasySRT Studio automatski prelazi na ispravan CPU režim kako se transkripcija ne bi prekinula.

---

## 2. Memorija lokalnih AI modela (VRAM) i brzina rada

- **Laptop grafičke kartice sa 4 GB VRAM-a (npr. RTX 3050 4 GB) ostaju bez memorije:**
  - U Čarobnjaku za podešavanje izaberite **`Gemma 3 4B IT (Q4_K_M)`** ili **`Qwen 3 4B (Q4_K_M)`**.
  - EasySRT Studio automatski pokreće `llama-server` sa kvantizovanim KV kešom i prilagođavanjem slojeva (`-fitc 2048 -ctk q8_0 -ctv q8_0`). Ako drugi zahtevni programi zauzimaju grafičku karticu, zatvorite ih ili pustite program da automatski pređe na CPU (`-ngl 0`).
- **Spora oflajn obrada na računarima bez zasebne grafičke kartice:**
  - Prebacite se na **`Hybrid Turbo (GPU/CPU + DeepSeek API)`** za trenutno prevođenje u oblaku ili izaberite **`Whisper Medium (Q5_0)`** za bržu lokalnu CPU transkripciju.

---

## 3. Cloud API ključevi i sopstveni OpenAI-kompatibilni serveri

- **Gde se čuvaju moji API ključevi?**
  - Ključevi se prvenstveno čuvaju u sistemskom trezoru operativnog sistema (**Windows Credential Manager**, **Linux Keyring** ili **macOS Keychain**).
  - Ako sistemski trezor nije dostupan u vašem okruženju, ključ ostaje samo u radnoj memoriji (RAM) tokom sesije, osim ako izričito ne uključite šifrovani lokalni trezor (`.credentials.json` zaštićen pomoću Windows DPAPI-ja ili lokalne autentifikovane enkripcije).
- **Zašto je moj prilagođeni (Custom OpenAI) URL odbijen?**
  - Radi bezbednosti (zaštita od SSRF napada i curenja ključeva), udaljeni serveri moraju koristiti **`https://`** (lokalne adrese `http://127.0.0.1` i `localhost` su dozvoljene za alate poput Ollama ili LM Studio), ne smeju sadržati lozinke u samom URL-u (`user:pass@host`) i ne prate preusmeravanja na druge domene.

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
- **Šta se dešava ako se program zatvori ili računar restartuje usred posla?**
  - Svaka transkripcija i svaka prevedena grupa titlova automatski se čuvaju u lokalnom folderu `checkpoints/` (dok se ručne izmene u editoru čuvaju posle `600 ms`). Ponovo otvorite program i nastavite rad iz **Podešavanja → Opšte → Sačuvane sesije** bez ponavljanja već obrađenih delova.

---

## 5. Prijava grešaka i garancija privatnosti

- **Kako da prijavim grešku ili pošaljem predlog za novu funkciju?**
  - Kliknite na dugme za prijavu greške / predloga u donjem podnožju (footeru) aplikacije.
- **Da li se moji audio snimci ili tekstovi titlova šalju uz izveštaj o grešci?**
  - **Nikada.** Dijagnostički modul automatski uklanja korisničko ime računara, lokalne putanje, API ključeve i tokene, i nikada ne prilaže vaše snimke niti tekst titlova. Ako radite bez interneta, izveštaj možete sačuvati lokalno i sami pregledati pre slanja. Pogledajte [`PRIVACY.md`](../../../PRIVACY.md) za sve detalje.

---

## 6. Automatsko ažuriranje i potpuno isključivanje telemetrije (`DO_NOT_TRACK` / `EASYSRT_TELEMETRY_URL`)

- **Kako da u potpunosti blokiram svaku telemetriju i pozadinsku proveru ažuriranja preko okruženja?**
  - Pokrenite EasySRT Studio sa promenljivom okruženja **`DO_NOT_TRACK=1`** ili **`EASYSRT_TELEMETRY_URL=off`** (prihvata i `""`, `none` ili `disabled`).
  - Oba prekidača trenutno blokiraju slanje izveštaja o padovima, metrika brzine, strukturnih brojača i parova za obuku, isključuju automatsku 24-časovnu proveru pri pokretanju i preusmeravaju ručnu proveru ažuriranja direktno na GitHub Releases (`github.com`) umesto na `easysrt-telemetry.ig-systems.rs`.
- **Kako da isključim automatsku 24h proveru ažuriranja u aplikaciji?**
  - Otvorite **Podešavanja → Privatnost** i isključite opciju **Automatski proveravaj ažuriranja pri pokretanju (jednom u 24h)** (`autoCheckUpdates`). Ručna provera iz **Podešavanja → Opšte → Ažuriranja** ili klikom na oznaku verzije u zaglavlju ostaje dostupna u svakom trenutku.
- **Zašto je automatsko slanje izveštaja o padovima isključeno nakon nadogradnje sa `v0.4.0`?**
  - Od verzije `v0.5.0`, svi nivoi telemetrije i izveštaji o padovima zahtevaju izričit pristanak (`privacyConsentVersion >= 1`). Otvorite **Podešavanja → Privatnost**, pregledajte tačan primer JSON-a i uključite samo ono što želite da delite.
- **Šta ako je proksi za ažuriranja nedostupan na mojoj mreži?**
  - Pozadinski updater u Rust-u automatski prelazi sa `easysrt-telemetry.ig-systems.rs/v1/update/latest.json` na `https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json` uz identičnu `minisign` proveru potpisa.
