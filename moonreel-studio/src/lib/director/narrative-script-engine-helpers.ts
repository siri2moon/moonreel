export {
  GENRE_NARRATIVE_GRAMMARS,
  assertScriptLanguageConsistency,
  detectConsistentScriptLanguage,
  extractExactScriptLines,
  generateOrExpandScriptWithLlm,
  partitionIntoResumableSegments,
  resolveGenreGrammarFamily,
  setConfiguredScriptLlmAdapter,
  validateOrExpandScriptSync,
  type GenreGrammarFamily,
  type ResumableProductionSegment,
  type ScriptLanguageCode,
  type ScriptLlmAdapter,
} from "./narrative-script-engine";
import type { ScriptInputLevel } from "./schema";

export function classifyOrDetectInputLines(rawText: string): ScriptInputLevel {
  const trimmed = rawText.trim();
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const sentences = trimmed.split(/[.!?。！？]+/).filter((s) => s.trim().length > 0);
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;

  if (sentences.length <= 1 && lines.length <= 1 && wordCount <= 28) {
    return "L1_ONE_LINER";
  }
  if (lines.length <= 3 && sentences.length <= 4 && wordCount <= 75) {
    return "L2_OUTLINE";
  }
  return "L3_COMPLETE_SCRIPT";
}
