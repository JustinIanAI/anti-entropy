import type { DetectorOutcome } from "../contracts/types.js";

export interface DetectorRun<T> {
  detector_id: string;
  outcome: DetectorOutcome;
  findings: T[];
  error?: string;
}

export async function runDetectorSafely<T>(
  detectorId: string,
  detector: () => T[] | Promise<T[]>,
): Promise<DetectorRun<T>> {
  try {
    return { detector_id: detectorId, outcome: "fact", findings: await detector() };
  } catch (error) {
    return {
      detector_id: detectorId,
      outcome: "error",
      findings: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
