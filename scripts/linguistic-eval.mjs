#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Zero-dependency Serbian Cyrillic -> Latin transliterator for uniform metric matching.
const CYR_TO_LAT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", ђ: "đ", е: "e", ж: "ž", з: "z", и: "i",
  ј: "j", к: "k", л: "l", љ: "lj", м: "m", н: "n", њ: "nj", о: "o", п: "p", р: "r",
  с: "s", т: "t", ћ: "ć", у: "u", ф: "f", х: "h", ц: "c", ч: "č", џ: "dž", ш: "š",
  А: "A", Б: "B", В: "V", Г: "G", Д: "D", Ђ: "Đ", Е: "E", Ж: "Ž", З: "Z", И: "I",
  Ј: "J", К: "K", Л: "L", Љ: "Lj", М: "M", Н: "N", Њ: "Nj", О: "O", П: "P", Р: "R",
  С: "S", Т: "T", Ћ: "Ć", У: "U", Ф: "F", Х: "H", Ц: "C", Ч: "Č", Џ: "Dž", Ш: "Š",
};

const CYR_RE = /[\u0400-\u04FF]/g;

export function transliterateCyrillicToLatin(text) {
  return String(text ?? "").replace(CYR_RE, (ch) => CYR_TO_LAT[ch] ?? ch);
}

const HTML_TAG_RE = /<[^>]+>/g;
const SRT_TIME_RE =
  /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/;
const WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const DIALOGUE_DASH_PREFIX_RE = /^\s*[-–—]\s*/;
const MID_SENTENCE_LOWER_DASH_RE = /^\s*[-–—]\s*\p{Ll}/u;
const STUTTER_RE = /(?<![\p{L}\p{N}])(\p{L}+)[ \t]+\1(?![\p{L}\p{N}])/giu;
const TAKO_DA_DA_RE = /(?<![\p{L}\p{N}])tako\s+da\s+da(?![\p{L}\p{N}])/giu;
const PERSONAL_TREBATI_PRESENT_RE =
  /(?<![\p{L}\p{N}])(?:trebam|treba[sš]|trebamo|trebate|trebaju|trebah|trebasmo|trebaste)\s+(?:da(?![\p{L}\p{N}])|\p{L}+ti(?![\p{L}\p{N}])|\p{L}+ći(?![\p{L}\p{N}])|\p{L}+ci(?![\p{L}\p{N}]))/giu;
const PERSONAL_TREBATI_PAST_RE =
  /(?<![\p{L}\p{N}])(?:trebao|trebala|trebalo|trebali|trebale)\s+(?:sam|si|smo|ste|su|bih|bi|bismo|biste)\s+da(?![\p{L}\p{N}])/giu;

const LAUGHTER_WORDS = new Set(["ha", "he", "hi", "ho", "hu", "bla"]);

const VI_MARKERS = new Set([
  "vi", "vas", "vam", "vama", "vaš", "vaša", "vaše", "vaši", "vaših", "vašim",
  "vašeg", "vašem", "vašom", "vašoj", "vašu", "ste", "možete", "imate", "znate",
  "vidite", "kažete", "mislite", "želite", "hoćete", "ćete", "budete", "recite",
  "pogledajte", "izvolite", "čujete", "radite", "trebate",
]);

const TI_MARKERS = new Set([
  "ti", "te", "tebe", "tebi", "tvoj", "tvoja", "tvoje", "tvoji", "tvojih", "tvojim",
  "tvoju", "tvojem", "tvojom", "tvojoj", "tvojeg", "si", "možeš", "imaš", "znaš",
  "vidiš", "kažeš", "misliš", "želiš", "hoćeš", "ćeš", "budeš", "reci", "pogledaj",
  "čuješ", "radiš", "trebaš",
]);

