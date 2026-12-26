/**
 * Canonical domain glossary pack schema shared between remote Worker packs
 * (`worker/glossaries/*.json`) and bundled offline starter templates.
 */
export interface DomainGlossaryPack {
  schemaVersion: number;
  id: string;
  nameEn: string;
  nameSr: string;
  version: string;
  keywords: string[];
  terms: Record<string, string>;
}

/**
 * Offline starter domain glossary packs in pure Serbian Ekavian.
 * Mirrored on the Rust backend as fallback seeds when network sync is unavailable.
 */
export const GLOSSARY_STARTER_PACKS: readonly DomainGlossaryPack[] =
  Object.freeze([
    Object.freeze({
      schemaVersion: 1,
      id: "basketball",
      nameEn: "Basketball & Sports Interviews",
      nameSr: "Košarka i sportski intervjui",
      version: "1.0.0",
      keywords: [
        "basketball",
        "nba",
        "euroleague",
        "coach",
        "rebound",
        "playoffs",
        "košarka",
        "utakmica",
        "trener",
      ],
      terms: Object.freeze({
        rebounding: "hvatanje skokova / kontrola skoka",
        "getting stops": "odigrati dobru odbranu / zaustaviti napade",
        "get stops": "odigrati dobru odbranu",
        "in the paint": "u reketu",
        turnover: "izgubljena lopta",
        turnovers: "izgubljene lopte",
        "fast break": "kontranapad",
        "box out": "zagraditi skok",
        "pick and roll": "pik-en-rol",
        "back-to-back": "dve utakmice zaredom",
        "free throws": "slobodna bacanja",
        "three-pointer": "trojka",
        execution: "realizacija akcija",
        "on the road": "na gostovanju",
        "locker room": "svlačionica",
        "double-double": "dabl-dabl",
        "shot clock": "sat za napad",
        "mismatch": "mismeč",
        "close out": "izaći na šut",
        "bench unit": "igrači sa klupe",
      }),
    }),
    Object.freeze({
      schemaVersion: 1,
      id: "medical",
      nameEn: "Medicine, Rehab & Fitness",
      nameSr: "Medicina, rehabilitacija i fitnes",
      version: "1.0.0",
      keywords: [
        "medical",
        "health",
        "doctor",
        "patient",
        "injury",
        "rehab",
        "fitness",
        "workout",
        "medicina",
        "zdravlje",
        "povreda",
        "trening",
      ],
      terms: Object.freeze({
        "blood pressure": "krvni pritisak",
        "heart rate": "puls / broj otkucaja srca",
        inflammation: "upala",
        "range of motion": "opseg pokreta",
        recovery: "oporavak",
        rehabilitation: "rehabilitacija",
        "strength training": "trening snage",
        "core stability": "stabilnost trupa",
        "hamstring": "zadnja loža",
        "acl tear": "kidanje prednjih ukrštenih ligamenata",
        "side effects": "neželjena dejstva",
        "immune system": "imuni sistem",
        "chronic pain": "hronični bol",
        "diagnosis": "dijagnoza",
        "treatment plan": "plan lečenja",
        "follow-up": "kontrolni pregled",
        "clinical trial": "kliničko ispitivanje",
        "warm-up": "zagrevanje",
        "cooldown": "hlađenje / opuštanje posle treninga",
        "physical therapy": "fizikalna terapija",
      }),
    }),
    Object.freeze({
      schemaVersion: 1,
      id: "tech_ai",
      nameEn: "Technology, Software & AI",
      nameSr: "Tehnologija, softver i AI",
      version: "1.0.0",
      keywords: [
        "technology",
        "software",
        "ai",
        "llm",
        "model",
        "cloud",
        "api",
        "developer",
        "tehnologija",
        "softver",
        "veštačka inteligencija",
      ],
      terms: Object.freeze({
        "artificial intelligence": "veštačka inteligencija",
        "machine learning": "mašinsko učenje",
        "large language model": "veliki jezički model",
        "open source": "otvoreni kod",
        deployment: "postavljanje u produkciju",
        latency: "kašnjenje / latencija",
        throughput: "propusnost",
        benchmark: "test performansi / benčmark",
        inference: "zaključivanje / inferencija",
        "fine-tuning": "fino podešavanje",
        prompt: "upit / prompt",
        "context window": "kontekstni prozor",
        hallucination: "halucinacija modela",
        workflow: "tok rada",
        scalability: "skalabilnost",
        bandwidth: "propusni opseg",
        encryption: "šifrovanje / enkripcija",
        "rate limit": "ograničenje broja zahteva",
        "data pipeline": "cevovod podataka",
        "edge computing": "računarstvo na ivici mreže",
      }),
    }),
  ]);

/**
 * Looks up a bundled offline starter glossary pack by its canonical `id`.
 */
export function getGlossaryStarterPack(
  id: string,
): DomainGlossaryPack | undefined {
  return GLOSSARY_STARTER_PACKS.find((pack) => pack.id === id);
}

/**
 * Merges a domain glossary pack's terms into an existing glossary map without
 * overwriting user-defined entries (case-insensitive key comparison).
 */
export function mergeGlossaryPackTerms(
  existing: Readonly<Record<string, string>>,
  pack: DomainGlossaryPack,
): Record<string, string> {
  const merged: Record<string, string> = { ...existing };
  const existingKeys = new Set(
    Object.keys(existing).map((key) => key.trim().toLowerCase()),
  );
  for (const [source, target] of Object.entries(pack.terms)) {
    const normalized = source.trim().toLowerCase();
    if (!normalized || existingKeys.has(normalized)) {
      continue;
    }
    merged[source] = target;
    existingKeys.add(normalized);
  }
  return merged;
}
