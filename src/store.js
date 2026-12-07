import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';

const DB_VERSION = 1;

async function writeAtomic(filePath, contents) {
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempPath, contents, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, filePath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

/**
 * A deliberately small JSON-backed store.
 *
 * The entire dataset is held in memory, so reads are instant. Every mutation
 * is serialized through an atomic temp-file + rename write before it is
 * acknowledged. This is a good fit for a single-store MVP; swap this class for
 * SQLite/Postgres when you outgrow a few thousand orders.
 *
 * Emits: order.created, order.updated, product.created, product.updated,
 * product.deleted.
 */
export class Store extends EventEmitter {
  constructor({ dataDir }) {
    super();
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'db.json');
    this.data = null;
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });

    let raw;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.data = { version: DB_VERSION, orders: [], products: [] };
      await this.#persist();
      return this;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `Could not parse ${this.filePath}. Fix the JSON or restore a backup before starting.`,
      );
    }

    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.orders) ||
      !Array.isArray(parsed.products)
    ) {
      throw new Error(
        `Invalid database shape in ${this.filePath}. Expected { orders: [], products: [] }.`,
      );
    }

    if (parsed.version !== undefined && parsed.version !== DB_VERSION) {
      throw new Error(
        `Database version ${parsed.version} is not supported by this app (expected ${DB_VERSION}).`,
      );
    }

    this.data = {
      version: DB_VERSION,
      orders: parsed.orders,
      products: parsed.products,
    };

    // Newest orders first is the only order the dashboard expects.
    this.data.orders.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return this;
  }

  #persist() {
    const snapshot = JSON.stringify(this.data);
    const task = this.writeChain.then(() => writeAtomic(this.filePath, snapshot));
    // Keep the queue healthy even if a particular disk write fails.
    this.writeChain = task.catch(() => {});
    return task;
  }

  async close() {
    await this.writeChain;
  }

  listOrders() {
    return this.data.orders.slice();
  }

  findOrderByExternalId(externalId) {
    if (!externalId) return null;
    return this.data.orders.find((order) => order.externalId === externalId) ?? null;
  }

  async createOrder(input) {
    if (input.externalId) {
      const existing = this.findOrderByExternalId(input.externalId);
      if (existing) return { order: existing, duplicate: true };
    }

    const now = new Date().toISOString();
    const order = {
      id: `ord_${crypto.randomUUID()}`,
      externalId: input.externalId ?? null,
      customerName: input.customerName,
      phone: input.phone,
      wilaya: input.wilaya,
      wilayaCode: input.wilayaCode,
      productId: input.productId ?? null,
      product: input.product,
      unitPrice: input.unitPrice,
      quantity: input.quantity,
      total: input.total,
      source: input.source,
      notes: input.notes ?? null,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    this.data.orders.unshift(order);
    await this.#persist();
    this.emit('order.created', order);
    return { order, duplicate: false };
  }

  async updateOrderStatus(id, status) {
    const order = this.data.orders.find((item) => item.id === id);
    if (!order) return null;
    if (order.status === status) return order;

    order.status = status;
    order.updatedAt = new Date().toISOString();
    await this.#persist();
    this.emit('order.updated', order);
    return order;
  }

  listProducts() {
    return this.data.products
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  getProduct(id) {
    return this.data.products.find((product) => product.id === id) ?? null;
  }

  async createProduct(input) {
    const now = new Date().toISOString();
    const product = {
      id: `prd_${crypto.randomUUID()}`,
      name: input.name,
      price: input.price,
      active: input.active,
      createdAt: now,
      updatedAt: now,
    };

    this.data.products.push(product);
    await this.#persist();
    this.emit('product.created', product);
    return product;
  }

  async updateProduct(id, patch) {
    const product = this.getProduct(id);
    if (!product) return null;

    Object.assign(product, patch, { updatedAt: new Date().toISOString() });
    await this.#persist();
    this.emit('product.updated', product);
    return product;
  }

  async deleteProduct(id) {
    const index = this.data.products.findIndex((product) => product.id === id);
    if (index === -1) return null;

    const [product] = this.data.products.splice(index, 1);
    await this.#persist();
    this.emit('product.deleted', product);
    return product;
  }
}