// Longest phrases first so overlapping sub-phrases do not double-count.
const FILLER_PHRASES = [
  "hoću da kažem",
  "hocu da kazem",
  "mislim da kažem",
  "mislim da kazem",
  "kako da kažem",
  "kako da kazem",
  "kako se zove",
  "na neki način",
  "na neki nacin",
  "u suštini",
  "u sustini",
  "da kažemo",
  "da kazemo",
  "da kažem",
  "da kazem",
  "you know",
  "i mean",
  "kind of",
  "sort of",
  "you see",
  "uh huh",
  "mm hmm",
];

const FILLER_SINGLE_WORDS = new Set([
  "uh", "uhh", "uhhh", "um", "umm", "ummm", "hmm", "hm", "emm", "erm", "er", "ahm",
  "eee", "aaa",
]);

const HANGING_TAIL_WORDS = new Set([
  "i", "a", "ali", "ili", "pa", "te", "ni", "niti", "da", "jer", "ako", "dok",
  "kad", "kada", "što", "koji", "koja", "koje", "u", "na", "za", "sa", "s", "od",
  "do", "po", "pri", "bez", "kroz", "kod", "iz", "ka", "prema", "oko", "zbog",
  "radi", "među", "nad", "pod", "pred", "je", "sam", "si", "smo", "ste", "su",
  "će", "ću", "ćeš", "ćemo", "ćete", "bi", "bih", "bismo", "biste", "se",
]);

// Unambiguous Ijekavian and Croatian-only terms that should never appear in pure Serbian Ekavian.
const NON_EKAVIAN_TERMS = new Set([
  // Ijekavian reflexes
  "mlijeko", "mlijeka", "mlijekom", "mliječni", "mliječno",
  "vrijeme", "gdje", "ovdje", "ondje", "nigdje", "svugdje",
  "lijep", "lijepa", "lijepo", "lijepi", "lijepih", "lijepe", "lijepog", "lijepom", "lijepu",
  "djeca", "djeteta", "djetetu", "djetetom", "djecu", "djecom",
  "djevojka", "djevojke", "djevojci", "djevojku", "dječak", "dječaka", "dječaci",
  "čovjek", "čovjeka", "čovjeku", "čovjekom",
  "svijet", "svijeta", "svijetu", "svijetom",
  "cvijet", "brijeg", "snijeg", "snijega", "smijeh", "smijeha",
  "tijelo", "tijela", "tijelu", "tijelom",
  "djelo", "djela", "djelu", "sjever", "sjeverno", "sjevera",
  "pjesma", "pjesme", "pjesmu", "pjesmom",
  "mjesto", "mjesta", "mjestu", "mjestom",
  "mjesec", "mjeseci", "mjeseca", "mjesecu",
  "mjera", "mjere", "mjeri", "mjeru", "izmjeriti",
  "uvijek", "zauvijek",
  "rijeka", "rijeke", "rijeci", "rijeku",
  "riječ", "riječi", "riječju",
  "prije", "poslije", "tijek", "tijekom",
  "vjerojatno", "vjerovatno", "vjerojatnost", "vjerujem", "vjeruješ", "vjeruje", "vjerovati",
  "nedjelja", "nedjelje", "nedjelju", "ponedjeljak", "srijeda", "srijede",
  "vidjeti", "vidio", "živjeti", "živio", "željeti", "želio",
  "htjeti", "htio", "uspjeti", "uspio", "razumjeti", "razumio",
  "donijeti", "donio", "unijeti", "odnijeti", "podnijeti",
  "primijetiti", "primijetio", "sljedeći", "sljedeća", "sljedeće", "sljedećih",
  "rješenje", "rješenja", "rješavati", "riješiti", "riješio", "rječnik", "rječnika",
  "prijedlog", "prijelaz", "izmjena", "izmjene",
  "smiješno", "smiješan", "bijel", "bijela", "bijelo", "bijeli", "bijelog",
  "sjediti", "sjedi", "sjedimo", "sjedite", "djed", "djeda",
  "cjelina", "cijel", "cijeli", "cijela", "cijelo", "cijelog", "cijelu", "cijelom",
  "cijena", "cijene", "cijeni", "cijeniti",
  "dio", "dijela", "dijelu", "dijelom", "dijelovi", "dijelova", "podijeliti",
  "bježati", "bježi", "lijevo", "lijeva", "lijevu",
  "sjećam", "sjećaš", "sjeća", "sjećanje", "sjećanja",
  "osjećam", "osjećaš", "osjeća", "osjećanje", "osjećaj", "osjećaja",
  "obavijest", "vijest", "vijesti", "zvijezda", "zvijezde",
  "ljeto", "ljeta", "ljeti", "slijep", "slijepa", "slijepo",
  "grijeh", "griješka", "sjena", "koljeno", "stijena", "tjeskoba",
  "umrijeti", "dospjeti", "pobijediti", "pobijedio", "pobjeda", "pobjede", "pobjedu",
  "liječenje", "liječnik", "liječnika",
  // Croatian-only lexical forms
  "tisuća", "tisuću", "tisuće", "tisućama",
  "tjedan", "tjedna", "tjednu", "tjedno", "tjedni",
  "siječanj", "veljača", "ožujak", "travanj", "svibanj", "lipanj",
  "srpanj", "kolovoz", "rujan", "listopad", "studeni", "prosinac",
  "sveučilište", "sveučilišta", "povijest", "povijesti",
  "nogomet", "nogometa", "nogometni",
  "kazalište", "kazališta", "vlak", "vlaka", "kruh", "kruha",
  "rajčica", "rajčice", "zrakoplov", "zrakoplova",
  "glazba", "glazbe", "glazbeni",
  "općina", "općine", "općini",
  "obveza", "obveze", "obvezu",
  "tvrtka", "tvrtke", "tvrtku",
  "djelatnik", "djelatnika", "djelatnici",
  "dužnosnik", "dužnosnika", "gospodarstvo", "gospodarstva",
  "sudjelovati", "sudjeluje", "sudjeluju",
  "razina", "razine", "razini", "razinu",
  "poteškoća", "poteškoće", "susjed", "susjeda", "susjedi",
  "izvješće", "izvješća", "priopćenje", "priopćenja",
  "osobni", "osobna", "osobno", "osobnih", "osobnu",
  "tko", "netko", "nitko", "svatko",
  "europski", "europska", "europsko", "europske", "europskih",
  "šport", "športa", "čimbenik", "čimbenici", "županija", "županije",
  "ravnatelj", "ravnatelja", "kvaliteta", "kvalitete", "kvalitetu",
  "uvjet", "uvjeta", "uvjeti", "uvjete",
]);

