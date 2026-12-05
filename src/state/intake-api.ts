// Contract between the intake server routes (server/intake.ts) and the intake screen (src/glass/Intake.tsx).
// Types only. Routes live under /api/production/ like the rest of the bridge:
//   GET  /api/production/intake                  -> IntakeListReply
//   GET  /api/production/intake/<order>          -> IntakeDetailReply
//   POST /api/production/intake/<order>/confirm  (body IntakeConfirmBody) -> IntakeConfirmReply
// Errors on any route: HTTP 4xx/5xx with IntakeErrorReply (a plain sentence the screen can show).
import type { IntakeMapping, IntakePacket, SourceKind } from './intake';
import type { IntakePick } from './intake-pick';
import type { EngineId } from './engines';
import type { Ratio, RefRole } from './flow';
import type { JobSettings } from './job-settings';

export interface IntakeListItem {
  order: string;
  clientAlias: string;
  item: { portalName: string; quantity: number };
  readAt: string;
  by: SourceKind;
  /** false when intake.json is missing or fails validateIntakePacket; `error` says why */
  valid: boolean;
  error?: string;
}

export interface IntakeListReply { packets: IntakeListItem[] }

export interface IntakeDetailReply {
  packet: IntakePacket;
  /** mapIntakePacket(packet) with no designer choice yet */
  mapping: IntakeMapping;
  /** proposeIntake over the composed brief, platform and item */
  proposal: IntakePick;
  /** packet picture file ("refs/…") -> data URL, only for pictures that passed the type and size checks */
  images: Record<string, string>;
}

export interface IntakeConfirmBody {
  styleId: string | null;
  ratio: Ratio;
  engine: EngineId;
  /** the designer's confirmed canvas; null = leave canvas unset */
  canvas: { width: number; height: number } | null;
  /** packet picture files the job should use, main reference first (max MAX_JOB_REFS), each with its role */
  references: Array<{ file: string; role: RefRole }>;
  /** optional overrides of the mapped settings (palette, fonts, exactText…) */
  settings?: Partial<JobSettings>;
  /**
   * optional: the part of a multi-item order this job makes (3-500 characters), e.g. "Only the 3 hype emotes".
   * It leads the brief as the designer's scope; the rest of the order stays as context only.
   */
  subset?: string | null;
  /**
   * the designer's tick: an existing film / TV / game / anime character (fan art), drawn by the designer on the
   * hand-made route (owner rule 2026-12-05). Pre-ticked when the brief or the chosen part names one; not sent = detected.
   */
  existingCharacter?: boolean;
}

export interface IntakeConfirmReply { jobId: string }

export interface IntakeErrorReply { error: string }
