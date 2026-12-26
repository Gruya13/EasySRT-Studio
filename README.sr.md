<div align="center">

🌐 [English](README.md) | **Srpski**

# EasySRT Studio

**Brz i privatan AI studio za titlove namenjen video montažerima, podkasterima i kreatorima**

*Pretvorite bilo koji audio ili video snimak u čiste, televizijski spremne titlove u dvostrukom Cinema editoru — uz instalaciju u jednom koraku, 100% oflajn privatnost ili hibridnu brzinu do **28x brže od realnog vremena**.*

[![Izdanje v0.5.1](https://img.shields.io/badge/izdanje-v0.5.1-38bdf8?style=for-the-badge&logo=github)](https://github.com/Gruya13/EasySRT-Studio/releases/latest)
[![Licenca: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-10b981?style=for-the-badge)](LICENSE)
[![Platforme](https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20Linux-6366f1?style=for-the-badge)](https://github.com/Gruya13/EasySRT-Studio/releases/latest)

### [Preuzmi EasySRT Studio v0.5.1](https://github.com/Gruya13/EasySRT-Studio/releases/latest)

[Korisnički vodič](docs/user/sr/guide.md) · [Rešavanje problema i FAQ](docs/user/sr/troubleshooting.md) · [Politika privatnosti](PRIVACY.md) · [Istorija izdanja](CHANGELOG.md)

</div>

---

## Zašto kreatori biraju EasySRT Studio

- **Spremno za rad bez ručnog podešavanja**: Windows instaler automatski postavlja FFmpeg, GPU ubrzanje i prepoznavanje govora u jednom koraku — pokrenite program, izaberite besplatan lokalni AI prevodilac ili unesite Cloud API ključ i odmah krenite sa radom.
- **12 AI provajdera, osvežavanje modela uživo i lokalni evidencionik troškova**: Radite 100% oflajn uz `localLlama` (automatski prilagođen `4096`/`3072` kontekst, spasavanje isečenog JSON-a i rezerva po jednom titlu kako se dvočasovni poslovi ne bi prekidali) ili se prekidačem **`Lokalno | API`** odmah prebacite na **11 Cloud provajdera** — DeepSeek, OpenAI, Anthropic (nativni Messages API), Gemini, OpenRouter, Groq, Mistral, xAI, Together, Fireworks i Custom OpenAI-kompatibilni — uz `/models` listu uživo, test konekcije i lokalni pregled potrošnje.
- **Troslojni pojmovnik i dugme `+ Pojmovnik`**: Spojite svoj ručni profil pojmovnika, **8 globalnih SHA-256 verifikovanih ekavskih domenskih paketa** (Košarka, Fudbal, Tenis, Tech/AI, Automobilizam, Gejming, Medicina, Biznis i finansije — uz ugrađene oflajn početne pakete) i dinamički AI mini-pojmovnik, uz samoučeći čip **`+ Pojmovnik`** jednim klikom pri ručnoj ispravci.
- **Ravni `1px` Studio interfejs, 4 promenljive linije i 22 prečice otporne na ćirilicu**: Uređujte paralelno u tamnom NLE okruženju bez nepotrebnih senki sa **4 nezavisna klizača za podelu panela**, **3 gotova rasporeda**, **7 kartica Podešavanja** (uključujući karticu **Prečice** sa fizičkim `KeyboardEvent.code` prepoznavanjem za srpsku ćirilicu), dvoredne redove sa lebdećim alatima na prelaz mišem, automatsko čuvanje na `600 ms` i glatko zumiranje tajmlajna do **2000%**.
- **Media Bin i magnetni tajmlajn za više klipova**: Pripremite snimke u Media Bin listi bez zatrpavanja tajmlajna, prevucite višedelne snimke (`01.mp3`, `02.mp3`, …) u jednu neprekidnu magnetnu sekvencu za jedinstvenu transkripciju i prevod preko prelaza, ili pokrenite nezavisan **Batch** niz i izvezite **Jedinstvenu sekvencu** ili **Podeljeno po klipu**.
- **Prirodan srpski, dvoprozorska analiza podkasta i brza ASR provera**: Prebacujte `Prirodni` ↔ `Formalni` za `0 ms`, zaključajte `Auto` / `Vi` / `ti` (uz dvoprozorsku `[Intro]` + `[Main conversation]` analizu za snimke duže od 5 minuta), pronađite nesigurne Whisper reči preko oznake **`Proveri: N`** i **`4×4px` žutih markera na tajmlajnu**, uključite automatsko skraćivanje prebrzih titlova (auto-CPS), izbegnite slučajno poliranje istog jezika uz oznaku **`SR → SR • Poliranje`** i dugme **`Prevedi na EN`**, i preslovljavajte **Latinica ↔ Ćirilica** deterministički.

---

## Izaberite režim rada po svojoj meri

| Režim | Privatnost | Brzina | Potreban hardver |
| :--- | :--- | :--- | :--- |
| **100% Oflajn (Lokalni AI)** | Nula mrežnog saobraćaja — sve ostaje na računaru | ~3x brže od snimka | NVIDIA GPU sa 4 GB+ VRAM (ili Vulkan / CPU) |
| **Hybrid Turbo (GPU + Cloud API)** | Audio ostaje lokalno; samo tekst titlova ide izabranom provajderu | Do **28x brže od snimka** | Bilo koji GPU/CPU + ključ za DeepSeek, OpenAI, Anthropic, Gemini, OpenRouter, Groq, Mistral, xAI, Together, Fireworks ili Custom |
| **Samo transkripcija (Bez LLM-a)** | 100% lokalno prepoznavanje govora i tajming | ~27–34x brže na GPU-u | Bilo koji moderan Windows 10/11 ili Linux računar |

---

## Počnite u 3 koraka

1. **Instalirajte**: Preuzmite **Windows Setup `.exe`** ili **Linux `.AppImage`** sa stranice **[GitHub Releases](https://github.com/Gruya13/EasySRT-Studio/releases/latest)**.
2. **Izaberite prevodioca**: Odaberite besplatan lokalni AI model prilagođen vašoj grafičkoj kartici ili povežite bilo kog od **11 podržanih Cloud provajdera** (uključujući DeepSeek, OpenAI, Anthropic, Gemini i OpenRouter).
3. **Ubacite snimak i izvezite**: Prevucite `.mp3`, `.mp4`, `.mkv`, `.webm`, `.wav`, `.m4a`, `.opus`, `.flac` ili postojeće `.srt`/`.vtt` titlove, doterajte na tajmlajnu i izvezite spremne **`.SRT`**, **`.VTT`** ili **`.TXT`** fajlove.

Trebaju vam prečice na tastaturi, saveti za grafičku karticu ili pomoć oko podešavanja? Pogledajte **[Korisnički vodič](docs/user/sr/guide.md)** i **[Rešavanje problema i FAQ](docs/user/sr/troubleshooting.md)**.

---

## Privatnost, bezbednost i ažuriranja

- **Zero-PII oflajn osnova:** Audio i video snimci, kompletni transkripti, API ključevi i lokalni evidencionici potrošnje (`usage_ledger.json`, `model_pricing_cache.json`) nikada se ne šalju ka IG-Systems serverima. Ključevi su odvojeni po provajderu u sistemskom trezoru (ili opcionom šifrovanom lokalnom trezoru) i maskiraju se u dijagnostici (`sk-ant-`, `sk-or-`, `gsk_`, `xai-`, `fw_`, `tgp_v1_`, `AIza...` i dr.).
- **Izričita GDPR i ZZPL dobrovoljna telemetrija:** Izveštaji o padovima, metrike brzine i strukture titlova, K-anonimne (`k >= 5`) leksičke izmene malim slovima i `[NAME]`/`[NUM]` maskirani parovi za obuku su **podrazumevano isključeni**, uz ugrađen pregled tačnog JSON sadržaja u Čarobnjaku i **Podešavanja → Privatnost** (kao i prekidače `DO_NOT_TRACK=1` i `EASYSRT_TELEMETRY_URL=off`).
- **Read-Only SHA-256 sinhronizacija pojmovnika i potpisano 24h ažuriranje:** Opciona 24h sinhronizacija preuzima isključivo SHA-256 verifikovane ekavske domenske pakete bez slanja korisničkih podataka (lako se isključuje u Podešavanjima ili preko prekidača okruženja). Ugrađena provera `minisign`-potpisanih izdanja automatski otvara obaveštenje jednom u 24 sata kada postoji nova verzija preko proksija bez čuvanja IP adresa (`easysrt-telemetry.ig-systems.rs`, uz rezervu na GitHub Releases).

Pročitajte kompletnu **[Politiku privatnosti (`PRIVACY.md`)](PRIVACY.md)** za tačne JSON šeme, rokove čuvanja i kontrole privatnosti.

---

## Licenca

Objavljeno pod licencom **[Apache License 2.0](LICENSE)** — Copyright © 2026 **IG-Systems**.

<p><sub>Inženjerska dokumentacija (EN): <a href="docs/dev/ARCHITECTURE.md">Arhitektura sistema</a> · <a href="docs/dev/BENCHMARKS.md">Empirijski benchmark rezultati</a> · <a href="docs/dev/CONTRIBUTING.md">Doprinos projektu</a></sub></p>
