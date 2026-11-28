import type {
  AnnotationKind,
  CompanionAction,
  ParaRole,
} from "../../../utils/aiReading/readingMarks";
import type { GoalLevel } from "../../../utils/aiReading/chapterReflection";

/** 文案 key（en.json / zh-CN.json） */
export const KIND_LABEL_KEYS: Record<AnnotationKind, string> = {
  term: "Term",
  idea: "Core idea",
  hard: "Hard part",
};

export const ROLE_LABEL_KEYS: Record<ParaRole, string> = {
  claim: "Claim",
  reason: "Reasoning",
  evidence: "Example / evidence",
  setup: "Setup",
};

export const ACTION_LABEL_KEYS: Record<CompanionAction, string> = {
  assist: "Reading aid",
  relate: "Knowledge links",
  further: "Further reading",
};

export const LEVEL_LABEL_KEYS: Record<GoalLevel, string> = {
  answered: "Answered",
  partial: "Partly answered",
  none: "Not covered",
};
