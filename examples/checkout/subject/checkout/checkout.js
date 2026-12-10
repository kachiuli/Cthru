import { submitOrder } from '../storage/storage.js';
import { readReceipt } from '../storage/storage.js';

export function checkout(order) {
  return submitOrder(order);
}

export function receipt(id) {
  return readReceipt(id);
}
