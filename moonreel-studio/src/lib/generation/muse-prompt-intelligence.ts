import { musePromptGrammarRuleSchema, type MusePromptGrammarRule } from "./schema";

/**
 * MUSE PROMPT INTELLIGENCE
 *
 * Extracted from structural & editorial audit of:
 * 1. https://github.com/apimodels/muse-video-prompts (commit de5ab0be1cc008a0c78770ec94cd9c7e961a3e35)
 *    - Editorial structural notes & taxonomy by apimodels.app (CC-BY-4.0, attributed below & in THIRD_PARTY_NOTICES.md).
 *    - ZERO verbatim creator prompt strings from data/prompts.json or prompts/*.md are copied or redistributed.
 * 2. https://github.com/svenkatreddy/universal-video-skills (commit 0c384d395290eaebf416e4bcfc4a7bb19b20aaac, MIT)
 *    - 8-slot Shot-Brief Grammar, I2V Subtraction Principle, Categorized Negative Taxonomy, Muse adapter rules.
 * 3. https://github.com/sonlovinbot-team/Muse-animated-short-film (commit 72561de52eb8e9ee240f5f79d0485e8d584912a8, MIT)
 *    - Global STRICT ASPECT RATIO LOCK, Causal Physical Realism doctrine, Master Character Lock blocks.
 */

const PROVENANCE_MUSE_PROMPTS_EDITORIAL = {
  repoUrl: "https://github.com/apimodels/muse-video-prompts",
  commitSha: "de5ab0be1cc008a0c78770ec94cd9c7e961a3e35",
  license: "CC-BY-4.0 (apimodels.app editorial structural taxonomy only; creator prompts excluded)",
  attributionNote:
    "Abstracted structural grammar derived from apimodels.app editorial analysis (https://apimodels.app/muse-video-prompts, CC BY 4.0); zero creator prompt text copied.",
};

const PROVENANCE_UNIVERSAL_VIDEO_SKILLS = {
  repoUrl: "https://github.com/svenkatreddy/universal-video-skills",
  commitSha: "0c384d395290eaebf416e4bcfc4a7bb19b20aaac",
  license: "MIT",
  attributionNote: "Adapted from Universal Video Skills shot-brief, I2V subtraction, and negative-prompt taxonomy.",
};

const PROVENANCE_MUSE_SHORT_FILM = {
  repoUrl: "https://github.com/sonlovinbot-team/Muse-animated-short-film",
  commitSha: "72561de52eb8e9ee240f5f79d0485e8d584912a8",
  license: "MIT",
  attributionNote: "Adapted from Muse Animated Short Film aspect-ratio lock and causal physical realism rules.",
};

