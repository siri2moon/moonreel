import { createHash } from "node:crypto";
import { z } from "zod";
import { parseReply } from "@/lib/pipeline/prompts";
import { getProvider } from "@/lib/providers";
import { gatewayChat, gatewayConfigured } from "@/lib/providers/gateway";
import type { SixteenLayerVideoDna } from "@/lib/video-dna/schema";
import type { ScriptInputLevel } from "./schema";

/**
 * CONFIGURABLE LLM-ASSISTED & GENRE-AUTHENTIC BILINGUAL NARRATIVE ENGINE
 *
 * Replaces fixed generic explainer placeholder strings with:
 * 1. Configurable real LLM-assisted script expansion (`gatewayChat`, `provider.chat`, or injected `ScriptLlmAdapter`).
 * 2. Strict Vietnamese (`vi`) and English (`en`) language consistency (never emitting English explainer boilerplate for Vietnamese horror/fiction!).
 * 3. Distinct narrative grammars across 8 content genre families.
 * 4. Zero-rewrite, zero-truncation locked-script handling (no 12-scene cap; 20-line and 100+ line scripts retain 100% of lines).
 * 5. Lossless resumable production segmentation (`partitionIntoResumableSegments`) when provider/batch constraints require chunking.
 */

export type ScriptLanguageCode = "vi" | "en";

export type GenreGrammarFamily =
  | "horror_folklore"
  | "mystery_thriller"
  | "dramatic_storytelling"
  | "finance_business"
  | "educational_explainer"
  | "comedy_satire"
  | "data_motion_graphics"
  | "ambient_visual";

export type ScriptLlmAdapter = (prompt: string) => Promise<string>;

let globalScriptLlmOverride: ScriptLlmAdapter | null = null;

export function setConfiguredScriptLlmAdapter(adapter: ScriptLlmAdapter | null): void {
  globalScriptLlmOverride = adapter;
}

export function getConfiguredScriptLlmAdapter(): ScriptLlmAdapter | null {
  return globalScriptLlmOverride;
}

const VIETNAMESE_DIACRITIC_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

const FORBIDDEN_ENGLISH_EXPLAINER_BOILERPLATE_IN_VI = [
  /Key turning insight on/i,
  /Actionable takeaway for/i,
  /Step \d+ unpacking/i,
  /However, most observers overlook/i,
  /Ultimately, mastering this single principle/i,
];

export function detectConsistentScriptLanguage(
  rawText: string,
  explicitLanguage?: string | null,
): ScriptLanguageCode {
  if (VIETNAMESE_DIACRITIC_RE.test(rawText)) {
    return "vi";
  }
  if (explicitLanguage && (/^vi/i.test(explicitLanguage) || /viet|tiếng việt/i.test(explicitLanguage))) {
    return "vi";
  }
  return "en";
}

export function resolveGenreGrammarFamily(genreSlug: string): GenreGrammarFamily {
  const g = (genreSlug || "education").toLowerCase();
  if (/(horror|ghost|kinh-di|linh-di|folklore-mystery|supernatural|creepypasta|dark-folklore)/.test(g)) {
    return "horror_folklore";
  }
  if (/(mystery|thriller|detective|crime|trinh-tham|suspense|investigation)/.test(g)) {
    return "mystery_thriller";
  }
  if (/(story|drama|fiction|history|romance|narrative|biography|folklore)/.test(g)) {
    return "dramatic_storytelling";
  }
  if (/(finance|invest|business|econom|money|crypto|marketing|wealth)/.test(g)) {
    return "finance_business";
  }
  if (/(comedy|satire|humor|meme|parody|skit)/.test(g)) {
    return "comedy_satire";
  }
  if (/(motion-graphics|data|chart|analytics|infographic|code|kpi)/.test(g)) {
    return "data_motion_graphics";
  }
  if (/(ambient|lofi|music|relax|meditation|wordless|landscape)/.test(g)) {
    return "ambient_visual";
  }
  return "educational_explainer";
}

