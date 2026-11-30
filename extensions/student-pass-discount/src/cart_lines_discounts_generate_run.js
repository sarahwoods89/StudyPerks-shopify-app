export function cartLinesDiscountsGenerateRun({ cart, discount }) {
  if (!cart.lines.length || cart.verification?.value !== "verified" || !discount.discountClasses.includes("ORDER")) {
    return { operations: [] };
  }
  const configuredPercentage = discount.percentage?.value;
  if (typeof configuredPercentage !== "string" || !/^\d{1,3}(?:\.\d+)?$/.test(configuredPercentage)) {
    return { operations: [] };
  }
  const percentage = Number(configuredPercentage);
  if (percentage <= 0 || percentage > 100) return { operations: [] };
  return {
    operations: [{
      orderDiscountsAdd: {
        candidates: [{
          message: "StudyPerks student discount",
          targets: [{ orderSubtotal: { excludedCartLineIds: [] } }],
          value: { percentage: { value: String(percentage) } },
        }],
        selectionStrategy: "FIRST",
      },
    }],
  };
}
