/**
 * B3 (build plan 2026-12-05, thread redo-part): the record of the last "Redo this part" on the final concept
 * (orchestration.concept.partRedo). The server work lives in server/concept-part.ts; this is shared with the UI.
 */
export interface Pin { x: number; y: number }
export interface PartNote { asset: string; note: string; pin: Pin | null }
export interface PartRedo {
  status: 'running' | 'done' | 'failed';
  /** the final version the notes were written on, and the new version (null until it is made) */
  from: number;
  to: number | null;
  parts: string[];
  notes: PartNote[];
  at: number;
  error: string | null;
}
