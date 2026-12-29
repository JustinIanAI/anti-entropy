import type { NormalizedLabels } from "./evaluation-manifest.js";
import type { NormalizedPrediction } from "./evaluation-predictions.js";

export function evaluateRoots(prediction: NormalizedPrediction, labels: NormalizedLabels) {
  const expectedGroup = new Map<string, number>();
  labels.rootGroups.forEach((group, index) => group.forEach((symptom) => expectedGroup.set(symptom, index)));
  let expectedPairs = 0;
  let correctPairs = 0;
  for (const group of labels.rootGroups) {
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        expectedPairs += 1;
        const together = prediction.rootGroups.some((root) =>
          root.symptomIds.includes(group[left]!) && root.symptomIds.includes(group[right]!));
        if (together) correctPairs += 1;
      }
    }
  }
  let wrongMerges = 0;
  for (const root of prediction.rootGroups) {
    for (let left = 0; left < root.symptomIds.length; left += 1) {
      for (let right = left + 1; right < root.symptomIds.length; right += 1) {
        const a = expectedGroup.get(root.symptomIds[left]!);
        const b = expectedGroup.get(root.symptomIds[right]!);
        if (a !== undefined && b !== undefined && a !== b) wrongMerges += 1;
      }
    }
  }
  return { expectedPairs, correctPairs, wrongMerges };
}

export function evaluatePreserve(prediction: NormalizedPrediction, labels: NormalizedLabels) {
  let missed = 0;
  let erased = 0;
  let preserved = 0;
  for (const id of labels.preserve) {
    const status = prediction.preserve.get(id);
    if (status === "erased") erased += 1;
    else if (status === undefined || status === "missed") missed += 1;
    else preserved += 1;
  }
  return { missed, erased, preserved };
}
