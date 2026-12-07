import { HttpError } from '../errors.js';
import {
  normalizeProductName,
  validateProductCreate,
  validateProductPatch,
} from '../validation.js';

function assertUniqueName(store, name, excludeId = null) {
  const key = normalizeProductName(name);
  const clash = store
    .listProducts()
    .find((product) => product.id !== excludeId && normalizeProductName(product.name) === key);

  if (clash) {
    throw new HttpError(409, 'PRODUCT_EXISTS', 'A product with that name already exists.', {
      name: 'Name already in use.',
    });
  }
}

export function createProductHandlers(store) {
  return {
    list(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, products: store.listProducts() });
    },

    async create(req, res) {
      const input = validateProductCreate(req.body);
      assertUniqueName(store, input.name);

      const product = await store.createProduct(input);
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ ok: true, product });
    },

    async update(req, res) {
      const existing = store.getProduct(req.params.id);
      if (!existing) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');

      const patch = validateProductPatch(req.body);
      if (patch.name !== undefined) assertUniqueName(store, patch.name, existing.id);

      const product = await store.updateProduct(existing.id, patch);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, product });
    },

    async remove(req, res) {
      const product = await store.deleteProduct(req.params.id);
      if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');

      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, productId: product.id });
    },
  };
}
