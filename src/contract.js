// Sides describe the direction of the saved hop, including for events.
// A citation on each side can support different observations about an operation.
export function contractEvidenceLabel(record) {
  const sides = record.contractSides;
  if (!sides) return '';
  if (sides.source && sides.target) return 'Both sides cited';
  if (record.type === 'api') return sides.source ? 'Client expectation only' : 'Provider evidence only';
  return sides.source ? 'Source evidence only' : 'Target evidence only';
}
