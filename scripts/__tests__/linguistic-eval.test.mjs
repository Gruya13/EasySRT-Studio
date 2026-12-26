import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  compareMetrics,
  discoverEvalFiles,
  formatReportMarkdown,
  parseCliArgs,
  parseEasysrtJson,
  parseSrt,
  scoreCues,
  scoreDirectory,
  transliterateCyrillicToLatin,
} from "../linguistic-eval.mjs";

describe("linguistic-eval parsers", () => {
  it("parses SRT files with UTF-8 BOM, CRLF line endings, and multi-line cues", () => {
    const srt = [
      "\uFEFF1",
      "00:00:01,000 --> 00:00:03,500",
      "Zdravo svima,",
      "dobro došli.",
      "",
      "2",
      "00:00:03,550 --> 00:00:04,200",
      "<i>Hvala!</i>",
      "",
    ].join("\r\n");

    const cues = parseSrt(srt);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].startMs, 1000);
    assert.equal(cues[0].endMs, 3500);
    assert.equal(cues[0].text, "Zdravo svima,\ndobro došli.");
    assert.equal(cues[1].startMs, 3550);
    assert.equal(cues[1].endMs, 4200);
    assert.equal(cues[1].text, "<i>Hvala!</i>");
  });

  it("parses .easysrt.json checkpoints preferring targetText over sourceText", () => {
    const json = JSON.stringify({
      cues: [
        { startMs: 0, endMs: 2000, sourceText: "Hello", targetText: "Zdravo" },
        { startMs: 2100, endMs: 4000, sourceText: "Fallback text", targetText: "" },
      ],
    });
    const cues = parseEasysrtJson(json);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, "Zdravo");
    assert.equal(cues[1].text, "Fallback text");
  });

  it("transliterates Serbian Cyrillic digraphs accurately", () => {
    assert.equal(
      transliterateCyrillicToLatin("Људи Његош Џаба млеко и време"),
      "Ljudi Njegoš Džaba mleko i vreme",
    );
  });
});

describe("linguistic-eval 14-metric scoring", () => {
  it("scores timing, line length, CPS, gaps, Vi/ti, dashes, fillers, defects, and Ekavian purity", () => {
    const cues = [
      // Cue 0: 1500ms, 1 word, clean Ekavian
      { startMs: 0, endMs: 1500, text: "Hvala." },
      // Cue 1: 500ms (<1s), gap 50ms (<80ms), CPS > 20, Vi markers, >42 char line
      {
        startMs: 1550,
        endMs: 2050,
        text: "Možete li vi da proverite ovaj veoma dugačak tekst?",
      },
      // Cue 2: ti markers, mid-sentence lowercase dialogue dash, filler phrases
      {
        startMs: 3000,
        endMs: 6000,
        text: "- Ti znaš, kako da kažem, da je um sve\n- i onda smo krenuli i",
      },
      // Cue 3: stutters, Tako da da, personal trebati, Ijekavian + Croatian hits
      {
        startMs: 7000,
        endMs: 11000,
        text: "Tako da da ja ja trebam da kupim mlijeko za tjedan dana.",
      },
    ];

    const m = scoreCues(cues);
    assert.equal(m.cueCount, 4);
    assert.ok(m.totalWordCount > 25);
    // Durations: [500, 1500, 3000, 4000] -> median 2250
    assert.equal(m.medianDurationMs, 2250);
    assert.equal(m.shortCuesUnder1s, 1);
    assert.equal(m.oneWordCues, 1);
    assert.equal(m.maxLineLength, 56);
    // Cue 1 (51 chars) + Cue 3 (56 chars) exceed 42 characters
    assert.equal(m.linesOver42, 2);
    assert.equal(m.cpsOver20, 1);
    assert.equal(m.gapsUnder80ms, 1);
    assert.ok(m.addressFormDistribution.vi >= 2);
    assert.ok(m.addressFormDistribution.ti >= 1);
    assert.equal(m.midSentenceLowercaseDialogueDashes, 1);
    // "kako da kažem" + "um" = 2 fillers
    assert.equal(m.fillerDensity.count, 2);
    assert.ok(m.fillerDensity.per100Words > 0);
    // stutters: "da da", "ja ja" -> 2; takoDaDa: 1; personalTrebati: 1; hangingTails: 1 ("i")
    assert.equal(m.linguisticDefects.stutters, 2);
    assert.equal(m.linguisticDefects.takoDaDa, 1);
    assert.equal(m.linguisticDefects.personalTrebati, 1);
    assert.equal(m.linguisticDefects.hangingTails, 1);
    assert.equal(m.linguisticDefects.total, 5);
    // Ekavian purity: "mlijeko" + "tjedan" = 2 hits
    assert.equal(m.ekavianPurity.isPure, false);
    assert.equal(m.ekavianPurity.nonEkavianCount, 2);
    assert.deepEqual(
      m.ekavianPurity.hits.map((h) => h.term).sort(),
      ["mlijeko", "tjedan"],
    );
  });

  it("handles Cyrillic cues with pure Ekavian output cleanly", () => {
    const cues = [
      {
        startMs: 0,
        endMs: 3000,
        text: "Време је лепо, млеко је свеже и пријатељи су ту.",
      },
    ];
    const m = scoreCues(cues);
    assert.equal(m.ekavianPurity.isPure, true);
    assert.equal(m.ekavianPurity.nonEkavianCount, 0);
    assert.equal(m.linguisticDefects.total, 0);
    assert.equal(m.fillerDensity.count, 0);
  });
});