interface GenreGrammarDefinition {
  family: GenreGrammarFamily;
  beatRoles: string[];
  systemInstructionVi: string;
  systemInstructionEn: string;
  composeStructuredBeatsVi: (seedIdea: string, targetCount: number) => string[];
  composeStructuredBeatsEn: (seedIdea: string, targetCount: number) => string[];
  visualActionVerbVi: string;
  visualActionVerbEn: string;
}

function stripTerminalPunct(s: string): string {
  return s.trim().replace(/[.!?。！？]+$/, "");
}

export const GENRE_NARRATIVE_GRAMMARS: Record<GenreGrammarFamily, GenreGrammarDefinition> = {
  horror_folklore: {
    family: "horror_folklore",
    beatRoles: [
      "uncanny_sensory_hook",
      "eerie_anomaly",
      "dread_escalation",
      "chilling_revelation",
      "haunting_aftermath",
    ],
    systemInstructionVi:
      "Viết tự sự kinh dị - linh dị dân gian bằng tiếng Việt giàu chất điện ảnh: mở đầu bằng chi tiết giác quan bất thường trong bóng tối, tăng dần nỗi bất an qua âm thanh/ánh đèn dầu/sương mù, tuyệt đối KHÔNG dùng văn phong bài giảng hay mẹo vặt giải thích.",
    systemInstructionEn:
      "Write atmospheric horror fiction in English: open with a concrete sensory anomaly in darkness, escalate dread through physical details and silence, and never use explainer or self-help phrasing.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Giữa màn sương lạnh đặc quánh, ngọn đèn vàng khẽ chao nghiêng dù cửa gỗ đã cài then kín từ lúc chập tối.`,
        `Từ phía hành lang vắng lặng vang lên tiếng bước chân chậm rãi dừng lại ngay sát bên kia vách ván.`,
        `Khi ánh chớp lướt qua khung cửa sổ mờ hơi nước, cái bóng in trên tường không hề trùng với bất kỳ ai đang đứng trong phòng.`,
        `Đến lúc tiếng gõ khẽ thứ ba vang lên dưới nền gạch cũ, chiếc đồng hồ quả lắc trên tường bỗng đứng kim ở đúng ba giờ sáng.`,
        `Sáng hôm sau chỉ còn lại vết bùn ẩm kéo dài tới bậc thềm trống không, như một lời nhắc lạnh gáy chưa từng có lời giải.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Trong khoảng lặng thứ ${idx + 1}, hơi lạnh từ góc tối lại trườn qua khe cửa hướng về phía "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Through the heavy mountain fog, the oil lantern flickered violently even though every shutter was bolted shut.`,
        `Slow footsteps echoed down the empty corridor and stopped just inches behind the weathered timber door.`,
        `When pale lightning crossed the frosted glass, the shadow cast across the floorboards belonged to no one inside the room.`,
        `At the third quiet knock beneath the threshold, the pendulum clock froze dead at three in the morning.`,
        `By dawn only a trail of damp ash remained on the porch, leaving an unanswered chill hanging in the air.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `In the stillness that followed (beat ${idx + 1}), a cold draft crept closer around ${anchor}.`,
      );
    },
    visualActionVerbVi: "Khung cảnh điện ảnh u tịch khắc họa",
    visualActionVerbEn: "Low-key atmospheric horror framing depicting",
  },
  mystery_thriller: {
    family: "mystery_thriller",
    beatRoles: ["forensic_anomaly", "contradictory_clue", "narrowing_trail", "twist_discovery", "unresolved_echo"],
    systemInstructionVi:
      "Viết kịch bản trinh thám - bí ẩn tiếng Việt sắc lạnh: xoay quanh manh mối vật chứng, mâu thuẫn thời gian và cú lật bất ngờ.",
    systemInstructionEn:
      "Write taut mystery-thriller narration in English centered on physical clues, timeline contradictions, and a sharp reveal.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Chi tiết kỳ lạ nhất nằm ở cuốn sổ trực đêm: trang cuối cùng bị xé sát gáy nhưng vết mực vẫn hằn rõ lên tờ giấy lót bên dưới.`,
        `Đối chiếu mốc thời gian trên biên bản cũ, hai nhân chứng lại khai về hai chuyến xe cách nhau đúng mười bảy phút.`,
        `Dấu niêm phong sáp đỏ tưởng chừng nguyên vẹn hóa ra đã được đóng lại bằng một con dấu khắc ngược chiều kim đồng hồ.`,
        `Sự thật chỉ lộ diện khi ghép mảnh giấy than tìm thấy dưới đáy ngăn kéo với bức ảnh chụp hiện trường ban đầu.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Manh mối thứ ${idx + 1} tiếp tục thu hẹp vòng nghi vấn xoay quanh "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `The strangest detail sat inside the night ledger: the final page was torn out, yet its pressure marks remained etched below.`,
        `Cross-checking the station clock revealed a seventeen-minute gap that neither witness account could explain.`,
        `The unbroken crimson wax seal had actually been restamped with an inverted brass die hours after midnight.`,
        `The truth emerged only when the carbon slip hidden beneath the drawer matched the first photograph on record.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Clue ${idx + 1} tightens the investigation around ${anchor}.`,
      );
    },
    visualActionVerbVi: "Cú máy điều tra cận cảnh làm nổi bật",
    visualActionVerbEn: "Noir investigative framing highlighting",
  },
  dramatic_storytelling: {
    family: "dramatic_storytelling",
    beatRoles: ["intimate_opening", "unspoken_conflict", "turning_choice", "emotional_crest", "quiet_resonance"],
    systemInstructionVi:
      "Viết truyện kể tự sự giàu chiều sâu cảm xúc tiếng Việt, dẫn dắt qua hành động nhân vật và khoảnh khắc lắng đọng.",
    systemInstructionEn:
      "Write character-driven narrative storytelling in English with concrete human gestures, conflict, and emotional resonance.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Suốt nhiều năm trời, điều khó nói nhất vẫn nằm yên trong chiếc hộp thiếc cũ đặt trên kệ gỗ gần khung cửa nắng.`,
        `Chỉ đến khi chuyến tàu cuối chiều chuẩn bị kéo còi rời bến, quyết định tưởng đã khép lại mới buộc phải đưa ra trong tích tắc.`,
        `Bức thư viết tay được mở ra đúng khoảnh khắc cơn mưa đầu mùa vừa tạnh trên mái hiên ga nhỏ.`,
        `Đôi khi điều giữ con người ở lại không phải lời hứa lớn lao, mà là một ký ức bình dị chưa từng phai nhạt.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Nhịp chuyện thứ ${idx + 1} mở thêm một lát cắt ký ức gắn liền với "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `For years, what mattered most stayed tucked inside a weathered tin box beside the sunlit window.`,
        `As the evening train whistled along the platform, a long-postponed choice suddenly demanded an answer.`,
        `The handwritten note was unfolded just as the summer rain cleared above the station roof.`,
        `Sometimes what anchors a life is not a grand promise, but one quiet gesture remembered right on time.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Story beat ${idx + 1} deepens the human turn around ${anchor}.`,
      );
    },
    visualActionVerbVi: "Bố cục tự sự giàu cảm xúc tái hiện",
    visualActionVerbEn: "Warm cinematic storytelling composition portraying",
  },
  finance_business: {
    family: "finance_business",
    beatRoles: ["counterintuitive_number_hook", "incentive_mechanism", "compounding_tradeoff", "disciplined_rule"],
    systemInstructionVi:
      "Viết kịch bản tài chính - kinh doanh tiếng Việt thực tế, xoay quanh động lực dòng tiền, chi phí cơ hội và kỷ luật quản trị rủi ro.",
    systemInstructionEn:
      "Write sharp finance and business commentary in English focused on cash-flow incentives, opportunity cost, and risk discipline.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Điểm mù lớn nhất nằm ở những khoản rò rỉ nhỏ lặp lại mỗi tháng khiến biên an toàn bị bào mòn âm thầm.`,
        `Khi đặt hai phương án phân bổ vốn cạnh nhau qua chu kỳ năm năm, sự chênh lệch không đến từ may mắn mà từ kỷ luật tái đầu tư.`,
        `Giữ vững nguyên tắc bảo toàn thanh khoản trước khi tìm kiếm lợi suất cao luôn là hàng rào bảo vệ tài sản bền vững nhất.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Góc nhìn tài chính thứ ${idx + 1} làm rõ tác động dòng tiền của "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `The costliest blind spot comes from small recurring leaks that quietly erode your margin of safety every month.`,
        `Compared across a five-year horizon, the gap stems not from luck, but from disciplined capital allocation.`,
        `Protecting liquidity before chasing yield remains the single most reliable guardrail for compounding wealth.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Financial lens ${idx + 1} quantifies the capital trade-off in ${anchor}.`,
      );
    },
    visualActionVerbVi: "Ẩn dụ trực quan tài chính minh họa",
    visualActionVerbEn: "Clean financial metaphor diagram illustrating",
  },
  educational_explainer: {
    family: "educational_explainer",
    beatRoles: ["golden_hook", "causal_mechanism", "concrete_metaphor", "hero_payoff", "clean_close"],
    systemInstructionVi:
      "Viết kịch bản giải thích kiến thức tiếng Việt mạch lạc, giàu hình ảnh ẩn dụ trực quan và dễ hiểu ngay từ 3 giây đầu.",
    systemInstructionEn:
      "Write clear educational explainer narration in English using visual paradoxes, causal steps, and concrete metaphors.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Đằng sau hiện tượng quen thuộc này là một quy luật nhân quả trực tiếp quyết định tốc độ ghi nhớ và phản xạ.`,
        `Hãy hình dung nó giống như hệ thống rãnh dẫn nước: khi dòng chảy được chia đúng nhánh, áp lực thừa lập tức biến thành động lực.`,
        `Chỉ cần áp dụng đúng một thay đổi nhỏ ngay ở bước khởi đầu, kết quả đầu ra đã khác biệt rõ rệt và ổn định lâu dài.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Mắt xích trực quan thứ ${idx + 1} giải mã cơ chế vận hành của "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Beneath this everyday pattern sits a direct causal mechanism governing how momentum builds or stalls.`,
        `Picture a branched channel system: once flow is routed cleanly, wasted pressure turns straight into useful work.`,
        `Applying one focused adjustment right at the entry point compounds into reliable long-term clarity.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Visual mechanism ${idx + 1} unpacks the structure behind ${anchor}.`,
      );
    },
    visualActionVerbVi: "Tranh vẽ ẩn dụ trực quan mô tả",
    visualActionVerbEn: "Minimalist visual metaphor illustrating",
  },
  comedy_satire: {
    family: "comedy_satire",
    beatRoles: ["relatable_setup", "deadpan_escalation", "absurd_reversal", "punchline_callback"],
    systemInstructionVi:
      "Viết kịch bản hài hước châm biếm tiếng Việt nhịp nhanh, dùng tương phản tình huống đời thường và cú bẻ lái duyên dáng.",
    systemInstructionEn:
      "Write crisp comedic satire in English built on relatable expectations, deadpan escalation, and a visual reversal.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Kế hoạch trên giấy lúc bảy giờ sáng trông chuyên nghiệp chẳng khác nào chiến dịch phóng tàu vũ trụ.`,
        `Thế nhưng chỉ mười lăm phút sau, chiếc thông báo điện thoại đầu tiên đã bẻ lái toàn bộ quyết tâm sang hướng hoàn toàn khác.`,
        `Hóa ra thử thách khó nhất trong ngày không phải công việc lớn, mà là thắng được chính lời tự hứa năm phút nữa thôi.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Tình huống dở khóc dở cười thứ ${idx + 1} tiếp tục đẩy "${anchor}" lên cao trào.`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `At seven in the morning, the written checklist looked sleek enough to launch an orbital mission.`,
        `Fifteen minutes later, a single notification derailed the entire master plan into an accidental side quest.`,
        `Turns out the hardest boss battle of the day was surviving our own five-more-minutes promise.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Comedic escalation ${idx + 1} flips expectations around ${anchor}.`,
      );
    },
    visualActionVerbVi: "Hoạt cảnh hài hước phóng đại thể hiện",
    visualActionVerbEn: "Expressive deadpan cartoon staging of",
  },
  data_motion_graphics: {
    family: "data_motion_graphics",
    beatRoles: ["headline_metric", "comparative_delta", "trend_inflection", "benchmark_summary"],
    systemInstructionVi:
      "Viết lời dẫn đồ họa số liệu tiếng Việt súc tích, làm bật chỉ số chính, biên độ thay đổi và mốc bước ngoặt.",
    systemInstructionEn:
      "Write concise data motion-graphics narration in English highlighting headline metrics, deltas, and inflection benchmarks.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `So sánh trực tiếp giữa hai chu kỳ cho thấy biên độ dịch chuyển tập trung mạnh nhất ở nhóm chỉ số cốt lõi.`,
        `Điểm gãy xu hướng xuất hiện ngay tại ngưỡng chuyển đổi khi tốc độ tăng trưởng vượt qua đường cơ sở ban đầu.`,
        `Tổng hợp toàn chuỗi dữ liệu khẳng định hiệu suất ổn định bền vững trên mặt bằng chuẩn mới.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Lát cắt dữ liệu thứ ${idx + 1} hiển thị biến thiên định lượng của "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Side-by-side period comparison concentrates the sharpest delta inside the primary leading indicator.`,
        `The inflection point emerges cleanly as throughput crosses the historical baseline threshold.`,
        `Full-series aggregation confirms sustained efficiency above the new operating benchmark.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Data panel ${idx + 1} charts the quantitative shift in ${anchor}.`,
      );
    },
    visualActionVerbVi: "Đồ họa chuyển động số liệu biểu diễn",
    visualActionVerbEn: "Kinetic vector data chart visualizing",
  },
  ambient_visual: {
    family: "ambient_visual",
    beatRoles: ["atmospheric_establish", "subtle_environmental_shift", "seamless_loop_settle"],
    systemInstructionVi:
      "Viết ghi chú không gian hình ảnh tĩnh tại tiếng Việt cho video thư giãn không lời.",
    systemInstructionEn:
      "Write calm environmental visual notes in English for ambient loopable scenery.",
    composeStructuredBeatsVi: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Ánh sáng dịu chuyển mình thật khẽ qua lớp sương mỏng trên mặt nước tĩnh lặng.`,
        `Nhịp gió nhẹ khép lại chu kỳ chuyển động mượt mà để nối vòng lặp không vết cắt.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Không gian tĩnh tại nhịp ${idx + 1} duy trì sắc độ êm dịu quanh "${anchor}".`,
      );
    },
    composeStructuredBeatsEn: (seed, count) => {
      const anchor = stripTerminalPunct(seed);
      const pool = [
        `${anchor}.`,
        `Soft ambient light drifts gently across still reflections and textured air.`,
        `Subtle environmental motion settles cleanly back to the opening equilibrium.`,
      ];
      return expandPoolToCount(pool, count, (idx) =>
        `Ambient tableau ${idx + 1} sustains tranquil stillness around ${anchor}.`,
      );
    },
    visualActionVerbVi: "Khung cảnh tĩnh tại khắc họa",
    visualActionVerbEn: "Still tripod ambient tableau of",
  },
};

function expandPoolToCount(
  pool: string[],
  targetCount: number,
  overflowGenerator: (idx: number) => string,
): string[] {
  const n = Math.max(1, targetCount);
  if (n <= pool.length) {
    if (n === 1) return [pool[0]!];
    // Keep opening hook and closing payoff while sampling middle beats
    const middleNeeded = n - 2;
    const middlePool = pool.slice(1, pool.length - 1);
    return [pool[0]!, ...middlePool.slice(0, middleNeeded), pool[pool.length - 1]!];
  }
  const out = [...pool];
  while (out.length < n) {
    out.push(overflowGenerator(out.length));
  }
  return out;
}

const llmExpandedBeatsSchema = z.object({
  language: z.enum(["vi", "en"]).optional(),
  beats: z
    .array(
      z.object({
        beatRole: z.string().min(1),
        narration: z.string().min(2),
        visualDirection: z.string().optional(),
      }),
    )
    .min(1),
});

export function assertScriptLanguageConsistency(
  lines: string[],
  expectedLanguage: ScriptLanguageCode,
): void {
  if (expectedLanguage === "vi") {
    for (const line of lines) {
      for (const forbidden of FORBIDDEN_ENGLISH_EXPLAINER_BOILERPLATE_IN_VI) {
        if (forbidden.test(line)) {
          throw new Error(
            `Language/genre consistency violation: English explainer boilerplate ("${line}") emitted inside Vietnamese script.`,
          );
        }
      }
    }
  }
}

/**
 * Extracts exact non-empty lines from a multi-line script WITHOUT any 12-scene cap,
 * truncation, or merging!
 */
export function extractExactScriptLines(rawScript: string): string[] {
  return rawScript
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export interface ResumableProductionSegment<T> {
  segmentIndex: number;
  totalSegments: number;
  startItemIndex: number;
  endItemIndex: number;
  itemCount: number;
  segmentSha256: string;
  items: T[];
}

/**
 * Splits a complete script or storyboard of ANY length (20 lines, 100 lines, 500+ lines)
 * into resumable production segments without losing, truncating, or reordering a single item.
 */
export function partitionIntoResumableSegments<T>(
  items: T[],
  maxItemsPerSegment = 10,
  serializeForHash: (item: T) => string = (it) => JSON.stringify(it),
): ResumableProductionSegment<T>[] {
  const chunkSize = Math.max(1, Math.floor(maxItemsPerSegment));
  if (items.length === 0) return [];

  const totalSegments = Math.ceil(items.length / chunkSize);
  const segments: ResumableProductionSegment<T>[] = [];

  for (let segIdx = 0; segIdx < totalSegments; segIdx++) {
    const startItemIndex = segIdx * chunkSize;
    const endItemIndex = Math.min(items.length - 1, startItemIndex + chunkSize - 1);
    const slice = items.slice(startItemIndex, endItemIndex + 1);
    const digest = createHash("sha256")
      .update(slice.map(serializeForHash).join("\n"), "utf8")
      .digest("hex");

    segments.push({
      segmentIndex: segIdx,
      totalSegments,
      startItemIndex,
      endItemIndex,
      itemCount: slice.length,
      segmentSha256: digest,
      items: slice,
    });
  }

  // Hard zero-loss invariant check
  const reconstructedCount = segments.reduce((acc, s) => acc + s.items.length, 0);
  if (reconstructedCount !== items.length) {
    throw new Error(
      `Segmentation loss detected: expected ${items.length} items, got ${reconstructedCount}`,
    );
  }

  return segments;
}

export function buildGenreAwareLlmScriptPrompt(params: {
  rawIdeaOrOutline: string;
  language: ScriptLanguageCode;
  genreSlug: string;
  targetBeatCount: number;
  dna?: SixteenLayerVideoDna | null;
}): string {
  const family = resolveGenreGrammarFamily(params.genreSlug);
  const grammar = GENRE_NARRATIVE_GRAMMARS[family];
  const langLabel = params.language === "vi" ? "Vietnamese (Tiếng Việt)" : "English";
  const sys =
    params.language === "vi" ? grammar.systemInstructionVi : grammar.systemInstructionEn;
  const hookSec = params.dna?.narrative.params.hookDeadlineSec ?? 3.0;
  const prohibited = [
    ...(params.dna?.content.prohibitedCharacteristics ?? []),
    ...(params.dna?.narrative.prohibitedCharacteristics ?? []),
  ].join("; ");

  return [
    `You are MoonReel's Genre-Specific Screenwriter.`,
    `Genre Family: ${family} (genreSlug=${params.genreSlug}).`,
    `Mandatory Output Language: ${langLabel} ONLY. Maintain 100% language consistency.`,
    `Genre Direction: ${sys}`,
    `Opening Hook Deadline: <= ${hookSec}s. Target Beat Count: ${params.targetBeatCount}.`,
    prohibited ? `Strictly Prohibited: ${prohibited}.` : "",
    `Source Brief / Outline:\n${params.rawIdeaOrOutline.trim()}`,
    `Return ONLY valid JSON matching: {"language":"${params.language}","beats":[{"beatRole":"string","narration":"string","visualDirection":"string"}]} with exactly ${params.targetBeatCount} beats.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Synchronous genre-and-language-consistent script validator/expander (preserves backward-compatible
 * sync signature for `validateOrExpandScript` while eliminating generic explainer boilerplate and
 * guaranteeing 0-byte mutation on locked scripts!).
 */
export function validateOrExpandScriptSync(input: {
  rawText: string;
  inputLevel: ScriptInputLevel;
  isScriptLocked: boolean;
  language: string;
  genreSlug: string;
  targetBeatCount?: number;
}): string {
  // HARD INVARIANT: Locked scripts are NEVER trimmed, normalized, truncated, or rewritten!
  if (input.isScriptLocked) {
    return input.rawText;
  }

  const clean = input.rawText.trim();
  const explicitLines = extractExactScriptLines(clean);
  // Preserve multi-line user scripts of any length (20 lines, 100 lines, etc.) intact!
  if (input.inputLevel === "L3_COMPLETE_SCRIPT" || explicitLines.length >= 4) {
    return clean;
  }

  const lang = detectConsistentScriptLanguage(clean, input.language);
  const family = resolveGenreGrammarFamily(input.genreSlug);
  const grammar = GENRE_NARRATIVE_GRAMMARS[family];

  if (input.inputLevel === "L1_ONE_LINER") {
    const count = Math.max(3, input.targetBeatCount ?? 4);
    const beats =
      lang === "vi"
        ? grammar.composeStructuredBeatsVi(clean, count)
        : grammar.composeStructuredBeatsEn(clean, count);
    assertScriptLanguageConsistency(beats, lang);
    return beats.join("\n");
  }

  // L2_OUTLINE: clean bullet markers while keeping every user point in its original language
  const normalized = explicitLines.map((l) => {
    const stripped = l.replace(/^[-*•]+\s*/, "").trim();
    return /[.!?。！？]$/.test(stripped) ? stripped : `${stripped}.`;
  });
  assertScriptLanguageConsistency(normalized, lang);
  return normalized.join("\n");
}

/**
 * Asynchronous Configurable Real LLM-Assisted Script Generation Workflow (``):
 * - Uses injected `llmAdapter`, global `setConfiguredScriptLlmAdapter()`, `gatewayChat` (when configured),
 *   or `getProvider().chat` (when `allowLiveProviderChat` is authorized).
 * - Never touches locked scripts (`isScriptLocked === true`).
 * - Falls back cleanly to genre-authentic bilingual structured grammar when running offline without live LLM credentials.
 */
export async function generateOrExpandScriptWithLlm(input: {
  rawText: string;
  inputLevel: ScriptInputLevel;
  isScriptLocked: boolean;
  language: string;
  genreSlug: string;
  dna?: SixteenLayerVideoDna | null;
  targetBeatCount?: number;
  llmAdapter?: ScriptLlmAdapter | null;
  allowLiveProviderChat?: boolean;
}): Promise<{
  scriptText: string;
  lines: string[];
  language: ScriptLanguageCode;
  genreFamily: GenreGrammarFamily;
  generationSource: "LOCKED_VERBATIM" | "USER_COMPLETE_SCRIPT" | "CONFIGURED_LLM" | "GENRE_GRAMMAR_OFFLINE";
}> {
  const lang = detectConsistentScriptLanguage(input.rawText, input.language);
  const genreFamily = resolveGenreGrammarFamily(input.genreSlug);

  if (input.isScriptLocked) {
    const lines = extractExactScriptLines(input.rawText);
    return {
      scriptText: input.rawText,
      lines,
      language: lang,
      genreFamily,
      generationSource: "LOCKED_VERBATIM",
    };
  }

  const rawLines = extractExactScriptLines(input.rawText);
  if (
    (input.inputLevel === "L3_COMPLETE_SCRIPT" || rawLines.length >= 4) &&
    (!input.targetBeatCount || rawLines.length >= input.targetBeatCount)
  ) {
    return {
      scriptText: input.rawText.trim(),
      lines: rawLines,
      language: lang,
      genreFamily,
      generationSource: "USER_COMPLETE_SCRIPT",
    };
  }

  const targetBeats = Math.max(
    2,
    input.targetBeatCount ??
      (rawLines.length >= 2 ? rawLines.length : (input.dna?.narrative.params.beatStructure.length ?? 4)),
  );

  const activeLlm: ScriptLlmAdapter | null =
    input.llmAdapter ??
    globalScriptLlmOverride ??
    (gatewayConfigured()
      ? gatewayChat
      : input.allowLiveProviderChat
        ? (p: string) => getProvider().chat(p)
        : null);

  if (activeLlm) {
    const prompt = buildGenreAwareLlmScriptPrompt({
      rawIdeaOrOutline: input.rawText,
      language: lang,
      genreSlug: input.genreSlug,
      targetBeatCount: targetBeats,
      dna: input.dna,
    });
    const rawReply = await activeLlm(prompt);
    let parsed: z.infer<typeof llmExpandedBeatsSchema>;
    try {
      parsed = parseReply(rawReply, llmExpandedBeatsSchema);
    } catch (err) {
      const repairPrompt = `Fix the following invalid JSON so it strictly matches {"language":"${lang}","beats":[{"beatRole":"string","narration":"string"}]} with ${targetBeats} beats in ${lang === "vi" ? "Vietnamese" : "English"}:\nError: ${err instanceof Error ? err.message : String(err)}\nRaw:\n${rawReply}`;
      parsed = parseReply(await activeLlm(repairPrompt), llmExpandedBeatsSchema);
    }
    const lines = parsed.beats.map((b) => b.narration.trim()).filter(Boolean);
    assertScriptLanguageConsistency(lines, lang);
    return {
      scriptText: lines.join("\n"),
      lines,
      language: lang,
      genreFamily,
      generationSource: "CONFIGURED_LLM",
    };
  }

  // Offline / no live LLM configured: use genre-specific bilingual narrative grammar (zero generic explainer boilerplate!)
  const grammar = GENRE_NARRATIVE_GRAMMARS[genreFamily];
  const lines =
    rawLines.length >= 2 && !input.targetBeatCount
      ? rawLines.map((l) => (/[.!?。！？]$/.test(l) ? l : `${l}.`))
      : lang === "vi"
        ? grammar.composeStructuredBeatsVi(input.rawText, targetBeats)
        : grammar.composeStructuredBeatsEn(input.rawText, targetBeats);

  assertScriptLanguageConsistency(lines, lang);
  return {
    scriptText: lines.join("\n"),
    lines,
    language: lang,
    genreFamily,
    generationSource: "GENRE_GRAMMAR_OFFLINE",
  };
}
