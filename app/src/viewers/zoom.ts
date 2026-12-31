const STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.8, 0.9, 1, 1.5, 2, 3, 5, 7, 10, 15, 20];

/** The next step above or below, also from a size in between. */
export function nextZoom(scale: number, step: 1 | -1): number {
  const next =
    step === 1
      ? STEPS.find((one) => one > scale + 0.001)
      : STEPS.findLast((one) => one < scale - 0.001);
  return next ?? scale;
}
