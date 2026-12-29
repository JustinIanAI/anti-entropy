import {
  AMBIGUOUS_OBLIGATIONS_MAX_BYTES,
  type AmbiguousObligation,
} from "@seg/core";

export type ObligationKind = "goal_drift" | "cross_stack_dual_implementation" | "legal_variant";

export interface ObligationCandidate {
  obligation_id: string;
  kind: ObligationKind;
  locators: readonly string[];
  slice: string;
  question?: string;
}

export interface PackAmbiguousObligationsInput {
  goal?: string;
  candidates: readonly ObligationCandidate[];
}

export interface PackedAmbiguousObligations {
  obligations: AmbiguousObligation[];
  not_measured: string[];
}

const PRIORITY: Record<ObligationKind, number> = {
  goal_drift: 0,
  cross_stack_dual_implementation: 1,
  legal_variant: 2,
};

const TREE_NODES: Record<ObligationKind, string> = {
  goal_drift: "L1.scope-goal-alignment",
  cross_stack_dual_implementation: "L1.variant-or-duplicate",
  legal_variant: "L1.variant-or-duplicate",
};
const METADATA_RESERVE_BYTES = 2_048;

function question(candidate: ObligationCandidate): string {
  if (candidate.question) return candidate.question;
  if (candidate.kind === "goal_drift") {
    return "Does this change directly serve the declared PR goal, or should the unrelated scope be split?";
  }
  if (candidate.kind === "cross_stack_dual_implementation") {
    return "Are these implementations an entropy-increasing parallel stack or a net-reducing migration that must retain compatibility?";
  }
  return "Is this a justified platform or runtime variant with an explicit convergence boundary?";
}

export function packAmbiguousObligations(
  input: PackAmbiguousObligationsInput,
): PackedAmbiguousObligations {
  const goal = input.goal?.trim();
  const goalCheck = goal
    ? `Confirm that every hunk serves the declared PR goal: ${goal}`
    : "Confirm that the change remains within the declared PR goal and contract boundary.";
  const candidates = [...input.candidates].sort((left, right) =>
    PRIORITY[left.kind] - PRIORITY[right.kind]
    || left.obligation_id.localeCompare(right.obligation_id));
  const accepted: AmbiguousObligation[] = [];
  const excluded = new Set<string>();
  let usedSliceBytes = 0;

  for (const candidate of candidates) {
    const sliceBytes = Buffer.byteLength(candidate.slice, "utf8");
    if (sliceBytes < 1 || sliceBytes > AMBIGUOUS_OBLIGATIONS_MAX_BYTES
      || usedSliceBytes + sliceBytes + METADATA_RESERVE_BYTES > AMBIGUOUS_OBLIGATIONS_MAX_BYTES) {
      excluded.add(candidate.obligation_id);
      continue;
    }
    const obligation: AmbiguousObligation = {
      obligation_id: candidate.obligation_id,
      tree_node_id: TREE_NODES[candidate.kind],
      question_for_host_llm: question(candidate),
      goal_alignment_check: goalCheck,
      slice_bytes: sliceBytes,
      candidate_locators: [...new Set(candidate.locators)].sort(),
    };
    const candidateArray = [...accepted, obligation];
    if (Buffer.byteLength(JSON.stringify(candidateArray), "utf8") > AMBIGUOUS_OBLIGATIONS_MAX_BYTES) {
      excluded.add(candidate.obligation_id);
      continue;
    }
    accepted.push(obligation);
    usedSliceBytes += sliceBytes;
  }

  return {
    obligations: accepted,
    not_measured: [...excluded].sort().map((id) => `ambiguous_obligation_excluded:${id}`),
  };
}