function stripFormatting(text) {
  return String(text ?? "").replace(HTML_TAG_RE, "");
}

function toMs(h, m, s, ms) {
  return (
    (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(ms)
  );
}

/**
 * Parses an SRT string into `{ startMs, endMs, text }[]`.
 */
export function parseSrt(raw) {
  const normalized = String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split("\n");
    const timeIdx = lines.findIndex((line) => SRT_TIME_RE.test(line.trim()));
    if (timeIdx === -1) continue;
    const match = lines[timeIdx].trim().match(SRT_TIME_RE);
    if (!match) continue;
    const startMs = toMs(match[1], match[2], match[3], match[4]);
    const endMs = toMs(match[5], match[6], match[7], match[8]);
    const text = lines
      .slice(timeIdx + 1)
      .join("\n")
      .trim();
    if (!text && endMs <= startMs) continue;
    cues.push({ startMs, endMs, text });
  }

  return cues;
}

/**
 * Parses an `.easysrt.json` checkpoint string into `{ startMs, endMs, text }[]`.
 */
export function parseEasysrtJson(raw) {
  const cleaned = String(raw ?? "").replace(/^\uFEFF/, "");
  const data = JSON.parse(cleaned);
  const rawCues = Array.isArray(data?.cues) ? data.cues : [];
  return rawCues
    .map((cue) => {
      const startMs = Number(cue?.startMs ?? 0);
      const endMs = Number(cue?.endMs ?? startMs);
      const text = String(cue?.targetText || cue?.sourceText || cue?.text || "").trim();
      return { startMs, endMs, text };
    })
    .filter((c) => Number.isFinite(c.startMs) && Number.isFinite(c.endMs) && c.text.length > 0);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const FILLER_PHRASE_RES = FILLER_PHRASES.map(
  (phrase) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(phrase).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`,
      "giu",
    ),
);

function countFillers(latinLower) {
  let remaining = latinLower;
  let count = 0;

  for (const re of FILLER_PHRASE_RES) {
    re.lastIndex = 0;
    const matches = remaining.match(re);
    if (matches && matches.length > 0) {
      count += matches.length;
      remaining = remaining.replace(re, " ");
    }
  }

  const words = remaining.match(WORD_RE) ?? [];
  for (const word of words) {
    if (FILLER_SINGLE_WORDS.has(word)) {
      count += 1;
    }
  }
  return count;
}

function computeMedian(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(val, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function pct(part, total) {
  if (total <= 0) return 0;
  return round((part / total) * 100, 2);
}

/**
 * Computes all 14 deterministic linguistic & subtitle quality metrics for an array of cues.
 */
export function scoreCues(cues) {
  const durations = [];
  let totalWordCount = 0;
  let shortCuesUnder1s = 0;
  let oneWordCues = 0;
  let maxLineLength = 0;
  let totalLines = 0;
  let linesOver42 = 0;
  let cpsOver20 = 0;
  let gapsUnder80ms = 0;
  let viCount = 0;
  let tiCount = 0;
  let midSentenceLowercaseDialogueDashes = 0;
  let fillerCount = 0;
  let stutters = 0;
  let takoDaDa = 0;
  let personalTrebati = 0;
  let hangingTails = 0;
  let nonEkavianHitsCount = 0;
  const nonEkavianHitMap = new Map();

  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    const durationMs = Math.max(0, cue.endMs - cue.startMs);
    durations.push(durationMs);
    if (durationMs < 1000) shortCuesUnder1s += 1;

    if (i > 0) {
      const gap = cue.startMs - cues[i - 1].endMs;
      if (gap < 80) gapsUnder80ms += 1;
    }

    const stripped = stripFormatting(cue.text);
    const lines = stripped.split("\n").map((l) => l.trimEnd());
    let cueCharCount = 0;
    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      totalLines += 1;
      if (trimmedLine.length > maxLineLength) maxLineLength = trimmedLine.length;
      if (trimmedLine.length > 42) linesOver42 += 1;
      if (MID_SENTENCE_LOWER_DASH_RE.test(trimmedLine)) {
        midSentenceLowercaseDialogueDashes += 1;
      }
      cueCharCount += trimmedLine.replace(DIALOGUE_DASH_PREFIX_RE, "").length;
    }

    if (cueCharCount > 0) {
      const cps = durationMs > 0 ? cueCharCount / (durationMs / 1000) : Infinity;
      if (cps > 20) cpsOver20 += 1;
    }

    const flat = lines
      .map((l) => l.trim().replace(DIALOGUE_DASH_PREFIX_RE, ""))
      .filter(Boolean)
      .join(" ");
    const latin = transliterateCyrillicToLatin(flat);
    const latinLower = latin.toLowerCase();
    const words = latinLower.match(WORD_RE) ?? [];
    totalWordCount += words.length;
    if (words.length === 1) oneWordCues += 1;

    for (const w of words) {
      if (VI_MARKERS.has(w)) viCount += 1;
      if (TI_MARKERS.has(w)) tiCount += 1;
      if (NON_EKAVIAN_TERMS.has(w)) {
        nonEkavianHitsCount += 1;
        nonEkavianHitMap.set(w, (nonEkavianHitMap.get(w) ?? 0) + 1);
      }
    }

    fillerCount += countFillers(latinLower);

    STUTTER_RE.lastIndex = 0;
    let m;
    while ((m = STUTTER_RE.exec(latinLower)) !== null) {
      if (!LAUGHTER_WORDS.has(m[1])) {
        stutters += 1;
      }
    }

    const takoMatches = latinLower.match(TAKO_DA_DA_RE);
    if (takoMatches) takoDaDa += takoMatches.length;

    const trebatiPresentMatches = latinLower.match(PERSONAL_TREBATI_PRESENT_RE);
    if (trebatiPresentMatches) personalTrebati += trebatiPresentMatches.length;
    const trebatiPastMatches = latinLower.match(PERSONAL_TREBATI_PAST_RE);
    if (trebatiPastMatches) personalTrebati += trebatiPastMatches.length;

    const trimmedFlat = flat.trim();
    const endsWithTerminalPunct = /[.!?…]["'”’\)\]]*$/.test(trimmedFlat);
    if (!endsWithTerminalPunct && words.length > 0) {
      const lastWord = words[words.length - 1];
      if (HANGING_TAIL_WORDS.has(lastWord)) {
        hangingTails += 1;
      }
    }
  }

  const addressTotal = viCount + tiCount;
  const dominant =
    addressTotal === 0
      ? "none"
      : viCount > tiCount
        ? "vi"
        : tiCount > viCount
          ? "ti"
          : "mixed";

  const nonEkavianHits = [...nonEkavianHitMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([term, count]) => ({ term, count }));

  return {
    cueCount: cues.length,
    totalWordCount,
    medianDurationMs: round(computeMedian(durations), 1),
    shortCuesUnder1s,
    shortCuesUnder1sPct: pct(shortCuesUnder1s, cues.length),
    oneWordCues,
    oneWordCuesPct: pct(oneWordCues, cues.length),
    maxLineLength,
    totalLines,
    linesOver42,
    linesOver42Pct: pct(linesOver42, totalLines),
    cpsOver20,
    cpsOver20Pct: pct(cpsOver20, cues.length),
    gapsUnder80ms,
    addressFormDistribution: {
      vi: viCount,
      ti: tiCount,
      dominant,
      viRatio: addressTotal > 0 ? round(viCount / addressTotal, 3) : 0,
    },
    midSentenceLowercaseDialogueDashes,
    fillerDensity: {
      count: fillerCount,
      per100Words: totalWordCount > 0 ? round((fillerCount / totalWordCount) * 100, 3) : 0,
    },
    linguisticDefects: {
      stutters,
      takoDaDa,
      personalTrebati,
      hangingTails,
      total: stutters + takoDaDa + personalTrebati + hangingTails,
    },
    ekavianPurity: {
      nonEkavianCount: nonEkavianHitsCount,
      isPure: nonEkavianHitsCount === 0,
      hits: nonEkavianHits,
    },
  };
}

function resolveCandidatePriority(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".sr.srt")) return { stem: fileName.slice(0, -7), priority: 3, kind: "srt" };
  if (lower.endsWith(".easysrt.json"))
    return { stem: fileName.slice(0, -13), priority: 2, kind: "easysrt" };
  if (lower.endsWith(".srt")) return { stem: fileName.slice(0, -4), priority: 1, kind: "srt" };
  return null;
}

export function discoverEvalFiles(targetPath) {
  if (!existsSync(targetPath)) {
    throw new Error(`Input path does not exist: ${targetPath}`);
  }
  const st = statSync(targetPath);
  if (st.isFile()) {
    const info = resolveCandidatePriority(path.basename(targetPath));
    if (!info) {
      throw new Error(`Unsupported file type (expected .srt or .easysrt.json): ${targetPath}`);
    }
    return [{ filePath: targetPath, stem: info.stem, kind: info.kind }];
  }

  const bestByStem = new Map();
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const info = resolveCandidatePriority(entry.name);
    if (!info) continue;
    const prev = bestByStem.get(info.stem);
    if (!prev || info.priority > prev.priority) {
      bestByStem.set(info.stem, {
        filePath: path.join(targetPath, entry.name),
        stem: info.stem,
        kind: info.kind,
        priority: info.priority,
      });
    }
  }

  return [...bestByStem.values()]
    .sort((a, b) => a.stem.localeCompare(b.stem))
    .map(({ filePath, stem, kind }) => ({ filePath, stem, kind }));
}

export function loadCuesFromFile(fileEntry) {
  const raw = readFileSync(fileEntry.filePath, "utf8");
  return fileEntry.kind === "easysrt" ? parseEasysrtJson(raw) : parseSrt(raw);
}

/**
 * Scores a file or folder of `.sr.srt` / `.easysrt.json` / `.srt` files.
 */
export function scoreDirectory(targetPath) {
  const files = discoverEvalFiles(targetPath);
  const perFile = [];
  const allCues = [];

  for (const file of files) {
    const cues = loadCuesFromFile(file);
    perFile.push({
      stem: file.stem,
      fileName: path.basename(file.filePath),
      metrics: scoreCues(cues),
    });
    // Offset timestamps per file so cross-file gaps never trigger false <80ms counts.
    const fileOffset = allCues.length * 10_000_000;
    for (const c of cues) {
      allCues.push({
        startMs: c.startMs + fileOffset,
        endMs: c.endMs + fileOffset,
        text: c.text,
      });
    }
  }

  // Offset timestamps per file so cross-file gaps never trigger false <80ms counts.
  const aggregate = scoreCues(allCues);
  aggregate.gapsUnder80ms = perFile.reduce((acc, f) => acc + f.metrics.gapsUnder80ms, 0);

  return {
    targetPath,
    fileCount: perFile.length,
    aggregate,
    files: perFile,
  };
}

/**
 * Compares primary aggregate metrics against optional baseline or reference metrics.
 */
export function compareMetrics(primary, other) {
  return {
    cueCountDelta: primary.cueCount - other.cueCount,
    totalWordCountDelta: primary.totalWordCount - other.totalWordCount,
    medianDurationMsDelta: round(primary.medianDurationMs - other.medianDurationMs, 1),
    shortCuesUnder1sDelta: primary.shortCuesUnder1s - other.shortCuesUnder1s,
    oneWordCuesDelta: primary.oneWordCues - other.oneWordCues,
    maxLineLengthDelta: primary.maxLineLength - other.maxLineLength,
    linesOver42Delta: primary.linesOver42 - other.linesOver42,
    cpsOver20Delta: primary.cpsOver20 - other.cpsOver20,
    gapsUnder80msDelta: primary.gapsUnder80ms - other.gapsUnder80ms,
    midSentenceLowercaseDialogueDashesDelta:
      primary.midSentenceLowercaseDialogueDashes - other.midSentenceLowercaseDialogueDashes,
    fillerCountDelta: primary.fillerDensity.count - other.fillerDensity.count,
    fillerPer100WordsDelta: round(
      primary.fillerDensity.per100Words - other.fillerDensity.per100Words,
      3,
    ),
    linguisticDefectsDelta:
      primary.linguisticDefects.total - other.linguisticDefects.total,
    nonEkavianDelta:
      primary.ekavianPurity.nonEkavianCount - other.ekavianPurity.nonEkavianCount,
  };
}

function fmtDelta(val) {
  if (val > 0) return `+${val}`;
  return String(val);
}

export function formatReportMarkdown(report, baselineReport = null, referenceReport = null) {
  const m = report.aggregate;
  const rows = [
    ["Cue count", m.cueCount, baselineReport?.aggregate.cueCount, referenceReport?.aggregate.cueCount],
    ["Total word count", m.totalWordCount, baselineReport?.aggregate.totalWordCount, referenceReport?.aggregate.totalWordCount],
    ["Median duration (ms)", m.medianDurationMs, baselineReport?.aggregate.medianDurationMs, referenceReport?.aggregate.medianDurationMs],
    ["< 1.0 s cues", `${m.shortCuesUnder1s} (${m.shortCuesUnder1sPct}%)`, baselineReport ? `${baselineReport.aggregate.shortCuesUnder1s} (${baselineReport.aggregate.shortCuesUnder1sPct}%)` : undefined, referenceReport ? `${referenceReport.aggregate.shortCuesUnder1s} (${referenceReport.aggregate.shortCuesUnder1sPct}%)` : undefined],
    ["1-word cues", `${m.oneWordCues} (${m.oneWordCuesPct}%)`, baselineReport ? `${baselineReport.aggregate.oneWordCues} (${baselineReport.aggregate.oneWordCuesPct}%)` : undefined, referenceReport ? `${referenceReport.aggregate.oneWordCues} (${referenceReport.aggregate.oneWordCuesPct}%)` : undefined],
    ["Max line length", m.maxLineLength, baselineReport?.aggregate.maxLineLength, referenceReport?.aggregate.maxLineLength],
    ["> 42-char lines", `${m.linesOver42} (${m.linesOver42Pct}%)`, baselineReport ? `${baselineReport.aggregate.linesOver42} (${baselineReport.aggregate.linesOver42Pct}%)` : undefined, referenceReport ? `${referenceReport.aggregate.linesOver42} (${referenceReport.aggregate.linesOver42Pct}%)` : undefined],
    ["CPS > 20 cues", `${m.cpsOver20} (${m.cpsOver20Pct}%)`, baselineReport ? `${baselineReport.aggregate.cpsOver20} (${baselineReport.aggregate.cpsOver20Pct}%)` : undefined, referenceReport ? `${referenceReport.aggregate.cpsOver20} (${referenceReport.aggregate.cpsOver20Pct}%)` : undefined],
    ["< 80 ms gaps", m.gapsUnder80ms, baselineReport?.aggregate.gapsUnder80ms, referenceReport?.aggregate.gapsUnder80ms],
    ["Vi / ti distribution", `Vi=${m.addressFormDistribution.vi}, ti=${m.addressFormDistribution.ti} (${m.addressFormDistribution.dominant})`, baselineReport ? `Vi=${baselineReport.aggregate.addressFormDistribution.vi}, ti=${baselineReport.aggregate.addressFormDistribution.ti}` : undefined, referenceReport ? `Vi=${referenceReport.aggregate.addressFormDistribution.vi}, ti=${referenceReport.aggregate.addressFormDistribution.ti}` : undefined],
    ["Mid-sentence lowercase dialogue dashes", m.midSentenceLowercaseDialogueDashes, baselineReport?.aggregate.midSentenceLowercaseDialogueDashes, referenceReport?.aggregate.midSentenceLowercaseDialogueDashes],
    ["Filler density", `${m.fillerDensity.count} (${m.fillerDensity.per100Words}/100w)`, baselineReport ? `${baselineReport.aggregate.fillerDensity.count} (${baselineReport.aggregate.fillerDensity.per100Words}/100w)` : undefined, referenceReport ? `${referenceReport.aggregate.fillerDensity.count} (${referenceReport.aggregate.fillerDensity.per100Words}/100w)` : undefined],
    ["Defects (stutter/tako da da/trebati/tail)", `${m.linguisticDefects.total} (${m.linguisticDefects.stutters}/${m.linguisticDefects.takoDaDa}/${m.linguisticDefects.personalTrebati}/${m.linguisticDefects.hangingTails})`, baselineReport ? `${baselineReport.aggregate.linguisticDefects.total}` : undefined, referenceReport ? `${referenceReport.aggregate.linguisticDefects.total}` : undefined],
    ["Ekavian purity (non-Ekavian hits)", `${m.ekavianPurity.nonEkavianCount} (${m.ekavianPurity.isPure ? "PURE" : "LEAK"})`, baselineReport ? `${baselineReport.aggregate.ekavianPurity.nonEkavianCount}` : undefined, referenceReport ? `${referenceReport.aggregate.ekavianPurity.nonEkavianCount}` : undefined],
  ];

  const headers = ["Metric", "Current"];
  if (baselineReport) headers.push("Baseline");
  if (referenceReport) headers.push("Human Ref");

  const lines = [
    `# EasySRT Linguistic Evaluation (${report.fileCount} file${report.fileCount === 1 ? "" : "s"})`,
    "",
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
  ];

  for (const row of rows) {
    const cells = [row[0], row[1]];
    if (baselineReport) cells.push(row[2]);
    if (referenceReport) cells.push(row[3]);
    lines.push(`| ${cells.join(" | ")} |`);
  }

  if (baselineReport) {
    const delta = compareMetrics(m, baselineReport.aggregate);
    lines.push(
      "",
      `Baseline deltas: cues=${fmtDelta(delta.cueCountDelta)}, words=${fmtDelta(delta.totalWordCountDelta)}, ` +
        `>42=${fmtDelta(delta.linesOver42Delta)}, CPS>20=${fmtDelta(delta.cpsOver20Delta)}, ` +
        `fillers=${fmtDelta(delta.fillerCountDelta)}, defects=${fmtDelta(delta.linguisticDefectsDelta)}, ` +
        `nonEkavian=${fmtDelta(delta.nonEkavianDelta)}`,
    );
  }

  if (m.ekavianPurity.hits.length > 0) {
    lines.push(
      "",
      `Non-Ekavian / Croatian hits: ${m.ekavianPurity.hits
        .slice(0, 20)
        .map((h) => `${h.term} (${h.count})`)
        .join(", ")}`,
    );
  }

  return lines.join("\n");
}