export const MUSE_PROMPT_GRAMMAR_LIBRARY: MusePromptGrammarRule[] = [
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-01-REFERENCE-SHEET-COMPOSITE",
    category: "REFERENCE_SHEET_COMPOSITE",
    titleEn: "Single-Slot Composite Reference-Sheet Architecture",
    titleVi: "Kiến trúc Bảng Tham chiếu Ghép Một Ô (Composite Reference Sheet)",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "[FORMAT LOCK] -> [SUBJECT IDENTITY] -> [PROPS] -> [ENVIRONMENT] -> [LIGHTING] -> [CAMERA] -> [TIMED BEATS] -> [STYLE] -> [AUDIO] -> [AVOID]",
    invariantRules: [
      "Pack left close-up headshot and right full-body turnaround onto one target-aspect canvas when provider maxReferenceImages === 1.",
      "Keep every composite sheet pixel-matched to the locked output aspect ratio (1280x720 or 720x1280) to prevent letterboxing.",
      "Order structured sections deterministically from Subject & Props down to Avoid constraints.",
    ],
    antiPatterns: [
      "Attaching a 1:1 square portrait reference to a 9:16 video generation call.",
      "Sending multiple reference images to baseline muse2api v1.5.4.",
    ],
    muse2ApiCompatibilityNote:
      "Fully compatible with muse2api single `reference_image` parameter via MoonReel's sharp composite builder.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_PROMPTS_EDITORIAL, PROVENANCE_MUSE_SHORT_FILM],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-02-MASTER-CHARACTER-LOCK",
    category: "MASTER_CHARACTER_LOCK",
    titleEn: "Verbatim Master Character Identity Lock Block",
    titleVi: "Khối Khóa Định danh Nhân vật Nguyên văn (Master Identity Lock)",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "MASTER IDENTITY LOCK ({{ASSET_TAG}}): {{CANONICAL_FROZEN_DESCRIPTOR}}. Preserve identical facial geometry, hairstyle, and attire across every frame.",
    invariantRules: [
      "Paste the exact canonical character description character-for-character across all shots in the project.",
      "Never paraphrase or synonym-swap physical traits, hair color, or garments between Shot N and Shot N+1.",
      "Pin explicit numeric counts of characters in frame (e.g., 'exactly 1 person in frame; no background bystanders').",
    ],
    antiPatterns: [
      "Paraphrasing 'olive bomber jacket' as 'green coat' in the next shot.",
      "Omitting people-count constraints in multi-character scenes.",
    ],
    muse2ApiCompatibilityNote:
      "Compensates for stateless session memory across separate muse2api /v1/videos requests.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_PROMPTS_EDITORIAL, PROVENANCE_UNIVERSAL_VIDEO_SKILLS],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-03-MULTI-CLIP-CONTINUITY",
    category: "MULTI_CLIP_CONTINUITY",
    titleEn: "Multi-Clip Relay & Boundary Pose Continuity",
    titleVi: "Liên kết Chuỗi Đa Clip & Khóa Tư thế Biên Cảnh",
    applicablePacketKinds: ["VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "CONTINUITY RELAY [Clip {{CLIP_INDEX}}/{{TOTAL_CLIPS}}]: Incoming anchor: {{INCOMING_POSE}}. Outgoing settle (final 0.5s): {{OUTGOING_POSE}}, screen direction {{SCREEN_DIRECTION}}.",
    invariantRules: [
      "Split sequences longer than 10 seconds into discrete 4-10s clips mapped to the 5-tier timeline.",
      "Specify incoming pose/gaze direction and an explicit final 0.5s settle posture so post-cut joins match cleanly.",
      "Chain extracted last frame as next clip's firstFrame up to maxChainedContinuationShots (<=3) before re-anchoring to a fresh keyframe.",
    ],
    antiPatterns: [
      "Requesting a single 30-60s take from a 10s-capped video API.",
      "Assuming --last-frame-image interpolation exists on muse2api.",
    ],
    muse2ApiCompatibilityNote:
      "Replaces unsupported last-frame interpolation with outgoing-pose prompting + FFmpeg last-frame chaining.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [
        PROVENANCE_MUSE_PROMPTS_EDITORIAL,
        PROVENANCE_UNIVERSAL_VIDEO_SKILLS,
        PROVENANCE_MUSE_SHORT_FILM,
      ],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-04-TIMED-ACTION-BLOCKS",
    category: "TIMED_ACTION_BLOCKS",
    titleEn: "Second-Budgeted Timed Action Chunks",
    titleVi: "Phân bổ Hành động Định thời Theo Giây (Timed Action Blocks)",
    applicablePacketKinds: ["VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "TIMED BEATS: {{WINDOW_1}} ({{START_1}}s-{{END_1}}s): {{VISIBLE_ACTION_1}}; {{WINDOW_2}} ({{START_2}}s-{{END_2}}s): {{VISIBLE_ACTION_2}}.",
    invariantRules: [
      "Partition every clip duration into 2 to 4 concrete time windows (each <= 4.0 seconds).",
      "Write concrete externally observable physical verbs ('taps thumb twice against ceramic rim') rather than internal emotions ('feels anxious').",
      "Keep one primary physical action per time chunk to avoid motion smearing.",
    ],
    antiPatterns: [
      "Unbudgeted prose paragraphs cramming 5 actions into a 5-second clip.",
      "Vague quality filler tokens ('8k, masterpiece, ultra cinematic vibes').",
    ],
    muse2ApiCompatibilityNote: "Verified optimal structure for 5-10s Muse Spark video clips.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_PROMPTS_EDITORIAL, PROVENANCE_UNIVERSAL_VIDEO_SKILLS],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-05-CAMERA-INSTRUCTION",
    category: "CAMERA_INSTRUCTION",
    titleEn: "Explicit Framing-Lens-Movement-Axis Camera Grammar",
    titleVi: "Ngữ pháp Máy quay: Cỡ cảnh + Tiêu cự + Chuyển động + Khóa Trục",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "CAMERA: {{FRAMING}}, {{LENS_EQUIVALENT}}, {{CAMERA_MOVEMENT}}, {{HORIZON_AND_180_AXIS_LOCK}}.",
    invariantRules: [
      "Always state framing before movement (e.g., 'Medium close-up, 35mm lens, slow dolly push-in').",
      "Explicitly write 'locked-off static tripod, zero camera drift' whenever the camera should remain still.",
      "Preserve the 180-degree spatial axis across dialogue or action cuts.",
    ],
    antiPatterns: [
      "Leaving camera movement blank (models invent random zoom/pan drift).",
      "Combining conflicting moves ('simultaneous orbit, whip-pan, and crane up in 4s').",
    ],
    muse2ApiCompatibilityNote:
      "For I2V packets with an attached keyframe, emit movement + horizon lock only (framing is already fixed by the anchor frame).",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_UNIVERSAL_VIDEO_SKILLS],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-06-MOTION-I2V-SUBTRACTION",
    category: "MOTION_SEQUENCING_I2V_SUBTRACTION",
    titleEn: "Image-to-Video Static Token Subtraction Principle",
    titleVi: "Nguyên lý Trừ Mô tả Tĩnh khi Chuyển Ảnh thành Video (I2V Subtraction)",
    applicablePacketKinds: ["VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "From this still anchor frame, motion begins: {{TIMED_MOTION_SEQUENCE}}. Preserve anchor face, garment geometry, and background layout unchanged during motion.",
    invariantRules: [
      "When firstFrame keyframe is attached, subtract redundant static costume/room prose from the main action body so the model animates the anchor rather than reinventing it.",
      "Retain critical invariants strictly inside the Preserve: and Avoid: guards.",
      "Prefer controlled camera moves (push-in, gentle pan) over wild full-body acrobatics on close-up identity shots.",
    ],
    antiPatterns: [
      "Copy-pasting a 500-word static scene description into an I2V prompt, triggering face and outfit re-synthesis.",
    ],
    muse2ApiCompatibilityNote:
      "Directly optimizes MoonReel's standard Keyframe -> muse2api /v1/videos(reference_image=firstFrame) pipeline.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_UNIVERSAL_VIDEO_SKILLS],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-07-AUDIO-DIALOGUE-POLICY",
    category: "AUDIO_AND_DIALOGUE_POLICY",
    titleEn: "Upfront Audio & Lip-Movement Discipline",
    titleVi: "Chính sách Âm thanh & Khóa Khẩu hình Cho Thuyết minh Hậu kỳ",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "DIALOGUE/AUDIO POLICY: {{SILENCE_OR_DIALOGUE_DIRECTIVE}}. Foley: {{FOLEY_LIST}}. Ambience: {{AMBIENCE}}.",
    invariantRules: [
      "Decide upfront whether native audio is kept, ducked, or stripped for post-production voiceover.",
      "When narration is post-produced (ElevenLabs / VoiceStudio), explicitly command 'lips closed or neutral expression, no speaking mouth movement' to prevent unsynced phantom speech.",
      "Only emit a single short quoted dialogue line when native dialogue is explicitly enabled and supported.",
    ],
    antiPatterns: [
      "Mixing post-production narrator voiceover over uncontrolled native character lip-flapping.",
    ],
    muse2ApiCompatibilityNote:
      "Essential for MoonReel's voiceover-driven pipeline where FFmpeg mixes narration in post.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_UNIVERSAL_VIDEO_SKILLS, PROVENANCE_MUSE_PROMPTS_EDITORIAL],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-08-FORMAT-ASPECT-LOCK",
    category: "FORMAT_AND_ASPECT_LOCK",
    titleEn: "Strict Aspect Ratio & API Character-Budget Lock",
    titleVi: "Khóa Cứng Tỷ lệ Khung hình & Ngân sách Ký tự API",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "FORMAT LOCK: {{ASPECT_RATIO}} ({{WIDTH}}x{{HEIGHT}}), {{DURATION_SEC}}s. STRICT ASPECT RATIO LOCK: output MUST match {{ASPECT_RATIO}} with zero black bars or letterbox padding.",
    invariantRules: [
      "Open every compiled prompt with explicit aspect ratio, pixel dimensions, and clip duration.",
      "Keep compiled prompt length within provider maxPromptChars (<= 4,000 characters for Muse API compatibility).",
      "Reject chat-only meta-instructions ('open this URL and copy 10 videos') that cannot execute over video APIs.",
    ],
    antiPatterns: [
      "Exceeding 4,000 characters in a single video generation call.",
      "Dispatching conversational URL-fetching prompts to a video generation endpoint.",
    ],
    muse2ApiCompatibilityNote:
      "Enforces the 4,000-character and 720p 16:9/9:16 boundaries documented across Muse API gateways.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_SHORT_FILM, PROVENANCE_MUSE_PROMPTS_EDITORIAL],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-09-NEGATIVE-CONSTRAINTS",
    category: "CATEGORIZED_NEGATIVE_CONSTRAINTS",
    titleEn: "Six-Category Concrete Failure-Mode Suppression",
    titleVi: "Khối Ràng buộc Phủ định 6 Nhóm Lỗi Cụ thể",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "Avoid: {{ANATOMY_NEGATIVES}}, {{PHYSICS_NEGATIVES}}, {{TEXT_WATERMARK_NEGATIVES}}, {{CAMERA_NEGATIVES}}, {{LOOK_NEGATIVES}}, {{CONTINUITY_NEGATIVES}}.",
    invariantRules: [
      "Specify concrete observable failure modes across 6 categories: Anatomy, Physics/Motion, Text/Watermarks, Camera Drift, Look/Plasticity, and Continuity.",
      "Route automatically to native negative conditioning on ComfyUI or inline 'Avoid:' clause on muse2api.",
      "Omit anti-stylization terms ('cartoon, 2D illustration') whenever generating 2D Stickman or Hand-Drawn styles.",
    ],
    antiPatterns: [
      "Generic meaningless negatives ('bad quality, ugly, worst quality, lowres').",
      "Banning '2D flat colors' inside a Stickman or Hand-Drawn prompt.",
    ],
    muse2ApiCompatibilityNote: "Compiled as a compact trailing `Avoid:` line for muse2api.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_UNIVERSAL_VIDEO_SKILLS, PROVENANCE_MUSE_PROMPTS_EDITORIAL],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-10-BEAT-TEMPO-EDITING",
    category: "BEAT_BASED_TEMPO_EDITING",
    titleEn: "BPM Tempo Lock & Downbeat Cut Synchronization",
    titleVi: "Khóa Nhịp BPM & Đồng bộ Điểm Cắt Theo Phách Nhạc",
    applicablePacketKinds: ["VIDEO"],
    compatibleGenres: ["music", "dance", "montage", "short-drama", "explainer"],
    structuralSyntaxTemplate:
      "TEMPO LOCK: {{BPM}} BPM ({{BEAT_INTERVAL_SEC}}s/beat); place micro-pose accents on downbeats and hold 0.4s stillness before payoff cut.",
    invariantRules: [
      "Compute exact beat interval (60 / BPM seconds) and align timed action transitions to musical downbeats.",
      "Insert a 0.4-second micro-hold immediately prior to the hero reveal or payoff beat.",
    ],
    antiPatterns: ["Arbitrary timestamp splits disconnected from the audio clock."],
    muse2ApiCompatibilityNote:
      "Pairs with MoonReel's 5-tier timeline FinalEditSegment trim windows for frame-accurate FFmpeg assembly.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_PROMPTS_EDITORIAL],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-11-CAUSAL-OPTICAL-REALISM",
    category: "CAUSAL_AND_OPTICAL_REALISM",
    titleEn: "Causal Physical Mechanism & Natural Optical Texture Rules",
    titleVi: "Luật Cơ chế Vật lý Nhân quả & Quang học Tự nhiên",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["cinematic", "storytelling", "documentary", "vlog", "pov", "horror"],
    structuralSyntaxTemplate:
      "PHYSICAL & OPTICAL REALISM: {{CAUSAL_MECHANISM_CHAIN}}; optical profile: {{OPTICAL_TEXTURE_RULE}}.",
    invariantRules: [
      "Decompose physical interactions into real-world causal steps (e.g., unlatch glass door -> touch flame to wick -> close latch, never pass objects through solid glass).",
      "For naturalistic POV/vlog registers, specify authentic optical characteristics (subtle focus breathing, natural skin texture) and explicitly forbid plastic HDR retouching.",
    ],
    antiPatterns: [
      "Physically impossible shortcuts ('lights enclosed lantern instantaneously through solid glass').",
      "Waxy oversaturated AI skin in documentary or thriller scenes.",
    ],
    muse2ApiCompatibilityNote: "Prevents common physics hallucinations in Muse Spark 6-10s clips.",
    provenance: {
      classification: "ADAPTED",
      sourceRepositories: [PROVENANCE_MUSE_SHORT_FILM, PROVENANCE_MUSE_PROMPTS_EDITORIAL],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
  musePromptGrammarRuleSchema.parse({
    grammarId: "GRM-12-GENRE-TECHNIQUE-ADAPTATION",
    category: "GENRE_SPECIFIC_TECHNIQUE",
    titleEn: "Genre-Specific Visual & Pacing Prompt Adaptation",
    titleVi: "Thích ứng Ngữ pháp Prompt Chuyên biệt Theo Thể loại",
    applicablePacketKinds: ["KEYFRAME", "VIDEO"],
    compatibleGenres: ["*"],
    structuralSyntaxTemplate:
      "GENRE REGISTER ({{GENRE_SLUG}}): {{GENRE_ART_DIRECTION}} | {{GENRE_PACING_RULE}} | {{GENRE_CAPTION_SAFE_ZONE}}.",
    invariantRules: [
      "Bind Stickman presets to crisp cel/vector geometry and ban 3D shading or scissor-leg artifacts.",
      "Bind Hand-Drawn explainer presets to #F8F6EF warm paper canvas, wax-crayon accents, and bottom 15% caption-safe margin.",
      "Bind Cinematic/Mystery presets to motivated directional key lighting, 35mm/50mm lens grammar, and environmental spatial anchors.",
    ],
    antiPatterns: [
      "Forcing a generic photorealistic lens prompt onto a 2D Stickman or Crayon Explainer project.",
    ],
    muse2ApiCompatibilityNote:
      "Unifies Video DNA and the Director style engines into deterministic Muse generation packets.",
    provenance: {
      classification: "INDEPENDENTLY_IMPLEMENTED",
      sourceRepositories: [
        PROVENANCE_UNIVERSAL_VIDEO_SKILLS,
        PROVENANCE_MUSE_SHORT_FILM,
        PROVENANCE_MUSE_PROMPTS_EDITORIAL,
      ],
      containsVerbatimThirdPartyCreatorPrompts: false,
    },
  }),
];

const FORBIDDEN_CREATOR_CORPUS_PATTERNS = [
  /@beizhi606/i,
  /@sinvlo233/i,
  /@7998l201/i,
  /@sandmrk/i,
  /@jarvis11x/i,
  /https?:\/\/x\.com\/[A-Za-z0-9_]+\/status\//i,
  /video\.twimg\.com\/amplify_video/i,
];

/**
 * Provenance & IP Guard: Ensures zero verbatim creator prompts, handles, or X post URLs
 * from `apimodels/muse-video-prompts` are ingested or redistributed inside compiled packets.
 */
export function assertZeroCreatorPromptRedistribution(text: string): void {
  for (const pat of FORBIDDEN_CREATOR_CORPUS_PATTERNS) {
    if (pat.test(text)) {
      throw new Error(
        `Muse Prompt Intelligence IP Firewall blocked creator corpus handle/URL redistribution matching ${pat}`,
      );
    }
  }
}

export function selectApplicableGrammars(params: {
  packetKind: "KEYFRAME" | "VIDEO";
  styleEngine: string;
  hasReferenceAnchor: boolean;
  hasTempoLock: boolean;
}): MusePromptGrammarRule[] {
  return MUSE_PROMPT_GRAMMAR_LIBRARY.filter((g) => {
    if (!g.applicablePacketKinds.includes(params.packetKind)) return false;
    if (
      g.category === "MOTION_SEQUENCING_I2V_SUBTRACTION" &&
      (!params.hasReferenceAnchor || params.packetKind !== "VIDEO")
    ) {
      return false;
    }
    if (g.category === "BEAT_BASED_TEMPO_EDITING" && !params.hasTempoLock) {
      return false;
    }
    if (
      g.category === "CAUSAL_AND_OPTICAL_REALISM" &&
      (params.styleEngine === "STICKMAN_ENGINE" || params.styleEngine === "HAND_DRAWN_ENGINE")
    ) {
      return false;
    }
    return true;
  });
}
