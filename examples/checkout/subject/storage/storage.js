const receipts = new Map();

export function submitOrder(order) {
  if (!order?.id) throw new TypeError('An order ID is required');
  const saved = { id: order.id, total: order.total };
  receipts.set(order.id, saved);
  return saved;
}

export function readReceipt(id) {
  return receipts.get(id) ?? null;
}
