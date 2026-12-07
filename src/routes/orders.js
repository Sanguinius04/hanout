import { HttpError } from '../errors.js';
import { validateOrderPayload, validateStatusUpdate } from '../validation.js';

export function createOrderHandlers(store) {
  return {
    list(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, orders: store.listOrders() });
    },

    async create(req, res) {
      const payload = validateOrderPayload(req.body, store.listProducts());
      const { order, duplicate } = await store.createOrder(payload);

      res.setHeader('Cache-Control', 'no-store');
      res.status(duplicate ? 200 : 201).json({ ok: true, order, duplicate });
    },

    async updateStatus(req, res) {
      const status = validateStatusUpdate(req.body);
      const order = await store.updateOrderStatus(req.params.id, status);

      if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');

      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, order });
    },
  };
}