export function parseCliArgs(argv) {
  let input = null;
  let baseline = null;
  let reference = null;
  let format = "markdown";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--input" || arg === "-i") {
      input = argv[++i] ?? null;
    } else if (arg.startsWith("--input=")) {
      input = arg.slice(8);
    } else if (arg === "--baseline" || arg === "-b") {
      baseline = argv[++i] ?? null;
    } else if (arg.startsWith("--baseline=")) {
      baseline = arg.slice(11);
    } else if (arg === "--reference" || arg === "-r") {
      reference = argv[++i] ?? null;
    } else if (arg.startsWith("--reference=")) {
      reference = arg.slice(12);
    } else if (arg === "--format" || arg === "-f") {
      format = argv[++i] ?? "markdown";
    } else if (arg.startsWith("--format=")) {
      format = arg.slice(9);
    } else if (!arg.startsWith("-") && input === null) {
      input = arg;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (format !== "markdown" && format !== "json") {
    throw new Error(`Invalid --format '${format}' (expected 'markdown' or 'json').`);
  }

  return { input, baseline, reference, format, help };
}

function printHelp() {
  console.log(
    [
      "Usage: node scripts/linguistic-eval.mjs --input <dir|file> [options]",
      "",
      "Options:",
      "  -i, --input <path>       Directory or file (.sr.srt / .easysrt.json / .srt)",
      "  -b, --baseline <dir>     Optional baseline folder for delta comparison",
      "  -r, --reference <dir>    Optional human-reference folder for comparison",
      "  -f, --format <fmt>       Output format: markdown (default) | json",
      "  -h, --help               Show this help message",
    ].join("\n"),
  );
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.input) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const report = scoreDirectory(args.input);
  const baselineReport = args.baseline ? scoreDirectory(args.baseline) : null;
  const referenceReport = args.reference ? scoreDirectory(args.reference) : null;

  if (args.format === "json") {
    console.log(
      JSON.stringify(
        {
          report,
          baseline: baselineReport,
          reference: referenceReport,
          deltaVsBaseline: baselineReport
            ? compareMetrics(report.aggregate, baselineReport.aggregate)
            : null,
          deltaVsReference: referenceReport
            ? compareMetrics(report.aggregate, referenceReport.aggregate)
            : null,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(formatReportMarkdown(report, baselineReport, referenceReport));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