describe("linguistic-eval directory scoring, comparison & CLI", () => {
  it("prefers .sr.srt over .easysrt.json over .srt for the same stem and aggregates directory metrics", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "easysrt-ling-eval-"));
    try {
      const dir = path.join(tmp, "generated");
      mkdirSync(dir, { recursive: true });
      // Same stem "clip1": .sr.srt must win over .easysrt.json and .srt
      writeFileSync(
        path.join(dir, "clip1.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\nVrijeme je lijepo.\n",
      );
      writeFileSync(
        path.join(dir, "clip1.easysrt.json"),
        JSON.stringify({
          cues: [{ startMs: 0, endMs: 2000, targetText: "Mliječni put." }],
        }),
      );
      writeFileSync(
        path.join(dir, "clip1.sr.srt"),
        [
          "1",
          "00:00:00,000 --> 00:00:02,000",
          "Vreme je lepo.",
          "",
          "2",
          "00:00:02,040 --> 00:00:04,000",
          "Idemo dalje.",
          "",
        ].join("\n"),
      );
      // Second stem "clip2": only .easysrt.json
      writeFileSync(
        path.join(dir, "clip2.easysrt.json"),
        JSON.stringify({
          cues: [{ startMs: 0, endMs: 2000, targetText: "Dobro došli." }],
        }),
      );

      const discovered = discoverEvalFiles(dir);
      assert.equal(discovered.length, 2);
      assert.equal(path.basename(discovered[0].filePath), "clip1.sr.srt");
      assert.equal(path.basename(discovered[1].filePath), "clip2.easysrt.json");

      const report = scoreDirectory(dir);
      assert.equal(report.fileCount, 2);
      assert.equal(report.aggregate.cueCount, 3);
      assert.equal(report.aggregate.gapsUnder80ms, 1);
      assert.equal(report.aggregate.ekavianPurity.isPure, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("parses CLI arguments and rejects unknown flags/formats", () => {
    const args = parseCliArgs([
      "--input",
      "out",
      "--baseline=base",
      "--reference",
      "ref",
      "--format",
      "json",
    ]);
    assert.deepEqual(args, {
      input: "out",
      baseline: "base",
      reference: "ref",
      format: "json",
      help: false,
    });
    assert.throws(() => parseCliArgs(["--bad-flag"]), /Unknown CLI argument/);
    assert.throws(() => parseCliArgs(["--format", "xml"]), /Invalid --format/);
  });

  it("compares metrics and renders markdown tables", () => {
    const curr = scoreCues([
      { startMs: 0, endMs: 2500, text: "Vreme je lepo." },
    ]);
    const base = scoreCues([
      { startMs: 0, endMs: 2500, text: "Vrijeme je lijepo." },
    ]);
    const delta = compareMetrics(curr, base);
    assert.equal(delta.nonEkavianDelta, -2);
    const md = formatReportMarkdown(
      { targetPath: "curr", fileCount: 1, aggregate: curr, files: [] },
      { targetPath: "base", fileCount: 1, aggregate: base, files: [] },
    );
    assert.match(md, /Ekavian purity \(non-Ekavian hits\)/);
    assert.match(md, /PURE/);
    assert.match(md, /nonEkavian=-2/);
    assert.equal(typeof discoverEvalFiles, "function");
    assert.equal(typeof scoreDirectory, "function");
  });
});
